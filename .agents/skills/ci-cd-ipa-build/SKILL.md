---
name: ci-cd-ipa-build
description: >-
  Manages GitHub Actions workflows (ci.yml, build-ios.yml, e2e.yml) to run tests,
  compile the iOS app on macOS runners without paid Apple certificates, package
  an unsigned .ipa for iloader, and optimize macOS runner minutes.
---

# CI/CD & Unsigned `.ipa` Build (`ci-cd-ipa-build`)

## 1. Pipeline Deduplication, Supply Chain & Caching (ADR 0029, ADR 0042)
- All external GitHub Actions are pinned to 40-character commit SHAs with `# vX.Y.Z`, top-level `permissions: contents: read`, `persist-credentials: false` on checkouts (except `release.yml` `prepare`), and zero `${{ ... }}` interpolation in `run:`.
- **`ci.yml`:** runs on `push` (`main`, `develop`) and `pull_request` (`main`) with `concurrency: { group: ci-${{ github.ref }}, cancel-in-progress: true }` and caches `.jest-cache` via `actions/cache` before `npm test -- --coverage --ci`.
- **`build-ios.yml` & `build-android.yml` (wrappers) + `_reusable-build-ios.yml` & `_reusable-build-android.yml` (read-only reusable):**
  - `build-ios.yml` and `build-android.yml` use `paths-ignore: ['docs/**', '*.md', '**/*.md']` on `push`, call `_reusable-build-*.yml` with `contents: read`, and isolate GitHub Release publishing in a separate `publish-release` job with `contents: write`. `release.yml` calls `_reusable-build-*.yml` directly with `contents: read`.
  - `_reusable-build-*.yml` skip their internal `quality-gate` job when `github.event_name == 'push' && github.ref == 'refs/heads/main'` or when `inputs.skip_quality_gate` is `true`. Still run `quality-gate` on `v*` tag pushes and `workflow_dispatch`.
  - Use `concurrency: { group: build-<platform>-${{ github.ref }}, cancel-in-progress: true }` and cache `.jest-cache` in `quality-gate`.

## 2. Unsigned `.ipa` Packaging Recipe (`build-ios.yml`)
Because development happens on Windows 11 with a free Apple account:
1. Run on `macos-26` (selecting Xcode 26+ / Swift 6.2+).
2. Run `npx expo prebuild --platform ios --clean --no-install` (generates `ios/Podfile`, not `ios/Podfile.lock` because `/ios` is gitignored).
3. Cache `ios/Pods` + `~/Library/Caches/CocoaPods` with `key: ${{ runner.os }}-pods-${{ hashFiles('ios/Podfile', 'package-lock.json') }}`, and cache `~/Library/Caches/ccache` (`USE_CCACHE=1`, `CCACHE_DIR=$HOME/Library/Caches/ccache`, installing `ccache` via Homebrew if absent) before `npx pod-install --non-interactive`.
4. Build with code signing and index store disabled:
   ```bash
   xcodebuild build \
     -workspace ios/BFlow.xcworkspace \
     -scheme BFlow \
     -configuration Release \
     -sdk iphoneos \
     -destination "generic/platform=iOS" \
     -derivedDataPath build/DerivedData \
     CODE_SIGN_IDENTITY="" \
     CODE_SIGNING_REQUIRED=NO \
     CODE_SIGNING_ALLOWED=NO \
     AD_HOC_CODE_SIGNING_ALLOWED=YES \
     COMPILER_INDEX_STORE_ENABLE=NO
   ```
5. Package `Payload/` into `BFlow-unsigned.ipa`:
   ```bash
   mkdir -p build/Payload
   cp -R build/DerivedData/Build/Products/Release-iphoneos/BFlow.app build/Payload/
   cd build && zip -qry BFlow-unsigned.ipa Payload
   ```
6. Upload `BFlow-unsigned.ipa` as a workflow artifact and attach it to the GitHub Release (unless invoked via `workflow_call` with `inputs.ref` from `release.yml`).

## 3. Android Release Build & Production Signing Recipe (`_reusable-build-android.yml`, ADR 0042)
- `plugins/withAndroidReleaseSigning.js` configures `signingConfigs.release` and assigns it to `buildTypes.release` fail-closed (`BFLOW_ALLOW_DEBUG_RELEASE_SIGNING=true` is restricted to `e2e.yml`).
- `build-android` runs in GitHub Environment `production-release`, validates and decodes `ANDROID_KEYSTORE_BASE64` + credentials fail-closed, runs `npx expo prebuild --platform android --clean --no-install` with `gradle/actions/setup-gradle`, builds `.apk` and `.aab` in **one Gradle invocation** for physical ARM ABIs, verifies via `keytool` that the APK is not signed with `Android Debug`, and cleans up the `.jks` in `if: always()`:
  ```bash
  ./gradlew assembleRelease bundleRelease --no-daemon -PreactNativeArchitectures=arm64-v8a,armeabi-v7a \
    -Dorg.gradle.caching=true \
    -Dorg.gradle.parallel=true
  ```
- Note: `e2e.yml` keeps `-PreactNativeArchitectures=${{ env.EMULATOR_ARCH }}` (`x86_64`) because it runs on the Linux Android emulator.
