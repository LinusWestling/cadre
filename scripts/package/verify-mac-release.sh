#!/bin/bash
# electron-builder notarizes and staples the app before creating the ZIP and DMG.
# The signed disk image needs its own ticket. Never change the ZIP used by Squirrel.
set -euo pipefail
cd apps/desktop/release
shopt -s failglob
images=(*.dmg)
archives=(*.zip)
[[ ${#images[@]} == 1 && ${#archives[@]} == 1 ]] || { echo "Expected one DMG and one ZIP"; exit 1; }
image=${images[0]}
# A beta's feed file is named after its channel.
feed=latest-mac.yml
[[ -f beta-mac.yml ]] && feed=beta-mac.yml
if grep -Fq '.dmg' "$feed"; then
  echo "Stapling would invalidate the disk image checksum in $feed"
  exit 1
fi
grep -Fq -- "${archives[0]}" "$feed"

verify_identity() {
  codesign --verify --deep --strict "$1"
  local details
  details=$(codesign --display --verbose=4 "$1" 2>&1)
  grep -q '^Authority=Developer ID Application:' <<< "$details"
  grep -Fxq "TeamIdentifier=${APPLE_TEAM_ID:?}" <<< "$details"
}

unpacked=$(mktemp -d)
trap 'rm -rf "$unpacked"' EXIT
ditto -x -k "${archives[0]}" "$unpacked"
apps=("$unpacked"/*.app)
[[ ${#apps[@]} == 1 ]]
verify_identity "${apps[0]}"
xcrun stapler validate "${apps[0]}"
spctl --assess --type execute --verbose "${apps[0]}"

verify_identity "$image"
xcrun notarytool submit "$image" --apple-id "$APPLE_ID" --team-id "$APPLE_TEAM_ID" \
  --password "$APPLE_APP_SPECIFIC_PASSWORD" --wait --output-format json |
  node -e 'const {id,status} = JSON.parse(require("node:fs").readFileSync(0,"utf8"));
    console.log("Disk image notarization", id, status);
    if (status !== "Accepted") process.exit(1)'
xcrun stapler staple "$image"
xcrun stapler validate "$image"
verify_identity "$image"
spctl --assess --type open --context context:primary-signature --verbose "$image"
