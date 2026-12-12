#!/usr/bin/env bash
set -euo pipefail

# A background scan can keep a just-verified read-only image busy for a few seconds.
mount="${1:?Expected the temporary DMG mount point}"
for delay in 0 1 2 4 8; do
  sleep "$delay"
  if hdiutil detach "$mount"; then
    rmdir "$mount"
    exit 0
  fi
done
echo "Could not detach the release DMG at $mount." >&2
exit 1
