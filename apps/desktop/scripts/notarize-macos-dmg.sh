#!/usr/bin/env bash
set -euo pipefail

dmg="${1:?Path to the signed DMG is required}"
[[ -f "$dmg" && "$dmg" == *.dmg ]] || { echo 'A signed DMG is required.' >&2; exit 1; }
: "${RUNNER_TEMP:?RUNNER_TEMP is required}"
: "${APPLE_API_KEY:?Apple API Key ID is required}"
: "${APPLE_API_ISSUER:?Apple API Issuer ID is required}"
: "${APPLE_API_PRIVATE_KEY:?Apple API private key is required}"
[[ "${APPLE_TEAM_ID:-}" =~ ^[A-Z0-9]{10}$ ]] || { echo 'Invalid Apple Team ID.' >&2; exit 1; }
codesign --verify --strict "$dmg"
signature=$(codesign --display --verbose=4 "$dmg" 2>&1)
grep -Fxq "TeamIdentifier=$APPLE_TEAM_ID" <<< "$signature"
grep -q '^Authority=Developer ID Application: ' <<< "$signature"

umask 077
private_dir=$(mktemp -d "$RUNNER_TEMP/polarbear-notary.XXXXXX")
trap 'rm -rf -- "$private_dir"' EXIT
printf '%s\n' "$APPLE_API_PRIVATE_KEY" > "$private_dir/notary.p8"
unset APPLE_API_PRIVATE_KEY
credentials=(--key "$private_dir/notary.p8" --key-id "$APPLE_API_KEY" --issuer "$APPLE_API_ISSUER")
response="$private_dir/response.json"
errors="$private_dir/notary.stderr"

transport_failed() {
  grep -Eiq 'deadline ?exceeded|timeout|timed? out|temporarily unavailable|connection (closed|reset|lost)|HTTP[^0-9]*(429|500|502|503|504)' "$errors"
}

endpoint=--s3-acceleration
for attempt in 1 2 3; do
  if xcrun notarytool submit "$dmg" "${credentials[@]}" "$endpoint" --no-wait --output-format json \
      > "$response" 2> "$errors"; then
    break
  fi
  if ! transport_failed; then
    echo 'Apple did not accept the DMG upload request. Check the notarization credentials and submission permissions.' >&2
    exit 1
  fi
  if [[ "$attempt" == 3 ]]; then
    echo 'Apple DMG upload failed after three transport attempts.' >&2
    exit 1
  fi
  printf '::warning::Apple DMG upload attempt %s failed in transit. Retrying via the regional endpoint.\n' "$attempt"
  endpoint=--no-s3-acceleration
  sleep "$((attempt * 10))"
done

submission=$(node -e '
  const { id } = require(process.argv[1]);
  if (typeof id !== "string" || !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(id)) {
    throw new Error("Apple did not return a valid notarization submission ID.");
  }
  process.stdout.write(id);
' "$response")
printf 'Apple DMG notarization submission: %s\n' "$submission"

status=Unknown
for attempt in 1 2 3 4 5 6; do
  if xcrun notarytool wait "$submission" "${credentials[@]}" --timeout 15m --output-format json \
      > "$response" 2> "$errors" ||
    xcrun notarytool info "$submission" "${credentials[@]}" --output-format json \
      > "$response" 2> "$errors"; then
    status=$(node -e '
      const recognized = ["Accepted", "Invalid", "Rejected", "In Progress"];
      try {
        const { status } = require(process.argv[1]);
        process.stdout.write(recognized.includes(status) ? status : "Unknown");
      } catch {
        process.stdout.write("Unknown");
      }
    ' "$response")
    case "$status" in
      Accepted) break ;;
      Invalid|Rejected)
        printf 'DMG notarization %s: %s\n' "$submission" "$status" >&2
        exit 1
        ;;
    esac
  elif grep -Eiq 'HTTP[^0-9]*(401|403)|invalid (authentication )?credentials' "$errors"; then
    printf 'Apple denied access to notarization submission %s. Check the notarization credentials.\n' "$submission" >&2
    exit 1
  else
    status=Unknown
  fi
  printf 'Apple DMG notarization submission %s, check %s/6: %s\n' "$submission" "$attempt" "$status"
  if [[ "$attempt" != 6 ]]; then
    sleep "$((attempt * 15))"
  fi
done

if [[ "$status" != Accepted ]]; then
  printf 'No final notarization result for Apple submission %s after six checks (last status: %s).\n' "$submission" "$status" >&2
  exit 1
fi
printf 'DMG notarization %s: %s\n' "$submission" "$status"
xcrun stapler staple "$dmg"
xcrun stapler validate "$dmg"
codesign --verify --strict "$dmg"
