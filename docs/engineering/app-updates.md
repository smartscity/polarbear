# Desktop application updates

Polarbear supports user-initiated, signed application updates on macOS and Windows. Use **About Polarbear → Check for updates** to check manually. Only a confirmed update shows the **download icon at the bottom of the left activity rail → Download update → Install and restart**. The rail stays empty before checking, when up to date, when unconfigured, or when a check fails. The icon shows a notification dot when an update is available, a progress ring during downloads, and a restart icon when ready. Closing the panel preserves the download. Manual installer builds offer a GitHub download link when signed updates are not configured. This replaces the packaged application and requires a restart. It does not replace frontend resources in a running process.

## Ownership and behavior

| Owner | Responsibility |
| --- | --- |
| `UpdateSession` | One update resource, serialized operations, progress, failure/retry state, resource disposal. Its lifetime belongs to `App`, independently of the update panel. |
| `AppUpdateControl` | Left-rail entry, session-derived badge/progress, accessible panel visibility and return focus. It performs no background checks and owns no download resource. |
| `tauriUpdateAdapter` | Tauri updater/process integration, 30-second check timeout and 10-minute download timeout. |
| `useDocumentSession.runWithSessionClosing` | Existing save/discard/cancel prompt, save completion checks, exclusion of conflicting file operations, and the non-interactive installation boundary. |
| `app_update` | Configuration availability and native caption shutdown before installation. |
| `app-updates.mjs` | Release configuration, deterministic artifact selection and complete platform manifest generation. |

The update controller uses an explicit state machine and a narrow framework adapter. The existing document-session owner retains save and exit policy; no second document registry or update event bus is introduced. UI state does not own native installation logic.

- Startup and opening About make no update network requests. Only clicking the check/download controls initiates them.
- Checks use the public GitHub Releases HTTPS endpoint. There is no new telemetry, remote rendering or persisted opt-in setting.
- Downloading does not install. The application remains editable while a package downloads.
- Cancelling the save prompt or cancelling/failing a save leaves the package ready and the documents open. Explicit discard follows the existing quit policy.
- The session becomes non-interactive before native preparation/installation. Installation failure reopens interaction and requires a new check; restart failure retains the installed state and offers restart without installing twice.
- Native preparation stops the caption helper after the document session accepts installation. Cancelling quit or failing to save leaves capture running. A previously deleted session cannot block preparation. The native exit handler preserves the restart exit code while draining caption shutdown.
- Network errors, missing release assets and signature failures are errors, never “up to date.” Check/download failures allow explicit retry; there is no unbounded automatic retry.
- Closing the update panel keeps the update in the application session. Closing the application discards it. No background polling or download cancellation is provided in this version; requests have bounded timeouts.
- Release notes are displayed as plain text.
- The Memory Engine update policy remains independent and unchanged.

The [Tauri updater documentation](https://v2.tauri.app/plugin/updater/) defines the package/signature format and platform installation behavior. Plugin versions are pinned to versions compatible with the existing Tauri 2.11 application. The Rust plugin verifies the downloaded package signature before exposing successful download completion.

## Signing and first release

### macOS Developer ID signing and notarization

Every tagged release requires Apple signing and notarization for its macOS DMG. Export the **Developer ID Application** certificate and its private key as a password-protected `.p12` from Keychain Access. Create a dedicated App Store Connect team API key with the Developer role for notarization. Keep both private keys out of the repository. See [Apple's certificate guide](https://developer.apple.com/help/account/certificates/create-developer-id-certificates) and the [Tauri macOS signing guide](https://v2.tauri.app/distribute/sign/macos/).

| Setting | Location | Value |
| --- | --- | --- |
| `APPLE_TEAM_ID` | Repository variable | Ten-character Team ID from Apple Developer membership. Keep it the same across releases to preserve the signing identity. |
| `APPLE_CERTIFICATE` | Repository secret | Base64 text of the exported `.p12`, on one line. |
| `APPLE_CERTIFICATE_PASSWORD` | Repository secret | Password used to export the `.p12`. |
| `APPLE_API_KEY` | Repository secret | App Store Connect API Key ID. |
| `APPLE_API_ISSUER` | Repository secret | App Store Connect API Issuer ID. |
| `APPLE_API_PRIVATE_KEY` | Repository secret | Contents of the App Store Connect `.p8` file. |

The release checks for these settings before scheduling platform builds. The macOS build imports the certificate into a temporary runner keychain and selects the Developer ID Application identity for the configured team. The caption helper receives a secure timestamp and Hardened Runtime signature before Tauri seals and notarizes the app. The workflow verifies the app, helper and DMG signatures, submits the DMG to Apple, staples its ticket, and verifies the app and ticket inside the mounted image before upload. The build step removes its temporary keychain and API key file on exit.

For a first signed test, dispatch **Release Polarbear** with both tag inputs blank and `sign_macos_validation` enabled. The DMG is available as an Actions artifact for installation and permission checks. Ordinary branch validation leaves this option off. The first upgrade from an unsigned app can require one fresh macOS authorization. Verify capture, restart and the next signed upgrade on an installed copy.

### Tauri updater signing

The checked-in configuration has an empty public key. Such builds display an explicit unconfigured message and do not contact the update endpoint. Tag pushes and the default `manual` release mode build downloadable installers without enabling in-app updates. To publish a signed updater release, run **Release Polarbear** with `new_release_tag` (or `release_tag` for an existing tag) and select `release_mode: signed`. Signed updater releases must have these GitHub Actions settings:

| Setting | Location | Value |
| --- | --- | --- |
| `TAURI_UPDATER_PUBLIC_KEY` | Repository variable | Contents of the Tauri-generated public key file, not a path. |
| `TAURI_SIGNING_PRIVATE_KEY` | Repository secret | Matching private signing key contents. |
| `TAURI_SIGNING_PRIVATE_KEY_PASSWORD` | Repository secret | Key password, if configured. |

Generate the key pair with `npx tauri signer generate -w <secure-directory>/polarbear.key`, outside the repository, and preserve a secure backup. Keep the same public key across releases. Losing the private key prevents updates to installed builds trusting that key. Do not print the private key or commit it. Updater signing is separate from Apple signing/notarization and Windows code signing.

The release workflow injects the public key and enables `bundle.createUpdaterArtifacts` only for tagged builds in `signed` mode. Missing signing configuration fails a signed updater release before packaging. Manual installer builds clear the updater public key and disable updater artifacts, so they need no updater signing secrets and cannot install unsigned in-app updates. Both modes retain the same quality, native caption, and packaged-resource checks.

In signed mode, the macOS universal `.app.tar.gz` serves both `darwin-aarch64` and `darwin-x86_64`. The Windows NSIS `.exe` serves `windows-x86_64`. Each artifact has a Tauri `.sig`. A manifest job requires both platform builds, uploads their signed packages, then uploads `latest.json` last. Incomplete, ambiguous or mixed-version artifact sets fail.

Both modes stage a draft Release while building. After both platform builds succeed, the publish job verifies that the expected DMG and Windows installer are nonempty, then publishes the Release. Signed mode additionally requires a successful manifest job and a nonempty `latest.json`. Stable releases become latest; prereleases do not. Existing public releases cannot be overwritten. For a new version, dispatch **Release Polarbear** from `main` with `new_release_tag` set to the requested version. The workflow freezes the dispatch commit, applies the same stable or alpha caption policy as a tag push, and creates the tag only after all required checks pass and both installers are present in the draft. A failed gate leaves the new tag unused. The final job verifies that the tag points at the frozen commit before publishing.

Use `release_tag` only to build or retry an existing tag. It preserves the original tagged commit. Leave both tag inputs blank for branch validation without publication. Ordinary `main` pushes run Quality; installer builds are started only by an explicit dispatch or a version tag.

The endpoint is `https://github.com/smartscity/polarbear/releases/latest/download/latest.json`. Publish the completed stable release only after package acceptance. Drafts and prereleases do not enter this stable channel. Do not rebuild or replace artifacts of an already public release; publish a new version instead. Linux packages and a prerelease update channel are outside the current release matrix.

Existing installations without the updater must install the first updater-enabled release manually. Subsequent releases can use the in-app flow. The application bundle must be installed in a writable location, rather than run directly from its read-only DMG.

## Validation boundary

Local automated evidence covers state transitions, resource handling, manifest generation, UI interaction, and the existing document-save/quit regressions. Browser tests substitute native IPC and do not prove a real package replacement or restart.

Before first public activation, use isolated installations to verify an upgrade between two signed versions on both macOS and Windows, invalid signatures, a failed/denied installation, saved document restoration after restart, and a cancelled save. This task does not configure repository secrets, publish a release, or replace the user's running application.

### Local verification, 2026-12-02

| Check | Result | Evidence boundary |
| --- | --- | --- |
| Update lifecycle and locale unit tests | PASS, 12 tests | Includes duplicate operations, cancellation, preparation/download/install/restart failure and late response disposal; native operations are mocked. |
| Release configuration/artifact tests | PASS, 2 tests | Fixture files cover incomplete/mixed/duplicate platforms, missing signatures and ambiguous artifacts. |
| Update and navigation/settings browser tests | PASS, 60 tests | Includes save failure, cancellation, successful save/discard and existing document race regressions; native IPC is mocked. |
| Final update UI recheck | PASS, 5 tests | Repeated after final layout changes; inspected `apps/desktop/test-results/app-update-ready.png`. |
| TypeScript, ESLint, frontend production build | PASS | Build reports the existing large-chunk advisory. |
| Rust check, all-target Clippy with warnings denied, rustfmt | PASS | Current macOS host; dependencies retain Tauri 2.11.2. |
| Workflow YAML parse and diff whitespace | PASS | Syntax checks do not prove a hosted release run. |
| Real signed package replacement/restart | NOT_RUN | Requires isolated packaged installations and a configured release key. |
| Windows native build, GitHub Actions release, public update channel | NOT_RUN | No release or repository-secret changes were performed. |
