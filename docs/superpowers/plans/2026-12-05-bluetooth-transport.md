# Bluetooth LE Transport Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add Bluetooth LE as a third control transport for the StompStation PRO on Linux, Windows, macOS, and Android, hiding it on hosts without a usable adapter.

**Architecture:** A new `BleTransport` in `stomp-transport` implements the existing synchronous `Transport` trait over `blec`/btleplug, using the pedal's Nordic UART Service GATT profile. Tauri commands expose adapter status and scanning; `Target::Ble` and auto-connect use them. The React connection sheet and Settings show Bluetooth only when the backend reports it is available.

**Tech Stack:** Rust 2021, `blec` 0.20 / `tauri-plugin-blec` 0.20 (btleplug desktop, Kotlin Android backend), Tauri 2, React 19 + Zustand, Playwright smoke tests.

**Spec:** `docs/superpowers/specs/2026-12-05-bluetooth-transport-design.md`

## Global Constraints

- NUS UUIDs: service `6e400001-b5a3-f393-e0a9-e50e24dcca9e`, host write `6e400002-b5a3-f393-e0a9-e50e24dcca9e`, pedal notify `6e400003-b5a3-f393-e0a9-e50e24dcca9e`.
- Write chunk size: `max(20, mtu - 3)`; initial write type `WithResponse`.
- No Bluetooth means no adapter: `available=false`; the UI must render no Bluetooth transport.
- Adapter off or Android permission denied: `available=true`, with a fix action.
- Android manifest must expose BLE hardware as `required=false`.
- Desktop BLE is initialized lazily; missing hardware must never crash startup.
- No iOS, Bluetooth audio, or pairing UI in this plan.
- Keep existing Wi-Fi/USB behavior and copy intact except where Bluetooth is added.

## Review Focus

- **No adapter:** starting the app on a machine without Bluetooth must not panic, emit a failed BLE scan, or show a dead Bluetooth control. Task 3 and Task 6 cover status mapping and UI gating.
- **Split notifications:** a frame split inside its `\0` terminator must be reassembled. Task 2 covers byte buffering and Task 1 keeps the framing stream intact.
- **Oversized writes:** a command larger than the MTU must be split, not truncated. Task 1 covers chunk sizing and Task 2 covers the write loop.
- **Fixable states:** an adapter that is off or a denied Android permission must keep the Bluetooth entry visible. Task 3 and Task 6 cover the `off`/`permission_denied` states.
- **Android filtering:** the merged manifest must not require BLE hardware. Task 5 covers the `tools:replace` override and merged-manifest check.

---

### Task 1: BLE feature scaffolding and chunking helpers

**Files:**
- Modify: `Cargo.toml` (workspace dependencies)
- Modify: `crates/stomp-transport/Cargo.toml`
- Create: `crates/stomp-transport/src/ble.rs`
- Modify: `crates/stomp-transport/src/lib.rs`
- Test: `crates/stomp-transport/src/ble.rs` (`#[cfg(test)] mod tests`)

**Interfaces:**
- Produces: `pub const NUS_SERVICE: Uuid`, `NUS_WRITE: Uuid`, `NUS_NOTIFY: Uuid`
- Produces: `pub fn write_chunk_size(mtu: u16) -> usize`
- Produces (later in Task 2): `pub struct BleTransport`

- [ ] **Step 1: Add the optional `ble` feature and dependency**

In the workspace `Cargo.toml` add:

```toml
blec = "0.20"
uuid = "1"
```

In `crates/stomp-transport/Cargo.toml` add:

```toml
[features]
ble = ["dep:blec", "dep:tokio", "dep:uuid"]

[dependencies]
blec = { workspace = true, optional = true }
tokio = { version = "1", features = ["rt-multi-thread", "sync", "time"], optional = true }
uuid = { workspace = true, optional = true }
```

Note: `blec` 0.20 itself supplies `uuid`; the direct dependency is for the public constants.

- [ ] **Step 2: Write the failing chunking test**

Create `crates/stomp-transport/src/ble.rs` with the constants and a test module:

```rust
use uuid::{uuid, Uuid};

pub const NUS_SERVICE: Uuid = uuid!("6e400001-b5a3-f393-e0a9-e50e24dcca9e");
pub const NUS_WRITE: Uuid = uuid!("6e400002-b5a3-f393-e0a9-e50e24dcca9e");
pub const NUS_NOTIFY: Uuid = uuid!("6e400003-b5a3-f393-e0a9-e50e24dcca9e");

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn chunk_size_keeps_att_overhead_and_a_20_byte_floor() {
        assert_eq!(write_chunk_size(23), 20);
        assert_eq!(write_chunk_size(247), 244);
        assert_eq!(write_chunk_size(0), 20);
    }
}
```

- [ ] **Step 3: Run the test to verify it fails**

Run: `cargo test -p stomp-transport --features ble write_chunk_size`
Expected: FAIL — `write_chunk_size` is not defined.

- [ ] **Step 4: Implement the helper and wire the module**

Add to `ble.rs`:

```rust
/// ATT writes carry a 3-byte header; the BLE minimum payload is 20 bytes.
pub fn write_chunk_size(mtu: u16) -> usize {
    usize::from(mtu.saturating_sub(3)).max(20)
}
```

Add to `lib.rs`:

```rust
#[cfg(feature = "ble")]
pub mod ble;
#[cfg(feature = "ble")]
pub use ble::{BleTransport, NUS_NOTIFY, NUS_SERVICE, NUS_WRITE};
```

(The `BleTransport` re-export is added properly in Task 2; comment it out or add a placeholder only if the test build requires it.)

- [ ] **Step 5: Run the test to verify it passes**

Run: `cargo test -p stomp-transport --features ble write_chunk_size`
Expected: PASS.

- [ ] **Step 6: Commit**

```bash
git add Cargo.toml crates/stomp-transport/Cargo.toml crates/stomp-transport/src/ble.rs crates/stomp-transport/src/lib.rs
git commit -m "feat(transport): scaffold BLE feature and MTU chunking"
```

---

### Task 2: `BleTransport` with notification reassembly and fake-link tests

**Files:**
- Modify: `crates/stomp-transport/src/ble.rs`
- Modify: `crates/stomp-transport/src/lib.rs`
- Test: `crates/stomp-transport/src/ble.rs` (`#[cfg(test)] mod tests`)

**Interfaces:**
- Consumes: `write_chunk_size`, NUS constants
- Produces: `pub struct BleTransport` implementing `crate::Transport`
- Produces: `pub fn new(address: impl Into<String>, name: Option<String>) -> Self`
- Produces (crate-private): `trait BleLink`, `enum BleEvent`

- [ ] **Step 1: Write the failing transport tests**

Add a fake link and these tests:

```rust
#[derive(Default)]
struct FakeLink {
    mtu: u16,
    writes: Vec<Vec<u8>>,
    events: Option<std::sync::mpsc::Sender<BleEvent>>,
    disconnected: bool,
}

impl BleLink for FakeLink {
    fn connect(&mut self, events: std::sync::mpsc::Sender<BleEvent>) -> Result<u16> {
        self.events = Some(events);
        Ok(self.mtu)
    }
    fn subscribe(&mut self) -> Result<()> { Ok(()) }
    fn write(&mut self, bytes: &[u8]) -> Result<()> {
        self.writes.push(bytes.to_vec());
        Ok(())
    }
    fn disconnect(&mut self) { self.disconnected = true; }
}

fn transport_with(link: FakeLink) -> BleTransport {
    BleTransport::with_link(Box::new(link), "AA:BB".into(), Some("Pedal".into()))
}

#[test]
fn writes_are_split_to_the_mtu() {
    let mut transport = transport_with(FakeLink { mtu: 23, ..FakeLink::default() });
    transport.open().unwrap();
    transport.write_all(&[7u8; 45]).unwrap();
    let link = transport.fake_link_for_test();
    assert_eq!(link.writes, vec![vec![7; 20], vec![7; 20], vec![7; 5]]);
}

#[test]
fn reads_join_notifications_and_preserve_partial_frames() {
    let mut transport = transport_with(FakeLink { mtu: 247, ..FakeLink::default() });
    transport.open().unwrap();
    let tx = transport.events_for_test();
    tx.send(BleEvent::Data(b"root\\x:\\{\"v\"".to_vec())).unwrap();
    tx.send(BleEvent::Data(b"alu\":1}\r\n\0".to_vec())).unwrap();
    let mut buffer = [0u8; 64];
    let first = transport.read(&mut buffer, Duration::from_millis(50)).unwrap();
    assert_eq!(&buffer[..first], b"root\\x:\\{\"v\"");
    let second = transport.read(&mut buffer, Duration::from_millis(50)).unwrap();
    assert_eq!(&buffer[..second], b"alu\":1}\r\n\0");
}

#[test]
fn disconnect_event_maps_to_connection_closed() {
    let mut transport = transport_with(FakeLink { mtu: 247, ..FakeLink::default() });
    transport.open().unwrap();
    transport
        .events_for_test()
        .send(BleEvent::Disconnected)
        .unwrap();
    let mut buffer = [0u8; 8];
    assert!(matches!(
        transport.read(&mut buffer, Duration::from_millis(50)),
        Err(ProtocolError::ConnectionClosed)
    ));
}
```

Note: `FakeLink::connect` must keep a clone of the event sender so tests can push events. Expose a test-only `events_for_test()` and `fake_link_for_test()` from `BleTransport` under `#[cfg(test)]`.

- [ ] **Step 2: Run the tests to verify they fail**

Run: `cargo test -p stomp-transport --features ble ble::tests`
Expected: FAIL — `BleTransport` and `BleLink` do not exist.

- [ ] **Step 3: Implement the transport**

Create these types in `ble.rs`:

```rust
pub enum BleEvent { Data(Vec<u8>), Disconnected }

trait BleLink: Send {
    fn connect(&mut self, events: std::sync::mpsc::Sender<BleEvent>) -> crate::Result<u16>;
    fn subscribe(&mut self) -> crate::Result<()>;
    fn write(&mut self, bytes: &[u8]) -> crate::Result<()>;
    fn disconnect(&mut self);
}

pub struct BleTransport {
    address: String,
    name: Option<String>,
    link: Option<Box<dyn BleLink>>,
    events: Option<std::sync::mpsc::Receiver<BleEvent>>,
    event_tx: Option<std::sync::mpsc::Sender<BleEvent>>,
    mtu: u16,
    pending: std::collections::VecDeque<u8>,
    #[cfg(test)]
    fake_writes: Option<Vec<Vec<u8>>>,
}
```

Behavior:
- `open`: create channel, call `link.connect(tx.clone())`, store mtu, call `link.subscribe()`.
- `write_all`: `for chunk in bytes.chunks(write_chunk_size(self.mtu)) { link.write(chunk)?; }`.
- `read(buffer, timeout)`:
  1. Drain `pending` into `buffer` first.
  2. If still empty, `events.recv_timeout(timeout)`.
  3. `Data(bytes)` → append to `pending` (or copy directly), `Disconnected` → `Err(ProtocolError::ConnectionClosed)`, timeout → `Ok(0)`.
  4. Never split bytes across a buffer smaller than the notification; keep the remainder in `pending`.
- `close`: `link.disconnect()`, drop link and channels.
- `description`: `format!("BLE · {}", self.name.as_deref().unwrap_or(&self.address))`.

- [ ] **Step 4: Implement the real `BlecLink`**

Add a private `BlecLink` holding the address. Use a crate-level runtime:

```rust
fn runtime() -> &'static tokio::runtime::Runtime {
    static RT: std::sync::OnceLock<tokio::runtime::Runtime> = std::sync::OnceLock::new();
    RT.get_or_init(|| {
        tokio::runtime::Builder::new_multi_thread()
            .worker_threads(2)
            .enable_all()
            .build()
            .expect("BLE runtime")
    })
}
```

`connect`:
1. `runtime().block_on(blec::init()).map_err(map_blec_error)?;`
2. `let handler = blec::get_handler().map_err(map_blec_error)?;`
3. `runtime().block_on(handler.connect(&address, OnDisconnectHandler::from_sync(move || { let _ = tx.send(BleEvent::Disconnected); }), false))?;`
4. Return `runtime().block_on(handler.device_mtu(&address)).map_err(map_blec_error)?`.

`subscribe`: `handler.subscribe_to(&address, NUS_NOTIFY, Some(NUS_SERVICE), move |data: Vec<u8>| { let _ = tx.send(BleEvent::Data(data)); })`.

`write`: `runtime().block_on(handler.send_data_to(&address, NUS_WRITE, Some(NUS_SERVICE), bytes, WriteType::WithResponse))`.

`disconnect`: `let _ = runtime().block_on(handler.disconnect_device(&address));`.

`map_blec_error`: `ProtocolError::Io(format!("Bluetooth: {error}"))`, except `blec::Error::NoAdapters` → `ProtocolError::Unsupported("no Bluetooth adapter is available".into())`.

- [ ] **Step 5: Run the tests to verify they pass**

Run: `cargo test -p stomp-transport --features ble`
Expected: PASS for the chunking, split-notification, write-splitting, and disconnect tests.

- [ ] **Step 6: Commit**

```bash
git add crates/stomp-transport/src/ble.rs crates/stomp-transport/src/lib.rs
git commit -m "feat(transport): implement BLE transport over Nordic UART"
```

---

### Task 3: Bluetooth status and scanning API

**Files:**
- Modify: `crates/stomp-transport/src/ble.rs`
- Modify: `crates/stomp-transport/src/lib.rs`
- Test: `crates/stomp-transport/src/ble.rs`

**Interfaces:**
- Produces: `pub struct BluetoothStatus { pub available: bool, pub state: BluetoothState, pub message: Option<String> }`
- Produces: `pub enum BluetoothState { Ready, Off, PermissionDenied, Starting, Unavailable }` serialized lowercase snake_case
- Produces: `pub struct BleDeviceInfo { pub address: String, pub name: String, pub rssi: Option<i16> }`
- Produces: `pub fn bluetooth_status(ask: bool) -> BluetoothStatus`
- Produces: `pub fn scan_bluetooth(timeout: Duration) -> crate::Result<Vec<BleDeviceInfo>>`

- [ ] **Step 1: Write failing status-mapping tests**

Factor the mapping into a pure function so it can be tested without hardware:

```rust
#[test]
fn no_adapter_maps_to_unavailable() {
    let status = status_from_init(&Err(blec::Error::NoAdapters), false);
    assert!(!status.available);
    assert_eq!(status.state, BluetoothState::Unavailable);
}

#[test]
fn denied_permission_keeps_bluetooth_visible() {
    let status = status_from_parts(false, true, None);
    assert!(status.available);
    assert_eq!(status.state, BluetoothState::PermissionDenied);
}

#[test]
fn powered_off_adapter_keeps_bluetooth_visible() {
    let status = status_from_parts(true, true, Some(blec::models::AdapterState::Off));
    assert!(status.available);
    assert_eq!(status.state, BluetoothState::Off);
}
```

- [ ] **Step 2: Run the tests to verify they fail**

Run: `cargo test -p stomp-transport --features ble status_`
Expected: FAIL — status types/functions are missing.

- [ ] **Step 3: Implement status**

Use `#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)] #[serde(rename_all = "snake_case")]` on `BluetoothState`.

`bluetooth_status(ask)`:
1. Off Android, `blec::check_permissions(false)` is always true.
2. On Android, if `ask`, call `runtime().block_on(blec::check_permissions(true))`; else `check_permissions(false)`. If false → `permission_denied`, `available=true` (do not initialize).
3. Initialize with a helper `ensure_handler(Duration::from_secs(5))`:
   - `#[cfg(not(target_os = "android"))]`: `runtime().block_on(blec::init())`.
   - `#[cfg(target_os = "android")]`: poll `blec::get_handler()` every 100 ms until the plugin has initialized it; do not call `blec::init()` directly before the plugin.
   - Map `NoAdapters` → `unavailable`.
4. `AdapterState::On` → `ready`; `Off` → `off`; `Unknown` after a successful init → `ready` (some platforms cannot report power state) unless a message is needed.
5. `Starting` when the handler is not ready before the timeout.

- [ ] **Step 4: Implement scanning**

`scan_bluetooth(timeout)`:
1. `ensure_handler(Duration::from_secs(5))?`.
2. Create a `tokio::sync::mpsc::channel(32)`.
3. `runtime().block_on(handler.discover(Some(tx), timeout.as_millis() as u64, ScanFilter::AnyService(vec![NUS_SERVICE]), false))`.
4. Receive updates until `Instant::now() >= deadline` (`timeout + 600 ms`) using `runtime().block_on(tokio::time::timeout(remaining, rx.recv()))`. Merge by address into a `BTreeMap<String, BleDeviceInfo>`.
5. If the map is empty, run one unfiltered scan with `ScanFilter::None` and keep devices whose `services` contains `NUS_SERVICE` or whose lowercase name contains `stomp`.
6. `let _ = runtime().block_on(handler.stop_scan());`
7. Sort by `(lowercase name, address)` and return.
8. Wrap `handler.discover` in `std::panic::catch_unwind(AssertUnwindSafe(...))` because blec documents a panic on adapter polling errors; map a panic to `ProtocolError::Io("Bluetooth scan failed")`.

- [ ] **Step 5: Run the tests to verify they pass**

Run: `cargo test -p stomp-transport --features ble`
Expected: PASS.

- [ ] **Step 6: Commit**

```bash
git add crates/stomp-transport/src/ble.rs crates/stomp-transport/src/lib.rs
git commit -m "feat(transport): report Bluetooth adapter state and scan results"
```

---

### Task 4: Device and actor integration

**Files:**
- Modify: `crates/stomp-device/Cargo.toml`
- Modify: `crates/stomp-device/src/device.rs`
- Modify: `apps/desktop/src-tauri/Cargo.toml`
- Modify: `apps/desktop/src-tauri/src/actor.rs`
- Test: `apps/desktop/src-tauri/src/actor.rs` (`#[cfg(test)] mod tests`)

**Interfaces:**
- Consumes: `BleTransport`, `scan_bluetooth`, `bluetooth_status`
- Produces: `Device::ble(address: impl Into<String>) -> Device`
- Produces: `Target::Ble { address: String }`

- [ ] **Step 1: Write the failing target parsing test**

Add to the actor test module:

```rust
#[test]
fn parses_ble_targets() {
    let ble = Target::parse("ble:AA:BB:CC:DD:EE:FF").unwrap();
    assert!(matches!(ble, Target::Ble { ref address } if address == "AA:BB:CC:DD:EE:FF"));
    assert_eq!(ble.label(), "ble:AA:BB:CC:DD:EE:FF");
}
```

- [ ] **Step 2: Run the test to verify it fails**

Run: `cargo test -p stompstation-desktop parses_ble_targets`
Expected: FAIL — `Target::Ble` does not exist.

- [ ] **Step 3: Implement `Device::ble`**

Add to `crates/stomp-device/Cargo.toml`:

```toml
[features]
ble = ["stomp-transport/ble"]
```

Add to `device.rs` imports:

```rust
#[cfg(feature = "ble")]
use stomp_transport::BleTransport;
```

Add:

```rust
#[cfg(feature = "ble")]
pub fn ble(address: impl Into<String>) -> Self {
    let address = address.into();
    let mut device = Self::new(BleTransport::new(address.clone(), None));
    device.address = format!("ble:{address}");
    device
}
```

Enable the feature in both target sections of `apps/desktop/src-tauri/Cargo.toml`:

```toml
stomp-transport = { path = "../../../crates/stomp-transport", features = ["mdns", "ble"] }
stomp-device = { path = "../../../crates/stomp-device", features = ["ble"] }
```

Keep the existing Android `default-features = false` flags.

- [ ] **Step 4: Implement `Target::Ble`**

Add the variant and handle it in `parse`, `open`, and `label`:

```rust
Ble { address: String },
```

```rust
if let Some(address) = address.strip_prefix("ble:") {
    if address.is_empty() {
        return Err(IpcError::from(ProtocolError::InvalidRequest(
            "Bluetooth address is empty".into(),
        )));
    }
    return Ok(Self::Ble { address: address.to_string() });
}
```

`open` → `Device::ble(address.clone())`; `label` → `format!("ble:{address}")`.

- [ ] **Step 5: Add BLE to auto-connect**

After the serial loop in `Actor::auto_connect`, add:

```rust
let status = stomp_transport::bluetooth_status(false);
if status.available {
    if let Ok(devices) = stomp_transport::scan_bluetooth(Duration::from_secs(3)) {
        for found in devices {
            let target = Target::Ble { address: found.address.clone() };
            match open_target(&target, password.as_deref()) {
                Ok((device, info)) => {
                    self.last_password = if info.auth.authenticated { password.clone() } else { None };
                    self.install(device, info.clone(), target);
                    return Ok(info);
                }
                Err(error) => {
                    last_error = Some(format!("BLE {} ({})", found.name, error.message));
                }
            }
        }
    }
}
```

Guard this block with `#[cfg(feature = "ble")]` only if a platform builds the desktop crate without the transport feature; otherwise leave it unconditional.

Update the no-device messages:
- desktop: `"No StompStation found over Wi-Fi, USB, or Bluetooth (...)"`
- mobile: `"No StompStation found over Wi-Fi or Bluetooth."`

- [ ] **Step 6: Run the tests**

Run: `cargo test -p stompstation-desktop` and `cargo test -p stomp-device --features ble`.
Expected: PASS.

- [ ] **Step 7: Commit**

```bash
git add crates/stomp-device/Cargo.toml crates/stomp-device/src/device.rs apps/desktop/src-tauri/Cargo.toml apps/desktop/src-tauri/src/actor.rs
git commit -m "feat(device): add BLE targets and auto-connect"
```

---

### Task 5: Tauri commands and platform setup

**Files:**
- Modify: `apps/desktop/src-tauri/src/commands.rs`
- Modify: `apps/desktop/src-tauri/src/lib.rs`
- Modify: `apps/desktop/src-tauri/Info.plist`
- Modify: `apps/desktop/src-tauri/gen/android/app/src/main/AndroidManifest.xml`
- Modify: `apps/desktop/src-tauri/tauri.conf.json`
- Modify: `.github/workflows/build.yml`
- Modify: `docs/DEVELOPMENT.md`
- Test: `cargo check -p stompstation-desktop`

**Interfaces:**
- Produces commands: `get_bluetooth_status(ask: Option<bool>) -> BluetoothStatus`
- Produces command: `scan_bluetooth() -> IpcResult<Vec<BleDeviceInfo>>`
- Registers `tauri-plugin-blec` on Android only.

- [ ] **Step 1: Add the commands**

In `commands.rs`:

```rust
#[tauri::command]
pub async fn get_bluetooth_status(ask: Option<bool>) -> stomp_transport::BluetoothStatus {
    tauri::async_runtime::spawn_blocking(move || {
        stomp_transport::bluetooth_status(ask.unwrap_or(false))
    })
    .await
    .unwrap_or_else(|error| stomp_transport::BluetoothStatus {
        available: false,
        state: stomp_transport::BluetoothState::Unavailable,
        message: Some(format!("Bluetooth status worker failed: {error}")),
    })
}

#[tauri::command]
pub async fn scan_bluetooth() -> IpcResult<Vec<stomp_transport::BleDeviceInfo>> {
    tauri::async_runtime::spawn_blocking(|| {
        stomp_transport::scan_bluetooth(std::time::Duration::from_secs(4))
    })
    .await
    .map_err(|error| IpcError::internal(format!("Bluetooth scan worker failed: {error}")))?
    .map_err(IpcError::from)
}
```

Register both in `lib.rs`'s `generate_handler!` after `discover_wifi`.

- [ ] **Step 2: Register the Android plugin**

In `apps/desktop/src-tauri/Cargo.toml` add under the Android target dependency section:

```toml
tauri-plugin-blec = "0.20"
```

In `lib.rs`, build the builder before chaining:

```rust
let mut builder = tauri::Builder::default()
    .plugin(tauri_plugin_dialog::init())
    .plugin(/* existing opener plugin */);
#[cfg(target_os = "android")]
{
    builder = builder.plugin(tauri_plugin_blec::init());
}
builder
    .manage(state)
    // existing setup and invoke_handler
```

Keep desktop free of the plugin so `blec` initializes lazily from the transport.

- [ ] **Step 3: Add platform metadata**

`Info.plist`:

```xml
<key>NSBluetoothAlwaysUsageDescription</key>
<string>StompStation uses Bluetooth to connect to your StompStation PRO pedal.</string>
<key>NSBluetoothPeripheralUsageDescription</key>
<string>StompStation uses Bluetooth to connect to your StompStation PRO pedal.</string>
```

`AndroidManifest.xml`: add `xmlns:tools="http://schemas.android.com/tools"` to `<manifest>` and:

```xml
<!-- The app works over Wi-Fi/USB without Bluetooth hardware. -->
<uses-feature
    android:name="android.hardware.bluetooth_le"
    android:required="false"
    tools:replace="android:required" />
```

`tauri.conf.json` Linux deb depends add `"libdbus-1-3"`.

- [ ] **Step 4: Update build prerequisites**

`.github/workflows/build.yml` Linux packages add `libdbus-1-dev`.
`docs/DEVELOPMENT.md` prerequisites add `libdbus-1-dev`.

- [ ] **Step 5: Verify**

Run:

```bash
cargo check -p stompstation-desktop
cargo check -p stompstation-desktop --target aarch64-linux-android
```

Expected: both pass. The Android check also proves the plugin resolves; the Gradle manifest check happens in Task 8.

- [ ] **Step 6: Commit**

```bash
git add apps/desktop/src-tauri/src/commands.rs apps/desktop/src-tauri/src/lib.rs apps/desktop/src-tauri/Cargo.toml apps/desktop/src-tauri/Info.plist apps/desktop/src-tauri/gen/android/app/src/main/AndroidManifest.xml apps/desktop/src-tauri/tauri.conf.json .github/workflows/build.yml docs/DEVELOPMENT.md
git commit -m "feat(app): expose Bluetooth commands and platform permissions"
```

---

### Task 6: Connection sheet Bluetooth transport

**Files:**
- Modify: `apps/desktop/ui/src/ipc/client.ts`
- Modify: `apps/desktop/ui/src/components/app/ConnectionSheet.tsx`
- Modify: `apps/desktop/ui/src/components/app/TitleBar.tsx`
- Test: `apps/desktop/ui/scripts/startup-smoke.mjs`

**Interfaces:**
- Consumes: `get_bluetooth_status`, `scan_bluetooth`
- Produces types: `BluetoothStatus`, `BleDevice`

- [ ] **Step 1: Add IPC types and calls**

In `client.ts`:

```ts
export type BluetoothState =
  | 'ready'
  | 'off'
  | 'permission_denied'
  | 'starting'
  | 'unavailable';

export interface BluetoothStatus {
  available: boolean;
  state: BluetoothState;
  message: string | null;
}

export interface BleDevice {
  address: string;
  name: string;
  rssi: number | null;
}
```

Add to `tauriClient`:

```ts
bluetoothStatus: (ask = false) =>
  invoke<BluetoothStatus>('get_bluetooth_status', { ask }),
scanBluetooth: () => invoke<BleDevice[]>('scan_bluetooth'),
```

- [ ] **Step 2: Extend the connection sheet**

- Change the transport union to `'usb' | 'network' | 'bluetooth'`.
- Add state for `bluetooth`, `bleDevices`, `scanningBluetooth`, and `bleAddress`.
- On open, if Tauri, call `bluetoothStatus()`; if `available`, call `scanBluetooth()` and store the result. Add `bluetooth` to the existing `Promise.allSettled` scan or run it sequentially after the status resolves.
- Render the Bluetooth segment only when `bluetooth?.available` is true. Keep USB desktop-only.
- Add a Bluetooth section:
  - `off`: message plus an **Enable** button calling `bluetoothStatus(true)` and rescanning.
  - `permission_denied`: message plus a **Grant permission** button.
  - `starting`: "Bluetooth is starting…" with a retry button.
  - `ready`: list `bleDevices` with name, address, RSSI; clicking sets `bleAddress`; a **Scan** button refreshes; an empty state explains that the pedal must be powered and Bluetooth-enabled.
- Connect target: `ble:${bleAddress}`.
- Update the hint and auto-search copy to mention Bluetooth.

- [ ] **Step 3: Abbreviate the BLE transport label**

In `TitleBar.tsx`, add to `shortTransport`:

```ts
.replace(/^BLE · /, 'BT · ')
```

- [ ] **Step 4: Update the startup smoke mock**

In `scripts/startup-smoke.mjs`, add to the mock `invoke`:

```js
if (command === 'get_bluetooth_status') {
  return mode === 'bluetooth'
    ? { available: true, state: 'ready', message: null }
    : { available: false, state: 'unavailable', message: null };
}
if (command === 'scan_bluetooth') {
  return mode === 'bluetooth'
    ? [{ address: 'AA:BB:CC:DD:EE:FF', name: 'StompStation PRO', rssi: -48 }]
    : [];
}
```

Add a `bluetooth` scenario that opens the sheet and asserts the Bluetooth segment appears; the `none` scenario asserts the segment is absent.

- [ ] **Step 5: Type-check and run smoke**

Run:

```bash
cd apps/desktop/ui
pnpm lint
pnpm build
pnpm test:startup
```

Expected: PASS, including the new Bluetooth visibility assertions.

- [ ] **Step 6: Commit**

```bash
git add apps/desktop/ui/src/ipc/client.ts apps/desktop/ui/src/components/app/ConnectionSheet.tsx apps/desktop/ui/src/components/app/TitleBar.tsx apps/desktop/ui/scripts/startup-smoke.mjs
git commit -m "feat(ui): add Bluetooth to the connection sheet"
```

---

### Task 7: Settings Bluetooth transport

**Files:**
- Modify: `apps/desktop/ui/src/features/settings/SettingsView.tsx`
- Test: `apps/desktop/ui/scripts/startup-smoke.mjs` (Settings scenario) or an existing UI smoke script.

**Interfaces:**
- Consumes: `BluetoothStatus`, `BleDevice`, `bluetoothStatus`, `scanBluetooth`, `connect("ble:...")`

- [ ] **Step 1: Add Bluetooth state and scanning**

- Add `'bluetooth'` to the local transport union.
- Add `bluetooth`, `bleDevices`, `bleAddress`, and `bleScanning` state.
- Extend `scanDevices` to fetch `bluetoothStatus()` and, when available, `scanBluetooth()`. Include Bluetooth counts in the notify message.
- On entering the connection section, keep the existing automatic scan; it now includes BLE.

- [ ] **Step 2: Render the segment and card**

- Render the segmented control when `!mobile || bluetooth?.available`; include the Bluetooth button only when available.
- Add a Bluetooth branch alongside USB/network:
  - Status-specific message and Enable/Grant/Retry action.
  - Device list with connect buttons using `connectTarget(\`ble:${device.address}\`)`.
  - A rescan button.
- Change the header chip from `mobile ? 'Wi-Fi' : 'USB preferred'` to reflect the active transport, e.g. `Bluetooth`, `Wi-Fi`, or `USB`.
- Keep the network card's empty-state copy accurate: it should mention USB only on desktop.

- [ ] **Step 3: Verify**

Run:

```bash
cd apps/desktop/ui
pnpm lint
pnpm build
pnpm test:startup
```

Expected: PASS. If a Settings smoke exists, run it; otherwise the startup smoke must still pass with the new mock commands.

- [ ] **Step 4: Commit**

```bash
git add apps/desktop/ui/src/features/settings/SettingsView.tsx
git commit -m "feat(ui): add Bluetooth to Settings connection controls"
```

---

### Task 8: Documentation, packaging checks, and full validation

**Files:**
- Modify: `README.md`
- Modify: `docs/ANDROID.md`
- Create: `docs/BLUETOOTH.md`
- Test: full build/test commands

**Interfaces:**
- None.

- [ ] **Step 1: Document Bluetooth**

`docs/BLUETOOTH.md` covers:
- NUS UUIDs and firmware provenance.
- Platform support and permission requirements.
- No-adapter behavior.
- Hardware validation checklist and known limitations.

Update `README.md` connection bullets and `docs/ANDROID.md` transport notes.

- [ ] **Step 2: Run the full Rust and UI checks**

```bash
cargo test --workspace
cargo check -p stompstation-desktop --target aarch64-linux-android
cd apps/desktop/ui && pnpm lint && pnpm test && pnpm build && pnpm test:startup
```

Expected: all pass. If the Android target toolchain is unavailable, record the skip and still run `cargo check -p stompstation-desktop`.

- [ ] **Step 3: Inspect the merged Android manifest**

After an Android build, verify:

```bash
grep -A3 'android.hardware.bluetooth_le' apps/desktop/src-tauri/gen/android/app/build/intermediates/merged_manifest/*/AndroidManifest.xml
```

Expected: `android:required="false"`, and `BLUETOOTH_SCAN`/`BLUETOOTH_CONNECT` present.

- [ ] **Step 4: Commit**

```bash
git add README.md docs/ANDROID.md docs/BLUETOOTH.md
git commit -m "docs: document Bluetooth transport and validation"
```

---

## Hardware validation (outside CI)

On each platform with a pedal:

1. Start with Bluetooth off. Confirm the Bluetooth entry is visible and shows the off state; enable it and rescan.
2. Connect over BLE, browse the board, change a parameter, switch presets, and disconnect/reconnect.
3. Upload a small NAM/IR. If throughput is poor, record it and evaluate `WithoutResponse` separately.
4. Test a password-protected pedal, including a wrong password.
5. Disable or remove the adapter, restart the app, and confirm no Bluetooth option appears and Wi-Fi/USB still work.
6. On Android, deny the Bluetooth permission and confirm the Grant action; grant it and scan.
