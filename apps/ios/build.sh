#!/bin/sh
# Bundles the JSC engine, generates the Xcode project and builds Omniwidget for
# the iOS Simulator (no signing needed) into apps/ios/build/.
#   ./build.sh                 Debug build for the simulator
#   ./build.sh run             … then install and launch it on the booted simulator
#   ./build.sh snapshot        … run it with -snapshot and copy the PNGs to build/snapshots
#   ./build.sh device          build for a device (needs Local.xcconfig with your team)
set -eu
cd "$(dirname "$0")"
bun engine/build.ts build/omniwidget-engine.js
xcodegen generate --quiet
bundle_id=dev.omniwidget.ios
if [ "${1:-}" = device ]; then
  [ -f Local.xcconfig ] || { echo "copy Local.xcconfig.example to Local.xcconfig and set DEVELOPMENT_TEAM" >&2; exit 1; }
  xcodebuild -project OmniwidgetIOS.xcodeproj -scheme Omniwidget -configuration Release \
    -derivedDataPath build/DerivedData -destination 'generic/platform=iOS' -allowProvisioningUpdates build | tail -n 5
  exit 0
fi
xcodebuild -project OmniwidgetIOS.xcodeproj -scheme Omniwidget -configuration Debug \
  -derivedDataPath build/DerivedData -destination 'generic/platform=iOS Simulator' build | tail -n 3
app=build/DerivedData/Build/Products/Debug-iphonesimulator/Omniwidget.app
echo "built $app"
case "${1:-}" in
  run|snapshot)
    xcrun simctl install booted "$app"
    if [ "$1" = run ]; then xcrun simctl launch booted "$bundle_id"; exit 0; fi
    xcrun simctl launch --console-pty --terminate-running-process booted "$bundle_id" -snapshot || true
    data=$(xcrun simctl get_app_container booted "$bundle_id" data)
    rm -rf build/snapshots && cp -R "$data/Documents/snapshots" build/snapshots
    echo "snapshots in $(pwd)/build/snapshots"
    ;;
esac
