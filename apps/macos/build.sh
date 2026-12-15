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
  echo "installed $HOME/Applications/Omniwidget.app"
fi
