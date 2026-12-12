import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, mkdir, writeFile, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { signedUpdates, updaterConfiguration, stageUpdate, mergeManifests, buildManifest, verifyPackage, verifyDraft } from "./app-updates.mjs";

const encode = text => Buffer.from(text).toString("base64");
const digest = data => createHash("sha256").update(data).digest("hex");
// Public Tauri updater 2.14.1 offline_tests vector for the four bytes "test".
const key = encode("untrusted comment: minisign public key: A49EF4746FA6E6D7\nRWTX5qZvdPSepDGWg2bz8n6ArQnBMwgQK1geVosorcbLzcunD+KJ+cYe");
const signed = "untrusted comment: signature from tauri secret key\nRUTX5qZvdPSepPF2zsjvP/L/TQtBLRnWRvaq+4omK1UEugtQp/USrGiI1v762sDy3id3aor7bRC9ETyeot6lMHHrWoZ5hjUM1Qc=\ntrusted comment: timestamp:1791649051\tfile:payload\tversion:2.0.0\nDDq2CLOEl5cQmC2eJRHlnZPVViOZsu1CjpPKQoei4A/XBfkDqGO0B+QMrcrHgEQ5qV3mne75tdFWhJpqUXh9AA==";

test("stable tags always use signed updates while validations never publish an update", async () => {
  assert.equal(signedUpdates("", "signed"), false);
  assert.equal(signedUpdates("v1.2.3", ""), true);
  assert.equal(signedUpdates("v1.2.3", "signed"), true);
  assert.throws(() => signedUpdates("v1.2.3", "manual"), /require signed/);
  assert.equal(signedUpdates("v1.2.3-alpha.1", ""), false);
  assert.equal(signedUpdates("v1.2.3-alpha.1", "manual"), false);
  assert.equal(signedUpdates("v1.2.3-alpha.1", "signed"), true);
  const workflow = await readFile(new URL("../../../.github/workflows/release.yml", import.meta.url), "utf8");
  assert.match(workflow, /release_mode:[\s\S]*?default: signed/);
  assert.match(workflow, /signed_updates: \$\{\{ steps.commit.outputs.signed_updates \}\}/);
  assert.match(workflow, /Check updater signing settings\s+if: steps.commit.outputs.signed_updates == 'true'/);
  assert.equal(workflow.match(/app-updates\.mjs configure/g)?.length, 2);
  assert.ok(workflow.indexOf("app-updates.mjs verify-draft") > workflow.indexOf("dist/updater/latest.json --clobber"));
  assert.match(workflow, /needs\.update_manifest\.result == 'success'/);
});

test("release configuration pins the updater key and requires a signed version", () => {
  assert.throws(() => updaterConfiguration("", ""), /TAURI_UPDATER_PUBLIC_KEY/);
  assert.throws(() => updaterConfiguration("placeholder", digest("placeholder")), /Invalid/);
  assert.throws(() => updaterConfiguration(key, digest("other key")), /fingerprint/);
  assert.deepEqual(updaterConfiguration(key + "\n", digest(key) + "\n"), {
    pubkey: key, requireSignedVersion: true, endpoints: ["https://github.com/smartscity/polarbear/releases/latest/download/latest.json"],
  });
});

test("Tauri signatures authenticate the package bytes, key and release version", () => {
  verifyPackage(Buffer.from("test"), encode(signed), key, "2.0.0");
  assert.throws(() => verifyPackage(Buffer.from("test"), encode(signed), key, "3.0.0"), /version/);
  assert.throws(() => verifyPackage(Buffer.from("other"), encode(signed), key, "2.0.0"), /verification failed/);
  assert.throws(() => verifyPackage(Buffer.from("test"), encode(signed.replace("2.0.0", "3.0.0")), key, "3.0.0"), /verification failed/);
  assert.throws(() => verifyPackage(Buffer.from("test"), encode(signed.replace("RUTX", "RUTY")), key, "2.0.0"), /key ID/);
});

test("the uploaded draft must contain the exact verified packages, signatures and manifest", async t => {
  const root = await mkdtemp(join(tmpdir(), "polarbear-update-draft-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const tag = "v2.0.0", out = join(root, "out");
  for (const [platform, dir, name] of [["macos", "macos", "Polarbear.app.tar.gz"], ["windows", "nsis", "Polarbear.exe"]]) {
    await mkdir(join(root, dir));
    await writeFile(join(root, dir, name), "test");
    await writeFile(join(root, dir, name + ".sig"), encode(signed));
    await stageUpdate({ bundleDirectory: root, outputDirectory: out, platform, tag });
  }
  await buildManifest(out, tag, key);
  const manifest = JSON.parse(await readFile(join(out, "latest.json"), "utf8"));
  const mac = "Polarbear_2.0.0_universal.app.tar.gz", windows = "Polarbear_2.0.0_x64-setup.exe";
  assert.deepEqual(manifest.platforms["darwin-x86_64"], manifest.platforms["darwin-aarch64"]);
  assert.equal(manifest.platforms["windows-x86_64"].url, "https://github.com/smartscity/polarbear/releases/download/v2.0.0/" + windows);
  const assets = await Promise.all([mac, mac + ".sig", windows, windows + ".sig", "latest.json"].map(async name => ({
    name, state: "uploaded", digest: "sha256:" + digest(await readFile(join(out, name))),
  })));
  const draft = { draft: true, tag_name: tag, assets };
  await verifyDraft(out, tag, draft);
  await assert.rejects(verifyDraft(out, tag, { ...draft, draft: false }), /draft/);
  await assert.rejects(verifyDraft(out, tag, { ...draft, assets: assets.slice(1) }), /asset/);
  await writeFile(join(out, windows), "modified");
  await assert.rejects(verifyDraft(out, tag, draft), /asset/);
  await assert.rejects(buildManifest(out, tag, key), /verification failed/);
  await writeFile(join(out, mac + ".sig"), "modified");
  await assert.rejects(buildManifest(out, tag, key), /does not match manifest/);
});

test("only advertises all signed packages from the same release", async () => {
  const root = await mkdtemp(join(tmpdir(), "polarbear-updater-"));
  try {
    const signature = Buffer.from("untrusted comment: fixture signature\nfixture\n").toString("base64");
    const bundleDirectory = join(root, "bundle"), outputDirectory = join(root, "out");
    for (const [directory, name] of [["macos", "Polarbear.app.tar.gz"], ["nsis", "Polarbear.exe"]]) {
      await mkdir(join(bundleDirectory, directory), { recursive: true });
      await writeFile(join(bundleDirectory, directory, name), "fixture package");
      await writeFile(join(bundleDirectory, directory, `${name}.sig`), signature);
    }
    const mac = await stageUpdate({ bundleDirectory, outputDirectory, tag: "v1.2.3", platform: "macos" });
    const win = await stageUpdate({ bundleDirectory, outputDirectory, tag: "v1.2.3", platform: "windows" });
    const manifest = mergeManifests("v1.2.3", [mac, win]);
    assert.equal(Object.keys(manifest.platforms).length, 3);
    assert.equal(manifest.platforms["darwin-aarch64"].signature, signature);
    assert.equal(await readFile(join(outputDirectory, "Polarbear_1.2.3_universal.app.tar.gz"), "utf8"), "fixture package");
    assert.throws(() => mergeManifests("v1.2.3", [mac]));
    assert.throws(() => mergeManifests("v1.2.4", [mac, win]));
    assert.throws(() => mergeManifests("v1.2.3", [mac, mac, win]));
    await writeFile(join(bundleDirectory, "macos", "Stale.app.tar.gz"), "stale");
    await assert.rejects(stageUpdate({ bundleDirectory, outputDirectory, tag: "v1.2.3", platform: "macos" }), /exactly one/);
    await rm(join(bundleDirectory, "nsis", "Polarbear.exe.sig"));
    await assert.rejects(stageUpdate({ bundleDirectory, outputDirectory, tag: "v1.2.3", platform: "windows" }));
  } finally { await rm(root, { recursive: true, force: true }); }
});
