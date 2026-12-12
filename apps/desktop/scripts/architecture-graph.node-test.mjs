import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { analyzeSources, auditArchitecture, cyclesIn, root } from "./architecture-graph.mjs";

test("detects self and indirect dependency cycles without rejecting shared leaves", () => {
  assert.deepEqual(cyclesIn(new Map([["a", ["b", "c"]], ["b", ["c"]], ["c", []]])), []);
  assert.deepEqual(cyclesIn(new Map([["a", ["b"]], ["b", ["a"]], ["c", ["c"]]])), [["a", "b", "a"], ["c", "c"]]);
});

test("production imports have no runtime cycles or reverse shared and feature dependencies", () => {
  const report = auditArchitecture();
  assert.deepEqual(report.runtimeCycles, []);
  assert.deepEqual(report.forbidden, []);
  assert.deepEqual(report.unresolved, []);
  const readerImports = report.workspaceImports.filter(({ from }) => from === "apps/ios/src/reader/ReaderSurface.tsx");
  assert.deepEqual(readerImports.map(({ to }) => to).sort(), [
    "packages/reader-core/src/markdown.ts",
    "packages/reader-core/src/paths.ts",
  ]);
  assert.ok(readerImports.every(({ typeOnly }) => !typeOnly));
});

test("workspace runtime imports participate in cycles and type imports do not", () => {
  const reader = "apps/ios/src/ReaderApp.tsx";
  const markdown = "packages/reader-core/src/markdown.ts";
  const paths = "packages/reader-core/src/paths.ts";
  const files = new Map([
    [reader, 'import type { ReaderHeading } from "@polarbear/reader-core"; import("@polarbear/reader-core/paths");'],
    [markdown, 'import "../../../apps/ios/src/ReaderApp";'],
    [paths, 'import "../../../apps/ios/src/ReaderApp";'],
  ]);
  const report = analyzeSources([...files.keys()], (file) => files.get(file));
  assert.deepEqual(report.unresolved, []);
  assert.deepEqual(report.workspaceImports, [
    { from: reader, to: markdown, typeOnly: true },
    { from: reader, to: paths, typeOnly: false },
  ]);
  assert.deepEqual(report.runtimeCycles, [[reader, paths, reader]]);
});

test("unexported subpaths and workspace targets outside the graph fail the audit", () => {
  const file = "apps/ios/src/ReaderApp.tsx";
  const imports = [
    'export * from "@polarbear/reader-core/src/paths";',
    'import "@polarbear/reader-core";',
    'import "react";',
  ].join("\n");
  const report = analyzeSources([file, "packages/reader-core/src/paths.ts"], (path) => path === file ? imports : "");
  assert.deepEqual(report.unresolved, [
    { file, specifier: "@polarbear/reader-core/src/paths" },
    { file, specifier: "@polarbear/reader-core" },
  ]);
});

test("quality and macOS release keep native correctness and all-target lint checks", () => {
  for (const file of ["quality.yml", "release.yml"]) {
    const workflow = readFileSync(join(root, ".github/workflows", file), "utf8");
    assert.match(workflow, /cargo clippy --all-targets --all-features -- -D warnings/);
    assert.match(workflow, /cargo test --manifest-path apps\/desktop\/src-tauri\/Cargo.toml --no-fail-fast/);
    assert.match(workflow, /npm --workspace apps\/desktop run memory-contract:check/);
  }
});

test("candidate browser quality supplies the clipboard fixture before native validation", () => {
  const quality = readFileSync(join(root, ".github/workflows/quality.yml"), "utf8");
  const browser = quality.split("\n  desktop-browser:\n")[1]?.split(/\n  [\w-]+:\n/, 1)[0];
  assert.ok(browser, "The required desktop browser job must exist");
  assert.match(browser, /runs-on: macos-26/);
  assert.match(browser, /ref: \$\{\{ inputs\.ref \|\| github\.sha \}\}/);
  const commands = Array.from(browser.matchAll(/^ +(?:- )?run: (.+)$/gm), match => match[1]);
  const install = commands.indexOf("npm exec --workspace apps/desktop -- playwright install chromium webkit");
  const offline = commands.indexOf("npm --workspace apps/desktop run test:offline-translation -- --webkit");
  const editor = commands.indexOf("npm --workspace apps/desktop run test:ui");
  const clipboard = commands.indexOf("npm --workspace apps/desktop run test:native-clipboard -- test-results/real-mermaid-clipboard.json");
  assert.ok(install >= 0 && offline > install && editor > install && clipboard > editor);
  assert.match(browser, /uses: actions\/upload-artifact@[^\n]+\s+if: failure\(\)\s+with:\s+name: desktop-browser-test-results\s+path: apps\/desktop\/test-results/);
});

test("quality runs on engineering branch pushes without requiring a release tag", () => {
  const workflow = readFileSync(join(root, ".github/workflows/quality.yml"), "utf8");
  const triggers = workflow.slice(0, workflow.indexOf("\npermissions:"));
  assert.match(triggers, /pull_request:/);
  assert.match(triggers, /push:\s+branches:\s+- main\s+- ["']codex\/\*\*["']/);
});

test("local native verification compiles Windows production and test configurations before a push", () => {
  const desktop = JSON.parse(readFileSync(join(root, "apps/desktop/package.json"), "utf8"));
  const command = desktop.scripts["check:native:windows"] ?? "";
  assert.match(command, /^npm run build && cargo xwin clippy /);
  for (const argument of ["--manifest-path src-tauri/Cargo.toml", "--target x86_64-pc-windows-msvc", "--all-targets", "--all-features", "--locked", "-- -D warnings"]) {
    assert.ok(command.includes(argument), `Windows pre-push compilation must retain ${argument}`);
  }
  assert.doesNotMatch(command, /--fix|--allow|\|\|/);
});

test("native repository contracts and providers do not depend on entry-point internals", () => {
  const native = join(root, "apps/desktop/src-tauri/src");
  const main = readFileSync(join(native, "main.rs"), "utf8");
  assert.doesNotMatch(main, /reqwest::|fn repository_\w+|struct RepositoryBindingDto/);
  for (const command of ["connect_provider", "disconnect_provider", "get_account", "list_repositories", "link_workspace", "get_workspace_binding", "get_sync_status", "discard_sync_preview", "push_workspace", "pull_workspace", "sync_now"]) {
    assert.ok(main.includes(`repository::repository_${command},`));
  }
  const store = readFileSync(join(native, "cloud_sync_store.rs"), "utf8");
  assert.match(store, /use crate::repository::model::RepositoryBindingDto;/);
  for (const file of ["model.rs", "policy.rs", "provider.rs", "store.rs", "progress.rs"]) {
    const source = readFileSync(join(native, "repository", file), "utf8");
    assert.doesNotMatch(source, /use (?:super|crate)::\*|super::super/);
  }
});

test("native quality produces frontend assets before checking custom-protocol", () => {
  const workflow = readFileSync(join(root, ".github/workflows/quality.yml"), "utf8");
  const native = workflow.slice(workflow.indexOf("  native-tests:"), workflow.indexOf("  desktop-browser:"));
  const install = native.indexOf("run: npm ci");
  const setup = native.indexOf("uses: actions/setup-node@");
  const build = native.indexOf("run: npm --workspace apps/desktop run build");
  const clippy = native.indexOf("run: cargo clippy --all-targets --all-features -- -D warnings");
  assert.ok(install >= 0 && build > install && clippy > build, "The independent native job must build real assets before embedding them");
  assert.ok(setup >= 0 && setup < install);
});

test("release builds frontend assets before all-feature native validation", () => {
  const workflow = readFileSync(join(root, ".github/workflows/release.yml"), "utf8");
  const native = workflow.slice(workflow.indexOf("  build_macos:"));
  const install = native.indexOf("run: npm ci");
  const build = native.indexOf("run: npm --workspace apps/desktop run build");
  const clippy = native.indexOf("cargo clippy --all-targets --all-features -- -D warnings");
  assert.ok(install >= 0 && build > install && clippy > build,
    "The release job must build frontendDist before direct Cargo embeds custom-protocol assets");
});

test("manual release validation can target a branch without creating a version tag", () => {
  const workflow = readFileSync(join(root, ".github/workflows/release.yml"), "utf8");
  const input = workflow.slice(workflow.indexOf("      release_tag:"), workflow.indexOf("  push:"));
  assert.match(input, /required: false/);
  assert.match(workflow, /if: env\.RELEASE_TAG != ''/);
});

test("caption production gates are not replaced by research based on the branch name", () => {
  const workflow = readFileSync(join(root, ".github/workflows/caption-qualification.yml"), "utf8");
  const streaming = workflow.slice(workflow.indexOf("  streaming:"), workflow.indexOf("  production:"));
  const production = workflow.slice(workflow.indexOf("  production:"));
  assert.match(streaming, /if: \$\{\{ inputs\.streaming_candidate && !inputs\.production_only \}\}/);
  assert.match(production, /if: \$\{\{ inputs\.production_only \|\| !inputs\.streaming_candidate \}\}/);
  assert.doesNotMatch(streaming + production, /if:.*github\.ref/);
  const release = readFileSync(join(root, ".github/workflows/release.yml"), "utf8");
  assert.match(release, /production_only: true/);
});

test("App composes repository workflows and the live editor composes feature extensions", () => {
  const source = join(root, "apps/desktop/src");
  const app = readFileSync(join(source, "App.tsx"), "utf8");
  assert.match(app, /useRepositoryWorkflow\(/);
  assert.doesNotMatch(app, /connectRepositoryProvider|listRepositories\(|getRepositorySyncStatus\(|const \[repositoryDialog/);
  const editor = readFileSync(join(source, "features/editor/components/TyporaLiveEditor.tsx"), "utf8");
  assert.match(editor, /typoraLiveDecorations\(/);
  assert.doesNotMatch(editor, /extends WidgetType|function collectPreviewBlocks|function applyTableEdit|function buildTyporaDecorations/);
  const scanner = readFileSync(join(source, "features/editor/markdown/previewBlocks.ts"), "utf8");
  assert.doesNotMatch(scanner, /from "react"|document\.|window\.|invoke\(|from .*components\//);
});

test("document sessions, zoom resources and table transactions have dedicated owners", () => {
  const source = join(root, "apps/desktop/src");
  const app = readFileSync(join(source, "App.tsx"), "utf8");
  assert.match(app, /useDocumentSession\(/);
  assert.match(app, /useAppZoom\(/);
  assert.doesNotMatch(app, /setDocuments\(|setDocumentRevisions\(|setOpenFileIds\(|setDirtyFileIds\(|zoomRafRef|zoomSettleTimerRef|saveMarkdownFile\(/);
  const table = (file) => readFileSync(join(source, "features/editor/table", file), "utf8");
  assert.doesNotMatch(table("tablePreviewWidget.ts"), /function makeTableCellEditable|function openTableActionMenu|function applyTableEdit|view\.dispatch\(/);
  assert.doesNotMatch(table("tableCellEditing.ts"), /view\.dispatch\(/);
  assert.doesNotMatch(table("tableWidgetMenus.ts"), /view\.dispatch\(/);
  assert.doesNotMatch(table("tableWidgetTransactions.ts"), /document\.querySelector/);
});
