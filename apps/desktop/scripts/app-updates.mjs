import { readFile, writeFile, mkdir, readdir, copyFile, stat } from "node:fs/promises";
import { spawnSync } from "node:child_process";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const repository = "smartscity/polarbear";
export function releaseVersion(tag) {
  if (!/^v(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(-[0-9A-Za-z.-]+)?$/.test(tag)) throw new Error("A valid release tag is required");
  return tag.slice(1);
}

export function updaterConfiguration(publicKey, privateKey) {
  if (!publicKey?.trim() || !privateKey?.trim()) throw new Error("Tagged releases require TAURI_UPDATER_PUBLIC_KEY and TAURI_SIGNING_PRIVATE_KEY");
  const decoded = Buffer.from(publicKey.trim(), "base64").toString("utf8");
  const lines = decoded.trim().split(/\r?\n/);
  if (!lines[0]?.startsWith("untrusted comment:") || Buffer.from(lines[1] ?? "", "base64").length !== 42) throw new Error("Invalid Tauri updater public key");
  return { pubkey: publicKey.trim(), endpoints: [`https://github.com/${repository}/releases/latest/download/latest.json`] };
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
  const name = platform === "macos" ? `Polarbear_${version}_universal.app.tar.gz` : `Polarbear_${version}_x64-setup.exe`;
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
      if (!entry.signature || !entry.url.startsWith(`https://github.com/${repository}/releases/download/${tag}/`)) throw new Error("Invalid update entry");
      platforms[target] = entry;
    }
  }
  if (Object.keys(platforms).sort().join(",") !== "darwin-aarch64,darwin-x86_64,windows-x86_64") throw new Error("Incomplete updater platform set");
  return { version, notes: `Polarbear ${version}`, pub_date: new Date().toISOString(), platforms };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [command, platform] = process.argv.slice(2);
  const root = fileURLToPath(new URL("../../../", import.meta.url));
  const tag = process.env.RELEASE_TAG ?? "";
  if (command === "configure") {
    if (tag) {
      releaseVersion(tag);
      const path = join(root, "apps/desktop/src-tauri/tauri.conf.json");
      const config = JSON.parse(await readFile(path, "utf8"));
      config.plugins ??= {};
      config.plugins.updater = updaterConfiguration(process.env.TAURI_UPDATER_PUBLIC_KEY, process.env.TAURI_SIGNING_PRIVATE_KEY);
      config.bundle.createUpdaterArtifacts = true;
      await writeFile(path, `${JSON.stringify(config, null, 2)}\n`);
    }
  } else if (command === "stage") {
    const metadata = spawnSync("cargo", ["metadata", "--no-deps", "--format-version", "1"], { cwd: root, encoding: "utf8", shell: false });
    if (metadata.error || metadata.status !== 0) throw new Error("Cannot resolve Cargo target directory");
    const targetDirectory = JSON.parse(metadata.stdout).target_directory;
    const bundleDirectory = join(targetDirectory, ...(platform === "macos" ? ["universal-apple-darwin"] : []), "release/bundle");
    await stageUpdate({ bundleDirectory, outputDirectory: join(root, "dist/updater"), platform, tag });
  } else if (command === "merge") {
    const directory = join(root, "dist/updater");
    const fragments = await Promise.all(["macos", "windows"].map(async name => JSON.parse(await readFile(join(directory, `platform-${name}.json`), "utf8"))));
    await writeFile(join(directory, "latest.json"), `${JSON.stringify(mergeManifests(tag, fragments), null, 2)}\n`);
  } else throw new Error("Expected configure, stage <macos|windows>, or merge");
}
