# Android APK

The same React UI and Rust device core build as an Android app. The mobile build
supports **Wi-Fi/TCP, Bluetooth LE, and USB-OTG CDC-ACM**. USB uses a Kotlin
`UsbManager` fd bridge plus the pure-Rust `android-usb-serial` driver; the
connection sheet offers USB when the bridge is available.

## Status

| Item | Value |
| --- | --- |
| Package | `pro.stompstation.desktop` |
| Min SDK | 26 (Android 8.0) — required by the BLE Kotlin module |
| Compile SDK | 37 (Android 17) |
| Target SDK | 37 (Android 17) — runtime local-network permission requested |
| Rust targets | `aarch64-linux-android`, `x86_64-linux-android` |
| Tested runtime | Pixel 10 Pro emulator, API 37, x86_64 |
| Tested transport | TCP through `adb reverse` to the bundled simulator; Bluetooth LE hardware pending |
| UI tests | Playwright/CDP + Appium/UiAutomator2 debug-APK harness; CI emulator workflow |
| APK signing | CI release key from GitHub Actions secrets; local builds use the debug key unless `STOMPSTATION_KEYSTORE` is set |
| Artifacts | Local: `dist/android/stompstation-<arch>-<mode>.apk`, `…-release.aab`; CI: `StompStation_<version>_arm64-v8a.apk` |

The arm64 APK/AAB build successfully but have not been run on a physical phone.
The x86_64 debug APK is installed and exercised in the emulator by the full
Appium suite. Local artifacts include `stompstation-aarch64-release.aab` and
the debug/release APKs; `dist/` is ignored.

## What works on Android

- The full board, inspector, master strip, and responsive shell render over a
  TCP connection. Phones use a wrapped, knob-free chain overview; tapping a
  block opens the full-height block editor, and Android Back or the `‹ Chain`
  header returns to the overview. Amp room is desktop-only — amp controls
  remain available in the block editor. Tablets and landscape phones keep the
  chain + inspector layout. Board, inspector, and master were exercised in the
  emulator; save, chain, EQ, library, and stage use the same Rust commands but
  were not individually re-tested on Android.
- The shell honors Android safe-area insets, so the chrome clears the status
  and gesture bars. At phone widths the header collapses its labels and action
  set to a two-row layout, keeping the page free of horizontal scroll; Settings
  offers USB when the Android USB bridge is available and otherwise works over
  Wi-Fi or Bluetooth.
- Remembered device passwords and the TONE3000 session are encrypted with
  Android Keystore AES-256-GCM and restored across app restarts. Only ciphertext
  is written to private preferences, and that file is excluded from Android
  backup and device transfer.
- Wi-Fi discovery uses the same mDNS `_http._tcp` browse as desktop.
- Bluetooth LE uses the same Nordic UART node protocol as the other transports.
  The Android manifest declares the Bluetooth runtime permissions and marks BLE
  hardware as optional, so Wi-Fi-only devices still install the app.
- The generated `MainActivity` acquires an Android `MulticastLock` so mDNS
  replies are not filtered.
- Manual `host:port` connection is available when mDNS is blocked by the
  network.
- The mobile connection sheet defaults to **Wi-Fi / Network** and does not show
  the desktop USB controls. It is centered on phones rather than anchored to
  the bottom, with a fixed header/footer and a scrolling body.
- `adb reverse tcp:45700 tcp:45700` plus the simulator at
  `./target/debug/stomp-sim --port 45700` is the fastest emulator test path;
  connect the app to `127.0.0.1:45700`.
- Android's document picker returns `content://` URIs. `MainActivity` copies
  the selected file into app cache (`StompAndroid.resolveFileUri`) so the Rust
  preflight/upload path still sees a normal file. Save dialogs use the reverse
  bridge: Rust writes an app-cache file, then `copyFileToUri` writes it into the
  user-selected document.
- The Library's **Local files** tab scans an Android SAF tree. The Kotlin
  bridge opens `ACTION_OPEN_DOCUMENT_TREE`, persists read access, and returns
  metadata for up to 5000 captures (16 levels deep). Selecting a row copies
  that one document into cache before preflight; the tree itself is never
  bulk-copied.
- USB-OTG uses `android-usb-serial` for the CDC-ACM protocol and a Kotlin
  `UsbSerialBridge` for `UsbManager`, the per-device permission dialog, and the
  `UsbDeviceConnection` fd. Settings and the connection sheet expose USB on
  Android; the actor auto-connect order is Wi-Fi, USB, then Bluetooth.
- The emulator UI suite covers connect, the nine-block board (cards in
  portrait, pedal shells in landscape), the chain → editor → chain flow with
  Android Back, a typed knob edit + save, rotation, background/resume, a real
  document-picker upload, and a content-URI download save. See
  [`ANDROID_UI_TESTING.md`](ANDROID_UI_TESTING.md).

## What is not supported yet

- Play Store publishing: the AAB build/signing path works, but Play Console
  setup is still needed. The CI release keystore signs the sideloaded APK; use
  a dedicated Play upload key for store distribution.
- Physical-device validation on Wi-Fi, including multicast behavior on locked
  screens and vendor Wi-Fi stacks.
- A separate Android visual-regression baseline set. The browser baselines
  cover layout/theme; the Android suite keeps screenshots as test artifacts and
  asserts usable geometry instead of maintaining per-API images.
- Physical-phone UI automation. The emulator suite is automated; the phone
  matrix still needs a manual run.

## Prerequisites

- JDK 17+ (Android Studio’s bundled JBR works; this machine used
  `/opt/android-studio/jbr`, Java 25).
- Android SDK with platform 37, build-tools 36+, platform-tools, and NDK
  28.2.13676358 (or another NDK supported by Tauri).
- Rust Android targets:
  ```bash
  rustup target add aarch64-linux-android x86_64-linux-android
  ```
- Tauri CLI:
  ```bash
  cargo install tauri-cli --version '^2' --locked
  ```
- `pnpm` and the UI dependencies (`pnpm install` in `apps/desktop/ui`).

The environment is auto-detected from `/opt/android-studio/jbr` and
`~/Android/Sdk` by the build script. Override with `JAVA_HOME`,
`ANDROID_HOME`/`ANDROID_SDK_ROOT`, and `NDK_HOME` as needed.

## Build

```bash
export JAVA_HOME=/opt/android-studio/jbr
export ANDROID_HOME="$HOME/Android/Sdk"
export NDK_HOME="$ANDROID_HOME/ndk/28.2.13676358"

./scripts/build-android.sh aarch64 release       # phone
./scripts/build-android.sh x86_64 release       # emulator
./scripts/build-android.sh aarch64 debug        # large, debuggable
./scripts/build-android.sh aarch64 release aab  # Play Store AAB
```

The script:

1. verifies/converts the Android project if `gen/android` is missing;
2. runs `cargo tauri android build --apk` or `--aab` for the requested target;
3. zipaligns/signs release APKs, or jarsigns the AAB;
4. copies the result to `dist/android/`.

`dist/` is gitignored; the APK is a local build artifact.

### Release signing

By default the script signs APKs with `~/.android/debug.keystore` (creating it
if needed) and signs AABs with `jarsigner`. That is enough for `adb install` and
local testing. For a real release, set:

```bash
export STOMPSTATION_KEYSTORE=/path/to/upload.keystore
export STOMPSTATION_KEY_ALIAS=upload
export STOMPSTATION_KEYSTORE_PASSWORD=…
export STOMPSTATION_KEY_PASSWORD=…
./scripts/build-android.sh aarch64 release
```

Do not commit the keystore or passwords. The generated Gradle project also
ignores `key.properties` / `keystore.properties`.

The GitHub release workflow uses a dedicated release keystore, not the debug
key. Android requires every update to be signed with the same certificate, so
this key must be created once and backed up. Generate it with:

```bash
./scripts/android-release-keystore.sh
```

The helper refuses to overwrite an existing key and prints the Base64 value plus
the `gh secret set` commands. Add these repository secrets under **Settings →
Secrets and variables → Actions**:

| Secret | Value |
| --- | --- |
| `ANDROID_KEYSTORE_BASE64` | Base64 of the `.jks` file (one line) |
| `ANDROID_KEYSTORE_PASSWORD` | Keystore password |
| `ANDROID_KEY_ALIAS` | Key alias (`stompstation` by default) |
| `ANDROID_KEY_PASSWORD` | Key password |

`gh secret set` takes the secret **name**, not the value; it prompts for the
value. Do not replace `ANDROID_KEYSTORE_PASSWORD` / `ANDROID_KEY_PASSWORD`
with the password text. Press Enter at keytool's key-password prompt to reuse
the keystore password, or set a distinct one.

Back up the keystore and both passwords. If the key is lost, existing installs
cannot be updated; users must uninstall and reinstall. Never commit the keystore.

### CI release and Obtainium

The `android` job in [`.github/workflows/build.yml`](../.github/workflows/build.yml)
builds the published APK on pushes to `master`/`main`, `v*` tags, and manual
dispatch (not pull requests). It installs JDK 21, Android platform 37.0,
build-tools 36.0.0, NDK `28.2.13676358`, and the `aarch64-linux-android` Rust
target, then runs `./scripts/build-android.sh aarch64 release`.

Before uploading, CI verifies the package name (`pro.stompstation.desktop`), the
`versionName` against `tauri.conf.json`, that the `versionCode` is positive,
that the APK contains only `arm64-v8a`, and that `apksigner verify` succeeds. It
fails rather than publish a debug-signed APK when any signing secret is missing.

The APK is attached to the same GitHub Release as the desktop bundles as
`StompStation_<version>_arm64-v8a.apk`, with a `.sha256` checksum next to it.
The [root README](../README.md#android) documents the Obtainium install steps.
In short: add the repository URL
`https://github.com/obiwanconobi/ssp-linux-controller` as an app in
[Obtainium](https://github.com/ImranR98/Obtainium), and Obtainium will offer
each new GitHub release as an update.

Android's `versionCode` is derived from the app version:
`major × 1_000_000 + minor × 1_000 + patch`, so `0.7.0` becomes `7000`.
Obtainium compares the version name and code; bump
`apps/desktop/src-tauri/tauri.conf.json` for every release that users should
receive. Rebuilding an existing version replaces the release asset without
prompting installed apps to update.

If you previously installed a locally built, debug-signed APK, uninstall it
once before installing the release-signed APK. Android will not update across
different signing keys.

## Install

```bash
adb install -r dist/android/stompstation-aarch64-release.apk
```

On a phone, put the phone and pedal on the same Wi-Fi network. The app opens
the connection sheet after its mDNS scan; select the discovered device or enter
`<pedal-ip>:8080`. The pedal’s normal TCP service uses port `8080`.

For the emulator and simulator:

```bash
# terminal 1
./target/debug/stomp-sim --port 45700

# terminal 2
adb reverse tcp:45700 tcp:45700
adb install -r dist/android/stompstation-x86_64-release.apk
```

In the app use `127.0.0.1:45700`. `adb reverse` is needed because the emulator
does not route to the host LAN. The app’s mDNS scan may return nothing in the
emulator; manual address entry is expected there.

### Obtainium

Release builds are published as signed APKs on the GitHub releases page, so
[Obtainium](https://github.com/ImranR98/Obtainium) can install and update them
without a store account:

1. Install Obtainium.
2. Choose **Add App**.
3. Paste `https://github.com/obiwanconobi/ssp-linux-controller`.
4. Install StompStation and let Obtainium check for new releases.

The published APK is arm64-only and Wi-Fi/TCP-only. Users upgrading from an
older locally built, debug-signed APK must uninstall it once first.

## UI tests

See [`ANDROID_UI_TESTING.md`](ANDROID_UI_TESTING.md) for the full harness
architecture, test inventory, selectors, extension recipes, known automation
quirks, and remaining UI-test work.

The Android UI suite runs against the real system WebView and native shell. It
needs a **debug** APK: Wry enables WebView debugging only when
`debug_assertions` is on, which is what exposes the `WEBVIEW_*` context to
Appium.

```bash
# Fast Playwright-over-CDP DOM smoke
./scripts/android-e2e.sh cdp

# Full Appium + UiAutomator2 + WebdriverIO suite
./scripts/android-e2e.sh appium

# Both
./scripts/android-e2e.sh both

# Stop leftover local test emulators and the simulator
./scripts/android-stop.sh
```

The script builds `stompstation-x86_64-debug.apk` unless `--skip-build` is
passed, boots `Pixel_10_Pro` if no device is connected, starts the simulator on
`45700`, runs `adb reverse`, clears app data, and installs the APK. It stops an
emulator it started when it exits; use `--keep-emulator` to leave it running.
Artifacts go to `dist/android/e2e/`.

Harness: `apps/desktop/ui/e2e/android/`. It switches from `NATIVE_APP` to
`WEBVIEW_pro.stompstation.desktop`, uses the simulator over `adb reverse`, and
covers:

- connect to `127.0.0.1:45700` and render nine board blocks
- open the phone block editor, change the Noise Gate threshold through the real
  Tauri IPC path, and save
- close the connection sheet, and leave the block editor, with Android Back
  without exiting

The suite uses Appium 4 + UiAutomator2 + WebdriverIO 10. The first run may take
a minute while Appium installs its helper APK and downloads a chromedriver
matching the system WebView. `pnpm` is used because this machine does not install
`npm`; Appium resolves the SDK/JDK from the usual locations.

Android Back handling: `MainActivity` intercepts the hardware Back button and
calls `window.__stompHandleBack()` before finishing the activity. The web UI
closes the topmost overlay (tuner, command palette, connection sheet, patches
drawer, activity log, shortcuts), then returns from the phone block editor to
the chain, then to the board, then allows the activity to finish. The
connection sheet's header/footer are fixed and its body scrolls so
Connect/Disconnect stay reachable on phones.

Notes:

- The WebView is debuggable only in debug builds. Do not ship one.
- `appium:chromedriverAutodownload` is enabled; if the network blocks it, set
  `appium:chromedriverExecutable` in `apps/desktop/ui/e2e/android/wdio.conf.mjs`.
- CDP mouse clicks can be offset by the Android visual viewport; the CDP smoke
  uses DOM clicks for functional assertions. The Appium suite uses DOM clicks
  for buttons and native key events for Back.
- CDP typing into the React-controlled knob editor is unreliable in the Android
  WebView; the smoke drives the slider with keyboard `End`/`Home`. Use Appium
  `setValue`/`sendKeys` for a dedicated typed-input test.

## Build internals

- Desktop builds enable `stomp-device/serial` and `stomp-transport/serial`.
  Android builds set `default-features = false` for those crates; the serial
  transport is replaced by a compile-only stub that returns
  `Unsupported` if invoked.
- Both targets enable `stomp-transport/ble` and `stomp-device/ble`. Desktop
  initializes `blec` lazily from the transport; Android registers
  `tauri-plugin-blec`, which supplies the Kotlin GATT module and runtime
  permissions.
- `stomp-transport` keeps mDNS enabled on Android.
- `MainActivity.kt` acquires a `MulticastLock` before `super.onCreate` and
  releases it in `onDestroy`; the manifest declares
  `ACCESS_WIFI_STATE`, `CHANGE_WIFI_MULTICAST_STATE`, and
  `ACCESS_LOCAL_NETWORK`. It owns the hardware Back callback, the
  `__stompOnResume` lifecycle hook, the local-network permission bridge, and the
  `StompAndroid` content-URI/cache bridge. See
  [`ANDROID_UI_TESTING.md`](ANDROID_UI_TESTING.md).
- The generated Android project lives in
  `apps/desktop/src-tauri/gen/android`. Tauri’s generated Gradle files and
  `jniLibs` remain ignored; `MainActivity.kt`, the manifest, icons, and Gradle
  project files are source.
- `beforeBuildCommand` is `pnpm --dir ../ui build` because Tauri runs build
  commands from `src-tauri`.

## Android 17 local-network permission

The build targets SDK 37 and declares
`android.permission.ACCESS_LOCAL_NETWORK`. `MainActivity` requests the runtime
permission on launch (API 37+) and calls
`window.__stompLocalNetworkPermission(granted)` once the WebView handler is
ready. The React shell retries automatic discovery on a grant and shows a
warning on denial. On API 36 and older the permission is not requested and
`INTERNET` continues to grant LAN access.

## Troubleshooting

- **mDNS finds nothing.** Vendor Wi-Fi stacks sometimes block multicast even
  with a MulticastLock. Enter the pedal’s IP manually. Confirm the phone and
  pedal are on the same subnet and that the pedal is awake.
- **Connection times out.** Only one client should own the pedal. Close the
  desktop app/Python UI and retry. On the emulator, use `adb reverse` and
  `127.0.0.1`.
- **APK installs but shows no device.** Use Wi-Fi, manual TCP, or USB-OTG. For
  USB, connect the pedal through an OTG cable, open Settings → Connection →
  USB, and accept the Android permission dialog. A charge-only cable or a
  power-limited adapter will not enumerate.
- **Build cannot find the SDK/NDK.** Export `ANDROID_HOME`, `NDK_HOME`, and
  `JAVA_HOME` before running the script. The Tauri CLI prints the NDK it uses.
- **Gradle warnings about Java source/target 8.** These come from Tauri/AGP
  templates and are warnings; the build still succeeds with JDK 25.

## Manual USB-OTG checklist

1. Connect the pedal through the OTG cable and open Settings → Connection → USB.
2. Select the pedal port and accept Android's per-device permission dialog.
3. Confirm the board loads and a reversible gate bypass write/readback passes.
4. Unplug mid-poll; confirm the app shows Offline and reconnects after replug.
5. Deny permission once; confirm a clear error and that Wi-Fi still works.
6. Move the phone to another USB port/cable and confirm enumeration refreshes.

SAF access is persisted per tree URI; if the provider revokes it, the Local
files tab reports the scan error instead of showing an empty folder.
