#!/bin/sh
# Bundles the engine and runs it in JavaScriptCore on this Mac (the same
# JSContext API the iOS app uses), building a widget with live data.
#   apps/ios/engine/check.sh [widget.html] [sizes] [out-dir]
set -eu
here="$(cd "$(dirname "$0")" && pwd)"
ios="$(dirname "$here")"
bun "$here/build.ts" "$ios/build/omniwidget-engine.js" >/dev/null
mkdir -p "$ios/build"
swiftc -O -parse-as-library "$ios/Shared/DeclarativeEngine.swift" "$here/check.swift" -o "$ios/build/engine-check" 2>&1 | grep -v "^$" || true
"$ios/build/engine-check" "$ios/build/omniwidget-engine.js" "${1:-$here/samples/weather.html}" "${2:-small,medium,large}" ${3:+"$3"}
