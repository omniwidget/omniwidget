#!/bin/sh
# Bundles the JSC engine, generates the Xcode project and builds Omniwidget for
# the iOS Simulator (no signing needed) into apps/ios/build/.
#   ./build.sh                 Debug build for the simulator
#   ./build.sh run             … then install and launch it on the booted simulator
#   ./build.sh snapshot        … run it with -snapshot and copy the PNGs to build/snapshots
#   ./build.sh device          build for a device (needs Local.xcconfig with your team and an Apple
#                              account in Xcode → Settings → Accounts), install and launch it on the
#                              iPhone connected by cable (or $OMNIWIDGET_DEVICE)
set -eu
cd "$(dirname "$0")"
bun engine/build.ts build/omniwidget-engine.js
xcodegen generate --quiet
bundle_id=dev.omniwidget.ios
if [ -f Local.xcconfig ]; then
  cfg_id=$((grep -E "^[[:space:]]*OMNIWIDGET_BUNDLE_ID[[:space:]]*=" Local.xcconfig 2>/dev/null || true) \
    | tail -n 1 \
    | sed -E "s|^[^=]*=[[:space:]]*||; s|[[:space:]]*//.*$||; s|[[:space:]]+$||")
  [ -n "$cfg_id" ] && bundle_id="$cfg_id"
fi
if [ "${1:-}" = device ]; then
  [ -f Local.xcconfig ] || { echo "copy Local.xcconfig.example to Local.xcconfig and set DEVELOPMENT_TEAM" >&2; exit 1; }
  set -o pipefail
  xcodebuild -project OmniwidgetIOS.xcodeproj -scheme Omniwidget -configuration Release \
    -derivedDataPath build/DerivedData -destination 'generic/platform=iOS' -allowProvisioningUpdates build | tail -n 5
  app=build/DerivedData/Build/Products/Release-iphoneos/Omniwidget.app
  # Install and launch on the first iPhone connected by cable (or $OMNIWIDGET_DEVICE).
  wired_iphone() {
    for id in $(xcrun devicectl list devices 2>/dev/null | awk '/connected/ && /physical/' | grep -oE '[0-9A-F]{8}-[0-9A-F]{16}'); do
      if xcrun devicectl device info details --device "$id" 2>/dev/null | grep -q 'Transport Type: wired'; then
        echo "$id"
        return
      fi
    done
  }
  device=${OMNIWIDGET_DEVICE:-}
  [ -n "$device" ] || device=$(wired_iphone)
  if [ -z "$device" ]; then echo "built $app (no wired iPhone found; set OMNIWIDGET_DEVICE to install)"; exit 0; fi
  xcrun devicectl device install app --device "$device" "$app"
  xcrun devicectl device process launch --device "$device" "$bundle_id" || true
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
