#!/bin/sh
# Xcode build phase of Omniwidget.app (see project.yml): puts the background
# pieces into the app bundle before Xcode signs it.
#   Contents/Helpers/widgetd                              widgetd, compiled with `bun build --compile`
#   Contents/Library/LaunchAgents/<label>.plist           the agent's launchd job, for SMAppService.agent
# The agent itself (Contents/Library/LoginItems/OmniwidgetAgent.app) is an
# ordinary embedded target. Needs bun and `bun install` in the repository.
set -eu
repo="$SRCROOT/../.."
contents="$TARGET_BUILD_DIR/$CONTENTS_FOLDER_PATH"

bun="${OMNIWIDGET_BUN:-}"
for candidate in "$bun" "$HOME/.bun/bin/bun" /opt/homebrew/bin/bun /usr/local/bin/bun; do
  if [ -n "$candidate" ] && [ -x "$candidate" ]; then bun="$candidate"; break; fi
done
[ -x "$bun" ] || { echo "error: bun not found (set OMNIWIDGET_BUN)" >&2; exit 1; }
[ -d "$repo/node_modules" ] || { echo "error: run 'bun install' in $repo first" >&2; exit 1; }

mkdir -p "$contents/Helpers"
"$bun" build --compile --no-compile-autoload-dotenv --no-compile-autoload-bunfig \
  "$repo/packages/daemon/src/main.ts" --outfile "$contents/Helpers/widgetd"
# Nested code must be signed before the app is. Bun's JIT needs these
# exceptions under the hardened runtime (Helpers/widgetd.entitlements, given
# to codesign as is: no comments in it, AMFI's parser rejects them).
if [ -n "${EXPANDED_CODE_SIGN_IDENTITY:-}" ]; then
  ts_flag="--timestamp=none"
  case "${EXPANDED_CODE_SIGN_IDENTITY_NAME:-}" in
    "Developer ID"*) ts_flag="--timestamp" ;;
  esac
  codesign --force --sign "$EXPANDED_CODE_SIGN_IDENTITY" --options runtime "$ts_flag" \
    --identifier "$OMNIWIDGET_BUNDLE_ID.widgetd" \
    --entitlements "$SRCROOT/Helpers/widgetd.entitlements" "$contents/Helpers/widgetd"
fi

mkdir -p "$contents/Library/LaunchAgents"
sed -e "s|__LABEL__|$OMNIWIDGET_AGENT_LABEL|g" \
    -e "s|__MACH_SERVICE__|$OMNIWIDGET_AGENT_MACH_SERVICE|g" \
    -e "s|__APP_BUNDLE_ID__|$OMNIWIDGET_BUNDLE_ID|g" \
    "$SRCROOT/LaunchAgent/agent.plist" > "$contents/Library/LaunchAgents/$OMNIWIDGET_AGENT_LABEL.plist"
plutil -lint -s "$contents/Library/LaunchAgents/$OMNIWIDGET_AGENT_LABEL.plist"
