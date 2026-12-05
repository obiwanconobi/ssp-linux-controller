# Bluetooth LE Transport Design

**Date:** 2026-12-05
**Status:** Approved
**Scope:** Desktop (Linux, Windows, macOS) and Android

## Intent

The official VoidX-Control app can reach the StompStation PRO over Bluetooth LE.
This app currently supports USB serial and Wi-Fi/TCP only. Add Bluetooth LE as a
first-class control transport on every platform this project ships, while
preserving the existing Wi-Fi and USB paths and hiding Bluetooth entirely on
machines without a usable adapter.

This is the control protocol, not Bluetooth audio.

## Goals

- Scan for the pedal over BLE, connect, browse, read, write, upload, and
  reconnect with the same behavior as TCP and serial.
- Offer Bluetooth in both connection surfaces: the connection sheet and
  Settings → Connection.
- Include Bluetooth in launch auto-connect.
- Hide Bluetooth from every transport list when the host has no Bluetooth
  adapter or the platform cannot use BLE.
- Show a disabled Bluetooth entry with a fix action when an adapter exists but
  is off, unauthorized, or missing Android runtime permissions.
- Keep passwords, remembered devices, reconnect, diagnostics, and the mobile
  responsive shell working for BLE sessions.

## Non-goals

- Bluetooth audio, MIDI over Bluetooth, or pairing/bonding UI.
- iOS. The project does not currently build iOS; the chosen library supports it
  later.
- Changing the node protocol, authentication, upload formats, or device writes.
- Background scanning while the app is not in use.

## Constraints

- The pedal speaks the existing NUL-terminated node protocol over a Nordic UART
  Service (NUS) GATT link. UUIDs recovered from firmware `s_pro_2_2_6.upd`:
  - service `6e400001-b5a3-f393-e0a9-e50e24dcca9e`
  - host writes `6e400002-b5a3-f393-e0a9-e50e24dcca9e`
  - pedal notifications `6e400003-b5a3-f393-e0a9-e50e24dcca9e`
- Commands must be chunked to the negotiated ATT MTU; notifications are a byte
  stream that may split a frame anywhere, including inside the `\0` terminator.
- The app must build on Linux without BlueZ running and must not panic when no
  adapter exists.
- Android's manifest must not mark BLE hardware as required; the plugin library
  manifest does, so the app manifest must override it.
- macOS needs a Bluetooth usage description in `Info.plist`.
- Linux builds need `libdbus-1-dev`; the packaged app needs `libdbus-1-3`.

## Approaches

### A. `blec` + `tauri-plugin-blec` (chosen)

`blec` is a cross-platform BLE central library: btleplug on Windows, macOS,
Linux, and iOS, with a Kotlin GATT backend on Android. `tauri-plugin-blec`
re-exports `blec` and supplies the Android Gradle module, runtime permission
handling, and JNI initialization. `blec` also provides a mock backend for tests.

The transport crate depends on `blec` directly. Android additionally depends on
`tauri-plugin-blec` and registers the plugin, which initializes the Android
backend after `RunEvent::Ready`.

Tradeoffs: new dependency; Linux `libdbus` build dependency; the Android plugin
adds a manifest entry that must be overridden. These are all handled once.

### B. Direct `btleplug`

More control, but Android requires hand-written Java/JNI classes, Gradle
wiring, R8 keep rules, and runtime permission plumbing. Rejected as avoidable
risk.

### C. Web Bluetooth

Not available in Linux WebKitGTK, macOS WKWebView, or Android WebView. Rejected.

### D. Bluetooth Classic SPP

The official app and firmware use BLE, not Classic SPP. Rejected.

## Decisions

### Transport and framing

- `BleTransport` implements the existing synchronous `Transport` trait.
- It owns a std mpsc receiver fed by a BLE notification callback and maps a
  disconnect callback to `ProtocolError::ConnectionClosed`.
- Writes are split into `max(20, mtu - 3)` byte chunks. Reads drain pending
  notification bytes and wait up to the caller's timeout.
- Initial write type is `WithResponse` for reliability. Hardware validation may
  switch uploads to `WithoutResponse` later if throughput is unacceptable.
- A shared Tokio multi-thread runtime inside the transport crate drives `blec`.
  The actor thread and Tauri commands can call BLE operations concurrently.

### Discovery and status

- `bluetooth_status()` returns:
  - `available`: whether the Bluetooth option should be shown.
  - `state`: `ready`, `off`, `permission_denied`, `starting`, `unavailable`.
  - `message`: user-facing detail.
- `blec::init()` failing with `NoAdapters` means no hardware: `available=false`.
- An adapter that exists but is off keeps `available=true` with `state=off`.
- Android permission denial keeps `available=true` with
  `state=permission_denied`; the UI offers a grant action.
- Android initialization is deferred by the Tauri plugin. A helper waits up to
  five seconds for the handler before status or scans; if it is too early, the
  status is `starting`.
- Scan filter is the NUS service UUID. If the filtered scan finds nothing, a
  second unfiltered scan matches devices whose advertised services include NUS
  or whose name contains `stomp`.
- Scan results are merged by address and include name, address, and RSSI.

### Target format and auto-connect

- A BLE session is addressed as `ble:<address>`; the address is opaque (MAC on
  Linux/Windows/Android, CoreBluetooth identifier on macOS).
- `Target::Ble` opens `Device::ble(address)`.
- Launch auto-connect order is Wi-Fi, then USB (desktop), then Bluetooth.
  Android has no USB, so it is Wi-Fi then Bluetooth.
- Reconnect uses the existing `Target` mechanism and backoff.

### UI

- Both the connection sheet and Settings derive Bluetooth visibility from the
  status command. They never infer it from the mobile user agent.
- When `available=false`, the Bluetooth segment and card are absent and no scan
  or connect attempt is made.
- When `available=true` but not `ready`, the segment is present and the section
  shows the state plus an Enable/Grant/Retry action.
- Selected BLE devices connect with `connect("ble:<address>")`.
- Transport labels show `BLE · <name or address>`; the title bar abbreviates to
  `BT · ...`.

### Platform configuration

- Desktop uses `blec` directly and initializes it lazily on the first status or
  scan, so machines without an adapter cannot crash startup.
- Android registers `tauri-plugin-blec`; the app manifest overrides
  `android.hardware.bluetooth_le` to `required=false`.
- macOS `Info.plist` adds `NSBluetoothAlwaysUsageDescription` and
  `NSBluetoothPeripheralUsageDescription`.
- Linux build docs and CI add `libdbus-1-dev`; the `.deb` depends on
  `libdbus-1-3`.

## Review Focus

- A host with no adapter must not show Bluetooth, log errors, or block startup.
- A notification split across multiple BLE packets must not corrupt a frame.
- A write larger than the MTU must be chunked, not truncated.
- Adapter-off and permission-denied states must remain reachable, not hidden.
- The Android manifest must not require BLE hardware.

## Validation

- Unit tests: MTU chunking, partial notifications, disconnect mapping, target
  parsing, status mapping where hardware-independent.
- `cargo test` for transport/device/desktop crates; `pnpm lint`; `pnpm test`;
  startup smoke with Bluetooth available and unavailable.
- Compile checks for Android target and Android plugin Gradle wiring.
- Hardware validation (documented, not available in CI): Linux, Windows, macOS,
  and Android against a real pedal; connect, browse, preset change, upload,
  password-protected device, disconnect/reconnect, adapter off, no adapter.
