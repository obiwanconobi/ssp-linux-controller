# Bluetooth LE transport

StompStation can reach the pedal over Bluetooth Low Energy on Linux, Windows,
macOS, and Android. Bluetooth is a control transport only; it does not carry
audio.

## Protocol

The pedal exposes the Nordic UART Service (NUS):

| Role | UUID |
| --- | --- |
| Service | `6e400001-b5a3-f393-e0a9-e50e24dcca9e` |
| Host → pedal (write) | `6e400002-b5a3-f393-e0a9-e50e24dcca9e` |
| Pedal → host (notify) | `6e400003-b5a3-f393-e0a9-e50e24dcca9e` |

The UUIDs come from firmware `s_pro_2_2_6.upd` and are expected to remain
stable. The node protocol is unchanged: commands are NUL-terminated, the
transport splits writes to the negotiated ATT MTU, and notifications are joined
into a byte stream before the node parser sees them.

## Platform behavior

- **Linux:** uses BlueZ through btleplug. Builds need `libdbus-1-dev`; the
  packaged app declares `libdbus-1-3`. If BlueZ is not running, Bluetooth is
  treated as unavailable and hidden.
- **Windows:** uses WinRT Bluetooth; Windows 10 or later.
- **macOS:** uses CoreBluetooth. `Info.plist` carries
  `NSBluetoothAlwaysUsageDescription` and
  `NSBluetoothPeripheralUsageDescription`.
- **Android:** requires Android 8.0+ (the BLE Kotlin module's floor). The
  `tauri-plugin-blec` Gradle module supplies the Kotlin GATT backend and runtime
  permissions. The app manifest overrides `android.hardware.bluetooth_le` to
  `required=false`, so Wi-Fi-only devices can install the app.

## No-adapter behavior

The connection sheet and Settings ask the Rust backend for a
`BluetoothStatus` before offering Bluetooth.

- **No adapter / unsupported:** `available=false`; Bluetooth is absent from the
  transport control, Settings, diagnostics, and auto-connect. Wi-Fi and USB
  remain unchanged.
- **Adapter off:** `available=true`, `state=off`; the UI keeps the entry visible
  and offers a turn-on/retry action. Android can raise the system enable
  prompt. macOS and Windows also offer a direct Bluetooth-settings button.
- **macOS access blocked:** CoreBluetooth reports an unknown power state when
  authorization is denied. The UI keeps Bluetooth visible with an
  off/blocked message, a retry action, and the Bluetooth-settings button rather
  than pretending the adapter is ready.
- **Android permission missing:** `available=true`, `state=permission_denied`;
  the UI offers a grant action.
- **Android plugin still starting:** `available=true`, `state=starting`; retry
  after the main looper initializes the backend.

Auto-connect order is Wi-Fi, then USB on desktop, then Bluetooth. Android has
no USB path, so it is Wi-Fi then Bluetooth. Reconnects reuse the same
`ble:<address>` target and the existing backoff.

## Hardware validation checklist

Run these on each platform with a real pedal before shipping a release:

1. Start with Bluetooth off. Confirm the Bluetooth entry appears with the off
   state, enable it, and rescan.
2. Connect over BLE, browse the board, change a parameter, switch presets, and
   disconnect/reconnect.
3. Upload a small NAM or IR file. Record throughput; the transport currently
   uses writes with response.
4. Exercise a password-protected pedal, including a wrong password and a
   remembered password.
5. Disable or remove the adapter, restart the app, and confirm Bluetooth is
   absent while Wi-Fi/USB still work.
6. On Android, deny Bluetooth permission, confirm the grant action, grant it,
   and scan.

Current status: implementation and desktop/CI checks are complete. Physical BLE
validation is still pending. The UUIDs were recovered from firmware 2.2.6; the
transport must be confirmed against the firmware version in use.
