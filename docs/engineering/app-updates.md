# Desktop application updates

Signed macOS and Windows builds check GitHub Releases on startup. A newer
version adds a blue download icon above Feedback in the bottom-left rail.
**Click once** to download, verify, install and restart. No package downloads
on discovery. **Install later** keeps the verified download in memory instead.
Closing the panel hides progress and preserves the action you chose.

**About Polarbear** lets you turn automatic checks off, check manually, or use
the separate **Download update** and **Install and restart** actions. Builds
without a key only offer a link to the release page. In particular, **0.10.20
and 0.10.21 require one manual installation** of an updater-enabled release.
Changing the server cannot add a trusted key to either installed binary.

## Ownership and behavior

- The main window runs [scheduled checks](../../apps/desktop/src/features/update/automaticChecks.ts).
  It waits one second after mounting, checks again after six hours on the
  current version and waits 15 minutes after a check error. Hidden or offline
  windows defer to visibility, focus or connectivity events. A manual check
  shares the same session. Disabling the setting cancels scheduled work.
- [UpdateSession](../../apps/desktop/src/features/update/updateSession.ts) owns the
  native package independently of dialogs. Checks cannot replace an in-flight
  download. Automatic checks also leave available, ready and failed installs alone.
  Closing the application clears the package. A failed download can be retried.
- The Tauri adapter checks the stable HTTPS manifest (30 seconds) and downloads
  the selected platform package (10 minutes). A check error never means current.
  The updater verifies package bytes and the signed version. A verification
  failure stops before document handling or installation. Release notes render
  as plain text. The Memory Engine has a separate update policy.
- After verification, the existing document session asks about current unsaved
  changes, including edits made during download. Cancel or save failure keeps
  documents and the verified package available. An active or paused Live Caption
  session blocks installation until the user stops it and retries. Preparing for
  installation reaps completed helpers. macOS requires a bundled executable.
- Failed installation requires a new check. If only restart failed, retry restart
  without applying the package again. A restart request alone does not prove
  the replacement process launched. Verify its running version.

See the [Tauri updater documentation](https://v2.tauri.app/plugin/updater/) for the
platform package format and installation behavior.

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

Stable tag pushes and formal stable releases require signed updates. Dispatch
**Release Polarbear** on `main` with `new_release_tag` and `release_mode: signed`.
A manual stable dispatch fails before packaging. Only prereleases can explicitly
use manual installers. A tag push for a prerelease defaults to manual. Branch
validation never publishes an updater. Configure these GitHub Actions settings
before activating the stable channel.

| Setting | Location | Value |
| --- | --- | --- |
| `TAURI_UPDATER_PUBLIC_KEY` | Repository variable | Contents of the Tauri-generated public key file, not a path. |
| `TAURI_SIGNING_PRIVATE_KEY` | Repository secret | Matching private signing key contents. |
| `TAURI_SIGNING_PRIVATE_KEY_PASSWORD` | Repository secret | Key password, if configured. |

Generate the key pair with `npx tauri signer generate -w <secure-directory>/polarbear.key`, outside the repository, and preserve a secure backup. Keep the same public key across releases. Losing the private key prevents updates to installed builds trusting that key. Do not print the private key or commit it. Updater signing is separate from Apple signing/notarization and Windows code signing.

Pin the SHA-256 of the trimmed public key file (the base64 text, without a
trailing newline) in `apps/desktop/scripts/updater-key.sha256`. The file contains
one lowercase hexadecimal digest. Verify it against the intended public key
before committing. The preflight, platform configuration and manifest job
must all match that fingerprint. A different trust root needs a migration
through a version trusted by existing installations.

The checked-in development configuration has an empty public key. The workflow
injects the pinned key, enables `requireSignedVersion` and generates updater
artifacts for signed releases. Only the build steps receive the private key.
Unsigned test builds do not contact the endpoint. Apple signing and notarization
remain required for the macOS distribution. The updater archive also needs the
signed and stapled app.

In signed mode, the macOS universal `.app.tar.gz` serves both `darwin-aarch64` and `darwin-x86_64`. The Windows NSIS `.exe` serves `windows-x86_64`. Each artifact has a Tauri `.sig`. A manifest job requires both platform builds, uploads their signed packages, then uploads `latest.json` last. The manifest job verifies both package signatures, signed versions and platform URLs, then checks the drafted asset digests against the verified files. Incomplete, ambiguous or mixed-version artifact sets fail.

Both modes stage a draft Release while building. After both platform builds succeed, the publish job verifies that the expected DMG and Windows installer are nonempty, then publishes the Release. Signed mode additionally requires a successful manifest job and a nonempty `latest.json`. Stable releases become latest; prereleases do not. Existing public releases cannot be overwritten. For a new version, dispatch **Release Polarbear** from `main` with `new_release_tag` set to the requested version. The workflow freezes the dispatch commit, applies the same stable or alpha caption policy as a tag push, and creates the tag only after all required checks pass and both installers are present in the draft. A failed gate leaves the new tag unused. The final job verifies that the tag points at the frozen commit before publishing.

Use `release_tag` only to build or retry an existing tag. It preserves the original tagged commit. Leave both tag inputs blank for branch validation without publication. Ordinary `main` pushes run Quality; installer builds are started only by an explicit dispatch or a version tag.

The endpoint is `https://github.com/smartscity/polarbear/releases/latest/download/latest.json`. Publish the completed stable release only after package acceptance. Drafts and prereleases do not enter this stable channel. Do not rebuild or replace artifacts of an already public release; publish a new version instead. Linux packages and a prerelease update channel are outside the current release matrix.

Existing installations without the updater must install the first updater-enabled release manually. Subsequent releases can use the in-app flow. The application bundle must be installed in a writable location, rather than run directly from its read-only DMG.

## Verification

The [issue register](data-safety-tracker.md#desktop-update-and-caption-follow-up) tracks
the verification scope. Keep browser tests with mocked IPC, isolated signed
upgrades and public package acceptance distinct. For each production platform,
install the first trusted build on a disposable profile. Exercise an upgrade from
that build to the next signed release. Verify the new process version, document
state, saved preferences, no same-version offer and the cancellation path.
Retain the existing install when verification fails or the target is read-only.
