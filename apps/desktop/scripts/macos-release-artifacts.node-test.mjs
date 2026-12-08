import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, writeFile, rm, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { locateMacosArtifacts } from "./macos-release-artifacts.mjs";

async function fixture(t, target) {
  const root = await mkdtemp(join(tmpdir(), "caption package "));
  t.after(() => rm(root, { recursive: true, force: true }));
  const options = { targetDirectory: root, target, productName: "Polar Bear" };
  const bundle = join(root, ...(target ? [target] : []), "release/bundle");
  const app = join(bundle, "macos/Polar Bear.app");
  const assets = join(app, "Contents/Resources/resources/caption");
  const dmg = join(bundle, "dmg/Polar Bear.dmg");
  await mkdir(assets, { recursive: true });
  await mkdir(join(bundle, "dmg"), { recursive: true });
  await writeFile(join(assets, "polarbear-caption-engine"), "fixture");
  await writeFile(dmg, "fixture");
  return { options, app, assets, dmg };
}

test("locates a universal app and DMG under Cargo's custom target directory", async t => {
  const f = await fixture(t, "universal-apple-darwin");
  assert.deepEqual(await locateMacosArtifacts(f.options), { APP_BUNDLE: f.app, CAPTION_ASSETS: f.assets, DMG_SOURCE: f.dmg });
});

test("supports native build output and product paths containing spaces", async t => {
  const f = await fixture(t);
  assert.equal((await locateMacosArtifacts(f.options)).APP_BUNDLE, f.app);
});

test("reports the dmg-only cleanup regression even when the DMG exists", async t => {
  const f = await fixture(t, "universal-apple-darwin");
  await rm(f.app, { recursive: true });
  await assert.rejects(locateMacosArtifacts(f.options), /Build with --bundles app,dmg/);
});

test("does not fall back to source resources when the packaged helper is missing", async t => {
  const f = await fixture(t);
  await rm(join(f.assets, "polarbear-caption-engine"));
  await assert.rejects(locateMacosArtifacts(f.options), /Packaged caption engine missing/);
});

test("rejects missing or ambiguous DMGs rather than picking the first file", async t => {
  const f = await fixture(t);
  await writeFile(join(f.dmg, "../old.dmg"), "stale");
  await assert.rejects(locateMacosArtifacts(f.options), /found 2/);
  await rm(f.dmg);
  await rm(join(f.dmg, "../old.dmg"));
  await assert.rejects(locateMacosArtifacts(f.options), /found 0/);
});

test("release workflow retains the app and verifies the mounted DMG before upload", async () => {
  const workflow = await readFile(new URL("../../../.github/workflows/release.yml", import.meta.url), "utf8");
  assert.match(workflow, /tauri build --target universal-apple-darwin --bundles app,dmg/);
  assert.match(workflow, /macos-release-artifacts\.mjs --target universal-apple-darwin --github-env/);
  assert.match(workflow, /sign_macos: \$\{\{ steps\.commit\.outputs\.tag != '' \|\| inputs\.sign_macos_validation == true \}\}/);
  assert.match(workflow, /name: Build signed and notarized macOS DMG\s+if: needs\.candidate\.outputs\.sign_macos == 'true'/);
  assert.match(workflow, /name: Build macOS DMG for unsigned branch validation\s+if: needs\.candidate\.outputs\.sign_macos != 'true'/);
  assert.match(workflow, /hdiutil attach .* -readonly -nobrowse/);
  assert.ok(workflow.indexOf("Verify caption engine inside DMG") < workflow.indexOf("Upload DMG build artifact"));
  assert.match(workflow, /name: Upload DMG to GitHub Release\s+if: env\.RELEASE_TAG != ''/);
  const triggers = workflow.split(/^on:\s*$/m)[1].split(/^concurrency:/m)[0];
  assert.match(triggers, /workflow_dispatch:[\s\S]*new_release_tag:/);
  assert.match(triggers, /push:\s+tags:\s+- ["']v\*["']/);
  assert.doesNotMatch(triggers, /branches:/);
  assert.ok(workflow.indexOf("Verify downloadable assets before publishing") < workflow.indexOf("Verify or create the release tag"));
  assert.match(workflow, /caption_gate:\s+name: Native caption gate\s+needs: candidate\s+uses: \.\/\.github\/workflows\/caption\.yml/);
  assert.match(workflow, /build_macos:\s+name: Build macOS DMG\s+needs: \[candidate, quality, caption_gate, caption_soak\]/);
  assert.match(workflow, /caption_soak:[\s\S]*uses: \.\/\.github\/workflows\/caption-qualification\.yml[\s\S]*production_only: true/);
  const gate = await readFile(new URL("../../../.github/workflows/caption.yml", import.meta.url), "utf8");
  assert.match(gate, /runner: \[macos-26, macos-15-intel\]/);
  assert.match(gate, /test-caption-engine\.mjs.*--realtime/);
  assert.doesNotMatch(gate, /continue-on-error/);
});


test("release verification, package builds and updater publication use the frozen candidate", async () => {
  const workflow = await readFile(new URL("../../../.github/workflows/release.yml", import.meta.url), "utf8");
  assert.match(workflow, /sha=\$\(git rev-parse HEAD\)/);
  const jobBlocks = workflow.split(/^jobs:\s*$/m)[1].split(/\n  (?=[\w-]+:\n)/);
  const jobs = new Map(jobBlocks.map(block => [block.split(":", 1)[0], block]));
  for (const jobName of ["quality", "caption_gate", "caption_soak", "build_macos", "build_windows", "update_manifest"]) {
    const job = jobs.get(jobName);
    assert.ok(job, `Missing release job ${jobName}`);
    const refs = Array.from(job.matchAll(/^ +ref: (.+)$/gm), match => match[1].trim());
    assert.deepEqual(refs, ["${{ needs.candidate.outputs.sha }}"], `${jobName} must use the frozen candidate`);
  }
  assert.match(jobs.get("quality"), /uses: \.\/\.github\/workflows\/quality\.yml/);
  assert.match(jobs.get("build_windows"), /needs: \[candidate, quality, build_macos\]/);
});
