#!/bin/sh
# Generates the Xcode project and builds Omniwidget.app (with its widget
# extension, background agent and compiled widgetd) into apps/macos/build/.
# Needs Local.xcconfig (see the .example), bun, and `bun install` at the repo root.
#   ./build.sh            Release build
#   ./build.sh install    … and install it (replacing /Applications/Omniwidget.app if there, else ~/Applications)
set -eu
set -o pipefail
cd "$(dirname "$0")"
[ -f Local.xcconfig ] || { echo "copy Local.xcconfig.example to Local.xcconfig and set DEVELOPMENT_TEAM" >&2; exit 1; }
xcconfig_val() {
  (grep -E "^[[:space:]]*$1[[:space:]]*=" Local.xcconfig 2>/dev/null || true) \
    | tail -n 1 \
    | sed -E "s|^[^=]*=[[:space:]]*||; s|[[:space:]]*//.*$||; s|[[:space:]]+$||"
}
bundle_id=$(xcconfig_val OMNIWIDGET_BUNDLE_ID)
[ -n "$bundle_id" ] || bundle_id=dev.omniwidget.app
widgets_bundle_id=$(xcconfig_val OMNIWIDGET_WIDGETS_BUNDLE_ID)
[ -n "$widgets_bundle_id" ] || widgets_bundle_id="${bundle_id}.widgets"
widgets_bundle_id=$(printf '%s' "$widgets_bundle_id" | sed "s|\$(OMNIWIDGET_BUNDLE_ID)|$bundle_id|g")
xcodegen generate --quiet
xcodebuild -project Omniwidget.xcodeproj -scheme Omniwidget -configuration Release \
  -derivedDataPath build/DerivedData -destination 'platform=macOS' build | tail -n 5
app=build/DerivedData/Build/Products/Release/Omniwidget.app
echo "built $app"
if [ "${1:-}" = install ]; then
  # Replace the installed copy where it is; a first install goes to ~/Applications.
  dest="$HOME/Applications/Omniwidget.app"
  [ -d /Applications/Omniwidget.app ] && dest=/Applications/Omniwidget.app
  mkdir -p "$(dirname "$dest")"
  rm -rf "$dest"
  ditto "$app" "$dest"
  # Xcode registers the build output too; two copies of the widget extension
  # with the same bundle id can keep ours out of the widget gallery.
  lsregister=/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister
  pluginkit -r "$app/Contents/PlugIns/OmniwidgetWidgets.appex" 2>/dev/null || true
  "$lsregister" -u "$app" 2>/dev/null || true
  "$lsregister" -f -R -trusted "$dest"
  pluginkit -e use -i "$widgets_bundle_id" 2>/dev/null || true
  # A running background agent (Settings → Background) still runs the old
  # binaries: restart it from the new bundle. Nothing happens if it's off.
  label=$(/usr/libexec/PlistBuddy -c 'Print :OmniwidgetAgentPlist' "$dest/Contents/Info.plist" 2>/dev/null | sed 's/\.plist$//')
  if [ -n "$label" ] && launchctl print "gui/$(id -u)/$label" >/dev/null 2>&1; then
    launchctl kickstart -k "gui/$(id -u)/$label" && echo "restarted the background agent ($label)"
  fi
  echo "installed $dest"
fi
