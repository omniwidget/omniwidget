#!/bin/sh
# Generates the Xcode project and builds Omniwidget.app (with its widget
# extension) into apps/macos/build/. Needs Local.xcconfig (see the .example).
#   ./build.sh            Release build
#   ./build.sh install    … and copy it to ~/Applications/Omniwidget.app
set -eu
cd "$(dirname "$0")"
[ -f Local.xcconfig ] || { echo "copy Local.xcconfig.example to Local.xcconfig and set DEVELOPMENT_TEAM" >&2; exit 1; }
xcodegen generate --quiet
xcodebuild -project Omniwidget.xcodeproj -scheme Omniwidget -configuration Release \
  -derivedDataPath build/DerivedData -destination 'platform=macOS' build | tail -n 5
app=build/DerivedData/Build/Products/Release/Omniwidget.app
echo "built $app"
if [ "${1:-}" = install ]; then
  mkdir -p "$HOME/Applications"
  rm -rf "$HOME/Applications/Omniwidget.app"
  ditto "$app" "$HOME/Applications/Omniwidget.app"
  # Xcode registers the build output too; two copies of the widget extension
  # with the same bundle id can keep ours out of the widget gallery.
  lsregister=/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister
  pluginkit -r "$app/Contents/PlugIns/OmniwidgetWidgets.appex" 2>/dev/null || true
  "$lsregister" -u "$app" 2>/dev/null || true
  "$lsregister" -f -R -trusted "$HOME/Applications/Omniwidget.app"
  pluginkit -e use -i dev.omniwidget.app.widgets 2>/dev/null || true
  echo "installed $HOME/Applications/Omniwidget.app"
fi
