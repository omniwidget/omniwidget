#!/bin/sh
# One-command local builder and installer for omniwidget.
set -eu

repo="$(cd "$(dirname "$0")/.." && pwd)"
cd "$repo"

command -v bun >/dev/null 2>&1 || { echo "error: bun is required (https://bun.sh)" >&2; exit 1; }
command -v swift >/dev/null 2>&1 || { echo "error: swift is required (install Xcode or Xcode Command Line Tools)" >&2; exit 1; }

echo "Installing dependencies..."
bun install --frozen-lockfile

echo "Building owrender..."
(cd apps/swift-render && swift build -c release)

echo "Building omniwidget-companion..."
(cd apps/companion && swift build -c release)

if [ -f apps/macos/Local.xcconfig ]; then
  echo "Building and installing Omniwidget.app..."
  ./apps/macos/build.sh install
else
  echo "Skipping Omniwidget.app (apps/macos/Local.xcconfig not found)."
  echo "To build Omniwidget.app with WidgetKit:"
  echo "  cp apps/macos/Local.xcconfig.example apps/macos/Local.xcconfig"
  echo "  # set DEVELOPMENT_TEAM in apps/macos/Local.xcconfig, then run ./apps/macos/build.sh install"
fi

echo ""
echo "Done! To register omniwidget with Claude Desktop / Claude Code, run:"
echo "  bun scripts/register-claude.ts --apply"
