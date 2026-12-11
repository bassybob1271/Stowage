#!/bin/sh
# Build BazzyBox for Mac and install it in /Applications.
#   BAZZY_TEAM_ID=ABCDE12345 ./build.sh
# Your Team ID: developer.apple.com → Account → Membership details.
set -e
cd "$(dirname "$0")"
: "${BAZZY_TEAM_ID:?Set BAZZY_TEAM_ID to your Apple Developer Team ID, e.g. BAZZY_TEAM_ID=ABCDE12345 ./build.sh}"
command -v xcodegen >/dev/null || { echo "Installing XcodeGen…"; brew install xcodegen; }
xcodegen generate
xcodebuild -project BazzyBox.xcodeproj -scheme BazzyBox -configuration Release \
  -derivedDataPath build -allowProvisioningUpdates DEVELOPMENT_TEAM="$BAZZY_TEAM_ID" build | tail -20
APP=build/Build/Products/Release/BazzyBox.app
pkill -x BazzyBox 2>/dev/null || true
rm -rf /Applications/BazzyBox.app
cp -R "$APP" /Applications/
open /Applications/BazzyBox.app
echo "✅ BazzyBox installed. Click the box icon in the menu bar → Sign In."
