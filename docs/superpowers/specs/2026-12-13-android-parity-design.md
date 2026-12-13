# Android parity — amp cards, SAF local files, USB-OTG — design

Date: 2026-12-13
Status: approved
Scope: Android build of the Tauri shell, Kotlin bridge, and React UI.

## Intent

Close the three remaining Android gaps without changing the device protocol,
desktop behaviour, or the Wi-Fi/Bluetooth paths:

1. amp captures get the compact cabinet treatment on phone-width board cards;
2. the Library can recursively scan an Android SAF folder for captures;
3. the pedal can connect over USB-OTG CDC-ACM.

## Goals

- Phone board cards show a small maker cabinet chip for amp blocks.
- Android's Library shows a Local files tab, picks a folder through
  `ACTION_OPEN_DOCUMENT_TREE`, recursively lists `.nam`/`.pnam`/`.wav`/`.vxamp`
  captures with the same 16-level/5000-file cap as desktop, and uploads a
  selected capture by copying it through the existing content-URI bridge.
- Android lists USB-OTG CDC-ACM devices, requests per-device permission,
  connects through a pure-Rust serial transport, and offers USB in Settings and
  the connection sheet alongside Wi-Fi and Bluetooth.
- Unit tests cover parsing, filtering, memo/render behaviour, and the fake USB
  transport; the emulator suite covers the amp chip and SAF UI where practical.
- Physical USB-OTG validation is performed on the available phone + cable.

## Non-goals

- No iOS work.
- No new USB serial chips beyond the drivers in `android-usb-serial`; the pedal
  is CDC-ACM.
- No desktop Local-files or serial changes.
- No Play Store publishing changes.
- No custom USB protocol or Kotlin-side device implementation.

## Approaches

### Mobile amp card

- **A (chosen):** reuse `ampSkinFor(model)` and the existing amp CSS variables
  on a small `data-amp-skin` chip inside `MobileBlockCard`.
- B: render a compact `PedalShell` inside the mobile card — heavier, changes
  touch targets, and duplicates desktop behaviour.
- C: no visual treatment; rely on the model label — misses the requested parity.

### SAF local files

- **A (chosen):** Kotlin `AndroidFileBridge` gains a folder picker and recursive
  `DocumentFile` scan that returns metadata (name, relative path, kind, size,
  `content://` URI). Selecting a row copies that one URI to app cache through
  the existing `resolveFileUri`, then the current preflight/upload path runs.
- B: copy every scanned file into cache before listing — slow and wastes space.
- C: teach Rust to read `content://` URIs recursively — duplicates Android SAF
  policy in Rust and needs a document provider.

### USB-OTG

- **A (chosen):** add `android-usb-serial` on Android plus a small Kotlin
  `UsbSerialBridge` that owns `UsbManager`, runtime permission, `openDevice()`,
  and the fd lifetime. Rust implements `Transport` over the crate's
  `SerialPortHandle`; the existing actor target parser, auto-connect, Settings,
  and connection sheet use it through `serial:` addresses.
- B: use `tauri-plugin-serialplugin` end-to-end — duplicates the app's actor,
  UI, and transport ownership.
- C: implement CDC-ACM directly in Kotlin and stream bytes to Rust — more code
  and a second protocol owner.

## Workstream detail

### 1. Mobile amp cabinet chip

`MobileBlockCard` computes `ampSkinFor(block.model ?? block.label)` for amp
families and renders a compact chip with `data-amp-skin={skin.id}`, the maker
wordmark, a tolex face, and the grille palette. CSS lives in `ampSkins.css`
under `.mobile-block-card__cabinet`; the existing maker variables supply the
colours. The chip is decorative (`aria-hidden`), keeps the 62 px touch target,
and is hidden for non-amp families.

### 2. SAF folder picker and scan

`AndroidFileBridge` adds:

- `pickCaptureFolder(): Boolean` — launches `OpenDocumentTree`; the result URI
  is delivered to `window.__stompOnCaptureFolder(uri)` and persisted with
  `takePersistableUriPermission`.
- `scanCaptureTree(uri: String): String` — `DocumentFile.fromTreeUri`, recursive
  walk (depth 16, 5000 files), extension filter, returns
  `{root, files:[{name, relative, kind, size, uri}], truncated}`.

`androidFiles.ts` exposes `hasAndroidSaf()`, `pickAndroidCaptureFolder()`, and
`parseAndroidScan()`. `LibraryView` shows the Local tab when the bridge exists,
uses the Kotlin scanner for content-tree URIs, and resolves a selected row to a
cache path with `resolvePickedFile` before `preparePending`. The native
directory picker remains the desktop path.

### 3. USB-OTG serial

Kotlin `UsbSerialBridge` (object, `@JvmStatic`) mirrors the `SecretStore` JNI
pattern:

- `init(context)` registers the USB permission/attach/detach receiver.
- `enumerateJson(): String` lists `UsbManager.deviceList` with VID/PID,
  product/manufacturer, and interface descriptors.
- `openDeviceFd(deviceName): Int` requests permission if needed, opens the
  connection without claiming interfaces, and returns the fd.
- `closeDeviceFd(deviceName)` closes the connection.

Rust `android_usb.rs`:

- `enumerate_ports() -> Vec<PortInfo>` parses the JSON.
- `AndroidSerialTransport` implements `stomp_transport::Transport`: `open`
  obtains the fd, `from_raw_fd`, `NusbTransport`, `open_port`, sets 115200
  8N1, DTR, and starts the reader; `write_all`/`read` use the handle; `close`
  drops the handle and calls `closeDeviceFd`.
- The actor's `Target::Serial` uses this transport on Android; `list_ports`
  commands use `enumerate_ports`.

Manifest adds `android.hardware.usb.host` as optional; `MainActivity.onCreate`
initializes the bridge. Settings and the connection sheet show USB on Android
when the bridge is present. Auto-connect already tries USB ports after Wi-Fi.

## Constraints

- No protocol changes; the same commands and chunking.
- USB permission is requested only when opening a port, never during a scan.
- SAF scans are read-only and capped; no bulk copy.
- The existing Wi-Fi, Bluetooth, credential, and single-file picker paths must
  keep working.
- Desktop builds and tests must stay green.

## Risks

- USB permission timing and fd lifetime are device-specific; keep
  `UsbDeviceConnection` alive until Rust closes the port.
- Some cables/OTG adapters are power-limited; validation is hardware-gated.
- Android DocumentFile traversal can be slow on cloud providers; the cap and
  metadata-only scan bound it.
- JNI class loading needs the app context classloader, as `SecretStore` already
  does.

## Left to the builder

- Exact Kotlin receiver lifecycle and JSON helper names.
- Whether `android-usb-serial` is a direct desktop-crate dependency or wrapped
  behind a small local module.
- Exact UI copy and CSS sizing for the chip and the USB option.
