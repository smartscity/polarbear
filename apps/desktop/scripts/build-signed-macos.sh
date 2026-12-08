#!/usr/bin/env bash
set -euo pipefail

: "${RUNNER_TEMP:?RUNNER_TEMP is required}"
: "${GITHUB_ENV:?GITHUB_ENV is required}"
: "${APPLE_CERTIFICATE:?Developer ID Application certificate is required}"
: "${APPLE_CERTIFICATE_PASSWORD:?Certificate export password is required}"
: "${APPLE_API_KEY:?Apple API Key ID is required}"
: "${APPLE_API_ISSUER:?Apple API Issuer ID is required}"
: "${APPLE_API_PRIVATE_KEY:?Apple API private key is required}"
[[ "${APPLE_TEAM_ID:-}" =~ ^[A-Z0-9]{10}$ ]] || { echo 'Invalid Apple Team ID.' >&2; exit 1; }

# Limit private files and temporary signing identities to this build step.
build_umask=$(umask)
umask 077
private_dir=$(mktemp -d "$RUNNER_TEMP/polarbear-signing.XXXXXX")
keychain="$private_dir/build.keychain-db"
keychain_password=$(openssl rand -hex 32)
previous_keychains=()
search_list_changed=false

cleanup() {
  if [[ "$search_list_changed" == true ]]; then
    security list-keychains -d user -s ${previous_keychains[@]+"${previous_keychains[@]}"} || true
  fi
  security delete-keychain "$keychain" >/dev/null 2>&1 || true
  rm -rf -- "$private_dir"
}
trap cleanup EXIT

search_list=$(security list-keychains -d user)
while IFS= read -r entry; do
  if [[ "$entry" == *\"*\" ]]; then
    path="${entry#*\"}"
    previous_keychains+=("${path%\"}")
  fi
done <<< "$search_list"

printf '%s' "$APPLE_CERTIFICATE" | openssl base64 -d -A -out "$private_dir/identity.p12"
export APPLE_API_KEY_PATH="$private_dir/notary.p8"
printf '%s\n' "$APPLE_API_PRIVATE_KEY" > "$APPLE_API_KEY_PATH"
security create-keychain -p "$keychain_password" "$keychain"
security set-keychain-settings -lut 7200 "$keychain"
security unlock-keychain -p "$keychain_password" "$keychain"
security import "$private_dir/identity.p12" -f pkcs12 -k "$keychain" \
  -P "$APPLE_CERTIFICATE_PASSWORD" -T /usr/bin/codesign
security set-key-partition-list -S apple-tool:,apple:,codesign: -s -k "$keychain_password" "$keychain" >/dev/null
rm -f -- "$private_dir/identity.p12"
unset APPLE_CERTIFICATE APPLE_CERTIFICATE_PASSWORD APPLE_API_PRIVATE_KEY

identities=$(security find-identity -v -p codesigning "$keychain")
identity=$(awk -F '"' -v team="$APPLE_TEAM_ID" \
  '$2 ~ /^Developer ID Application: / && substr($2, length($2) - 11) == "(" team ")" { print $2 }' <<< "$identities")
if [[ -z "$identity" || "$identity" == *$'\n'* ]]; then
  echo 'The exported certificate must contain exactly one valid Developer ID Application identity for the configured team.' >&2
  exit 1
fi
security list-keychains -d user -s "$keychain" ${previous_keychains[@]+"${previous_keychains[@]}"}
search_list_changed=true
export APPLE_SIGNING_IDENTITY="$identity"
export TAURI_ENV_TARGET_TRIPLE=universal-apple-darwin
umask "$build_umask"

# Tauri signs and notarizes the app before creating the disk image and updater archive.
(cd apps/desktop && npx tauri build --target universal-apple-darwin --bundles app,dmg)
node apps/desktop/scripts/macos-release-artifacts.mjs --target universal-apple-darwin --github-env > "$private_dir/artifacts.json"
app=$(node -p 'require(process.argv[1]).APP_BUNDLE' "$private_dir/artifacts.json")
assets=$(node -p 'require(process.argv[1]).CAPTION_ASSETS' "$private_dir/artifacts.json")
dmg=$(node -p 'require(process.argv[1]).DMG_SOURCE' "$private_dir/artifacts.json")

for artifact in "$app" "$assets/polarbear-caption-engine" "$dmg"; do
  codesign --verify --strict --verbose=2 "$artifact"
  signature=$(codesign --display --verbose=4 "$artifact" 2>&1)
  grep -Fxq "TeamIdentifier=$APPLE_TEAM_ID" <<< "$signature"
  grep -Fxq "Authority=$APPLE_SIGNING_IDENTITY" <<< "$signature"
done
codesign --verify --deep --strict "$app"
xcrun stapler validate "$app"

# The app ticket does not staple the outer DMG. Submit and staple the distributed file.
xcrun notarytool submit "$dmg" --key "$APPLE_API_KEY_PATH" \
  --key-id "$APPLE_API_KEY" --issuer "$APPLE_API_ISSUER" \
  --wait --timeout 30m --output-format json > "$private_dir/notary-result.json"
node -e '
  const { id, status } = require(process.argv[1]);
  console.log(`DMG notarization ${id ?? "(no submission ID)"}: ${status}`);
  if (status !== "Accepted") process.exit(1);
' "$private_dir/notary-result.json"
xcrun stapler staple "$dmg"
xcrun stapler validate "$dmg"
codesign --verify --strict "$dmg"
