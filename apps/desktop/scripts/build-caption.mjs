import { createHash } from "node:crypto";
import { readFile, mkdir, copyFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { join } from "node:path";
import { spawnSync } from "node:child_process";

const root = fileURLToPath(new URL("../src-tauri/", import.meta.url));
const assets = join(root, "resources/caption");
const source = join(root, "native/caption-engine");
const manifest = JSON.parse(await readFile(join(assets, "manifest.json"), "utf8"));
async function verify(file, expected) {
  const digest = createHash("sha256").update(await readFile(file)).digest("hex");
  if (digest !== expected) throw new Error(`Caption asset integrity mismatch: ${file}`);
}
function run(command, args) {
  const result = spawnSync(command, args, { stdio: "inherit", shell: false });
  if (result.error || result.status !== 0) throw new Error(`Caption build failed: ${command}`);
}
if (process.platform === "darwin") {
  for (const model of manifest.models) await verify(join(assets, model.file), model.sha256);
  const archive = join(source, "whisper-source.tar.gz");
  await verify(archive, manifest.engine.archiveSha256);
  const cache = join(root, "target/caption-native");
  await mkdir(cache, { recursive: true });
  const clockTest = join(cache, "caption-audio-clock-test");
  run("/usr/bin/xcrun", ["swiftc", "-parse-as-library", "-module-cache-path", join(cache, "clock-modules"),
    join(root, "native/CaptionAudioClock.swift"), join(root, "../scripts/caption-audio-clock-test.swift"),
    "-o", clockTest]);
  run(clockTest, []);
  run("/usr/bin/tar", ["-xzf", archive, "-C", cache]);
  const whisper = join(cache, `whisper.cpp-${manifest.engine.commit}`);
  for (const patch of manifest.engine.patches ?? []) {
    const file = join(source, patch.file);
    await verify(file, patch.sha256);
    run("/usr/bin/patch", ["--batch", "--forward", "-F0", "-p1", "-d", whisper, "-i", file]);
  }
  const requested = process.env.TAURI_ENV_TARGET_TRIPLE;
  const architectures = requested === "universal-apple-darwin" || process.argv.includes("--universal")
    ? ["arm64", "x86_64"] : [requested?.startsWith("aarch64") || (!requested && process.arch === "arm64") ? "arm64" : "x86_64"];
  const binaries = [];
  for (const architecture of architectures) {
    const build = join(cache, architecture);
    run("cmake", ["-S", source, "-B", build, `-DWHISPER_SOURCE=${whisper}`, "-DCMAKE_BUILD_TYPE=Release",
      `-DCMAKE_OSX_ARCHITECTURES=${architecture}`, "-DCMAKE_OSX_DEPLOYMENT_TARGET=13.0",
      "-DSHERPA_ONNX_INCLUDE_DIR=", "-DSHERPA_ONNX_C_API_LIBRARY=",
      "-DGGML_BLAS=ON", "-DGGML_BLAS_VENDOR=Apple", "-DGGML_METAL=OFF"]);
    // Restoring the pinned archive can make removed patches older than cached objects.
    run("cmake", ["--build", build, "--clean-first", "--config", "Release", "-j", "4"]);
    const hostArchitecture = process.arch === "arm64" ? "arm64" : "x86_64";
    if (architecture === hostArchitecture) run("ctest", ["--test-dir", build, "--output-on-failure"]);
    binaries.push(join(build, "polarbear-caption-engine"));
  }
  const binary = join(assets, "polarbear-caption-engine");
  if (binaries.length === 2) run("/usr/bin/lipo", ["-create", ...binaries, "-output", binary]);
  else await copyFile(binaries[0], binary);
  const signingIdentity = process.env.APPLE_SIGNING_IDENTITY || "-";
  const signingOptions = signingIdentity === "-" ? ["--timestamp=none"] : ["--timestamp", "--options", "runtime"];
  run("/usr/bin/codesign", ["--force", "--sign", signingIdentity, ...signingOptions, binary]);
  run("/usr/bin/lipo", ["-info", binary]);
  console.log("Caption engine and offline models verified. No runtime download is required.");
}
