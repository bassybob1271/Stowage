#!/bin/bash
# Build the BazzyBox for Mac installer that members download from box.bazzy.io/mac:
# signed with Developer ID, notarized by Apple, stapled, packed as BazzyBox.dmg,
# then published into the BazzyBox server's downloads folder.
#
#   BAZZY_TEAM_ID=ABCDE12345 apps/mac/release.sh
#
# One-time setup (see apps/mac/README.md, "Publish the installer"):
#   1. A "Developer ID Application" certificate in Xcode → Settings → Accounts → Manage Certificates.
#   2. Notarization credentials saved in the keychain:
#        xcrun notarytool store-credentials bazzy-notary --apple-id YOU@EXAMPLE.COM --team-id ABCDE12345
#      (it asks for an app-specific password from account.apple.com → Sign-In and Security).
#
# Optional: BAZZY_NOTARY_PROFILE (default bazzy-notary), STOWAGE_DIR (default ~/Stowage, where the server runs),
#           BAZZY_SKIP_PUBLISH=1 to only build build/BazzyBox.dmg.
set -euo pipefail
cd "$(dirname "$0")"
: "${BAZZY_TEAM_ID:?Set BAZZY_TEAM_ID to your Apple Developer Team ID, e.g. BAZZY_TEAM_ID=ABCDE12345 apps/mac/release.sh}"
PROFILE="${BAZZY_NOTARY_PROFILE:-bazzy-notary}"
STOWAGE="${STOWAGE_DIR:-$HOME/Stowage}"
OUT=build/release
say() { printf '\n▶ %s\n' "$1"; }
fail() { printf '\n✗ %s\n' "$1" >&2; exit 1; }

IDENTITY=$(security find-identity -v -p codesigning | grep "Developer ID Application" | grep "($BAZZY_TEAM_ID)" | head -1 | awk '{print $2}' || true)
[ -n "$IDENTITY" ] || fail "No \"Developer ID Application\" certificate for team $BAZZY_TEAM_ID. In Xcode: Settings → Accounts → your team → Manage Certificates → + → Developer ID Application."
xcrun notarytool history --keychain-profile "$PROFILE" >/dev/null 2>&1 \
  || fail "No notarization credentials named \"$PROFILE\". Run: xcrun notarytool store-credentials $PROFILE --apple-id YOUR_APPLE_ID --team-id $BAZZY_TEAM_ID"

command -v xcodegen >/dev/null || { say "Installing XcodeGen"; brew install xcodegen; }
rm -rf "$OUT" && mkdir -p "$OUT"

say "Building (Release, archive)"
xcodegen generate >/dev/null
xcodebuild -project BazzyBox.xcodeproj -scheme BazzyBox -configuration Release \
  -archivePath "$OUT/BazzyBox.xcarchive" -allowProvisioningUpdates DEVELOPMENT_TEAM="$BAZZY_TEAM_ID" archive | tail -3

say "Signing with Developer ID"
cat > "$OUT/ExportOptions.plist" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>method</key><string>developer-id</string>
  <key>teamID</key><string>$BAZZY_TEAM_ID</string>
  <key>signingStyle</key><string>automatic</string>
</dict></plist>
PLIST
xcodebuild -exportArchive -archivePath "$OUT/BazzyBox.xcarchive" -exportPath "$OUT/export" \
  -exportOptionsPlist "$OUT/ExportOptions.plist" -allowProvisioningUpdates | tail -3
APP="$OUT/export/BazzyBox.app"
codesign --verify --deep --strict "$APP" || fail "The exported app's signature didn't verify."
VERSION=$(/usr/libexec/PlistBuddy -c 'Print :CFBundleShortVersionString' "$APP/Contents/Info.plist")

say "Packing BazzyBox.dmg (version $VERSION)"
mkdir -p "$OUT/dmg"
cp -R "$APP" "$OUT/dmg/"
ln -s /Applications "$OUT/dmg/Applications"
hdiutil create -volname "BazzyBox" -srcfolder "$OUT/dmg" -ov -format UDZO "$OUT/BazzyBox.dmg" >/dev/null
codesign --sign "$IDENTITY" --timestamp "$OUT/BazzyBox.dmg"

say "Notarizing with Apple (usually a few minutes)"
xcrun notarytool submit "$OUT/BazzyBox.dmg" --keychain-profile "$PROFILE" --wait | tee "$OUT/notary.log"
grep -q "status: Accepted" "$OUT/notary.log" || fail "Apple didn't accept it. Details: xcrun notarytool log <submission id> --keychain-profile $PROFILE"
xcrun stapler staple "$OUT/BazzyBox.dmg" >/dev/null
spctl --assess --type open --context context:primary-signature -v "$OUT/BazzyBox.dmg" 2>&1 | grep -q accepted \
  || fail "Gatekeeper doesn't accept the DMG yet."
echo "✓ Notarized and stapled: apps/mac/$OUT/BazzyBox.dmg"

[ "${BAZZY_SKIP_PUBLISH:-}" = 1 ] && exit 0

say "Publishing to box.bazzy.io/mac"
DATA_DIR=$(grep -E '^DATA_DIR=' "$STOWAGE/.env" 2>/dev/null | tail -1 | cut -d= -f2- | tr -d '"' || true)
DATA_DIR="${DATA_DIR:-./data}"
case "$DATA_DIR" in /*) ;; *) DATA_DIR="$STOWAGE/${DATA_DIR#./}" ;; esac
DEST="$DATA_DIR/downloads"
mkdir -p "$DEST"
SHA=$(shasum -a 256 "$OUT/BazzyBox.dmg" | awk '{print $1}')
# Copy under a temporary name, then rename, so a download in progress never gets half a file.
cp "$OUT/BazzyBox.dmg" "$DEST/.BazzyBox.dmg.part" && mv -f "$DEST/.BazzyBox.dmg.part" "$DEST/BazzyBox.dmg"
printf '{"version":"%s","sha256":"%s","publishedAt":"%s"}\n' "$VERSION" "$SHA" "$(date -u +%Y-%m-%dT%H:%M:%SZ)" > "$DEST/BazzyBox.json"
echo "✅ BazzyBox $VERSION is live at https://box.bazzy.io/mac"
