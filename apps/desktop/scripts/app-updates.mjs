import { readFile, writeFile, mkdir, readdir, copyFile, stat } from "node:fs/promises";
import { spawnSync } from "node:child_process";
import { createHash, createPublicKey, verify } from "node:crypto";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const repository = "smartscity/polarbear";
export function releaseVersion(tag) {
  if (!/^v(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(-[0-9A-Za-z.-]+)?$/.test(tag)) throw new Error("A valid release tag is required");
  return tag.slice(1);
}

export function signedUpdates(tag, mode) {
  if (!tag) return false;
  if (releaseVersion(tag).includes("-")) return mode === "signed";
  if (mode === "manual") throw new Error("Stable releases require signed in-app updates");
  return true; // Stable tag pushes have no workflow_dispatch inputs.
}

const sha256 = data => createHash("sha256").update(data).digest("hex");
const lines = encoded => Buffer.from(encoded, "base64").toString("utf8").trim().split(/\r?\n/);

function decodePublicKey(publicKey) {
  const [comment, encoded] = lines(publicKey);
  const key = Buffer.from(encoded ?? "", "base64");
  if (!comment.startsWith("untrusted comment:") || key.length !== 42 || !/^E[dD]/.test(key.toString("ascii", 0, 2))) {
    throw new Error("Invalid Tauri updater public key");
  }
  return key;
}

export function updaterConfiguration(publicKey, fingerprint) {
  const pubkey = publicKey?.trim();
  if (!pubkey) throw new Error("Missing TAURI_UPDATER_PUBLIC_KEY");
  decodePublicKey(pubkey);
  if (sha256(pubkey) !== fingerprint.trim()) throw new Error("Updater public key does not match the pinned fingerprint");
  return { pubkey, requireSignedVersion: true, endpoints: [`https://github.com/${repository}/releases/latest/download/latest.json`] };
}

async function pinnedConfiguration() {
  const fingerprint = await readFile(new URL("./updater-key.sha256", import.meta.url), "utf8").catch(error => {
    if (error.code === "ENOENT") throw new Error("Pin the updater key before the first signed release. See docs/engineering/app-updates.md");
    throw error;
  });
  return updaterConfiguration(process.env.TAURI_UPDATER_PUBLIC_KEY, fingerprint);
}

function packageName(platform, version) {
  return platform === "macos" ? `Polarbear_${version}_universal.app.tar.gz` : `Polarbear_${version}_x64-setup.exe`;
}

// Tauri CLI 2.13 emits prehashed Minisign signatures. Check both the package
// signature and the global signature covering the trusted version comment.
export function verifyPackage(bytes, signature, publicKey, version) {
  const key = decodePublicKey(publicKey);
  const [, encoded, comment, global] = lines(signature);
  const packet = Buffer.from(encoded ?? "", "base64");
  if (packet.length !== 74 || packet.toString("ascii", 0, 2) !== "ED" ||
      !packet.subarray(2, 10).equals(key.subarray(2, 10)) || !comment?.startsWith("trusted comment: ") || !global) {
    throw new Error("Invalid update signature or key ID");
  }
  const trusted = comment.slice("trusted comment: ".length);
  const verifier = createPublicKey({ format: "jwk", key: { kty: "OKP", crv: "Ed25519", x: key.subarray(10).toString("base64url") } });
  const raw = packet.subarray(10);
  if (!verify(null, createHash("blake2b512").update(bytes).digest(), verifier, raw) ||
      !verify(null, Buffer.concat([raw, Buffer.from(trusted)]), verifier, Buffer.from(global, "base64"))) {
    throw new Error("Update signature verification failed");
  }
  if (trusted.split("\t").find(field => field.startsWith("version:")) !== `version:${version}`) {
    throw new Error("Signed update version does not match release");
  }
}

export async function stageUpdate({ bundleDirectory, outputDirectory, platform, tag }) {
  const version = releaseVersion(tag);
  if (!["macos", "windows"].includes(platform)) throw new Error("Unsupported update platform");
  const directory = join(bundleDirectory, platform === "macos" ? "macos" : "nsis");
  const suffix = platform === "macos" ? ".app.tar.gz" : ".exe";
  const files = (await readdir(directory)).filter(name => name.endsWith(suffix));
  if (files.length !== 1) throw new Error(`Expected exactly one ${suffix} artifact; found ${files.length}`);
  const artifact = join(directory, files[0]);
  if ((await stat(artifact)).size === 0) throw new Error("Empty updater artifact");
  const signature = (await readFile(`${artifact}.sig`, "utf8")).trim();
  if (!signature || !Buffer.from(signature, "base64").toString("utf8").startsWith("untrusted comment:")) throw new Error("Missing or malformed update signature");
  const name = packageName(platform, version);
  await mkdir(outputDirectory, { recursive: true });
  await copyFile(artifact, join(outputDirectory, name));
  await writeFile(join(outputDirectory, `${name}.sig`), `${signature}\n`);
  const entry = { signature, url: `https://github.com/${repository}/releases/download/${tag}/${name}` };
  const platforms = platform === "macos" ? { "darwin-aarch64": entry, "darwin-x86_64": entry } : { "windows-x86_64": entry };
  const manifest = { version, platforms };
  await writeFile(join(outputDirectory, `platform-${platform}.json`), `${JSON.stringify(manifest, null, 2)}\n`);
  return manifest;
}

export function mergeManifests(tag, fragments) {
  const version = releaseVersion(tag);
  const platforms = {};
  for (const fragment of fragments) {
    if (fragment.version !== version) throw new Error("Update fragment version mismatch");
    for (const [target, entry] of Object.entries(fragment.platforms)) {
      if (platforms[target]) throw new Error(`Duplicate update platform: ${target}`);
      const name = packageName(target.startsWith("darwin-") ? "macos" : "windows", version);
      if (!entry.signature || entry.url !== `https://github.com/${repository}/releases/download/${tag}/${name}`) throw new Error("Invalid update entry");
      platforms[target] = entry;
    }
  }
  if (Object.keys(platforms).sort().join(",") !== "darwin-aarch64,darwin-x86_64,windows-x86_64") throw new Error("Incomplete updater platform set");
  if (platforms["darwin-aarch64"].signature !== platforms["darwin-x86_64"].signature) throw new Error("Universal macOS signatures differ");
  return { version, notes: `Polarbear ${version}`, pub_date: new Date().toISOString(), platforms };
}

export async function buildManifest(directory, tag, publicKey) {
  const fragments = await Promise.all(["macos", "windows"].map(async name => JSON.parse(await readFile(join(directory, `platform-${name}.json`), "utf8"))));
  const manifest = mergeManifests(tag, fragments);
  for (const [platform, target] of [["macos", "darwin-aarch64"], ["windows", "windows-x86_64"]]) {
    const path = join(directory, packageName(platform, manifest.version));
    const signature = (await readFile(`${path}.sig`, "utf8")).trim();
    if (signature !== manifest.platforms[target].signature) throw new Error("Update signature does not match manifest");
    verifyPackage(await readFile(path), signature, publicKey, manifest.version);
  }
  await writeFile(join(directory, "latest.json"), `${JSON.stringify(manifest, null, 2)}\n`);
}

export async function verifyDraft(directory, tag, release) {
  if (!release.draft || release.tag_name !== tag) throw new Error("Expected a draft for the requested tag");
  const packages = ["macos", "windows"].map(platform => packageName(platform, releaseVersion(tag)));
  for (const name of [...packages, ...packages.map(name => `${name}.sig`), "latest.json"]) {
    const asset = release.assets.find(candidate => candidate.name === name);
    if (asset?.state !== "uploaded" || asset.digest !== `sha256:${sha256(await readFile(join(directory, name)))}`) {
      throw new Error(`Missing or mismatched draft asset: ${name}`);
    }
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [command, platform] = process.argv.slice(2);
  const root = fileURLToPath(new URL("../../../", import.meta.url));
  const tag = process.env.RELEASE_TAG ?? "";
  const directory = join(root, "dist/updater");
  if (command === "policy") {
    console.log(signedUpdates(tag, process.env.RELEASE_MODE));
  } else if (command === "check-key") {
    await pinnedConfiguration();
  } else if (command === "configure") {
    const path = join(root, "apps/desktop/src-tauri/tauri.conf.json");
    const config = JSON.parse(await readFile(path, "utf8"));
    if (config.version !== releaseVersion(tag)) throw new Error("Tauri version does not match release");
    config.plugins ??= {};
    config.plugins.updater = await pinnedConfiguration();
    config.bundle.createUpdaterArtifacts = true;
    await writeFile(path, `${JSON.stringify(config, null, 2)}\n`);
  } else if (command === "stage") {
    const metadata = spawnSync("cargo", ["metadata", "--no-deps", "--format-version", "1"], { cwd: root, encoding: "utf8", shell: false });
    if (metadata.error || metadata.status !== 0) throw new Error("Cannot resolve Cargo target directory");
    const targetDirectory = JSON.parse(metadata.stdout).target_directory;
    const bundleDirectory = join(targetDirectory, ...(platform === "macos" ? ["universal-apple-darwin"] : []), "release/bundle");
    await stageUpdate({ bundleDirectory, outputDirectory: directory, platform, tag });
  } else if (command === "merge") {
    await buildManifest(directory, tag, (await pinnedConfiguration()).pubkey);
  } else if (command === "verify-draft") {
    await verifyDraft(directory, tag, JSON.parse(await readFile(join(root, "draft.json"), "utf8")));
  } else throw new Error("Expected policy, check-key, configure, stage <macos|windows>, merge, or verify-draft");
}
