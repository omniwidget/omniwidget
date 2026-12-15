#!/bin/sh
# Generates the Xcode project and builds Omniwidget.app (with its widget
# extension) into apps/macos/build/. Needs Local.xcconfig (see the .example).
#   ./build.sh            Release build
#   ./build.sh install    … and install it (replacing /Applications/Omniwidget.app if there, else ~/Applications)
set -eu
set -o pipefail
cd "$(dirname "$0")"
[ -f Local.xcconfig ] || { echo "copy Local.xcconfig.example to Local.xcconfig and set DEVELOPMENT_TEAM" >&2; exit 1; }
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
  pluginkit -e use -i dev.omniwidget.app.widgets 2>/dev/null || true
  echo "installed $dest"
fi
