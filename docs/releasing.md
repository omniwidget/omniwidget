# Releasing

Runbook for taking `omniwidget` public, publishing the npm CLI, and distributing signed Apple builds.

## 1. Going public

1. **Flip repository visibility** in GitHub (`Settings → Danger Zone → Change visibility → Make public`) or via the GitHub CLI:

   ```sh
   gh repo edit omniwidget/omniwidget --visibility public --accept-visibility-change-consequences
   ```

2. **Enable GitHub Pages**: in `Settings → Pages`, set **Source** to **GitHub Actions**. `.github/workflows/pages.yml` builds `site/dist` (including `.nojekyll`) and deploys automatically on pushes to `main` once the repository is public.

3. **Publish the release**: open the Draft `v0.1.0` GitHub Release and click **Publish release**. Publishing triggers `.github/workflows/release.yml`, which builds and tests the workspace, packages the macOS `arm64` tarball (`SHA256SUMS.txt` included), uploads the release assets, and publishes to npm if `NPM_TOKEN` is configured.

## 2. Publishing `omniwidget` to npm

To publish manually from a clean checkout:

```sh
bun install --frozen-lockfile
bun scripts/pack-npm.ts --check
bun scripts/pack-npm.ts
(cd dist/npm && npm publish --access public)
```

For automated publishing on GitHub Releases, add an `NPM_TOKEN` repository secret (`Settings → Secrets and variables → Actions`). `.github/workflows/release.yml` automatically runs `npm publish --access public` on `dist/npm` when `NPM_TOKEN` is present.

## 3. Homebrew tap (`omniwidget/homebrew-tap`)

`brew install omniwidget/tap/omniwidget` installs the standalone macOS `arm64` bundle (`omniwidget`, `omniwidget-mcp`, `widgetd`, `owrender`, `omniwidget-companion`, plus prebuilt `share/omniwidget/preview.html`) from the published GitHub Release tarball.

After `.github/workflows/release.yml` finishes uploading the release assets, update `Formula/omniwidget.rb` in `omniwidget/homebrew-tap` with the new version URL and the exact digest from `SHA256SUMS.txt`.

## 4. Apple distribution paths

### Why source builds need per-team signing

WidgetKit extensions share data with their host app through an **App Group** (`<TEAMID>.dev.omniwidget` on macOS, `group.dev.omniwidget` on iOS). Apple ties App Group entitlements to the signing team, so anyone building from source sets their own `DEVELOPMENT_TEAM` in `apps/macos/Local.xcconfig` or `apps/ios/Local.xcconfig` (see [macOS widgets](macos-widgets.md) and [iOS](ios.md)).

### Direct macOS distribution (Developer ID + Notarization)

For distributing `Omniwidget.app` (or a `.dmg`) outside the Mac App Store:

1. Archive or build with a **Developer ID Application** certificate and hardened runtime enabled (`--options runtime`).
2. Package the signed app into a `.zip` or `.dmg` (`ditto -c -k --keepParent Omniwidget.app Omniwidget.zip`).
3. Submit to Apple's notarization service:

   ```sh
   xcrun notarytool submit Omniwidget.zip --keychain-profile "AC_PROFILE" --wait
   ```

4. Staple the ticket to the app/disk image and verify:

   ```sh
   xcrun stapler staple Omniwidget.app
   spctl -a -vvv -t install Omniwidget.app
   ```

### App Store Connect & TestFlight (macOS and iOS)

Both `apps/macos` and `apps/ios` include `PrivacyInfo.xcprivacy`, `AppIcon`, and `ITSAppUsesNonExemptEncryption` (`false`) configured for App Store Connect uploads.

1. Set your App Store Connect **Development Team** and distribution provisioning profiles (host app + WidgetKit extension + macOS LaunchAgent where applicable) in `Local.xcconfig` or Xcode.
2. Confirm bundle identifiers and App Group entitlements match your App Store Connect identifiers.
3. Archive in Xcode (`Product → Archive`, or `xcodebuild archive`) for **Any Mac (Apple Silicon)** / **Any iOS Device**.
4. Validate and upload to App Store Connect via Xcode Organizer or `xcrun altool` / `xcrun notarytool`, then enable TestFlight internal/external testing or submit for App Review.
