# Live Caption implementation evidence

Initial evidence: 2026-10-17, baseline `a7894ae`. Current repair: 2026-10-24,
baseline `5fc13de`. Owner: [approved design](live-caption.md).
Delivery status: **PARTIAL / preview**, not a completed D0-D5 or stable release.
The design still requires Both mode with proven echo cancellation; it is not
implemented or exposed by this preview. The initial checks used public fixtures;
the consented microphone follow-up below is separate from those checks.

## Confirmed-only presentation and live scrolling, 2026-11-08

`LiveTranscript` now receives only durable segments and the translation preference;
it no longer accepts or renders `status.partial`. The listening placeholder also
depends only on committed segment availability. Native provisional state, sequence
deduplication, atomic final/job insertion, polling, translation leases and history
remain unchanged. Translation already consumes only committed English.

`CaptionPanel` replaces conditional follow state with a layout effect after segment
or translation changes. It scrolls the existing transcript viewport directly to
its bottom, without moving ancestor containers or animating. A native
`ResizeObserver` watches the content wrapper and viewport for wrapping, font-size
and available-height changes. History views are excluded; observers disconnect on
effect cleanup. Unchanged snapshots retain structural sharing, partial updates do
not trigger the effect, and an already-bottomed viewport receives no scroll write.
No scroll timer or new application abstraction was introduced.

Validation passed: 16 caption Playwright tests, 412 Vitest tests, 45 Node tests,
21 Rust `live_caption` tests, desktop typecheck, ESLint and production Vite build.
The browser suite adds partial-only listening/DOM stability, successive finals and
delayed translation (including same-length replacement), and last-line geometry
after wrapping/content/viewport resizing. Existing presentation and recovery tests
now assert confirmed-only rendering and automatic follow after resizing. The IPC
fixture returns cloned snapshots to match the native serialization boundary.
Continuous-text and wrapped-last-line screenshots were visually inspected.

Browser capture IPC is mocked; the bundled offline translator test uses the actual
engine. Native microphone capture and installed macOS WebView behavior were not
manually exercised in this change. Rust emitted an SDK discovery environment
warning; Vite emitted its large-chunk warning. Both commands completed successfully.

## Diagnostic alpha packaging, 2026-10-24

`v0.10.10-alpha.1` points to `f8394cc`. Release run
[40071296965](https://github.com/smartscity/polarbear/actions/runs/40071296965)
passed both native fixture jobs and ARM first-text regression, but Intel failed
only `firstText`; DMG packaging was skipped. This failure remains unchanged.

The user then authorized only alpha first-text overruns to become advisory.
Design section 0.8 defines the narrow exception. Raw measurement status stays
`FAIL`; a separate release decision permits diagnostic packaging without claiming
latency acceptance. Other errors, invalid measurements and failed gates still block.

Local validation of this policy: 78 Python evaluation tests passed, including six
dependency-free policy tests and CLI report/exit tests for alpha, stable, missing
measurements, final latency failure and helper backlog. Both workflow YAML files
parsed; 38 Bash steps passed syntax checks; release input wiring and blocking job
dependencies were checked. No application code, model, audio queue or threshold
changed in this packaging-policy update. These tests do not establish user-speech
WER or long-running stability. A new alpha tag must verify packaging in CI.

## Implemented ownership

| Boundary | Implementation |
| --- | --- |
| Settings, panel, history and copy | `apps/desktop/src/features/caption/` uses shared commands, settings v5, EN/ZH properties and theme tokens |
| Window bootstrap | `apps/desktop/caption.html`, `src/main.tsx`; dedicated caption and translator surfaces without mounting the editor |
| Native session control | `src-tauri/src/live_caption/mod.rs`; serialized start/pause/resume/stop, close/quit cancellation, typed request routing and scoped window labels |
| Native audio | `src-tauri/native/LiveCaptionCapture.swift`; macOS 13+ ScreenCaptureKit system audio or AVAudioEngine default microphone; older editor deployment target retained |
| Recognition process | `native/caption-engine/`; direct absolute executable/argv, empty environment, bounded PCM protocol and JSON events, no shell or runtime download |
| Persistence | `live_caption/store.rs`; independent local SQLite history, atomic finalized-English/job insertion, translation leases, paging, migrations and recovery |
| Translation | `src/shared/translation/`; existing bundled Bergamot engine moved without duplicating its model. Selection translation retains its own latest-request lifecycle |
| Distribution | `scripts/build-caption.mjs`, `tauri.macos.conf.json`, release workflow; source/model hashes, static helper, bundled licenses and universal helper check |

The audio callback converts to 16 kHz mono frames. Rust bounds pending PCM to about
ten seconds and stops on overflow rather than silently dropping speech. The helper
uses Silero VAD, provisional English and finalized English. The final segment and
translation job share a SQLite transaction. The caption translator leases work;
expired/stale completion cannot replace newer work. English stays available when
translation fails. Translation defaults off. No raw audio is written to history or
passed to Memory/Vocab. Optional diagnostic WAV files use a separate native-owned directory.

Capture stops on pause, stop, closing the caption panel, application exit,
reported device loss, sleep or session lock. Closing the main window first runs
the document quit flow. Cancelling quit or failing to save keeps capture running.
Closing the translator window, slow panel polling and pending translations do
not stop capture. Saved settings and history recovery never restart acquisition.
Changing the source while capturing ends the old session and starts a new one.
Changing the source while paused ends the session without resuming.

Pause and stop wait for the worker's result. A failed shutdown remains visible
in live status and history. Repeated requests preserve that result and avoid
duplicate history entries. A wait timeout retains the worker for a later check.
Active and paused sessions cannot be deleted. Deleting the current ended session
clears its live reference only after SQLite succeeds, so a later start or update
can proceed. These transitions still require native OS acceptance.

### Lock, sleep and recovery (2026-12-13)

Screen lock, a sleeping display or Mac, and switching away from the user session
all signal capture status 7. The callback closes audio admission. After draining
accepted frames and tearing down the helper, a successful suspension changes the
session to **Paused**. The panel explains the interruption. Only **Resume captions**
or the explicit pause/resume command starts a new capture generation in that session.
Unlock, wake and repeated Start never reopen the microphone. The paused interval
is excluded from recording. The resume offset advances by the measured pause.
A drain timeout, broken pipe or decoder failure remains a failure.

History stores a bounded reason code alongside the corresponding interval in
the same transaction. The latest reason remains visible after Stop. Earlier v2
records have no reason to recover. The panel now shows translation opt-in beside
the audio source. While enabled, the translator tries unleased segments from the
active session before working through older history. A pending segment alone
does not identify a capture failure. An application update waits for the user to
end any active or paused session before attempting installation.

## Assets and reproducibility

Pinned provenance lives in `src-tauri/resources/caption/manifest.json`:

- whisper.cpp v1.9.5, commit `d1be6fde11ac6e0407606b4e42fe72d34add8037`.
- Q5_1 English `base.en`, 59,721,011 bytes, SHA-256
  `4baf70dd0d7c4247ba2b81fafd9c01005ac77c2f9ef064e00dcf195d0e2fdd2f`.
- Silero VAD v6.2.0, SHA-256
  `2aa269b785eeb53a82983a20501ddf7c1d9c48e33ab63a41391ac6c9f7fb6987`.
- Recognition source archive and both model files are vendored. Generated helper
  binaries stay ignored and are rebuilt per architecture. No Apple language pack
  is required for this translation path. English/Chinese assets already shipped by
  the reading feature are reused.
- Model, whisper.cpp and nlohmann JSON MIT notices ship with the resources.

`npm --workspace apps/desktop run caption:build` builds the host helper;
`-- --universal` builds both Apple Silicon and Intel. Tauri production builds invoke
the script automatically. CI builds both architectures and checks a fixed English
audio fixture, silence, and an invalid protocol frame before uploading artifacts.

## Persistence and copy

History path: Tauri `app_local_data_dir()/live-caption/history.sqlite3` (not the
Workspace and not `memory.db`). Unix directory/file permissions are 0700/0600.
SQLite WAL, foreign keys and FULL synchronous writes are used. Schema v2 adds
session timezone; migrations are repeatable. Interrupted sessions remain history.
There is no transcript TTL, cloud sync or automatic geolocation. Diagnostic audio
is retained only after explicit per-session opt-in; users remove it in the recordings folder.

The Copy button snapshots all committed segments, not just the 200-row visible
tail. New-installation default output is English; bilingual copy remains optional.
English-only, Chinese-only and timestamp options persist. Partial recognition is
never copied. Pending translations are reported after successful clipboard write.
Clipboard is limited to 8 MiB, export to 64 MiB; oversize data fails explicitly.
TXT/Markdown/SRT export uses the same formatter and atomic native file writing.
OS clipboard managers may still synchronize explicitly copied text.

## English-first repair and diagnostic recording (2026-10-24)

### Findings and implementation

- `runtime.rs::launch` stopped healthy native capture when the panel had not polled
  for ten seconds. This explains the displayed `panelUnavailable` condition, not
  proof of a UI deadlock. Removed that timeout; explicit close/stop/quit and native
  capture failures retain their stop behavior.
- The same supervisor stopped after more than 60 untranslated segments. Removed
  this coupling. English still commits durably; the optional translator owns one lease.
- `CaptionTranslator` previously ran regardless of the display preference. It now
  observes shared settings, performs no claims while disabled and disposes pending
  work on opt-out. Stale completion is suppressed; an abandoned lease expires normally.
- `CaptionPanel` previously fetched status and tail separately, allowing the same
  text to appear as both partial and final across a commit. `live_snapshot` and final
  commit now share status-before-store locking. Sequence and session/epoch checks
  suppress stale events without removing genuine repeated speech.
- The live tail was already bounded at 200 rows; it was not an infinite DOM list.
  New arrays nevertheless triggered rendering and scroll writes every poll. Structural
  sharing and memoized finalized text remove that idle churn; transient poll errors clear
  on recovery. Complete history stays in SQLite, not in the visible paragraph.
- Production still uses whisper.cpp 1.9.5 with quantized `base.en` and Silero v6.2.0,
  not Apple Speech. The 0.6-second silence endpoint, 15-second hard cut and context-free
  decoding are plausible accuracy risks, not proven explanations for this user's speech.
  No ASR model, endpoint or word-deletion heuristic was changed without paired evidence.

### Reproducing a reading error

1. Stop Live Caption. Open Caption options and enable **Save diagnostic audio for
   the next session** only after obtaining consent. Choose the intended audio source.
2. Start, reproduce the reading error, then stop. The footer indicates local recording.
3. Open the recordings folder from Caption options. Preserve the WAV and the matching
   transcript, plus a manually checked reference for the selected interval. Do not
   commit private recordings or transcripts to Git.
4. Replay a bounded interval with the existing bundled production helper:

```sh
node apps/desktop/scripts/replay-caption-recording.mjs \
  /absolute/path/session-0-0ms.wav /absolute/path/private-report.json \
  --start 0 --seconds 60
```

The tool reads at most 180 seconds, preserves float32 samples, uses structured argv
and an empty helper environment, and never downloads models. Output is a new 0600
local JSON file containing private hypotheses, final text and timing evidence.
The report distinguishes first text from audio-span start and final text after
audio-span end; neither includes microphone-to-UI latency. WER remains NOT_SCORED
until compared with a checked reference using the existing evaluation metrics.
This is a short diagnostic tool, not the 30/60/120-minute qualification runner.

### Acceptance status

This run used Intel macOS and the local checkout. The installed application was
not replaced. These results do not qualify Apple Silicon or a new ASR model.

| Check | Current result | Boundary |
| --- | --- | --- |
| Tests first | Confirmed failing settings assertions and missing projection/service APIs before implementation; float-WAV replay import failed before implementation | Development red/green evidence, not user acceptance |
| Typecheck / ESLint / frontend build / Rust fmt | PASS | Vite retains its existing large-chunk warning |
| Vitest / Node tests | 288 / 27 PASS | Includes settings migration, stable projection and exact float replay |
| Desktop browser suite | 56 PASS | Capture/native menu IPC is mocked; translation test uses the real bundled offline worker |
| Native tests | 59 PASS, 2 default ignores | Includes 7,200 logical-time commits, private recording files, session/epoch isolation and existing save/socket regressions |
| Clippy production binary | PASS with `-D warnings` | All-targets invocation still fails on existing test-only unwrap usage outside this repair; not reported as an all-targets pass |
| Real Intel ASR scheduling | 99 seconds of paced upstream JFK audio, 21 finals, max feed lag 94.1 ms; silence and malformed-input checks PASS | Repeated public fixture, not meeting WER or native microphone/UI |
| Float-WAV excerpt through the real helper | 11 seconds; first-text-from-audio-start P50/P95/P99 1.543/1.630/1.630 s; final-after-audio-end 0.585/0.631/0.631 s | Three finalized segments only; not statistically representative or microphone-to-screen latency |
| Long-history UI recovery | PASS for bounded 200-row projection, preserved scroll and recovery after a simulated two-hour timer suspension | Fake browser clock, not elapsed-time native stability |
| User speech WER, before/after ASR quality | NOT_SCORED | Original reading audio was not recorded; no model or segmentation change was made |
| 30-minute / 1-hour / 2-hour microphone + native window soak; CPU/RSS growth | NOT_RUN | Required before declaring the user's complete acceptance criterion satisfied |
| New diagnostic microphone recording / Finder reveal in the installed app | NOT_RUN | Browser control, Rust file format/permissions and offline replay are verified separately |

The first full Rust run was sandbox-blocked for macOS file coordination and local
sockets; the elevated repeat passed. This was not repaired by weakening save tests.
The first new recording UI test used an incorrect button name; it was corrected to
the existing localized `Start capture` / `Stop capture` labels and rerun successfully.
Original measurements below remain historical and are not evidence for this repair.

## Initial executed verification (2026-10-17)

Environment: Intel macOS 26.5.1, Xcode macOS 26 SDK, Node 26.1.0. Tests do not imply
that the currently installed `/Applications` app was replaced or tested.

| Check | Evidence / interpretation |
| --- | --- |
| Actual offline ASR | Upstream fixed 11-second JFK fixture produced three finalized segments including the expected word; empty environment, absolute helper/model paths |
| Silence / malformed PCM | Silence produced no finalized segment; oversized frame rejected with exit code 4 |
| Helper architectures | arm64 and x86_64 built and combined with lipo; arm64 compilation is not execution evidence |
| Actual offline translation | Playwright invokes the real bundled Bergamot worker with nonlocal network requests blocked; output contains Chinese |
| UI | 18 browser tests passed, including copy, bilingual ordering/pending notice, pause/resume, history export/reveal, narrow dark panel, live locale/theme changes and existing editor regressions; native IPC is mocked for capture cases |
| Storage | Idempotent segments, leases/stale result protection, interrupted recovery, deletion, query-only write failure, 450-row paging and database reopen |
| Baseline regression | Desktop typecheck/lint and Rust fmt passed; 44 Vitest files (207 tests) plus four Node tests passed |
| Rust baseline | 29 passed, one existing real Memory Engine E2E ignored; includes seven caption storage/migration tests |
| Local production bundle | Intel `.app` build passed. Both packaged ASR model hashes match the manifest; microphone usage description is present; ScreenCaptureKit is weak-linked; helper has no non-system dylib dependency |
| Packaged helper execution | The helper inside the built `.app` passed the JFK, silence and malformed-input checks with an empty environment; this does not exercise native capture or WKWebView |
| Strict Clippy | Blocked by existing `needless_return` diagnostics in `src-tauri/src/reading_native.rs`; not reported as passing |

The Intel fixture took approximately 15.8 seconds in one CPU-only run and 9.3
seconds from the packaged helper while other work was running. This is **not a real-time latency pass**, WER study,
or sustained-session performance qualification. CPU-only Intel may not keep up;
the bounded backlog then stops capture with an explicit error. Model/profile and
performance acceptance must be completed before a stable Live Caption release.
The preview checks for AVX2/FMA/F16C/BMI2 before launching its Intel helper;
unsupported processors keep editor/history access without an illegal-instruction
crash. Old macOS version availability is checked before spawning the macOS 13 helper.

The local bundle is `target/release/bundle/macos/Polarbear.app`, with preview version
`0.10.0-alpha.1`. The installed application was not replaced. Universal DMG creation
belongs to the tag-triggered release workflow; a successful local Intel `.app`
build is not proof that GitHub produced or uploaded a DMG.
The local `.app` is not distribution-signed/notarized (`codesign --verify --deep`
reports the application is unsigned); the generated helper itself is ad-hoc signed.
Packaging success does not establish Gatekeeper acceptance or a signed release.

## Release timeout follow-up (2026-10-17)

The `v0.10.0-alpha.1` release reached the offline fixture gate after building the
DMG, then exceeded 120 seconds. The old harness discarded stderr and did not print
case progress, so the historical log does not establish whether model loading,
inference or process shutdown stalled. It is not evidence of a Node version bug.
The same baseline fixture passed locally on Intel in 13.8 seconds. The release
runner (`macos-26`) is ARM; the previous helper automatically enabled Metal on ARM
but disabled it on Intel. Its CPU fallback only handled a returned initialization
failure, not a hanging call. This is an unqualified backend difference, not a
proven exact stack trace for the historical timeout.

The preview now builds and selects CPU on both architectures, including production;
there is no CI-only recognition bypass. Metal remains disabled until separately
qualified. The fixed 120-second deadline and speech/silence/malformed-input
assertions remain. The harness logs sanitized phases and ten-second heartbeats,
kills and reaps stalled children, rejects malformed/bounded protocol output, and
reports exit/signal details. Eight process-supervision regressions exercise these
paths. A separate workflow runs actual fixed-audio inference on ARM and Intel before
waiting for a full DMG build. The release gate checks the helper inside the packaged
`.app`, verifies both architecture slices, and retains its diagnostic log as an artifact.
The previous `lipo -verify_arch arm64 x86_64 <file>` invocation also failed locally:
Apple's lipo treated the trailing filename as another architecture. The release
check now puts the input file before `-verify_arch`, preventing that next failure.

This is a conservative compatibility mitigation plus diagnostic correction.
CPU real-time performance and the historical timeout's exact native stack remain
unqualified; passing a fixture is not full Live Caption acceptance.

Verification for implementation commit `cdb131b`:

- [Caption Engine CI run 39021113083](https://github.com/smartscity/polarbear/actions/runs/39021113083)
  passed on `macos-26` ARM and `macos-15-intel`. Both actually executed the speech,
  silence and malformed-frame cases. The complete fixture steps took 56 seconds
  and 23 seconds respectively; these include repeated model loads and are not
  end-to-end live caption latency measurements.
- [Quality run 39021113153](https://github.com/smartscity/polarbear/actions/runs/39021113153)
  passed all four jobs: frontend quality, Rust format, native tests, and desktop
  editor/clipboard browser tests.
- Locally, 207 Vitest tests and 12 Node tests passed; typecheck/lint passed.
  The universal helper compiled and passed the corrected lipo check. The Intel
  production `.app` built, and its packaged helper passed all three fixed-audio
  cases with an empty environment (11.4 seconds for the speech case).
- No live microphone/system audio was captured. No local ARM execution or
  real-time performance claim is implied by cross-compilation or CI success.

## Remaining gates and limitations

### Packaging lifecycle regression in v0.10.1

The v0.10.1 release failed after DMG creation, before inference: the workflow used
`tauri build --bundles dmg`, then tried to execute a helper in the intermediate
`.app`. Tauri intentionally removes that app when the app bundle was not requested.
This is not a missing model or a caption timeout. The previous local verification
used `--bundles app`, so it did not reproduce the release packaging lifecycle.
Native fixture tests and universal compilation were insufficient release evidence.

The original behavior was reproduced locally using `tauri bundle --bundles dmg
--ci`: packaging succeeded and logged `Cleaning .../Polarbear.app`. The new artifact
check then correctly failed with the explicit dmg-only cleanup diagnosis.

The corrected workflow requests `--bundles app,dmg`. Artifact discovery uses Cargo
metadata, the build target and configured product name, requires both the packaged
helper and exactly one DMG, and never falls back to source-tree resources or picks
an arbitrary stale image. Six regression checks cover native/universal layouts,
spaces/custom target directories, the deleted intermediate app, missing packaged
resources, missing/ambiguous DMGs, and the workflow bundle/verification ordering.

Relevant main-branch changes now run the same universal macOS build and verification
job before a tag is created. Branch runs upload a test artifact but cannot publish
a GitHub Release or start the Windows release job. Tag runs retain release behavior.
The release gate checks both retained `.app` and a read-only mounted DMG, executing
the fixed speech/silence/malformed-input tests against the resources actually in
each artifact. The DMG is detached on success or failure. Artifact upload follows
these checks; neither static workflow guards nor unit tests replace actual packaging.

Local verification on Intel macOS 26.5.1: the original dmg-only cleanup was
reproduced; `tauri build --bundles app,dmg --ci` then completed with both outputs
retained. Artifact discovery passed. Both the retained app and the read-only
mounted DMG passed actual speech, silence and malformed-frame checks (speech cases
10.1 and 11.4 seconds). The image detached successfully; the installed application
was not replaced. All 207 Vitest and 18 Node tests passed. Universal packaging and
GitHub artifact upload still require the main-branch packaging run; local Intel
packaging is not substituted for that evidence.

Remote evidence for fix `bc59c7e`:
[pre-tag universal packaging run 39022762731](https://github.com/smartscity/polarbear/actions/runs/39022762731)
successfully built both bundles, located their packaged resources, checked universal
architectures, executed the app and mounted-DMG fixture suites, detached the image,
and uploaded the macOS DMG artifact. The GitHub Release upload step was correctly
skipped on main. [Quality run 39022762704](https://github.com/smartscity/polarbear/actions/runs/39022762704)
also passed. This closes the packaging lifecycle regression; it does not close
the remaining native capture, signing/notarization or real-time performance gates.

- **NOT IMPLEMENTED:** simultaneous System + Microphone, echo cancellation and
  dual-source timestamp alignment. Do not advertise meeting Both mode as ready.
- **NOT IMPLEMENTED:** microphone picker, saved monitor-safe window geometry,
  caption font preference, Show data folder, dedicated date-range filter.
- **NOT RUN:** real browser/WeChat audio capture, microphone permission deny/revoke,
  lock/sleep/wake, device disconnect, hidden WKWebView scheduling and quit races.
- **NOT RUN:** clean installed app with networking blocked, real Apple Silicon
  capture sessions, older macOS launch, multi-monitor/full-screen/VoiceOver acceptance.
- **NOT RUN:** annotated accent/name/number WER corpus, music/non-English
  hallucination corpus, one-hour memory/latency/editor-responsiveness measurement.
- **PARTIAL:** persistence failures are tested with query-only mode, not actual
  disk-full or destructive process termination while committing.
- **PARTIAL:** metadata date search accepts YYYY-MM-DD (UTC SQL date); a complete
  local-time date range UI remains necessary.

None of QG-01 through QG-10 is globally declared PASS merely because an individual
unit, browser or build check passed. Keep this release a preview while any
mandatory gate remains open. No live audio may be captured covertly for acceptance.

## Audio source visibility follow-up (2026-10-17)

The installed 0.10.2 app showed `Listening` and an empty transcript while the user
spoke to the computer. Read-only session metadata confirmed `source=system`,
`status=capturing` and zero committed segments. ScreenCaptureKit system capture
does not include the AVAudioEngine microphone input. This observation establishes
a source-selection mismatch, not a translation-engine failure or a microphone
capture success. No transcript content was inspected and no recording was started
by the verification tools.

The caption window now displays its actual active audio source and provides the
same localized selector as Settings. Empty-state hints distinguish computer
playback from microphone input. Switching an active source waits for stop before
persisting the preference and starting the next session; paused/inactive sessions
never resume implicitly. Permission/start failures remain explicit errors rather
than falling back to another recording source. Simultaneous sources remain absent.

Verification: desktop typecheck, ESLint, 11 caption command/transcript unit tests,
seven caption browser tests and the Vite production build passed. Browser tests
check source visibility, stop/start ordering, source-specific hints and a 360 by
300 viewport; capture IPC is mocked. The narrow screenshot was visually inspected.
These checks do not verify microphone permissions, live capture, native translation
delivery or the installed application. The installed app was not replaced.

## Continuous live presentation and consented microphone follow-up

The user completed an explicitly requested microphone exercise in the installed
0.10.2 app. Read-only inspection of that session's caption database found seven
persisted English segments, all seven translations still pending with zero lease
attempts, and a failed session state. No audio was retained or uploaded. The text
and source database are not included in repository evidence. This confirms capture
and English persistence, not acceptable recognition accuracy or bilingual success.
The stored schema does not retain the failure code, so the exact session-ending
cause cannot be inferred from the failed flag alone.

At this stage, `LiveTranscript.tsx` joined finalized English and the provisional
suffix in one flowing paragraph (superseded by the confirmed-only presentation
above), with continuous Chinese below and a single translation status.
The live view has no per-segment timestamps/cards. History, durable segment IDs,
timestamped export and whole-session copy retain their existing boundaries. This
is a presentation change, not a new recognition engine or an accuracy improvement.

Verification: 21 browser tests (including eight caption tests), 215 Vitest tests,
18 Node tests, desktop typecheck, ESLint, Rust format and the production Vite build
passed. Native tests passed 29 cases, with one existing opt-in Memory E2E ignored;
two Unix-socket fixtures first failed in the restricted tool sandbox and passed
when rerun with local socket access. Browser capture
IPC remains mocked. The continuous transcript screenshot was inspected; it shows
three finalized chunks and a partial suffix without injected live time labels.
History still exposes timestamps, and a narrow dark panel remains covered.

The missing translation claims require native hidden-WebView lifecycle testing.
`test-caption-hidden-translation.mjs` uses a real AppKit/WKWebView host, the bundled
Bergamot model, production CSP and an offline sandbox allowing only its loopback
asset server. It runs the actual `CaptionTranslator` component against fixture-only
IPC leases, withholding a synthetic job until the view has been hidden for 330
seconds. It measures claim cadence and the unchanged 90-second production job
deadline. `--default-policy` preserves WebKit defaults as the diagnostic control;
the other variant requests inactive scheduling `.none` on macOS 14+. Neither probe
captures audio or accesses user history. A probe result is not a packaged Tauri
capture-to-translation pass.

On native Intel macOS 26.5.1, the default-policy control timed out at 390 seconds.
The disabled-policy variant completed at 383.279 seconds while still hidden, with
the expected Chinese deadline/architecture translation. This establishes a real
background scheduling defect and recovery path, not a real-time latency pass:
the first probe did not separately time timer scheduling and cold inference. An
instrumented repeat started inference at 330.817 seconds but reached the initial
390-second host deadline before completion. Those initial probes used the reading
service's 60-second deadline rather than the caption consumer. They are retained
as diagnostic observations, not counted as production-queue acceptance; the revised
fixture exercises the actual consumer and permits its existing 90-second deadline.
The dedicated production translator now disables background throttling; editor
and other windows retain their policies. Tauri/Wry support this setting on macOS
14+, so hidden translation on macOS 13 remains unqualified. No private API or
fake background audio is used to keep JavaScript alive.

The production-consumer probe claimed its delayed job at 330.120 seconds and
completed real Chinese inference in 15.701 seconds. Its full-lifetime maximum
claim interval was 4.661 seconds; the initial probe assertion on that maximum
failed. The availability regression now gates the delayed job's actual claim
latency (under three seconds after readiness), retains the full-lifetime maximum
as a diagnostic, and keeps the unchanged 90-second production inference deadline.
This is explicitly a background availability test, not acceptance of 15.7-second
cold translation or the long-session real-time performance gates.

The matching production-consumer control with default WKWebView scheduling never
claimed the delayed job and timed out at the 430-second host deadline. Unlike the
initial reading-service probes, this comparison uses the same caption component,
polling loop, model and synthetic IPC job as the disabled-policy regression.

A subsequent disabled-policy run claimed at 330.540 seconds but completed with
null Chinese after 1.403 seconds. The consumer's existing error handling converts
model failures to a failed job; the initial fixture lacked the underlying cause.
An immediate diagnostic of the same consumer then translated successfully in
3.856 seconds. These mixed outcomes do **not** establish reliable hidden inference.
The probe now reports worker, asset and typed translation errors without changing
the production consumer; `--immediate` is explicitly a diagnostic, not a replacement
for the 330-second test. Until repeatability is established, this probe remains
separate from the general editor quality workflow, and caption release acceptance
remains blocked. No timing threshold of the ASR qualification was changed.

The final diagnostic repeat passed background availability: the job was claimed
at 330.759 seconds, inference returned the expected Chinese in 16.110 seconds,
and the full-lifetime maximum claim interval was 4.451 seconds. This repeat did
not reproduce or explain the earlier null translation. Consequently the result
is one passing availability run with an unresolved intermittent failure, not a
stable end-to-end or real-time acceptance. The source fix and diagnostics may be
committed; engine replacement and a release tag remain unauthorized by these gates.

The local Intel `.app` with this change compiled and bundled successfully without
replacing or launching `/Applications/Polarbear.app`. Packaging does not establish
permission behavior or a repeated user microphone-to-Chinese acceptance result.
The helper inside that `.app` passed speech/silence/malformed-frame fixtures; the
11-second speech fixture took 18.001 seconds in this run. This is a packaging
functional check and explicitly not a real-time throughput pass.

## Recognition backlog investigation (2026-10-17)

The reported `audioBacklog` message had two possible sources. The capture callback
treated both `TrySendError::Full` and `Disconnected` as backlog, so a broken helper
pipe could impersonate a throughput failure. It now distinguishes a full bounded
queue from `engineFailed`; shutdown errors preserve the first recorded cause.
Explicit helper error events are decoded through an allowlist instead of being
misclassified as protocol failures. This does not retroactively identify the cause
of an old session whose failure code was not persisted.

There was also a concrete scheduling defect: the helper synchronously decoded the
entire growing speech prefix every two seconds on the same thread that consumed
PCM. The capture queue could not drain during inference. `RecognitionQueue` now
owns bounded cross-thread work, final priority, provisional cancellation and drain
semantics. The capture/VAD path owns segment assembly; one inference thread owns
Whisper. Busy inference accepts no extra partial snapshots. A finalized segment
supersedes pending/in-flight provisional work, but accepted finals retain order
and content. Models, CPU backend, VAD thresholds, capture queue capacity and durable
record format are unchanged. Saturation remains an explicit error, not a silent
audio drop or an unbounded buffer.

| Concern | Decision | Ownership |
| --- | --- | --- |
| PCM reception blocked by inference | Adopt a bounded producer/consumer handoff | Capture owns VAD/assembly; `RecognitionQueue` owns admission/order/cancellation; one decoder owns the model |
| Competing partial and final results | Use typed jobs with final priority | Only provisional work is replaceable; final PCM is never coalesced |
| Engine replacement | Do not introduce a second strategy/runtime here | Keep the pinned helper/model and existing Rust process boundary until qualification succeeds |

The native queue tests cover overload, final preservation, cancellation, FIFO,
EOF drain, abort and concurrent wakeup. Host builds run them through CTest. The
fixture supervisor adds sample-clock-paced PCM and input/final latency diagnostics;
both native CI architectures run a 99-second repeated JFK scheduling regression.
The separate consented-WAV replay tool does not repeat audio or output transcripts.
Neither path replaces the frozen one-hour accuracy/latency qualification.

On the local Intel host, the initial 99-second paced comparison returned 21 final
segments on both helpers. Old-helper maximum write lag was 1307 ms; the initial
candidate measured 106 ms. Both completed without overload. The old helper also
completed the five-minute public Earnings-22 `4462231` first-window replay: 45
finals, 2690 ms maximum write lag, 3713 ms p95 final lag, 4623 ms maximum final lag.
These runs do not reproduce the exact reported failure on this idle test host.
They identify an unsafe blocking path and a misleading error classification, not
proof that all overloads or engine failures are solved. Real microphone input,
simultaneous translation load and native ARM acceptance remain separate gates.

The scheduling candidate completed the same five-minute recording with 45 finals,
95 ms maximum write lag, 2946 ms p95 final lag and 3295 ms maximum final lag. Both
runs used the same model hash
`4baf70dd0d7c4247ba2b81fafd9c01005ac77c2f9ef064e00dcf195d0e2fdd2f`
and audio hash
`ffd7cbdf9b5d54a422278fb56aa186557769391752a2e959bc5c3b3567165d43`.
The old helper hash was
`5431d91e41b50f665be13977ae3bf7fc69a8ea595bbafc4405613d4e961ffa66`.
The timed candidate helper hash was
`0c943a2e42e44e2e9020a87ed3eb4d1f4191ac08442ad178c334a3f05c9b5fcc`.
These are single sequential diagnostics, not a statistical speedup or accuracy
claim. Equal segment counts do not prove equal transcripts. A subsequent guard
prevents an inference failure during final admission from being relabeled as
backlog; that error-only change is outside this candidate timing measurement.
Write lag measures the delay in feeding each sample-clock frame to stdin. Final
lag is measured from the helper's `endMs` (including VAD trailing silence) to its
JSON result, not from speech onset and not through the GUI or Chinese translation.

Local checks passed: nine caption Rust tests (including actual full/disconnected
channels), eleven Node fixture/supervision tests, native CTest, AddressSanitizer /
UndefinedBehaviorSanitizer queue tests, desktop typecheck and lint. No new UI was
introduced. The installed app was not replaced, no microphone was activated, no
private recording was read or uploaded, and no formal release tag is justified
by this diagnostic. The previously documented translation and qualification
failures remain open.

The final guarded source built successfully for both x86_64 and arm64 in a
universal helper. Native Intel execution of that final helper passed the
99-second paced regression (21 finals, maximum write lag 92 ms), silence and
malformed-frame checks. ARM cross-compilation is not ARM execution; native CI
must still run. Rust formatting also passed. No updated application/DMG was
installed or released as part of this investigation.

## Native manual acceptance procedure

1. Use a consented prerecorded English fixture and a separate test installation.
   Block external networking and ensure no user model cache is available.
2. Open Settings. Confirm capture starts off. Open History: no capture or permission
   prompt should occur. Enable System: allow the OS permission deliberately.
3. Play the fixture from a browser and WeChat separately. Check activity and
   confirmed English only. Enable Chinese translation and check the result.
   Verify the Markdown editor stays responsive.
4. Copy while a translation is pending, then copy again after it completes. Check
   bilingual/English/Chinese modes, timestamps, selected-text Cmd+C and exports.
5. Pause, wait, resume. Verify no audio was acquired during pause and later subtitle
   offsets retain the elapsed gap. Stop; reopen history without starting capture.
6. Repeat using Microphone with a consented room fixture. Deny/revoke permission,
   unplug the device, lock, sleep, close the panel and quit during recognition.
   Verify acquisition stops and wake/relaunch never resumes it automatically.
   Switch from System to Microphone in the caption window: verify the old session
   remains in history, the selected source matches the new session, and English
   followed by Chinese appears. Repeat while paused and verify no automatic start.
7. During capture, close the main window with unsaved edits. Cancel quit, then
   repeat with a failed save. Verify capture continues in both cases and stops
   after confirming quit. Check that repeated stops preserve the session outcome.
8. Reopen history after restart. Verify both languages, search, rename/place and
   translation retry. With diagnostic recording off, verify no new WAV appears.
   Stop a fresh test session, delete it and verify another session can start.
9. Run the declared one-hour corpus on both supported hardware profiles and record
   WER, latency, RSS, queue limits and typing responsiveness. Only then decide
   whether the bundled model/profile meets the approved product requirements.

The next priority is production capture/ASR/translation reliability and native
acceptance. AEC/Both and device selection remain deferred; do not replace the
reliability requirements with additional UI or unrelated capture modes.
