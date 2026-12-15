# Desktop data safety tracker

Reviewed on 2026-12-12 against `59eb34b7700a19550157e41dfd9edfd606894151`
with the existing local caption changes included. The work covered Desktop
editing, recovery, repository sync, Live Caption and workspace dependency checks.
The iPhone reader and Memory Engine product scope did not change.

**Fixed locally** means a change and a passing local regression exist for the
reported behavior. It does not certify an installer, a live provider, an audio
device or a release. P0 covers confirmed wrong-file
writes. P1 covers loss of work, unintended disclosure or a blocked workflow.
P2 covers remaining reliability, performance and tooling defects.

## Issue register

| ID | Priority | Reproduction and risk | Resolution and acceptance condition | Status |
| --- | --- | --- | --- | --- |
| EDIT-01 | P0 | Edit A, open B, undo without typing, save B. A's text or empty text could overwrite B. | [Tab-owned history](../../apps/desktop/src/features/editor/documentEditorHistory.ts) preserves independent undo, redo and selection across modes. B stays clean and saves its original bytes. Reopening or reloading starts fresh history. | Fixed locally |
| SYNC-01 | P1 | Switch from A to B while a command is pending. The old dialog could authorize work against B. | [Workflow](../../apps/desktop/src/features/repository/useRepositoryWorkflow.ts) checks the workspace lifetime and operation ID. The native service binds one approval to the target and inputs. Returning to A, rebinding or receiving a late failure cannot redirect an approval. | Fixed locally |
| SYNC-02 | P1 | A pull removed local-only files and overwrote conflicts. A push could download remote edits. | [Three-way plan](../../apps/desktop/src-tauri/src/repository/sync_plan.rs) keeps unilateral edits on the other side pending. Deletion propagates only against an unchanged common version and appears in the review. A conflict blocks all writes. | Fixed locally |
| SYNC-03 | P1 | A private Markdown file and PDF under an ignored directory were upload candidates. | [Scope](../../apps/desktop/src-tauri/src/repository/scope.rs) applies workspace and nested ignore rules to both trees and the baseline. Previously tracked exclusions are listed separately and retained on both sides. | Fixed locally |
| EDIT-02 | P1 | A WebView reload lost unsaved text and pasted images. | [Draft journal](../../apps/desktop/src/features/workspace/draftJournal.ts) stores recoverable snapshots locally. Compare with disk, open a detached copy, defer or confirm deletion. Saved and explicitly discarded drafts must stay cleared on an immediate reload. | Fixed locally |
| CAP-01 | P1 | Delete the latest stopped session. The next start or update preparation tried to stop a deleted session. | [Caption service](../../apps/desktop/src-tauri/src/live_caption/mod.rs) retires the matching session only after deletion succeeds. Repeated stop is safe. Deleting unrelated history leaves the active session intact. | Fixed locally |
| EDIT-03 | P2 | Edit an inactive tab's file externally and reactivate it. The first new poll accepted stale text. | [Revision observer](../../apps/desktop/src/features/workspace/useWorkspaceDocumentRevision.ts) compares content revisions on activation and retains per-tab observations. Clean tabs reload. Dirty tabs keep edits and show a conflict. | Fixed locally |
| SYNC-04 | P2 | On first link, 1,000 remote-only files appeared as local changes although execution would download them. | [Preview](../../apps/desktop/src-tauri/src/repository/preview.rs) and execution share the same empty first baseline, scope and planner. All 1,000 appear as downloads. Stale plans require a new review. | Fixed locally |
| SYNC-05 | P2 | Rewriting every acknowledged file at every checkpoint caused 501,500 file-row writes for 1,000 downloads. Remote bytes were also fetched twice. | [SQLite checkpoints](../../apps/desktop/src-tauri/src/cloud_sync_store.rs) update acknowledged paths incrementally. A bounded cache reuses downloads. An interrupted retry preserves newer local edits. See measurements below. | Fixed locally |
| CAP-02 | P2 | A worker failure during finalization could be replaced by a successful stop or pause. | [Worker completion](../../apps/desktop/src-tauri/src/live_caption/runtime.rs) reports a result to the service. Failure remains visible in service state and history. A timeout retains the worker handle for a later stop. | Fixed locally |
| CAP-03 | P2 | Cancelling a main-window close could already have interrupted audio. | [Window lifecycle](../../apps/desktop/src-tauri/src/main.rs) requests a document decision first. Only accepted exit or closing the caption window stops capture. The translator window does neither. | Fixed locally |
| ARCH-01 | P2 | The import graph missed six reader-core references because the root and subpath were mapped incorrectly. | [Dependency audit](../../apps/desktop/scripts/architecture-graph.mjs) resolves workspace exports through TypeScript and reports unresolved internal targets. Checks cover runtime cycles, type-only imports and missing exports. | Fixed locally |

## Desktop follow-up on 2026-12-15

Reviewed the desktop paths on `7c18eff` after v0.10.22. The regressions below
use simulated native commands, loopback providers or isolated SQLite data.

| ID | Impact | Change and regression coverage |
| --- | --- | --- |
| EDIT-04 | P1. An edit batched with a close, delete, deletion receipt or sync could be missing from the decision. | [Document session tests](../../apps/desktop/tests/browser/workspace-entry-lifecycle.spec.ts) check the actual prompt, retained text and saved bytes. Event handlers use the immediate session state. |
| SYNC-06 | P1. Check Again inherited the save behavior of an explicit sync. | [Review tests](../../apps/desktop/tests/browser/sync-preview.spec.ts) require two inspections with zero writes. Sync Now then saves once and waits for approval. |
| SYNC-07 | P1. An incomplete response or skipped GitLab tree page could present a partial file or propose a deletion. Projects could disappear after the first page. | [Provider tests](../../apps/desktop/src-tauri/src/repository/provider_response_tests.rs) cover empty files, partial replies, page gaps and later projects. The adapters share a complete-response check and a bounded GitLab paginator. |
| CAP-06 | P1. Switching meetings could show one transcript and export another. An empty Chinese-only export could overwrite a chosen file. | [Panel tests](../../apps/desktop/tests/browser/caption.spec.ts) bind displayed text and available actions to the same session and page across polling failures. [Command tests](../../apps/desktop/src/features/caption/captionCommands.test.ts) cover empty TXT, Markdown and SRT output. Native validation runs before file selection. |
| CAP-07 | P2. A worker stopping on its third attempt could leave a translation unavailable for manual retry until restart. | [Store tests](../../apps/desktop/src-tauri/src/live_caption/store.rs) require expired work to be retryable, preserve active leases and reject late completions. |

## Desktop refactoring after v0.10.23

| ID | Impact | Change and regression coverage |
| --- | --- | --- |
| EDIT-05 | P1. A late image copy for A could insert Markdown into B, or replace a newer selection in A. | [Image insertion](../../apps/desktop/src/app/useEditorImages.ts) checks the tab, editor, root, path, text and selection. [Browser tests](../../apps/desktop/tests/browser/editor-document-lifetime.spec.ts) inspect the saved content of same-named tabs and verify ordered multi-image drops. |
| EDIT-06 | P2. Two opens before a render could create duplicate tabs. Consecutive new drafts could share an ID. | [Workspace tests](../../apps/desktop/tests/browser/workspace-entry-lifecycle.spec.ts) verify a single read for a repeated tree selection, one tab per system path across workspaces and distinct new drafts. Commands read the latest tab IDs, roots, paths and buffers together. |
| EDIT-07 | P2. Copy Markdown Source right after formatting could copy an empty string. | [Editor actions](../../apps/desktop/src/app/useEditorActions.ts) read text and selection from one CodeMirror state. [Browser tests](../../apps/desktop/tests/browser/editor-document-lifetime.spec.ts) dispatch both commands in one task and check the clipboard, preview and restored selection. |
| ZOOM-01 | P2. The fallback for a zoomed Shift-click could extend a backward selection from its lower offset instead of its anchor. | [Gesture tests](../../apps/desktop/src/features/zoom/zoomGestures.test.ts) distinguish the two offsets, verify frame cancellation, scroll restoration and listener disposal. Ordinary content-editable targets keep their native CodeMirror path. |

## Desktop update and caption follow-up

Reviewed 2026-12-13 against the v0.10.21 release commit `aa635dc`. Both
v0.10.20 and v0.10.21 were distributed as manual installers. [v0.10.22](https://github.com/smartscity/polarbear/releases/tag/v0.10.22)
is the first stable signed updater release. Users on either earlier version
need to install this release once. The installed app only offers an update
when it detects a newer release.

| ID | Impact and evidence | Fix and acceptance condition | Status |
| --- | --- | --- | --- |
| UPD-01 | P1. The rail depended on a manual About check. No notice appeared at startup. | [Scheduled discovery](../../apps/desktop/src/features/update/automaticChecks.ts) checks only the configured channel. A newer release shows a download button above Feedback. Current, offline, failed check and unconfigured cases show no false offer. Opt-out survives reload. | Released in v0.10.22 |
| UPD-02 | P1. The rail opened a dialog without starting the update. | [One-click flow](../../apps/desktop/src/features/update/updateSession.ts) downloads, verifies and requests guarded installation and restart. Deferring, cancelling, failed saves, failed signatures and active captions block the appropriate step. | Released in v0.10.22. Upgrade to a later public build pending |
| UPD-03 | P1. Manual stable builds had no updater trust key or manifest. | [Release gate](../../.github/workflows/release.yml) requires a pinned key, authenticated package versions and both signed artifacts. Verify the three platform entries, draft hashes and public downloads. Existing manual versions require one new installer. | Released in v0.10.22. Public assets and signatures verified |
| CAP-04 | P1. Lock, sleep or a user switch ended capture as a failure. A later Stop could hide the reason in old builds. | [Native worker](../../apps/desktop/src-tauri/src/live_caption/runtime.rs) drains before publishing Paused. Resume is explicit, keeps the same transcript and rejects stale speech. History records the latest interruption. Genuine drain failures still fail. | Released in v0.10.22. Physical lock and wake pending |
| CAP-05 | P2. Translation opt-in was hidden in the options panel. Queued history could delay live Chinese output. | [Live Caption](../../apps/desktop/src/features/caption/CaptionPanel.tsx) displays the opt-in beside the source. The translator prioritizes current-session work without stealing outstanding leases. | Released in v0.10.22 |

### Public release verification

The [release workflow](https://github.com/smartscity/polarbear/actions/runs/49003572203)
published commit `354188f69feaf2c7271f458b3f60940c90cc733c`. On 2026-12-13
UTC+08:00, an unauthenticated client downloaded the six public assets. All
digests matched GitHub. Both updater signatures authenticated version 0.10.22.
The stable manifest advertised both Mac architectures and Windows x64.

The [verification record](evidence/2026-12-13/release-v0.10.22.json) includes
asset sizes and hashes. The DMG and both macOS app bundles passed code signing
and stapled ticket checks. The two universal executables matched byte for byte
and contained the pinned public key and stable endpoint. Windows installation,
an upgrade between public builds and physical lock and wake remain unverified.

### Follow-up verification

- 436 desktop unit tests and 62 Node tests passed. Type checking, lint,
  the production frontend build, Rust formatting and Clippy with all targets
  and features passed. The existing
  large-chunk advisory remains.
- 173 Rust tests passed on macOS Intel, with six ignored. The caption tests
  simulate the system suspension signal and exercise real SQLite transactions.
  They include stale completions, pause versus Stop, drain failure, queue order
  and update preparation during an active or paused session.
- 36 Chromium cases in [updates](../../apps/desktop/tests/browser/app-updates.spec.ts),
  [captions](../../apps/desktop/tests/browser/caption.spec.ts) and the caption shortcut
  passed. A targeted WebKit run passed 19 cases. IPC is simulated in these
  browser suites. One Chromium case runs the bundled offline translator.
- A separate [Polarbear macOS WebView run](evidence/2026-12-13/updater-macos-webview.json)
  used the candidate frontend and app update commands, isolated app identity
  and home, a local HTTP endpoint and a disposable signing key. The harness
  clicked the bottom-left button once. The package replaced the application
  and a new process started at 1.0.1. The second check made no offer.
  A corrupted package failed before install preparation and left 1.0.0 intact.
  The test harness disabled unrelated integrations and omitted the model
  payloads. Both versions were test fixtures, independent of public releases.
- An isolated macOS Tauri 2.13.0 fixture with updater 2.14.1 rejected a
  corrupted package without changing the executable. A correctly signed 1.0.1
  archive replaced 1.0.0. The new process reported its version and no further
  update. The test used localhost, a disposable key and ad hoc code signing.
- [Channel operation and acceptance](app-updates.md) covers first installation
  and the remaining production checks. No production key, recording, transcript
  or personal runtime log belongs in this register.

## User decisions and limits

- [Recovery](../refactoring/file-save-safety.md#draft-recovery) operates on the
  last committed local snapshot. A saved copy uses Save As. Clearing application
  storage removes drafts. A storage failure warns the user and leaves saving
  available. A crash before a transaction commits can lose the newest edit.
- [Sync](../../ARCHITECTURE.md#repository-sync-flow) always presents the target and
  per-file actions before applying repository changes. Explicit sync commands
  first save dirty workspace files. Viewing status alone does not save them.
  Closing the review cancels the transfer. A previously started transfer can
  still finish against its original target after a workspace switch.
- Conflicting UTF-8 Markdown can be compared side by side and either version
  opened as an unsaved copy. The text budget is 512 KiB across both sides.
  Binary, oversized, changed or unreadable conflicts require manual comparison.
  Recheck after resolving the files. There is no forced overwrite.
- Only local workspace and nested `.gitignore` files supply ignore rules.
  Previously shared files remain on the server when newly ignored. The user
  must handle any intended remote removal separately.

## Local verification record

| Check | Evidence |
| --- | --- |
| [Wrong-file replay](evidence/2026-12-12/editor-save-replay.json) | Live and source editing in Chromium with a simulated Tauri bridge and the actual Rust save path plus Swift file coordination. A changed from `Alpha` to `Alpha1`. Undo in B left B clean. After Save, B still contained the four bytes `Beta`. Undo back to the saved text cleared the dirty flag and draft. Redo restored both. An incorrect revision was rejected with `workspace.documentChanged`. |
| Desktop Rust | 166 passed, 6 ignored by the normal test command. Formatting and Clippy with all targets and features passed on the macOS host. [Caption cases](../../apps/desktop/src-tauri/src/live_caption/tests.rs), [sync directions](../../apps/desktop/src-tauri/src/repository/sync_tests.rs) and [scope, replay, retry and cost](../../apps/desktop/src-tauri/src/repository/reliability_tests.rs) use isolated data. |
| Web code | Desktop Vitest 431 passed. Node tests 58 passed. Reader Vitest 39 passed. TypeScript, ESLint, production frontend build, Memory contract and fixture checks passed. Vite warned about large chunks. |
| Browser | [Tab lifetime](../../apps/desktop/tests/browser/editor-document-lifetime.spec.ts), [drafts](../../apps/desktop/tests/browser/draft-recovery.spec.ts) and [sync review](../../apps/desktop/tests/browser/sync-preview.spec.ts) run in Chromium and WebKit with simulated native calls. WebKit passed all 22 focused cases. The final Chromium run with the repository configuration and two workers passed all 220 tests in 3.7 minutes. |
| Import graph | 210 production TypeScript files scanned. All six workspace references resolved, four runtime and two type-only. No unresolved targets, forbidden edges or runtime cycles were reported. |

Earlier in the same verification cycle, an immediate reload after saving an
image could still offer the saved draft. The save path now waits for cleanup and
rechecks any intervening edits. Regression cases cover both outcomes. Several
navigation fixtures also needed to wait for the committed tab or menu state.
A Chromium run concurrent with a frontend build passed 218 of 220 checks.
Mermaid reload and cross-window settings propagation timed out. Each passed
three consecutive serial retries and the final full run. The exact cause of
those two timeouts was not isolated.

The temporary SQLite fixture counted mutations on the file table and checked
that an unrelated workspace stayed unchanged. The previous 1,000-file result
counted all repeated upserts. The new measurements exclude provider traffic,
filesystem transfers and UI work. Times are observations from one local run.

| Downloaded files | Checkpoints including final | File-row mutations | Elapsed ms |
| ---: | ---: | ---: | ---: |
| 100 | 101 | 100 | 27.17 |
| 1,000 | 1,001 | 1,000 | 379.26 |
| 5,000 | 5,001 | 5,000 | 884.08 |

Each fresh preview reads in-scope remote bodies at a fixed commit to compute
digests. Up to 8 MiB of pending downloads can be reused for 120 seconds.
The GitLab loopback fixture ran two preview and confirmation rounds. It observed
four branch-head reads, two tree reads and four body reads during preview.
One extra body request during the first apply exceeded the cache budget and
received an injected HTTP 503. The second apply needed no extra body request.
The two local writes affected different files. A user's intervening edit to
the first download survived. Large repositories still pay for the initial scan.

## Repeating the checks

Run from the repository root with the workspace dependencies and native
toolchain installed. Use a fresh browser profile and temporary documents.

```sh
npm run typecheck
npm run lint
npm run build
npm test
npm --workspace apps/ios test
npm --workspace apps/desktop run memory-contract:check
npm --workspace apps/desktop run memory-m1:fixtures:check
node apps/desktop/scripts/architecture-graph.mjs
npm --workspace apps/desktop run test:ui -- --workers=2
npm --workspace apps/desktop run test:ui -- --browser=webkit draft-recovery editor-document-lifetime sync-preview
cargo fmt --all -- --check
cargo test --locked --offline --manifest-path apps/desktop/src-tauri/Cargo.toml
cargo test --locked --offline --manifest-path apps/desktop/src-tauri/Cargo.toml durable_checkpoints -- --nocapture
cargo clippy --locked --offline --manifest-path apps/desktop/src-tauri/Cargo.toml --all-targets --all-features -- -D warnings
```

## Remaining acceptance

| Check | Required observation | Status |
| --- | --- | --- |
| Installed macOS app | Repeat the two-tab save and restart with local text and pasted images. Verify recovery after terminating the app after a completed draft write. | Not run |
| GitHub and GitLab | Use authorized disposable branches for the full review, cancel, conflict, exclusion, branch-change and interrupted retry flow. Verify file hashes at both ends. | Not run against live providers |
| Audio and updates | Start capture with permission, cancel a dirty-window close, verify uninterrupted audio, stop twice, delete the latest history, start again and prepare an update. Check actual transcript and history. | Not run with real audio or an installer |
| Distribution | Verify the current local caption build inputs, including `CaptionCaptureTransition.swift`, travel together. Check Windows, other macOS architectures, CI and the signed release separately. | Not run |

The six ignored native entries cover two profiling jobs, the installed Memory
Engine, live provider acceptance and two child-process fixtures. The parent
tests invoke the child fixtures separately. No user repository was synchronized,
no credentials were supplied to a live provider and no release was published.
