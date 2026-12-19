#!/bin/sh
# Builds standalone macOS arm64 release artifacts into dist/release/.
#   ./scripts/package-macos.sh          tarball + SHA256SUMS.txt (omniwidget, omniwidget-mcp, widgetd, owrender, omniwidget-companion)
#   ./scripts/package-macos.sh --dmg    also build Omniwidget.app and package a .dmg (requires apps/macos/Local.xcconfig)
#   ./scripts/package-macos.sh --help   show options and notarization environment variables
set -eu

repo="$(cd "$(dirname "$0")/.." && pwd)"
cd "$repo"

version="0.1.0"
pkg_name="omniwidget-${version}-macos-arm64"
release_dir="dist/release"
stage_root="${release_dir}/stage"
stage_dir="${stage_root}/${pkg_name}"
tarball="${pkg_name}.tar.gz"
dmg_name="Omniwidget-${version}-macos-arm64.dmg"

usage() {
  cat <<EOF
Usage: ./scripts/package-macos.sh [--dmg] [--help]

Builds standalone macOS arm64 binaries (omniwidget, omniwidget-mcp, widgetd,
owrender, omniwidget-companion) and share/omniwidget/preview.html into
${release_dir}/${tarball} and ${release_dir}/SHA256SUMS.txt.

Options:
  --dmg     Also build Omniwidget.app via apps/macos/build.sh and package a .dmg.
            Requires apps/macos/Local.xcconfig (see apps/macos/Local.xcconfig.example).
            Optional signing/notarization for --dmg:
              CODESIGN_IDENTITY="Developer ID Application: ..."  codesign the .dmg
              AC_KEYCHAIN_PROFILE="<profile>"                    notarytool keychain profile
              or APPLE_ID + AC_PASSWORD + DEVELOPMENT_TEAM       notarytool Apple ID credentials
  --help    Show this help message.
EOF
}

build_dmg=0
for arg in "$@"; do
  case "$arg" in
    --dmg) build_dmg=1 ;;
    --help|-h) usage; exit 0 ;;
    *) echo "error: unknown option: $arg" >&2; usage >&2; exit 1 ;;
  esac
done

rm -rf "$stage_dir"
mkdir -p "$stage_dir/bin"

echo "Building omniwidget..."
bun build --compile --no-compile-autoload-dotenv --no-compile-autoload-bunfig \
  packages/cli/src/main.ts --outfile "${stage_dir}/bin/omniwidget"

echo "Building preview.html..."
mkdir -p "${stage_dir}/share/omniwidget"
bun -e 'import { Effect } from "effect"; import { buildPreview } from "./packages/mcp/src/Preview.ts"; await Bun.write(process.argv[1]!, await Effect.runPromise(buildPreview))' "${stage_dir}/share/omniwidget/preview.html"

cat > "${stage_dir}/bin/widgetd" <<'EOF'
#!/bin/sh
dir="$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)"
exec "$dir/omniwidget" daemon "$@"
EOF
chmod +x "${stage_dir}/bin/widgetd"

cat > "${stage_dir}/bin/omniwidget-mcp" <<'EOF'
#!/bin/sh
dir="$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)"
exec "$dir/omniwidget" mcp "$@"
EOF
chmod +x "${stage_dir}/bin/omniwidget-mcp"

echo "Building owrender..."
(cd apps/swift-render && swift build -c release)
cp apps/swift-render/.build/release/owrender "${stage_dir}/bin/owrender"

echo "Building omniwidget-companion..."
(cd apps/companion && swift build -c release)
cp apps/companion/.build/release/omniwidget-companion "${stage_dir}/bin/omniwidget-companion"

cp LICENSE README.md "${stage_dir}/"

tar -C "$stage_root" -czf "${release_dir}/${tarball}" "$pkg_name"
rm -rf "$stage_root"

artifacts="$tarball"

if [ "$build_dmg" -eq 1 ]; then
  if [ ! -f apps/macos/Local.xcconfig ]; then
    echo "error: apps/macos/Local.xcconfig is required for --dmg." >&2
    echo "Copy apps/macos/Local.xcconfig.example to apps/macos/Local.xcconfig and set DEVELOPMENT_TEAM." >&2
    exit 1
  fi

  echo "Building Omniwidget.app..."
  ./apps/macos/build.sh

  app_path="apps/macos/build/DerivedData/Build/Products/Release/Omniwidget.app"
  dmg_stage="${release_dir}/dmg-stage"
  dmg_path="${release_dir}/${dmg_name}"
  rm -rf "$dmg_stage" "$dmg_path"
  mkdir -p "$dmg_stage"
  ditto "$app_path" "${dmg_stage}/Omniwidget.app"
  ln -s /Applications "${dmg_stage}/Applications"

  hdiutil create -volname "Omniwidget ${version}" -srcfolder "$dmg_stage" -ov -format UDZO "$dmg_path"
  rm -rf "$dmg_stage"

  if [ -n "${CODESIGN_IDENTITY:-}" ]; then
    echo "Signing ${dmg_name}..."
    codesign --force --sign "$CODESIGN_IDENTITY" --timestamp "$dmg_path"
  fi

  if [ -n "${AC_KEYCHAIN_PROFILE:-}" ]; then
    echo "Notarizing ${dmg_name} with keychain profile..."
    xcrun notarytool submit "$dmg_path" --keychain-profile "$AC_KEYCHAIN_PROFILE" --wait
    xcrun stapler staple "$dmg_path"
  elif [ -n "${APPLE_ID:-}" ] && [ -n "${AC_PASSWORD:-}" ] && [ -n "${DEVELOPMENT_TEAM:-}" ]; then
    echo "Notarizing ${dmg_name} with Apple ID..."
    xcrun notarytool submit "$dmg_path" --apple-id "$APPLE_ID" --password "$AC_PASSWORD" --team-id "$DEVELOPMENT_TEAM" --wait
    xcrun stapler staple "$dmg_path"
  fi

  artifacts="${artifacts} ${dmg_name}"
fi

(cd "$release_dir" && shasum -a 256 $artifacts > SHA256SUMS.txt)
echo "Release artifacts written to ${release_dir}/:"
cat "${release_dir}/SHA256SUMS.txt"
