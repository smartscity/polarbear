import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, writeFile, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { updaterConfiguration, stageUpdate, mergeManifests } from "./app-updates.mjs";

test("release configuration requires a real-shaped public key and a signing secret", () => {
  assert.throws(() => updaterConfiguration("", ""));
  assert.throws(() => updaterConfiguration("placeholder", "private"));
  const key = Buffer.from(`untrusted comment: test public key\n${Buffer.alloc(42).toString("base64")}\n`).toString("base64");
  assert.equal(updaterConfiguration(key, "secret").pubkey, key);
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
