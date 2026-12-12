# Live Caption: offline English transcription and bilingual history

Revision: 1.6, 2026-10-24 (Asia/Singapore).
Redesign baseline inspected: `13b9aff`.
Earlier feature design: APPROVED as previously recorded. Streaming redesign:
**T1 ACCEPTED FOR SCOPED IMPLEMENTATION** by the subsequent instruction to proceed
and run local tests before committing. Implementation remains a PARTIAL preview;
prior tests do not qualify a replacement engine. The first repair slice is
specified in section 0.6; engine replacement and release remain evidence-gated.
The subsequent user-approved temporary production latency exception is in
section 0.7. It permits packaging after local acceptance, not a claim that the
three-second optimization target or streaming replacement is complete.
This document owns the feature design and its redesign review. The existing diagram
describes the earlier architecture, not an implemented streaming redesign.
See [implementation evidence and remaining gates](live-caption-implementation.md).

## Current repair contract (2026-10-24)

The user's English-first stability request supersedes earlier default-bilingual,
translation-backlog-stop and panel-heartbeat requirements below. The subsequent
request explicitly authorizes an optional local recording facility for reproducing
live reading errors. It does not authorize automatic recording or uploading audio.

| Owner | Current responsibility | Excluded responsibility |
| --- | --- | --- |
| Native `CaptionService` | Serialize lifecycle; atomically commit English and publish a bounded live snapshot; scope hypotheses by session and capture generation | Treat panel polling or translation throughput as capture health |
| Capture/ASR | Existing bounded PCM admission, sample clock, Silero VAD and pinned Whisper CPU helper | Infer genuine repetition from screenshots; silently drop audio or rewrite final words |
| Translator surface | Claim one durable job at a time only after persistent manual opt-in; dispose its worker on opt-out | Stop capture because pending translations exceed a count |
| Panel | Read one consistent status/tail projection; retain unchanged row identities; memoize finalized text; recover polling errors | Own audio liveness or retain the complete session in its DOM |
| Diagnostic recorder | Explicit next-session opt-in; save admitted 16 kHz mono float32 PCM on the native pipe-writer thread | Record by default, run disk IO in the audio callback, upload or sync recordings |

Pattern assessment: reuse the existing native service/SQLite ownership and React
projection. A bounded read model fixes the snapshot race without a new event bus,
global store, virtual-list dependency or ASR implementation. Translation remains
an independent consumer, not a second source of English text. No new model is selected.

Preferences v4 changes `caption.showChinese` from default-on display to explicit
translation opt-in. Versions 1-3 migrate it to false because they did not record
processing consent; other preferences are preserved. A new v4 opt-in persists.
New installations copy English by default. Existing explicit copy-language choices
remain valid. Settings and the checkbox beside the audio source update the same preference.

`caption_request` adds `live` (atomic status plus the last 200 finalized segments),
optional `recordAudio` on `start` (default false), and `recordingsFolder` (opens only
the native-owned recording directory). No arbitrary filesystem path enters this API.
Partial text is replaceable, non-durable and sequence-scoped; final commits retain
genuine repeated words and cannot be overwritten by old events. Session/epoch checks
exclude late results from a previous run.

Recording is armed only for the next start in Caption options, resets after start,
and stays explicit in the footer. Pause/resume retains that session's choice but
opens a new WAV. Files are named `<session UUID>-<capture generation>-<offset>ms.wav`
under `app_local_data_dir()/live-caption/recordings`, with 0700 directory and 0600
file permissions. One capture file is capped at two hours (460.8 MB). A recording
write error or limit stops recording with a visible warning, not recognition.
The header is checkpointed once a second and finalized on ordinary stop. A crash
can lose the uncheckpointed suffix; recording is diagnostic, not lossless archival
capture. Files persist independently of transcript deletion until explicitly removed
in the recordings folder. They are not encrypted by this feature or sent to Memory.

Model accuracy and 30/60/120-minute native stability are separate acceptance gates.
Logical-time storage tests, skipped browser timers and repeated short fixtures do
not satisfy them. Until reviewed audio and reference transcripts exist, WER improvement
is NOT_SCORED; do not claim the screenshot's recognition errors are repaired.

## 0. Streaming redesign review

### Review scope and evidence

Reviewed baseline: S5-T1, domain model, ownership and invariants, revision T1-r1.
This is a focused repair of the existing capture/recognition boundary, not a new
caption product, event bus, translation engine or history database. No production
model assets, dependencies, CI or release configuration changes belonged to
the design-only review. The subsequent implementation scope is recorded below.

The earlier feature requirements remain: offline English recognition, bundled
models, asynchronous Chinese translation, continuous readable subtitles, bilingual
local history and copy. The user additionally requires Intel first-text improvement
without sacrificing accuracy, short relevant validation, and meaningful local
evidence before pushing another candidate to CI. No model is selected by this step.

The [qualification checkpoint](live-caption-parakeet-qualification.md#local-first-redesign-checkpoint-2026-10-20)
owns historical measurements and test limitations. This section owns proposed
semantics. Historical failures stay failures; a revised evaluation protocol must
not retroactively turn them into passes.

| Observed implementation | Why the boundary needs redesign | Evidence class |
| --- | --- | --- |
| `native/caption-engine/pcm_frames.h::read_pcm_frames` and `streaming_input.h::StreamingSegmenter::accept` calculate milliseconds separately | Legal packet fragmentation can make recognition end timestamps move backwards; packet size must not change the audio timeline | Source inspected now; deterministic reproduction recorded in the qualification checkpoint |
| `native/LiveCaptionCapture.swift::convert` uses callback wall time; the microphone tap ignores `AVAudioTime` | Callback scheduling and resampling delay are confused with source sample positions | Source finding; real-device timing acceptance remains open |
| `src/live_caption/runtime.rs::on_audio` sets a failure flag without immediately closing admission | Later callbacks can follow a dropped frame before supervision stops capture | Source finding; fault-injection proof required |
| `streaming_runtime.cpp::run_streaming` uses one `failed` flag for admission, output suppression and queue abortion | Overload can discard earlier accepted work; shutdown and recognition failure have different completion rules | Source finding; deterministic lifecycle coverage required |
| `StreamingRecognizer::finish` destroys the stream; `StreamingSegmenter` finalizes on silence or a 15-second limit | A model stream, an audio endpoint and a durable caption are currently tied together without evidence that all resets preserve accuracy | Source finding, not proof that every reset is harmful |
| `native_replay.py` and `native_latency_regression.py` report `accuracy: NOT_SCORED`; the short screen has unreviewed reference coverage/timings | Timing passes cannot establish accuracy, and uncertain references cannot qualify a model | Source and historical-artifact findings; not a reason to remove difficult audio |

Paths in the first five rows are relative to `apps/desktop/src-tauri/`; evaluation
scripts are under `apps/desktop/scripts/caption-evaluation/`.

### T1.1 Domain objects and state owners

These are logical concepts, not instructions to create a class, table, process or
new protocol field for every row. Reuse existing objects wherever their semantics
fit. Physical ownership, engine APIs and wire changes are later review steps.

| Concept | Natural owner | Meaning and lifetime |
| --- | --- | --- |
| Caption session | Existing native session manager | One user-visible listening/history session; pause/resume can create multiple capture epochs within it |
| Capture epoch | Session manager with capture adapter | One uninterrupted source/format/clock interval; a restart, device change or known gap cannot silently continue the same epoch |
| Audio span | Capture adapter and PCM boundary | Source identity, epoch, integer sample range and validated PCM; packet boundaries are transport details |
| Source-to-session mapping | Capture adapter | Anchors source time to the monotonic session timeline; original clock continuity and resampled sample accounting remain distinct |
| Admission watermark | Session manager | Last contiguous sample range accepted for processing; closing admission is irreversible for that epoch |
| Speech activity interval | Existing VAD boundary | Evidence about speech onset/end, not a claim about words, punctuation or permanent model reset |
| Recognition stream | Existing recognizer adapter | Engine/cache state over declared contiguous input; its lifetime is not automatically one display sentence |
| Provisional hypothesis | Recognition owner | Replaceable text and revision for an uncommitted audio range; neither durable history nor a translation job |
| Caption commit | Native result/persistence boundary | An immutable finalized English text unit with identity and source time range; empty completion is not a commit |
| Saved watermark | Existing history store | Last successfully committed result; recognizing or displaying text does not advance it |
| Translation job | Existing durable translation queue | Chinese result for a specific committed English unit; pending/failed translation never invalidates that English |
| Transcript projection | Existing caption view and formatter | Ordered committed text plus the current provisional suffix; continuous display is independent of internal commit boundaries |

Keep separate accounting for capture received, admitted, processed and committed
coverage. Silence rejected by an explicit VAD policy is not a queue drop. A frame
lost to capacity or a device discontinuity is not silence. Model lookahead padding
is synthetic input, never recorded audio or extra session duration.

### T1.2 Time and continuity invariants

**INV-01: Packetization must not change meaning.** For a fixed source epoch, the
same PCM delivered as 512-sample, irregular or final one-sample packets has the
same sample coverage and recognition timeline. Canonical positions are integer
sample offsets. Convert to milliseconds only at defined external boundaries;
do not add separately rounded packet, frame and utterance durations.

**INV-02: Arrival time is diagnostic, not audio time.** Preserve the source's
sample/time information where available. The resampler owns a cumulative output
sample position; source continuity checks detect missing input independently.
A counter alone must not conceal lost hardware frames. Callback arrival, queue
wait and inference finish use a monotonic measurement clock and remain distinct
from audio positions. System wall-clock changes cannot reorder subtitles.

**INV-03: No silent splicing.** Validate epoch and continuity on all frames,
including gaps aligned to a complete VAD frame. Once a range is missing, later
audio cannot be presented as contiguous with earlier audio. Any authorized new
capture epoch has a visible interruption and a new time anchor. If missing
duration is unknown, record it as unknown instead of inventing a precise interval.

**INV-04: Once admitted, account for every range.** In normal operation, input
is delivered once in order to the selected recognition path, with declared VAD
exclusions and bounded context handling. After failure, each pending range is
either drained successfully or explicitly classified as unprocessed/uncertain.
There is no silent drop, retry after partial engine consumption, or replay across
epochs. A model's internal context/lookahead is not duplicated user audio.

### T1.3 Recognition, display and persistence invariants

**INV-05: Three boundaries are independent.** Speech activity, engine stream
lifetime and durable text commit are separate decisions. A short silence can
trigger endpoint consideration without requiring destruction of model state.
A translation or UI boundary cannot reset recognition. Conversely, "continuous"
does not mean retaining an hour of PCM or unbounded decoder hypotheses.

The recommended direction is cached incremental inference with bounded state,
not repeated decoding of the complete prefix. Whether a selected engine preserves
state across an endpoint, resets with a bounded context handoff, or only finalizes
at an engine-supported endpoint must be proved in T2/T3. Do not assume its API can
commit a stable prefix or provide accurate token timestamps. If bounded commits
cannot preserve content and accuracy, that engine/adapter is not accepted.

**INV-06: Fast text is not automatically correct text.** A provisional hypothesis
can change. Stable-prefix agreement is a display aid, not ground truth. Do not
fabricate early words, lower decoding quality just to pass first-text timing, or
add a hidden second recognizer that recreates inference contention. Very short
speech is a test case, not automatically disposable because it is below a
minimum-duration constant.

**INV-07: One result has one durable identity.** An accepted final is committed
once in order, with its translation job atomically queued. Later partials cannot
rewrite it. Repeated transport delivery is idempotent. If an engine cannot safely
finalize a prefix yet, it remains provisional rather than being prematurely saved.

**INV-08: Empty completion clears, not saves.** If a stream ends without valid
final text, clear its provisional state and finish its lifecycle explicitly.
Never write an empty English row, leave stale text on screen, or translate a
discarded partial. Distinguish silence, uncertain speech and engine failure in
diagnostic outcomes without inventing words.

**INV-09: Display stays continuous.** The panel shows continuous English and
Chinese text, not one timestamp/card per utterance. Internal commits must not
cause duplicate words or reset the visible transcript. Only confirmed text is
rendered; provisional recognition remains internal. Live content and translation
updates always follow the bottom, including after reflow. Text selection, history
timestamps and copy remain available. Copy uses a consistent
saved snapshot and does not silently include mutable partials.

**INV-10: Translation cannot stall recognition.** Only committed English enters
the existing asynchronous queue. Translation failure preserves English and exposes
its own state. Existing bounded translation-backlog safety remains until explicitly
redesigned; this step does not promise unlimited offline processing capacity.

### T1.4 Lifecycle and completion semantics

Do not implement all states using a single failure flag. At the domain level,
session intent, audio admission, recognizer health, draining and persistence have
different meanings. This does not require an additional global store.

Normal lifecycle: prepare -> capture -> close admission -> bounded drain ->
paused or ended. A failed prepare never starts capture. A failed drain ends in an
interrupted outcome, not a successful Stop. Capture stopping and all accepted text
being saved are separate acknowledgements.

| Operation or failure | Required effect and completion |
| --- | --- |
| Start | Validate resources and explicit permission; establish an epoch only for the chosen source. Report capture active only after actual source readiness. Duplicate Start reveals the existing session. |
| Pause | Stop acquisition immediately, close admission and drain already accepted valid input within a bound. Preserve committed text; then mark paused. Translation may continue. Resume is explicit and starts a new epoch in the same session. |
| Stop / close | Stop acquisition immediately; reject new frames, drain accepted contiguous input, finalize/save valid text, clear the provisional suffix and reap the helper. A timeout marks the unresolved tail explicitly. No hidden recording. |
| First queue overflow or source gap | Latch admission closed before later callbacks can enqueue. Drain earlier valid contiguous work while the decoder is healthy. Mark the missing/unprocessed tail and require explicit restart/resume; never enlarge queues to conceal insufficient throughput. |
| Decoder failure, corrupt input or deadline | Stop acquisition and abort affected inference. Retain already validated/persisted results. Do not claim pending audio was recognized or retry consumed audio against changed state. Terminate/reap a hung helper. |
| Storage failure | Stop acquisition; do not advance the saved watermark. Preserve bounded unsaved text for an explicit recovery action where possible; do not claim it survives a crash. |
| Late callback or result | Ignore input from a closed epoch. During bounded draining, accept only valid results for that closing epoch's admitted range; after it is sealed, reject late results. Never attach them to a newly resumed epoch. |
| Crash/reopen | Recover committed text and pending translation under existing storage rules; mark the interrupted session. No automatic listening and no durable raw-audio replay. |

**INV-11: Close admission is not abort everything.** A capacity failure does not
invalidate earlier completed work. Draining has a finite deadline and cannot
reopen capture. A decoder failure, by contrast, cannot safely promise to finish
its queued audio. This distinction applies to capture and helper queues.

**INV-12: Loss must be truthful and private.** Record text/interruption metadata,
not raw recordings. If an interrupted final represents only a recognized prefix,
its completeness must be representable in history; do not present it as the
complete utterance. The later contract review must decide how existing interval/
error metadata expresses this before allowing interrupted-prefix commits.

Pause draining is a proposed change from the earlier discard-on-pause policy.
It protects accepted words while still stopping acquisition immediately. It is
not implemented or approved by retaining the older feature approval.

### T1.5 Evidence rules and remaining decisions

The following distinctions belong to the domain, independently of test tooling:

- First nonempty text, first stable text and correct final text are different
  observations. Report source onset, VAD onset, recognition output and UI display
  times separately. Loading time is not silently removed from startup experience.
- Measure missing speech against an independently reviewed reference set, not
  only against sequences for which the engine happened to emit something.
  No-result utterances remain failures/misses, not absent latency rows.
- Strict WER, documented number normalization and human review of terminology,
  negation and names are complementary. Do not call spelling differences semantic
  errors, or hide semantic errors behind aggregate normalization.
- Freeze a short reviewed meeting set before candidate scoring. Keep uncertain
  references, overlap and existing failing samples in a visible diagnostic set;
  moving a sample requires an annotation reason, not an unfavorable model score.
- Compare baseline and candidate sequentially on the same native host and inputs.
  Local Intel proof does not establish ARM performance. Missing hardware is an
  explicit gap; CI may replicate on unavailable hardware only after the available
  local native path passes, not act as the first experiment.
- Existing latency/quality targets are not relaxed by this review. The detailed
  versioned scoring protocol, short-run budget and reproducible acceptance suite
  belong to T4; no long soak is started or required by T1.

| Review step | State | Scope |
| --- | --- | --- |
| T1-r1: domain and invariants | ACCEPTED_FOR_IMPLEMENTATION | User explicitly requested implementation and local tests before committing after reviewing this proposal |
| T2: architecture and engine decision | NOT_STARTED | Map responsibilities onto existing modules; choose model/cache/endpoint policy from evidence, including bounded-state feasibility |
| T3: contracts | NOT_STARTED | Sample/time transport, closing-epoch result validation, interrupted-tail representation, protocol/schema compatibility |
| T4: stages and acceptance | NOT_STARTED | Reviewed short corpus, paired local functional/accuracy/latency gates, architecture gaps and release stop conditions |
| T5: first-stage detail | NOT_STARTED | Bounded repair scope, exact implementation/test steps and rollback |
| T6: review and handoff | NOT_STARTED | Consistency check, approved baseline and separate implementation authorization |

The latest user decision authorizes implementation under these principles and
requires local tests before commit. It does not establish model quality or
performance. The scope below resolves the internal contracts for the first repair;
the remaining model decision and replacement qualification are still open.

### 0.6 First repair slice: clock, admission and draining

This slice preserves the production model, decoding parameters, PCM protocol 1,
history schema, UI and translation implementation. Its original performance
thresholds were unchanged; the later explicit release exception is recorded below.
It does not claim to finish the continuous-model-state redesign or cure Intel
first-text delay by itself.

| Concern | Pattern and owner | Concrete scope |
| --- | --- | --- |
| Source clock | Value object in the existing Swift capture adapter | `CaptionAudioClock` checks original sample continuity/rate and counts actual converted output samples. Microphone sample/host timestamps and system presentation timestamps replace repeated callback-arrival timestamps. Invalid/discontinuous sources stop the epoch. |
| PCM position | Value object and shared parser | `PcmPosition` owns one millisecond epoch anchor plus integer sample offset. Both native recognizers use `read_pcm_frames`; packetization, frame size and EOF tails do not change cue times. No wire/schema change. |
| Native admission | Existing bounded queue with a sealed ingress | `CaptureIngress` drops its sender at the first queue failure and never reopens. `drain_capture` writes already accepted frames until sender closure; the existing supervisor deadline still terminates a stalled helper. |
| Candidate decoder | Explicit sequence state inside the existing adapter | `StreamingDecoder` validates order, owns begin/finish/abort transitions and clears abandoned provisional output. Queue admission failure closes/drains; decoder failure aborts. No second ASR or new event bus. |
| Empty completion | Existing protocol-1 partial-clear representation | Emit empty `partial`, never empty durable `final`. The evaluator records clears separately and never counts them as first text. |
| Distribution | Existing native build script | Run the Swift clock test alongside native CTest before copying/signing the production helper. Candidate libraries/models remain opt-in and unbundled. |

The current API still finalizes/reset streams at its existing endpoint and maximum
duration. Changing that requires the engine-specific bounded-context proof discussed
in T2/T3. The minimum-duration policy also remains unchanged in this repair.
There is no claim of general accuracy non-regression from the public speech smoke.

Local verification for this slice covers packet fragmentation and aligned gaps,
one-sample EOF tails, source-clock/format changes, queue closure, preservation of
completed accepted work, clearing abandoned partials, Rust stop draining, protocol
validation and actual-helper packetization invariance. Test doubles are lifecycle
evidence only. Real source permissions, resampler end-of-stream flushing, source
clock behavior across devices and installed-app acceptance remain separate gates.

Short performance check budget: the existing 120-second public AMI EN2002a prefix,
native Intel default CPU/thread policy, one paced run, no concurrent compilation
or inference. Keep output and binary/fixture hashes. This is a targeted regression,
not the reviewed meeting accuracy set, ARM acceptance or a long soak. If the fixture
cannot be acquired within the bounded preparation budget, report BLOCKED rather
than substitute a smaller successful excerpt. A failed latency gate remains failed.

Sections 1-10 below retain the earlier feature baseline and implementation
checkpoints. Where section 0 proposes a change, that change remains pending rather
than silently superseding an approved behavior or describing current code.

### 0.7 Temporary production first-text release exception

The temporary five-second production first-text release limit was authorized on
2026-10-20. On 2026-12-08 the user extended the limit to ten seconds to unblock DMG
packaging while caption optimization continues.

- Production first nonempty text P95, measured from the existing VAD start:
  **at most 10.0 seconds**. The optimization target remains **3.0 seconds**.
- Final text P95 remains at most 4.4 seconds after VAD end. Complete audio delivery,
  zero overflow/timeouts, memory limits and packaged-helper checks are unchanged.
- No new recognizer/model is selected. Streaming candidate acceptance retains its
  three-second limit and existing accuracy gates; the release exception cannot
  qualify a rejected candidate.
- Local and CI production scripts import `native_latency_policy.py`. Every new
  report records policy ID `production-first-text-10s-2026-12-08` and both the release
  threshold and optimization target. Candidate reports have a different policy ID.
- Keep earlier measurements under their original policy. Run production replay
  again to measure the current release candidate under the updated policy.
- Release notes record the temporary latency allowance. Native ARM and Intel CI
  and packaged-app checks remain required for a tagged release.
- Tagged runs build the DMG alongside quality and native qualification checks
  after freezing the candidate commit. A verified installer can be stored in
  Actions or a release draft while other checks are pending. The release becomes
  public only after quality, native qualification and installer verification
  succeed.
- Signed DMG validation on a branch runs the packaging and mounted-app checks on
  an Intel macOS runner. It can upload a validation artifact before native release
  qualification and cannot create a tag or a release.
- The release workflow preserves the signed DMG and the Apple submission receipt
  as separate Actions artifacts for 14 days. The receipt binds the submission ID
  to the DMG SHA-256. Each finalization attempt allows up to four 15-minute Apple
  waits. If it ends while Apple is still processing, re-run failed jobs on the
  same workflow run. The finalization job resumes from the preserved artifacts,
  checks Apple's accepted digest, staples the ticket and verifies the DMG before
  making the installer available.

### 0.8 Diagnostic alpha packaging exception

On 2026-10-24 the user authorized **only alpha previews** to package even when
measured first-text P95 exceeds the production limit. This allows distributing a
DMG with opt-in recording for real-user diagnosis.

- Only an explicit `vMAJOR.MINOR.PATCH-alpha.N` release tag enables the exception.
  Stable, beta, RC, ordinary branch runs and candidate qualification remain strict.
- `native_latency_policy.py` owns the decision. The original checks and `status:
  FAIL` remain unchanged; a separate `releaseDecision` records advisory and blocking
  checks. Missing, non-finite or otherwise invalid first-text measurements cannot
  use the exception. Incomplete or unknown check sets fail closed.
- Complete audio delivery, text production, final latency, memory, process errors,
  backlog, build, functionality and packaged-helper verification remain blocking.
- CI emits a warning and a step summary and retains JSON/JSONL/log artifacts.
  Alpha release notes disclose the exception and unqualified accuracy/stability.
- Previously failed runs are not rewritten. Published tags are immutable; revised
  packaging policy uses a new alpha number.

## 1. Confirmed scope and product outcome

The user confirmed English-only speech recognition, offline Chinese translation,
preservation of both languages, models included in the installer, and a copy button.
The user subsequently authorized implementation, tests, commit, tag and push.
The approved Both-mode and native acceptance gates below remain mandatory for a
complete release; the first implementation is not a substitute for those gates.

OBJ-01: Understand English audio without leaving the current application, and retain
a useful, private, searchable bilingual record without installing extra software.

| ID | Capability | First-release behavior |
| --- | --- | --- |
| LC-01 | Capture | System audio, microphone, or both; macOS first |
| LC-02 | Offline captions | English recognition; no Chinese speech recognition |
| LC-03 | Translation | English originals and Chinese translations, both persisted |
| LC-04 | Floating window | Movable, resizable, optionally pinned above other apps |
| LC-05 | Copy | One-click bilingual transcript copy; English/Chinese and timestamps options |
| LC-06 | History | Local sessions, timestamps, optional manually entered place, search and deletion |
| LC-07 | Export | TXT, Markdown and SRT; explicit user action only |
| LC-08 | Control | Settings toggle, pause/resume, stop, visible capture state |
| LC-09 | Distribution | Recognition and translation assets included in the installed app |
| LC-10 | Safety | No raw recording retention, automatic upload, or silent recording restart |

System audio covers audio played on this Mac, including browser media and WeChat
playback. A phone's WeChat audio is not remotely accessible; it is only audible to
the selected microphone when played nearby. DRM/protected audio and application
restrictions must produce an honest unavailable/silent-source state, not a bypass.
Room communication uses the microphone. Both mode is needed for local and remote
meeting speech, but is not speaker identification.

Not in this release: Chinese/multilingual ASR, speaker naming/diarization, meeting
summaries, agent commands, cloud inference/sync, audio recording/playback, automatic
GPS, per-application audio routing, iPhone/background system-audio capture, or a new
plugin framework. Transcripts are not automatically indexed by Memory or Vocab.

## 2. Existing implementation findings

Paths below are relative to `apps/desktop/` unless indicated otherwise.

| Inspected implementation | Implication for this feature |
| --- | --- |
| `src/app/layout/SettingsDialog.tsx` | Existing settings dialog and switch can host Live Caption controls |
| `src/shared/settings/userSettings.ts`, `useUserSettings.ts` | Version 2 preferences, validation, migration and change notifications already exist; extend, do not duplicate |
| `src/commands/appCommandRegistry.ts`, `commandState.ts`, `useAppShortcuts.ts` | Reuse command IDs, localized metadata, enablement and shortcut resolution |
| `src/shared/tauri/commandIds.ts`, `invokeTauri.ts` | Reuse typed adapter entry point and error envelope |
| `src/features/vocab/translation/offlineTranslation.ts` | `OfflineTranslation.translate()` cancels the previous selection request; its singleton is unsuitable for a continuous segment queue |
| `src/features/vocab/translation/bergamotWorker.ts`, `bundledModel.ts` | Existing local worker, abort/disposal and integrity-checked EN-ZH resources are reusable |
| `scripts/bundled-translation-assets.mjs` | Existing production verification of bundled translation files; extend the packaging pattern, not the selection lifecycle |
| `src-tauri/src/main.rs::open_new_app_window` | Spawns another executable; do not use this to create the caption panel |
| `src-tauri/src/main.rs::main` | All CloseRequested events currently enter document-close handling; caption/worker labels need explicit dispatch |
| `src/main.tsx` | Always mounts the full editor; caption and translation-host bootstraps must avoid mounting App/editor services |
| `src-tauri/capabilities/default.json` | Applies to `main` only; new windows require deliberately scoped capabilities |
| `src-tauri/src/vocab_outbox.rs::start` | Uses `app.path().app_local_data_dir()` and bundled rusqlite; follow path/storage conventions, not the Vocab database |
| `src-tauri/native/ReadingSpeech.swift`, `build.rs` | Existing Swift bridge compiles for macOS 11; new capture APIs require availability isolation, not raising the entire editor's minimum OS |
| `src/features/theme/themeTokens.ts`, `src/styles.css`, locale `.properties` files | Reuse theme tokens, Lucide icons and EN/ZH resources |
| `src/features/vocab/PassageReading.tsx` | Existing clipboard writes report success/failure; caption copying needs a transcript formatter, not document/image serialization |
| `.github/workflows/release.yml` (repository root) | Existing macOS DMG and two Rust target setup; model and helper architecture verification must join the release gates |

This table is the historical pre-implementation inventory. Capture and ASR code
now exist; section 0 records the current redesign findings. The inventory is not
evidence of present absence or of completed real-device acceptance.

## 3. User interaction

### Settings and activation

`caption.start` activates or reveals Live Caption via Command+Option+L on macOS
(Control+Alt+L on Windows/Linux keyboard mappings). The View menu and Settings
shortcut hint derive from the existing Command Registry and honor user keybinding
overrides, including disabling the binding. This is an application shortcut, not
an OS-wide shortcut while another app is focused. It uses the saved audio source
and the existing native Start request, whose control lock prevents duplicate
sessions. Repeated activation reveals an active or paused session; it never stops
capture or implicitly resumes a paused session. Stop and pause/resume remain
explicit controls. The mapping does not imply native capture support on other OSes.

Add a Live Caption section to the existing Settings dialog:

- Live Caption switch: off initially; represents the native active/paused session,
  not a durable permission to start listening on launch.
- Audio source: segmented System / Microphone / Both; initial default System.
- Input device: microphone selector when applicable; never silently substitute a
  different microphone after a disconnect.
- Show Chinese translation: on initially. This changes visibility only; English
  and Chinese are still generated and stored. Label must not imply translation is off.
- Always on top: on initially; font size and last valid window bounds persist.
- History action available while capture is off; Show data folder action for discovery.

Preferences persist through the existing versioned settings mechanism. Active
capture, permission state, queue contents and session IDs are runtime state, never
localStorage configuration. On every app launch the switch is off, even when the
previous process crashed while capturing. Do not request permissions before a user
starts capture. First use explains local text storage and recording-consent responsibility.

Start sequence: validate bundled assets/storage -> check/request only the chosen
audio permissions -> open/reveal the panel -> initialize engine -> start capture.
Show each state; starting twice reveals the same session instead of duplicating it.
If initialization fails, release resources, keep the switch off, and show a specific
actionable error. Never leave audio capture running behind an error dialog.

### Caption panel

Proposed starting size 680 x 240 logical pixels, minimum 360 x 180, clamped to the
current monitor work area. These are design defaults, not measured constraints.
Remember position but recover on monitor removal, DPI changes and display zoom.
Use normal rectangular controls, restrained borders, existing tokens and <=8px radii.

Header actions, left to right: Live Caption and capture state; source selector;
Copy (Lucide Copy), Pause/Resume, History, More, Close. Tooltips and accessibility
names explain icons. At minimum width move secondary options into More; Copy,
Pause and Close stay directly available. No action depends solely on hover.

Body presents the recent English transcript as continuous text, with continuous
Chinese below. Recognition segment boundaries must not introduce timestamp labels,
cards or paragraph breaks in the live view. The unfinished suffix stays internal
and is not rendered; only confirmed segments enter the visible transcript. Translation
has one pending/error indicator and never blocks English. Segment timestamps remain
available in history and optional copy/export output, not between live sentences.
Text is selectable. Each confirmed-content or translation update scrolls the live
viewport to the bottom, even after manual scrolling or selection. Content reflow
and viewport resizing also keep the last line visible, without animated scrolling
or scroll-position polling. History remains manually scrollable. A bounded visible tail avoids
rendering hours of text. Copy still includes the whole session, not only that tail.

Footer: elapsed time, System/Microphone activity, saved-through indicator, and
translation backlog/error status. Title/place editing is optional and never blocks
starting. No vague green Saved state while storage is failing.

Pause stops both audio sources, discards unprocessed raw buffers, and records a
pause interval; queued committed-text translation may finish. Resume requires an
explicit click and preserves the session. Source/device changes while capturing
pause first and require explicit resume; already captured source labels stay intact.
Stop or Close immediately stops acquisition, finalizes buffered speech within a
bounded deadline, commits text and ends the session. No hidden continued listening.
Esc dismisses menus, not the whole capture session. Closing the panel does not close
or save the Markdown editor. A main-window close request runs the document quit
flow first. Cancellation or a failed save leaves capture running. Once the app
accepts quit, native shutdown stops capture.
App quit, screen lock, sleep, permission revocation, panel crash and capture-device
loss stop/pause acquisition; wake/unlock never auto-resumes.

### Copy content (LC-05)

The always-visible Copy button copies **all finalized segments of the current
session**, English then available Chinese for each segment, in chronological order.
History detail uses the same action for the selected historical session. It remains
usable while paused or after stop; disabled only when no finalized English exists.

The adjacent menu offers Bilingual (default), English only, Chinese only, and an
Include timestamps toggle (off by default). Preserve the user's copy preferences.
Normal Cmd/Ctrl+C copies only the selected text, without hijacking editor shortcuts.
Source labels can be included with timestamps in Both mode; labels are not speaker names.

Example default bilingual clipboard payload (illustrative, not recognized output):

```text
We should review the proposal tomorrow.
[The corresponding Chinese translation appears here.]

The deadline is Friday.
[The corresponding Chinese translation appears here.]
```

Copy takes a consistent persisted snapshot at click time, including translation
revisions already committed. Do not wait for future speech or unfinished translation;
do not copy unstable partial text or silently omit English. If translations are
pending, report Copied; N translations pending, allowing a later recopy. Chinese-only
mode reports omissions and is disabled if no translations are ready. Display success
only after the OS clipboard write succeeds. Failure keeps text and provides Retry.

Use `text/plain`, never raw HTML or pasted execution instructions. Copy is explicit,
never automatic on incoming audio. Format by paged database reads with a fixed
snapshot/version; long sessions cannot be silently truncated to the loaded UI page.
An initial 8 MiB clipboard safety limit rejects oversize payloads with an Export
action; no partial success. Clipboard operations may be synchronized by the user's
OS/clipboard managers; local storage privacy does not imply private clipboard delivery.

### History and exports

History is available from Settings and the panel without microphone permission or
model initialization. List title, local date/time, duration, source, optional place,
and translation completeness. Filter by date/place and search both language texts;
use bounded paging and parameterized queries. Open details without starting capture.
First release supports rename, edit place, copy, export and confirmed deletion.
Editing transcript wording is deferred; exact original recognition remains traceable.

Default title is the local start date/time; place is manually entered and empty by
default. No GPS, Wi-Fi geolocation or automatic calendar extraction. Display stored
timezone context for older sessions when the user's current timezone differs.

TXT and Markdown export use the same language options as Copy. SRT exports English,
Chinese or bilingual cues using segment-relative times, including pause intervals.
Missing Chinese is reported, not replaced with a fake translation. No original
audio exists for playback. Exports use explicit file selection and atomic writes;
they are outside the managed history retention boundary.

## 4. Ownership and architecture

![Proposed Live Caption architecture](live-caption-architecture.svg)

| Component | Sole responsibility and state |
| --- | --- |
| CMP-UI: caption/history views | Presentation, selection, viewport and copy options; no audio buffers or database writes |
| CMP-SESSION: Rust CaptionSessionManager | One active session per app, lifecycle, authoritative status, bounded queues, sequence/revision checks and resource cleanup |
| CMP-CAPTURE: macOS capture adapter | Permissions, devices, audio format conversion and timestamps; no ASR/translation or durable recordings |
| CMP-ASR: bundled native helper | whisper.cpp recognition/VAD and streaming segment assembly; no network, user history or UI |
| CMP-STORE: CaptionStore | SQLite schema, transactions, durable finalized text, translation jobs, recovery, search and deletion |
| CMP-TRANSLATE: dedicated local worker host | Existing Bergamot engine/assets; serial caption jobs isolated from selection cancellation |
| CMP-COPY: transcript formatter/clipboard adapter | Snapshot formatting and explicit clipboard writes; no access to raw audio |

Native management is app-scoped, not bound to a document or React effect. No capture
service starts from `useEffect` mounting. UI reload reconstructs state from a snapshot
plus revisioned events; events are notifications, not a second source of truth.
Native session updates are targeted to the authorized caption/main windows, not
broadcast to every WebView. The system audio filter excludes Polarbear's own TTS
where supported; microphone acoustic pickup still needs echo handling.

### Translation reuse without lifecycle coupling

Move generic `bergamotWorker.ts`, `bundledModel.ts`, `modelManifest.json` and generic
translation errors from `features/vocab/translation` into `shared/translation` when
implementing, adjusting the existing build script/test imports together. Preserve
Vocab's latest-selection `OfflineTranslation` behavior and public reading adapter.
Do not copy the engine, download another EN-ZH model, or call its cancelling singleton
from Live Caption.

Use a dedicated local-only `caption-translator` WebView host for the existing Web
Worker. It mounts no editor, capture UI, or remote content. Rust leases committed
segment jobs to it; completion carries sessionId, segmentId, revision and leaseId.
Only matching live leases may update history. Start the host on demand; dispose it
when idle and on quit. Minimized/hidden-host scheduling must be verified on WKWebView;
if it suspends or violates latency gates, stop and revise this adapter design rather
than silently moving caption inference onto the editor thread.

On panel close, input stops immediately. Already persisted text may continue local
translation in this host while the application remains alive. At quit, unfinished
jobs remain pending; opening that history later resumes local translation, not audio
capture. Deleting a session cancels its leases before removing rows, preventing late
callbacks from resurrecting it. Translation failure never destroys English.

### Audio and inference decisions

ADR-LC-01 (PROPOSED): ScreenCaptureKit for system audio, AVAudioEngine for microphone.
Proposed Live Caption minimum is macOS 13, subject to compiled availability and
signed-package tests. Avoid macOS 15-only microphone APIs as the sole path. Preserve
the existing editor deployment baseline; unsupported systems keep editing/history
and show an unavailable caption control. Availability-gated/weak-linked capture
code must not prevent older systems from launching the app.

ADR-LC-02 (PROPOSED): whisper.cpp behind a bundled helper, initially evaluating a
quantized English `base.en` model. Alternatives are bundled `small.en` if quality
requires it, or a native in-process binding if process packaging proves unsuitable.
Apple Speech is not the default because installation/resource availability would
violate the requested out-of-box offline contract. No cloud fallback exists.

The helper is a bounded streaming adapter using the library, not repeated shell
invocations of a CLI per chunk. Launch an architecture-matched bundled executable
by absolute path and structured arguments; no PATH, Homebrew, Python, shell profile,
external ffmpeg or localhost server. Use a versioned length-prefixed binary input
protocol for PCM/control, bounded JSON result frames on stdout, and sanitized stderr.
Rust owns handshake, timeout, pipe backpressure, EOF, termination and process reaping.
Reject malformed/oversize output and stop input if the child fails. Never auto-restart
recording after a helper crash. Kill hung native inference with the helper, not the GUI.

Preview backend policy (2026-10-17): bundle the CPU backend on both Intel and Apple
Silicon. Do not select Metal solely from the CPU architecture. GPU initialization,
fallback and sustained inference require separate hardware qualification before
enabling acceleration. The fixed-audio CI gate must execute the same backend as
Desktop with an empty environment, retain a 120-second ceiling per case, and expose
bounded phase diagnostics without recording PCM, transcripts or private paths.
Run host inference checks on both architectures, not just universal compilation.

CPU scheduling correction (2026-10-18, sustained qualification pending): cap ASR at
four threads and leave one reported hardware thread for capture/VAD and GUI work,
with a minimum of one ASR thread when capacity is unknown or constrained. Keep the
same model, decoding policy and queue budgets. The private helper's diagnostic
thread override permits a sequential fixed-four comparison on the same machine;
Desktop never supplies that override. Optional numeric stderr diagnostics report
CPU capacity, VAD cost, inference time, queue wait and cancellation without audio,
recognized text or paths. They do not alter the stdout protocol or persistence.
Release packaging depends on both native caption jobs and the 15-minute production
PCM soak on both architectures; a successful DMG build must not bypass a failed
architecture's inference gate. All gates and packaging use the same commit SHA
(or explicit release tag), not a moving branch checkout.

Native run [39073625630](https://github.com/smartscity/polarbear/actions/runs/39073625630)
on commit `b5f66c4` passed the 99-second paced replay on ARM and Intel. Its ARM host
reported three available CPUs: the same JFK fixture took 26,855 ms with four ASR
threads and 6,844 ms with the two-thread budget. This isolates oversubscription as
a throughput contributor, not proof of complete product performance. A local
15-second public meeting replay through the new production supervisor produced
three finals without overflow, but first-text p95 was 3.87 seconds, above the
three-second target. Sustained latency, real microphone/GUI behavior and Chinese
translation remain separate acceptance requirements; do not release on short
fixture results alone.

Sustained run `39074451082` rejected that snapshot on both architectures with
`audioBacklog` (ARM at approximately 375 seconds, Intel at 53 seconds). CPU
budgeting alone is therefore not an accepted repair. Inspection also found that
the pinned whisper.cpp scheduler checked the abort callback after a complete
encoder graph, despite finalized work superseding provisional work. The local,
SHA-256-pinned `whisper-cpu-cancellation.patch` forwards that existing callback to
CPU graph nodes and clears it when the following inference supplies no callback.
It changes neither model weights nor successful finalized decoding. A real-model
CTest proves cancellation does not complete the encoder and that a subsequent
uncancelled call on the same context succeeds; the test fails without the patch.
The patch is applied only to a freshly extracted, hash-verified source archive.

`PreviewSchedule` owns sample-clock preview cadence. After CPU Accelerate was
enabled, the current candidate advances only the first attempt from 1.5 to one
second; subsequent attempts remain two seconds apart, resetting at each utterance
boundary. Earlier aggressive retry and one-second recurring experiments were
rejected; their results remain in the qualification record. A 600-second diagnostic
of this isolated change preserved all 73 finalized texts while lowering measured
first-text p95 from 3.375 to 2.745 seconds. It is not release acceptance: the
15-minute native Intel and ARM release checks must pass before packaging.
Busy inference still rejects provisional work. A rejected attempt checks for idle
capacity after another 125 ms of audio, rather than losing a whole two-second
interval; it never retries on every PCM frame or queues rejected snapshots. Final
VAD boundaries, 15-second utterance limit, queue capacity and persistence are
unchanged. Qualification collects whitelisted numeric diagnostics on a separately
drained stderr stream; private stderr is never forwarded. This correction requires
a new bounded native replay on both architectures before it can be declared accepted.

On 2026-10-18 the user replaced the routine hour-long release requirement with
bounded validation. The owning qualification document defines the 15-minute
profile and 30-minute production job cap. Existing hour-long failures remain
recorded; long comparison runs require explicit renewed authorization. Shortened
release checks do not establish hour-long stability or qualify Parakeet.

Local Intel regression on the first 120 seconds of the public `EN2002a` meeting
produced 23 finals without overload. The original two-second preview and deferred
cancellation measured 4.17 s first-text p95 and 1.84 s finalized-text p95. With graph
cancellation, 1.5-second initial preview and idle retry, the same audio measured
2.82 s and 1.29 s respectively, with 0.096 s maximum PCM feed lag. This is a short
regression result, not the full-corpus, one-hour, ARM, microphone or translation
acceptance. No release tag is justified by this measurement alone.

Do not advertise fixed performance from upstream model examples. Model revision,
quantization, VAD artifact, hashes, licenses and hardware profile are implementation
gates. Ship exactly the validated English profile, not a model-choice UI.

### Streaming rules

- Capture callbacks only enqueue timestamped frames into bounded native buffers.
  Normalize to model-required PCM outside real-time callbacks. No filesystem/IPC
  blocking, React updates, translation or decoding inside an audio callback.
- Maintain continuous monotonic sample clocks per source; map them to session UTC
  anchors. System clock changes cannot reorder cues. Record gaps/source changes.
- VAD gates speech and skips silence/music where possible. English-only decoding
  does not guarantee rejection of all non-English sounds: suppress questionable
  results using validated silence/language/quality checks and document residual risk.
- Overlapping windows update one provisional segment ID. Silence, stable agreement
  or a maximum utterance duration finalizes it once. Preserve repeated real words;
  use time overlap and token alignment, not global string deduplication.
- Only finalized English is durable; enqueue its Chinese translation in the same
  database transaction. Once finalized, do not rewrite it for a later ASR partial.
- Both mode keeps source timestamps/labels, uses proven echo cancellation with
  system playback as reference, and tests headphones and speakers. Naive mixing
  or text-only deduplication is not an accepted echo strategy. The exact existing
  AEC dependency must be evaluated/pinned before claiming Both support.
- Initial proposed bounds: 20 ms capture frames, 10 s buffer per source, one
  provisional result per 500 ms, maximum 15 s utterance, two helper source states
  with bounded serial inference. These values live in feature configuration and
  require measurement; they are not product promises.
- If audio processing falls behind the buffer budget, pause capture with a visible
  gap and performance error. Never accumulate hours of audio or silently omit speech.
  Translation uses a durable queue and one in-flight job only while opted in.
  Pending translations never stop English capture. Keep all committed text.
- The helper separates PCM ingestion/VAD from its single model-owning inference
  thread. A partial snapshot is accepted only when inference is idle; it is never
  queued behind previous inference. Finalized audio supersedes queued partials and
  cancels in-flight provisional decoding through the engine abort callback. Finals
  retain FIFO order and are never coalesced. The handoff budget is one maximum
  utterance (15 s plus at most one 512-sample frame), plus one in-flight job and the
  currently assembled utterance. The existing 312-frame capture queue is unchanged.
  Exhaustion reports `audioBacklog`; EOF drains accepted finals, whereas malformed
  input aborts. This bounds retained PCM without treating a larger queue as a
  throughput fix. It does not establish real-time engine qualification.

## 5. Persistence and failure semantics

Use `app.path().app_local_data_dir()/live-caption/history.sqlite3`, never a workspace,
Vocab database or `memory.db`. On macOS with the current bundle identifier, the
expected location is `~/Library/Application Support/dev.polarbear.app/live-caption/`;
the resolver remains authoritative rather than a hardcoded path.

| Entity | Required fields |
| --- | --- |
| session | UUID, title, optional place, UTC start/end, captured timezone, status, source mode, ASR/translation profile IDs, created/updated timestamps |
| segment | UUID, session FK, stable sequence, source, start/end relative ms, finalized English, optional Chinese, translation state/error, revision |
| interval | session FK, pause/resume/source-change/gap markers with relative times and reason |
| translation_job | segment/revision unique key, state, attempts, lease ID and expiry; no audio |
| schema metadata | schema version and migration history |

`translation_state` is pending/running/ready/failed; a session ending does not mean
its translations are complete. Surface both independently. Segments and translation
jobs commit atomically; repeated results are idempotent. Label a segment saved only
after database commit; before that it is visibly saving. On storage-full, permission
failure or broken database, stop acquisition and preserve a bounded unsaved text
snapshot for Copy/Export. Do not claim it will survive a crash.

Use bundled rusqlite on a single serialized storage worker, foreign keys, WAL and
appropriate durable commit settings; no synchronous SQLite work on UI/capture
threads. Back up before schema migration, reject future schema versions, and never
replace an unreadable database with an empty one. Search may start with paged SQL
queries; add FTS only if measured history search requires it. UI sorting uses stable
timestamps and IDs; offset-independent cursors prevent duplicate/missing pages.

After crash, mark previously active sessions interrupted, expire job leases, retain
committed segments, and show an interruption marker. Unfinalized words/audio may be
lost; never synthesize missing words. On restart do not record; an explicit history
open can retry text translation. Only successful persistence advances the saved watermark.

Retain history until the user deletes it. No arbitrary TTL for transcripts. Show
disk usage and deletion/export controls; full disk causes a visible stop. Files use
user-only permissions where supported and are not encrypted by this feature; OS
disk encryption/backups are separate concerns. Clear session/all history with
confirmation, including jobs and managed backups; explain external exports and OS
backups remain. Logical deletion is not guaranteed forensic erasure on SSDs.

## 6. State, IPC, commands and configuration

Session state: idle -> preparing -> listening <-> paused -> stopping -> ended.
Preparing failure returns idle with an error. Runtime failure stops resources and
marks the session interrupted; never imply recording is still active. Permission
and device availability are separate inputs, not persisted booleans.

Every mutating control includes an operation ID for idempotency and an expected
session ID/generation. Duplicate start/pause/stop and rapid toggle sequences cannot
create duplicate sessions or reactivate a stopped generation. Stop/close wins over
pending start authorization; late permission callbacks must not start capture.

Proposed typed Tauri surface (centralize strings in existing commandIds):

| Operation | Contract |
| --- | --- |
| caption_get_status | Supported sources, permission/asset states, active session and revisions |
| caption_start / pause / resume / stop | Validated IDs, source/device selection; return authoritative snapshot |
| caption_list_sessions / get_segments | Cursor/filter request; bounded pages with continuation |
| caption_update_session / delete_session | Title/place update or confirmed deletion; no arbitrary filesystem path |
| caption_copy / export | Session, language, timestamps and snapshot revision; return complete/pending/error counts |
| caption_translation_claim / complete | Private translator-window lease protocol, strict origin/window validation |

Use one `APP_EVENTS.captionChanged` notification with typed discriminated payloads
for lifecycle, volatile partials, persisted segment changes and errors. Include
session/generation/revision so clients can reject stale events and refresh snapshots.
Native handlers must validate the calling window label. Capability JSON alone does
not automatically restrict every custom Tauri command; explicitly constrain caption
and translator commands with permissions and handler checks. Translator never gets
workspace/Vocab/Memory/clipboard or generic shell access. Include existing application
commands in the scoped permission manifest, or enforce equivalent caller checks;
restricting only the new caption commands leaves existing custom commands exposed.
Add negative tests that invoke workspace, Vocab and Memory commands from the
translator window and require rejection. Do not loosen global CSP;
load packaged resources only, with navigation denied to remote pages.

App commands: `caption.toggle`, `caption.pauseResume`, `caption.stop`,
`caption.copy`, `caption.history`, `caption.export`. Reuse registry/state/dispatch;
toggle.checked is native session state, copy.enabled requires finalized content.
No new global shortcut by default. All commands have visible mouse/touch entrances;
normal text selection retains Cmd/Ctrl+C. Window-specific command handling must not
send caption commands into CodeMirror or intercept editor save/undo.

Settings v3 migration preserves all existing preferences and adds caption source,
selected input device, showTranslation, alwaysOnTop, fontSize, window bounds and
copy preferences. Do not persist active/listening state. Use existing settings
notifications plus cross-window synchronization, not another settings store.
Validate/reconcile preferences at startup and on display/device changes.

Add `caption.*` keys to existing English and Chinese `.properties` files for
controls, states, permissions, source labels, copy outcomes, export, history and
errors. UI language does not change ASR language. Use structured errors including
permissionDenied, unsupportedPlatform, modelMissing, modelInvalid, inputUnavailable,
engineFailed, inferenceTimeout, audioBacklog, translationFailed, storageFailed,
clipboardFailed and exportFailed. Internal error codes are not translated prose.

## 7. Scoped implementation map (proposed; no directories created yet)

| Location | Change and boundary |
| --- | --- |
| `src/features/caption/` | Panel, history, feature hook, DTO/model, adapter, transcript formatting and tests; split only by actual responsibility |
| `src/shared/translation/` | Move reusable engine/assets loader; leave selection-specific scheduling with Vocab |
| `src/app/layout/SettingsDialog.tsx` | Embed caption settings/status, not the capture engine |
| `src/main.tsx` | Explicit lightweight caption and translator entry selection by native window label |
| Existing command/settings/event/i18n files | Extend the existing contracts and validation; no parallel registry |
| `src-tauri/src/live_caption/` | Manager, store, DTOs, helper protocol and macOS adapter ownership |
| `src-tauri/native/LiveCaptionAudio.swift` | Availability-gated native capture and lifecycle bridge |
| `src-tauri/native/caption-engine/` | Minimal bundled helper build using pinned whisper.cpp; no recognition algorithm reimplementation |
| `src-tauri/src/main.rs` | Register manager/commands; label-aware close/exit cleanup only |
| `src-tauri/build.rs`, bundle resources/capabilities | Native integration, permission descriptions, helper/model packaging |
| `scripts/` and existing release workflow | Integrity, license, architecture, offline packaged-app and resource gates |

No changes to Markdown serialization, table behavior, Git/cloud sync, Memory storage
or the Vocab learning engine. Future platforms implement capture/permission adapters
only after separate design. iOS cannot inherit macOS arbitrary system-audio promises.

## 8. Packaging and offline guarantee

Both ASR and EN-ZH inference must work on first launch with networking blocked and
no Apple language packs, development tools, external runtime or prior model cache.
Whisper model and any VAD model are native bundle resources; translation continues
using the existing packaged Bergamot resources. Do not place large ASR assets in
the JS bundle or load them into the editor WebView.

Add a manifest recording engine commit/version, format, language, quantization,
file sizes, SHA-256 hashes, original source and licenses. Pin build inputs and
verify artifacts before packaging and before first use. Missing/corrupt assets fail
the build or yield Repair installation at runtime; no runtime download fallback.
Build-time artifact acquisition is explicit, checksum-pinned and reproducible.
Review licenses for converted/quantized weights and VAD assets, not just engine code.

Build helper slices for each shipped architecture and verify the executable and
resource layouts inside the final .app/DMG. Include dependent dylibs/Metal assets
when required. Preserve the project's distribution/signing policy; verify the final
helper with that policy and do not claim notarization if the artifact is unsigned.
No generic shell permission is exposed to WebViews. Check installed-app TCC identity
and privacy descriptions, not only a development executable launched from Terminal.

## 9. Delivery plan, acceptance and evidence

Implementation authorization remains separate from this design review. Stages are
dependency-ordered work packages, not separate claims that the feature is finished.

| Stage | Deliverable | Completion gate |
| --- | --- | --- |
| D0 | Pin ASR/VAD/AEC artifacts; verify system/microphone capture feasibility | Offline model quality, echo and old-OS launch evidence; revise ADR if unsuitable |
| D1 | Session manager, store, recovery and protocol | Deterministic lifecycle, migration, deletion and crash tests |
| D2 | Packaged capture/helper and provisional/final subtitles | Real browser/WeChat/microphone/Both acceptance; editor remains responsive |
| D3 | Isolated existing translation worker and durable queue | Parallel reading translation, close/quit recovery and stale result tests |
| D4 | Settings, panel, Copy, history and exports | EN/ZH, keyboard, light/dark, zoom/monitor and clipboard validation |
| D5 | Installed-app offline release gate and documentation | All mandatory gates PASS; blockers are never relabeled PASS |

| Gate | Acceptance and evidence required | State |
| --- | --- | --- |
| QG-01 / LC-01,08,10 | Permissions only after Start; deny/revoke/cancel races; lock/sleep/disconnect/close/quit stop capture; no restart recording | NOT_RUN |
| QG-02 / LC-01,02 | Browser video, WeChat playback, quiet room, headset and speaker meetings; no duplicate echo captions; unsupported audio reported | NOT_RUN |
| QG-03 / LC-02,03,09 | Fresh packaged install with network blocked, no Apple language packs/model cache; English and Chinese work | NOT_RUN |
| QG-04 / LC-02 | Annotated English fixtures, accents/names/numbers, silence/music/non-English, chunk overlaps and sustained speech; record WER and hallucinations | NOT_RUN |
| QG-05 / LC-03,06,10 | Fault injection for disk-full, transaction failure, crash, helper kill, leases, deletion and schema migration; committed text survives | NOT_RUN |
| QG-06 / LC-05,07 | Copy during updates, pending Chinese, selected-text copy, empty/long history, clipboard denial, timestamped exports and segment order | NOT_RUN |
| QG-07 / LC-04,08 | 360px width, light/dark, EN/ZH, VoiceOver, reduced motion, multiple monitors, zoom, full-screen apps and focus; no editor key hijack | NOT_RUN |
| QG-08 / LC-02,03 | 15-minute authorized release replay on declared Apple Silicon/Intel profiles; bounded memory/queues and latency; GUI responsiveness checked separately | NOT_RUN |
| QG-09 / LC-09,10 | Model hashes/licenses, helper architectures, privacy descriptions, scoped commands, no content in logs/network; package inspection | NOT_RUN |
| QG-10 / regression | Desktop typecheck/lint/unit/build/Rust checks; selection translation, Vocab, editor save/undo and native clipboard regressions | NOT_RUN |

Proposed performance acceptance targets, not measured promises: on each advertised
hardware profile, p95 first partial <=3 s from speech start, finalized text <=5 s
after speech ends, and Chinese <=5 s after English commit for ordinary sentences.
Quality starting targets: WER <=15% for clean conversational English and <=25% for
the labeled meeting/accent suite; no finalized text on the designated silent clips.
Freeze corpus, hardware, engine/model hashes and measurement definitions before D0;
report per-source results and unsupported profiles rather than averaging away failures.
Translation must preserve meaning of negatives, dates and numbers in human-reviewed
fixtures; failures remain visible. These gates may require a larger bundled model.

Real audio acceptance uses consented/licensed fixtures, not ambient recording of
unaware participants. Browser mocks do not establish OS capture or engine performance.
After failure, record environment, artifact and reproduction before changing gates.
No live listening or long-running performance test is authorized by this document alone.

Design-artifact checks on 2026-10-17: local Markdown links verified; SVG XML parsed
successfully and its Chromium rendering visually inspected; `git diff --check`
passed. These checks apply only to documentation, not any runtime acceptance gate.

## 10. Decisions and unresolved implementation gates

Confirmed requirements: English ASR; Chinese translation saved alongside; offline;
installer-owned models; copy button; settings activation; local history. Recommended
design decisions awaiting review: default-off capture, system source default,
text-only history, manual place, copy defaults, native session owner, helper isolation,
and scoped model/translation extraction.

Open technical gates do not require users to pick libraries: exact ASR/VAD/AEC
revisions and licenses; validated hardware/OS matrix; helper signing/package layout;
hidden WKWebView translation scheduling; Both-mode echo quality. They must be
resolved with evidence before implementation is called complete. First-release
acceptance includes Both mode; do not silently remove it to pass a release gate.

## References (checked 2026-10-17)

- [Apple ScreenCaptureKit capture sample](https://developer.apple.com/documentation/screencapturekit/capturing-screen-content-in-macos): system audio/capture integration reference; not a test of Polarbear.
- [Apple capturesAudio](https://developer.apple.com/documentation/screencapturekit/scstreamconfiguration/capturesaudio): audio capture configuration reference.
- [whisper.cpp](https://github.com/ggml-org/whisper.cpp): offline ASR, hardware backends, quantized model and VAD capabilities. Streaming examples require application-level reliability work.
- [whisper.cpp license](https://github.com/ggml-org/whisper.cpp/blob/master/LICENSE) and [Whisper license](https://github.com/openai/whisper/blob/main/LICENSE): provenance inputs; final redistributed artifact notices still require review.
- [Tauri external binaries](https://v2.tauri.app/develop/sidecar/): bundled executable and target-specific packaging conventions.
- [Tauri capabilities](https://v2.tauri.app/security/capabilities/): per-window permissions and custom-command boundary considerations.
