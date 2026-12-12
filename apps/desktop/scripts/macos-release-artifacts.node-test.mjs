import { execFile } from "node:child_process";
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, writeFile, rm, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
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
  assert.match(workflow, /name: Build signed macOS DMG\s+if: needs\.candidate\.outputs\.sign_macos == 'true'/);
  assert.match(workflow, /name: Build macOS DMG for unsigned branch validation\s+if: needs\.candidate\.outputs\.sign_macos != 'true'/);
  assert.match(workflow, /hdiutil attach .* -readonly -nobrowse/);
  assert.ok(workflow.indexOf("Verify caption engine inside DMG") < workflow.indexOf("Upload DMG build artifact"));
  assert.ok(workflow.indexOf("Notarize signed macOS DMG") < workflow.indexOf("Verify notarized DMG can be mounted"));
  assert.ok(workflow.indexOf("Verify notarized DMG can be mounted") < workflow.indexOf("Upload DMG build artifact"));
  assert.match(workflow, /name: Upload DMG to GitHub Release\s+if: env\.RELEASE_TAG != ''/);
  const triggers = workflow.split(/^on:\s*$/m)[1].split(/^concurrency:/m)[0];
  assert.match(triggers, /workflow_dispatch:[\s\S]*new_release_tag:/);
  assert.match(triggers, /push:\s+tags:\s+- ["']v\*["']/);
  assert.doesNotMatch(triggers, /branches:/);
  assert.ok(workflow.indexOf("Verify downloadable assets before publishing") < workflow.indexOf("Verify or create the release tag"));
  assert.match(workflow, /caption_gate:\s+name: Native caption gate\s+needs: candidate\s+if: needs\.candidate\.outputs\.package_validation != 'true'\s+uses: \.\/\.github\/workflows\/caption\.yml/);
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
  for (const jobName of ["quality", "caption_gate", "caption_soak", "build_macos", "submit_macos", "finish_macos", "build_windows", "update_manifest"]) {
    const job = jobs.get(jobName);
    assert.ok(job, `Missing release job ${jobName}`);
    const refs = Array.from(job.matchAll(/^ +ref: (.+)$/gm), match => match[1].trim());
    assert.deepEqual(refs, ["${{ needs.candidate.outputs.sha }}"], `${jobName} must use the frozen candidate`);
  }
  assert.match(jobs.get("quality"), /uses: \.\/\.github\/workflows\/quality\.yml/);
  assert.match(jobs.get("build_windows"), /needs: \[candidate, quality, build_macos, finish_macos\]/);
});

test("branch signing validation uses Intel and skips redundant native checks", async () => {
  const workflow = await readFile(new URL("../../../.github/workflows/release.yml", import.meta.url), "utf8");
  assert.match(workflow, /package_validation: \$\{\{ steps\.commit\.outputs\.tag == '' && inputs\.sign_macos_validation == true \}\}/);
  const build = workflow.split("\n  build_macos:\n")[1].split("\n  build_windows:\n")[0];
  assert.match(build, /runs-on: macos-26-intel/);
  assert.match(build, /name: Native correctness and lint gate\s+if: needs\.candidate\.outputs\.package_validation != 'true'/);
  assert.match(workflow, /inputs\.new_release_tag \|\| inputs\.release_tag \|\| \(inputs\.sign_macos_validation && format\('dmg-\{0\}', github\.ref_name\)\)/);
});

test("native runner delays allow DMG artifacts and prevent public release", async () => {
  const workflow = await readFile(new URL("../../../.github/workflows/release.yml", import.meta.url), "utf8");
  const build = workflow.split("\n  build_macos:\n")[1].split("\n  build_windows:\n")[0];
  assert.match(build, /needs: candidate\n/);
  assert.doesNotMatch(build, /needs\.(quality|caption_gate|caption_soak)/);
  const publish = workflow.split("\n  publish_release:\n")[1];
  assert.match(publish, /needs: \[candidate, quality, caption_gate, caption_soak, build_macos, finish_macos, build_windows, update_manifest\]/);
  for (const required of ["quality", "caption_gate", "caption_soak", "build_macos", "finish_macos", "build_windows"]) {
    assert.ok(publish.includes(`needs.${required}.result == 'success'`));
  }
});

test("notarization finalization can rerun from the preserved DMG and receipt", async () => {
  const workflow = await readFile(new URL("../../../.github/workflows/release.yml", import.meta.url), "utf8");
  const [, submitAndFinish] = workflow.split("\n  submit_macos:\n");
  const [submit, finish] = submitAndFinish.split("\n  finish_macos:\n");
  assert.match(submit, /needs: \[candidate, build_macos\]/);
  assert.match(submit, /notarize-macos-dmg\.sh submit .*macos-notary-receipt\.json/);
  assert.match(submit, /uses: actions\/upload-artifact@v6[\s\S]*name: macos-notary-receipt/);
  const finishJob = finish.split("\n  build_windows:\n")[0];
  assert.match(finishJob, /needs: \[candidate, build_macos, submit_macos\]/);
  assert.match(finishJob, /name: macos-dmg-pending-notarization/);
  assert.match(finishJob, /name: macos-notary-receipt/);
  assert.match(finishJob, /notarize-macos-dmg\.sh finish .*macos-notary-receipt\.json/);
  assert.doesNotMatch(finishJob, /notarize-macos-dmg\.sh submit/);
});

const notarize = promisify(execFile);
const mockSubmission = "aabbccdd-0123-4000-8000-112233445566";

async function notaryFixture(t, { submitError = "", checks = ["Accepted"], reportDigest } = {}) {
  const f = await fixture(t, "universal-apple-darwin");
  const bin = join(f.options.targetDirectory, "bin");
  const calls = join(f.options.targetDirectory, "notary-calls");
  const receipt = join(f.options.targetDirectory, "submission.json");
  await mkdir(bin);
  await writeFile(join(bin, "codesign"), `#!/bin/sh
if [ "$1" = "--display" ]; then
  printf '%s\\n' 'Authority=Developer ID Application: Fixture' 'TeamIdentifier=TEAM123456' >&2
fi
`, { mode: 0o700 });
  await writeFile(join(bin, "sleep"), "#!/bin/sh\nexit 0\n", { mode: 0o700 });
  await writeFile(join(bin, "xcrun"), `#!${process.execPath}
const fs = require("node:fs");
const [tool, action, first, ...args] = process.argv.slice(2);
const calls = process.env.NOTARY_CALLS;
const previous = fs.existsSync(calls) ? fs.readFileSync(calls, "utf8") : "";
const detail = action === "submit" ? args.find(arg => arg.endsWith("s3-acceleration")) : first;
fs.appendFileSync(calls, JSON.stringify([tool, action, detail]) + "\\n");
if (tool === "notarytool" && action === "submit") {
  const error = process.env.SUBMIT_ERROR;
  if (error && !previous.includes('["notarytool","submit",')) {
    process.stderr.write(error);
    process.exit(1);
  }
  console.log(JSON.stringify({ id: "${mockSubmission}" }));
} else if (tool === "notarytool" && action === "log") {
  const sha256 = process.env.REPORT_DIGEST ||
    require("node:crypto").createHash("sha256").update(fs.readFileSync(process.env.DMG_FILE)).digest("hex");
  console.log(JSON.stringify({ status: "Accepted", sha256 }));
} else if (tool === "notarytool") {
  const checkNumber = previous.split("\\n").filter(line =>
    line.startsWith('["notarytool","wait",') || line.startsWith('["notarytool","info",')).length;
  const checks = JSON.parse(process.env.NOTARY_CHECKS);
  const check = checks[Math.min(checkNumber, checks.length - 1)];
  if (check.error) {
    process.stderr.write(check.error);
    process.exit(1);
  }
  console.log(JSON.stringify({ status: check }));
}
`, { mode: 0o700 });
  const script = fileURLToPath(new URL("./notarize-macos-dmg.sh", import.meta.url));
  const run = action => notarize("bash", [script, action, f.dmg, receipt], {
    env: {
      ...process.env,
      PATH: bin + ":" + process.env.PATH,
      RUNNER_TEMP: f.options.targetDirectory,
      APPLE_TEAM_ID: "TEAM123456",
      APPLE_API_KEY: "fixture",
      APPLE_API_ISSUER: "fixture",
      APPLE_API_PRIVATE_KEY: "fixture",
      NOTARY_CALLS: calls,
      SUBMIT_ERROR: submitError,
      NOTARY_CHECKS: JSON.stringify(checks),
      DMG_FILE: f.dmg,
      REPORT_DIGEST: reportDigest ?? "",
    },
  });
  const history = async () => (await readFile(calls, "utf8")).trim().split("\n").map(line => JSON.parse(line));
  return { run, history, dmg: f.dmg, receipt };
}

test("notarization retries a failed transfer on the regional endpoint and keeps the accepted submission ID", { skip: process.platform === "win32" }, async t => {
  const f = await notaryFixture(t, {
    submitError: "abortedUpload(completedParts: [], error: HTTPClientError.deadlineExceeded)",
    checks: [
      { error: "Timeout of 900 second(s) was reached before processing completed." },
      "In Progress",
      { error: "Unexpected connection error" },
      { error: "HTTP 500" },
      "Accepted",
    ],
  });
  await f.run("submit");
  const result = await f.run("finish");
  assert.match(result.stdout, /check 1\/4: In Progress/);
  assert.match(result.stdout, /check 2\/4: Unknown/);
  assert.match(result.stdout, /notarization .+: Accepted/);
  const calls = await f.history();
  assert.deepEqual(calls.slice(0, 7), [
    ["notarytool", "submit", "--s3-acceleration"],
    ["notarytool", "submit", "--no-s3-acceleration"],
    ["notarytool", "wait", mockSubmission],
    ["notarytool", "info", mockSubmission],
    ["notarytool", "wait", mockSubmission],
    ["notarytool", "info", mockSubmission],
    ["notarytool", "wait", mockSubmission],
  ]);
  assert.deepEqual(calls.slice(7).map(([, action]) => action), ["log", "staple", "validate"]);
});

test("notarization stops on authentication errors and never staples an invalid submission", { skip: process.platform === "win32" }, async t => {
  const auth = await notaryFixture(t, { submitError: "Error: HTTP 401" });
  await assert.rejects(auth.run("submit"), /did not accept the DMG upload/);
  assert.deepEqual(await auth.history(), [["notarytool", "submit", "--s3-acceleration"]]);
  const rejectedQuery = await notaryFixture(t, { checks: [{ error: "HTTP 403" }] });
  await rejectedQuery.run("submit");
  await assert.rejects(rejectedQuery.run("finish"), /Apple denied access/);
  assert.deepEqual(await rejectedQuery.history(), [
    ["notarytool", "submit", "--s3-acceleration"],
    ["notarytool", "wait", mockSubmission],
    ["notarytool", "info", mockSubmission],
  ]);
  const invalid = await notaryFixture(t, { checks: ["Invalid"] });
  await invalid.run("submit");
  await assert.rejects(invalid.run("finish"), /Invalid/);
  assert.deepEqual(await invalid.history(), [
    ["notarytool", "submit", "--s3-acceleration"],
    ["notarytool", "wait", mockSubmission],
  ]);
});

test("a second finalization uses the original file and submission after a timeout", { skip: process.platform === "win32" }, async t => {
  const pending = await notaryFixture(t, { checks: [...Array(4).fill("In Progress"), "Accepted"] });
  await pending.run("submit");
  await assert.rejects(pending.run("finish"), /last status: In Progress/);
  const receipt = await readFile(pending.receipt, "utf8");
  assert.deepEqual(await pending.history(), [
    ["notarytool", "submit", "--s3-acceleration"],
    ...Array.from({ length: 4 }, () => ["notarytool", "wait", mockSubmission]),
  ]);
  await pending.run("finish");
  assert.equal(await readFile(pending.receipt, "utf8"), receipt);
  assert.deepEqual((await pending.history()).slice(5), [
    ["notarytool", "wait", mockSubmission],
    ["notarytool", "log", mockSubmission],
    ["stapler", "staple", pending.dmg],
    ["stapler", "validate", pending.dmg],
  ]);
});

test("finalization requires the preserved DMG digest and matching Apple report", { skip: process.platform === "win32" }, async t => {
  const f = await notaryFixture(t, { reportDigest: "unexpected" });
  await f.run("submit");
  await assert.rejects(f.run("finish"), /Apple did not accept the submitted DMG digest/);
  assert.deepEqual((await f.history()).map(([, action]) => action), ["submit", "wait", "log"]);
  await writeFile(f.dmg, "modified DMG");
  await assert.rejects(f.run("finish"), /DMG does not match the submission receipt/);
  assert.deepEqual((await f.history()).map(([, action]) => action), ["submit", "wait", "log"]);
});

test("release DMG detach retries a transient busy mount and reports persistent failure", { skip: process.platform === "win32" }, async t => {
  const root = await mkdtemp(join(tmpdir(), "polarbear detach "));
  t.after(() => rm(root, { recursive: true, force: true }));
  const mount = join(root, "mount");
  await mkdir(mount);
  await writeFile(join(root, "sleep"), "#!/bin/sh\nexit 0\n", { mode: 0o700 });
  await writeFile(join(root, "hdiutil"), `#!/bin/sh
[ "$1" = detach ] && [ "$2" = "$MOUNT" ] && [ "$#" = 2 ] || exit 1
echo detach >> "$CALLS"
[ "$(wc -l < "$CALLS")" -ge "$READY" ]
`, { mode: 0o700 });
  const script = fileURLToPath(new URL("./detach-release-dmg.sh", import.meta.url));
  const run = ready => notarize("bash", [script, mount], {
    env: { ...process.env, PATH: root + ":" + process.env.PATH, MOUNT: mount, READY: ready, CALLS: join(root, ready) },
  });
  await assert.rejects(run("9"), /Could not detach/);
  assert.equal(await readFile(join(root, "9"), "utf8"), "detach\n".repeat(5));
  await run("2");
  assert.equal(await readFile(join(root, "2"), "utf8"), "detach\n".repeat(2));
});
