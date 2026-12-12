//! Bluetooth LE transport over the pedal's Nordic UART Service.

use std::collections::{BTreeMap, VecDeque};
use std::sync::mpsc::{Receiver, RecvTimeoutError, Sender};
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, Instant};

#[cfg(not(target_os = "android"))]
use btleplug::api::Manager as _;
use serde::Serialize;
use stomp_protocol::ProtocolError;
use uuid::{uuid, Uuid};

use crate::{Result, Transport};

pub const NUS_SERVICE: Uuid = uuid!("6e400001-b5a3-f393-e0a9-e50e24dcca9e");
pub const NUS_WRITE: Uuid = uuid!("6e400002-b5a3-f393-e0a9-e50e24dcca9e");
pub const NUS_NOTIFY: Uuid = uuid!("6e400003-b5a3-f393-e0a9-e50e24dcca9e");

/// ATT writes carry a 3-byte header. A zero MTU means "not negotiated yet", so
/// keep the conservative 20-byte default; otherwise never exceed the payload.
pub fn write_chunk_size(mtu: u16) -> usize {
    if mtu == 0 {
        return 20;
    }
    usize::from(mtu.saturating_sub(3)).max(1)
}

const BLUETOOTH_STARTING_MESSAGE: &str = "Bluetooth is still starting; retry in a moment";

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum BluetoothState {
    Ready,
    Off,
    PermissionDenied,
    Starting,
    Unavailable,
}

#[derive(Debug, Clone, Serialize)]
pub struct BluetoothStatus {
    pub available: bool,
    pub state: BluetoothState,
    pub message: Option<String>,
    pub settings_available: bool,
}

fn make_status(available: bool, state: BluetoothState, message: Option<String>) -> BluetoothStatus {
    BluetoothStatus {
        available,
        state,
        message,
        settings_available: cfg!(any(target_os = "macos", target_os = "windows")),
    }
}

#[derive(Debug, Clone, Serialize)]
pub struct BleDeviceInfo {
    pub address: String,
    pub name: String,
    pub rssi: Option<i16>,
}

fn status_permission_denied() -> BluetoothStatus {
    make_status(
        true,
        BluetoothState::PermissionDenied,
        Some(
            "Bluetooth permission is required to scan for your pedal. Grant it and try again."
                .into(),
        ),
    )
}

fn status_no_adapter() -> BluetoothStatus {
    make_status(
        false,
        BluetoothState::Unavailable,
        Some("No Bluetooth adapter was found on this device.".into()),
    )
}

fn status_for_adapter(state: blec::models::AdapterState) -> BluetoothStatus {
    match state {
        blec::models::AdapterState::Off => make_status(
            true,
            BluetoothState::Off,
            Some("Bluetooth is off. Turn it on, then retry the scan.".into()),
        ),
        blec::models::AdapterState::On => make_status(true, BluetoothState::Ready, None),
        // Android returns Unknown when there is no BluetoothAdapter at all.
        // Desktop backends use Unknown for "adapter exists but state cannot
        // be read", which on macOS commonly means denied authorization. Keep
        // it visible with a retry path rather than hiding a working adapter.
        blec::models::AdapterState::Unknown => {
            #[cfg(target_os = "android")]
            {
                status_no_adapter()
            }
            #[cfg(not(target_os = "android"))]
            {
                make_status(
                    true,
                    BluetoothState::Off,
                    Some(
                        "Bluetooth is off or access is blocked. Turn it on or allow Bluetooth \
                         in system settings, then retry."
                            .into(),
                    ),
                )
            }
        }
    }
}

fn status_for_error(error: ProtocolError) -> BluetoothStatus {
    match &error {
        ProtocolError::Unsupported(_) => {
            make_status(false, BluetoothState::Unavailable, Some(error.to_string()))
        }
        ProtocolError::Io(message) if message == BLUETOOTH_STARTING_MESSAGE => {
            make_status(true, BluetoothState::Starting, Some(message.clone()))
        }
        _ => make_status(false, BluetoothState::Unavailable, Some(error.to_string())),
    }
}

/// Reports whether Bluetooth should appear in the UI and whether it can scan now.
///
/// `ask` requests Android runtime permissions when they are missing. Off
/// Android it is ignored.
pub fn bluetooth_status(ask: bool) -> BluetoothStatus {
    #[cfg(not(target_os = "android"))]
    if !adapter_present() {
        return status_no_adapter();
    }

    // On Android the Tauri plugin initializes `blec` after RunEvent::Ready.
    // Return a fast `starting` status so the UI can show Bluetooth and poll,
    // instead of blocking the connection sheet for five seconds.
    let wait = if cfg!(target_os = "android") {
        Duration::from_millis(1_200)
    } else {
        Duration::from_secs(5)
    };
    let handler = match ensure_handler(wait) {
        Ok(handler) => handler,
        Err(error) => return status_for_error(error),
    };
    let permitted = runtime()
        .block_on(blec::check_permissions(ask))
        .unwrap_or(false);
    if !permitted {
        return status_permission_denied();
    }
    let adapter = runtime().block_on(handler.get_adapter_state());
    if ask && matches!(adapter, blec::models::AdapterState::Off) {
        let _ = runtime().block_on(blec::enable_bluetooth());
    }
    status_for_adapter(adapter)
}

/// Scans for pedals advertising the Nordic UART Service, with a name-based
/// fallback for firmware whose advertisement omits the service UUID.
pub fn scan_bluetooth(timeout: Duration) -> Result<Vec<BleDeviceInfo>> {
    static SCAN_LOCK: Mutex<()> = Mutex::new(());
    let _guard = SCAN_LOCK
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner());
    let handler = ensure_handler(Duration::from_secs(12))?;
    let found = scan_once(
        handler,
        timeout,
        blec::models::ScanFilter::AnyService(vec![NUS_SERVICE]),
    )?;
    if !found.is_empty() {
        return Ok(sort_devices(found));
    }

    let fallback = scan_once(handler, timeout, blec::models::ScanFilter::None)?;
    let filtered = fallback
        .into_iter()
        .filter(|device| {
            device.services.contains(&NUS_SERVICE)
                || device.name.to_ascii_lowercase().contains("stomp")
        })
        .collect();
    Ok(sort_devices(filtered))
}

fn scan_once(
    handler: &'static blec::Handler,
    timeout: Duration,
    filter: blec::models::ScanFilter,
) -> Result<Vec<blec::models::BleDevice>> {
    let (tx, mut rx) = tokio::sync::mpsc::channel(32);
    let duration_ms = timeout.as_millis() as u64;
    let started = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
        runtime().block_on(handler.discover(Some(tx), duration_ms, filter, false))
    }))
    .map_err(|_| ProtocolError::Io("Bluetooth scan failed".into()))?;
    started.map_err(map_blec_error)?;

    let deadline = Instant::now() + timeout + Duration::from_millis(600);
    let mut found = BTreeMap::new();
    loop {
        let now = Instant::now();
        if now >= deadline {
            break;
        }
        let remaining = deadline - now;
        let received =
            runtime().block_on(async { tokio::time::timeout(remaining, rx.recv()).await });
        match received {
            Ok(Some(devices)) => {
                for device in devices {
                    merge_device(&mut found, device);
                }
            }
            Ok(None) | Err(_) => break,
        }
    }
    let _ = runtime().block_on(handler.stop_scan());
    Ok(found.into_values().collect())
}

fn merge_device(
    found: &mut BTreeMap<String, blec::models::BleDevice>,
    device: blec::models::BleDevice,
) {
    found
        .entry(device.address.clone())
        .and_modify(|existing| {
            if existing.name.trim().is_empty() && !device.name.trim().is_empty() {
                existing.name = device.name.clone();
            }
            if device.rssi.is_some() {
                existing.rssi = device.rssi;
            }
            for service in &device.services {
                if !existing.services.contains(service) {
                    existing.services.push(*service);
                }
            }
        })
        .or_insert(device);
}

fn sort_devices(mut devices: Vec<blec::models::BleDevice>) -> Vec<BleDeviceInfo> {
    devices.sort_by(|a, b| {
        a.name
            .to_ascii_lowercase()
            .cmp(&b.name.to_ascii_lowercase())
            .then_with(|| a.address.cmp(&b.address))
    });
    devices
        .into_iter()
        .map(|device| BleDeviceInfo {
            address: device.address,
            name: if device.name.trim().is_empty() {
                "BLE device".to_string()
            } else {
                device.name
            },
            rssi: device.rssi,
        })
        .collect()
}

/// Events delivered by the platform BLE callback.
pub enum BleEvent {
    Data(Vec<u8>),
    Disconnected,
}

trait BleLink: Send {
    fn connect(&mut self, events: Sender<BleEvent>) -> Result<u16>;
    fn subscribe(&mut self) -> Result<()>;
    fn write(&mut self, bytes: &[u8]) -> Result<()>;
    fn disconnect(&mut self);
}

pub struct BleTransport {
    address: String,
    name: Option<String>,
    link: Option<Box<dyn BleLink>>,
    events: Option<Receiver<BleEvent>>,
    event_tx: Option<Sender<BleEvent>>,
    mtu: u16,
    pending: VecDeque<u8>,
}

impl BleTransport {
    pub fn new(address: impl Into<String>, name: Option<String>) -> Self {
        let address = address.into();
        Self {
            link: Some(Box::new(BlecLink {
                address: address.clone(),
                events: None,
            })),
            address,
            name,
            events: None,
            event_tx: None,
            mtu: 20,
            pending: VecDeque::new(),
        }
    }

    #[cfg(test)]
    fn with_link(link: Box<dyn BleLink>, address: String, name: Option<String>) -> Self {
        Self {
            address,
            name,
            link: Some(link),
            events: None,
            event_tx: None,
            mtu: 20,
            pending: VecDeque::new(),
        }
    }

    #[cfg(test)]
    fn events_for_test(&self) -> Sender<BleEvent> {
        self.event_tx.clone().expect("transport is open")
    }
}

impl Transport for BleTransport {
    fn description(&self) -> String {
        format!(
            "BLE · {}",
            self.name.as_deref().unwrap_or(self.address.as_str())
        )
    }

    fn open(&mut self) -> Result<()> {
        let (tx, rx) = std::sync::mpsc::channel();
        let link = self.link.as_mut().ok_or(ProtocolError::NotConnected)?;
        let mtu = link.connect(tx.clone())?;
        self.mtu = mtu;
        self.event_tx = Some(tx);
        self.events = Some(rx);
        if let Err(error) = link.subscribe() {
            link.disconnect();
            self.events = None;
            self.event_tx = None;
            return Err(error);
        }
        Ok(())
    }

    fn close(&mut self) {
        if let Some(link) = self.link.as_mut() {
            link.disconnect();
        }
        self.events = None;
        self.event_tx = None;
        self.pending.clear();
    }

    fn write_all(&mut self, bytes: &[u8]) -> Result<()> {
        let chunk_size = write_chunk_size(self.mtu);
        let link = self.link.as_mut().ok_or(ProtocolError::NotConnected)?;
        for chunk in bytes.chunks(chunk_size) {
            link.write(chunk)?;
        }
        Ok(())
    }

    fn read(&mut self, buffer: &mut [u8], timeout: Duration) -> Result<usize> {
        if buffer.is_empty() {
            return Ok(0);
        }
        if !self.pending.is_empty() {
            let count = self.pending.len().min(buffer.len());
            for slot in buffer.iter_mut().take(count) {
                *slot = self.pending.pop_front().unwrap();
            }
            return Ok(count);
        }
        let events = self.events.as_ref().ok_or(ProtocolError::NotConnected)?;
        match events.recv_timeout(timeout) {
            Ok(BleEvent::Data(bytes)) => {
                let count = bytes.len().min(buffer.len());
                buffer[..count].copy_from_slice(&bytes[..count]);
                self.pending.extend(&bytes[count..]);
                Ok(count)
            }
            Ok(BleEvent::Disconnected) => Err(ProtocolError::ConnectionClosed),
            Err(RecvTimeoutError::Timeout) => Ok(0),
            Err(RecvTimeoutError::Disconnected) => Err(ProtocolError::ConnectionClosed),
        }
    }
}

impl Drop for BleTransport {
    fn drop(&mut self) {
        if self.events.is_some() {
            self.close();
        }
    }
}

struct BlecLink {
    address: String,
    events: Option<Sender<BleEvent>>,
}
impl BleLink for BlecLink {
    fn connect(&mut self, events: Sender<BleEvent>) -> Result<u16> {
        self.events = Some(events.clone());
        let handler = ensure_handler(Duration::from_secs(5))?;
        let address = self.address.clone();
        let disconnect_events = events;
        runtime()
            .block_on(handler.connect(
                &address,
                blec::OnDisconnectHandler::from_sync(move || {
                    let _ = disconnect_events.send(BleEvent::Disconnected);
                }),
                false,
            ))
            .map_err(map_blec_error)?;
        runtime()
            .block_on(handler.device_mtu(&address))
            .map_err(map_blec_error)
    }

    fn subscribe(&mut self) -> Result<()> {
        let handler = blec::get_handler().map_err(map_blec_error)?;
        let events = self.events.clone().ok_or(ProtocolError::NotConnected)?;
        runtime()
            .block_on(handler.subscribe_to(
                &self.address,
                NUS_NOTIFY,
                Some(NUS_SERVICE),
                move |data: Vec<u8>| {
                    let _ = events.send(BleEvent::Data(data));
                },
            ))
            .map_err(map_blec_error)
    }

    fn write(&mut self, bytes: &[u8]) -> Result<()> {
        let handler = blec::get_handler().map_err(map_blec_error)?;
        runtime()
            .block_on(handler.send_data_to(
                &self.address,
                NUS_WRITE,
                Some(NUS_SERVICE),
                bytes,
                blec::models::WriteType::WithResponse,
            ))
            .map_err(map_blec_error)
    }

    fn disconnect(&mut self) {
        if let Ok(handler) = blec::get_handler() {
            let _ = runtime().block_on(handler.disconnect_device(&self.address));
        }
    }
}

fn runtime() -> &'static tokio::runtime::Runtime {
    static RUNTIME: OnceLock<tokio::runtime::Runtime> = OnceLock::new();
    RUNTIME.get_or_init(|| {
        tokio::runtime::Builder::new_multi_thread()
            .worker_threads(2)
            .enable_all()
            .build()
            .expect("BLE runtime")
    })
}

#[cfg(not(target_os = "android"))]
fn adapter_present() -> bool {
    runtime().block_on(async {
        match btleplug::platform::Manager::new().await {
            Ok(manager) => manager
                .adapters()
                .await
                .map(|adapters| !adapters.is_empty())
                .unwrap_or(false),
            Err(_) => false,
        }
    })
}

fn ensure_handler(timeout: Duration) -> Result<&'static blec::Handler> {
    if let Ok(handler) = blec::get_handler() {
        return Ok(handler);
    }

    #[cfg(not(target_os = "android"))]
    {
        let _ = timeout;
        runtime().block_on(blec::init()).map_err(map_blec_error)?;
        blec::get_handler().map_err(map_blec_error)
    }

    #[cfg(target_os = "android")]
    {
        let deadline = Instant::now() + timeout;
        loop {
            if let Ok(handler) = blec::get_handler() {
                return Ok(handler);
            }
            if Instant::now() >= deadline {
                return Err(ProtocolError::Io(BLUETOOTH_STARTING_MESSAGE.into()));
            }
            std::thread::sleep(Duration::from_millis(100));
        }
    }
}

fn map_blec_error(error: blec::Error) -> ProtocolError {
    match error {
        blec::Error::NoAdapters => {
            ProtocolError::Unsupported("no Bluetooth adapter is available".into())
        }
        other => ProtocolError::Io(format!("Bluetooth: {other}")),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::{Arc, Mutex};

    #[derive(Default)]
    struct FakeState {
        mtu: u16,
        writes: Vec<Vec<u8>>,
        events: Option<Sender<BleEvent>>,
        disconnected: bool,
    }

    struct FakeLink {
        state: Arc<Mutex<FakeState>>,
    }

    impl BleLink for FakeLink {
        fn connect(&mut self, events: Sender<BleEvent>) -> Result<u16> {
            let mut state = self.state.lock().unwrap();
            state.events = Some(events);
            Ok(state.mtu)
        }

        fn subscribe(&mut self) -> Result<()> {
            Ok(())
        }

        fn write(&mut self, bytes: &[u8]) -> Result<()> {
            self.state.lock().unwrap().writes.push(bytes.to_vec());
            Ok(())
        }

        fn disconnect(&mut self) {
            self.state.lock().unwrap().disconnected = true;
        }
    }

    fn transport_with(mtu: u16) -> (BleTransport, Arc<Mutex<FakeState>>) {
        let state = Arc::new(Mutex::new(FakeState {
            mtu,
            ..FakeState::default()
        }));
        let transport = BleTransport::with_link(
            Box::new(FakeLink {
                state: state.clone(),
            }),
            "AA:BB".into(),
            Some("Pedal".into()),
        );
        (transport, state)
    }

    #[test]
    fn chunk_size_keeps_att_overhead_and_a_20_byte_default() {
        assert_eq!(write_chunk_size(0), 20);
        assert_eq!(write_chunk_size(21), 18);
        assert_eq!(write_chunk_size(22), 19);
        assert_eq!(write_chunk_size(23), 20);
        assert_eq!(write_chunk_size(247), 244);
    }

    #[test]
    fn writes_are_split_to_the_mtu() {
        let (mut transport, state) = transport_with(23);
        transport.open().unwrap();
        transport.write_all(&[7u8; 45]).unwrap();
        assert_eq!(
            state.lock().unwrap().writes,
            vec![vec![7; 20], vec![7; 20], vec![7; 5]]
        );
    }

    #[test]
    fn reads_join_notifications_and_preserve_partial_frames() {
        let (mut transport, _state) = transport_with(247);
        transport.open().unwrap();
        let events = transport.events_for_test();
        events
            .send(BleEvent::Data(br#"root\x:{"v"#.to_vec()))
            .unwrap();
        events
            .send(BleEvent::Data(b"alu\":1}\r\n\0".to_vec()))
            .unwrap();
        let mut buffer = [0u8; 64];
        let first = transport
            .read(&mut buffer, Duration::from_millis(50))
            .unwrap();
        assert_eq!(&buffer[..first], br#"root\x:{"v"#);
        let second = transport
            .read(&mut buffer, Duration::from_millis(50))
            .unwrap();
        assert_eq!(&buffer[..second], b"alu\":1}\r\n\0");
    }

    #[test]
    fn oversized_notification_keeps_the_remainder_for_the_next_read() {
        let (mut transport, _state) = transport_with(247);
        transport.open().unwrap();
        transport
            .events_for_test()
            .send(BleEvent::Data(b"abcdef".to_vec()))
            .unwrap();
        let mut buffer = [0u8; 4];
        assert_eq!(
            transport
                .read(&mut buffer, Duration::from_millis(50))
                .unwrap(),
            4
        );
        assert_eq!(&buffer, b"abcd");
        assert_eq!(
            transport
                .read(&mut buffer, Duration::from_millis(50))
                .unwrap(),
            2
        );
        assert_eq!(&buffer[..2], b"ef");
    }

    #[test]
    fn disconnect_event_maps_to_connection_closed() {
        let (mut transport, _state) = transport_with(247);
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

    #[test]
    fn description_prefers_the_device_name() {
        let (transport, _state) = transport_with(247);
        assert_eq!(transport.description(), "BLE · Pedal");
    }

    #[test]
    fn transport_can_reopen_after_close() {
        let (mut transport, state) = transport_with(23);
        transport.open().unwrap();
        transport.close();
        transport.open().unwrap();
        transport.write_all(b"ok").unwrap();
        assert_eq!(state.lock().unwrap().writes, vec![b"ok".to_vec()]);
    }

    #[test]
    fn no_adapter_maps_to_unavailable() {
        let status = status_for_error(ProtocolError::Unsupported("no Bluetooth adapter".into()));
        assert!(!status.available);
        assert_eq!(status.state, BluetoothState::Unavailable);
    }

    #[test]
    fn denied_permission_keeps_bluetooth_visible() {
        let status = status_permission_denied();
        assert!(status.available);
        assert_eq!(status.state, BluetoothState::PermissionDenied);
    }

    #[test]
    fn powered_off_adapter_keeps_bluetooth_visible() {
        let status = status_for_adapter(blec::models::AdapterState::Off);
        assert!(status.available);
        assert_eq!(status.state, BluetoothState::Off);
    }

    #[test]
    fn ready_adapter_is_ready() {
        let status = status_for_adapter(blec::models::AdapterState::On);
        assert!(status.available);
        assert_eq!(status.state, BluetoothState::Ready);
    }

    #[cfg(not(target_os = "android"))]
    #[test]
    fn unknown_adapter_state_stays_visible_off_android() {
        let status = status_for_adapter(blec::models::AdapterState::Unknown);
        assert!(status.available);
        assert_eq!(status.state, BluetoothState::Off);
    }

    #[test]
    fn scan_bluetooth_works_from_plain_threads_and_concurrent_calls() {
        use blec::mock::{DeviceSpec, MockWorld, ServiceSpec};
        use btleplug::api::CharPropFlags;

        let world = MockWorld::global();
        let device = world.add_device(
            DeviceSpec::new([0xAA, 0xBB, 0xCC, 0xDD, 0xEE, 0x02])
                .name("StompStation PRO")
                .service(
                    ServiceSpec::new(NUS_SERVICE).characteristic(NUS_NOTIFY, CharPropFlags::NOTIFY),
                )
                .advertised_services(vec![NUS_SERVICE]),
        );
        let expected = device.address_string();
        let first = std::thread::spawn(|| scan_bluetooth(Duration::from_millis(150)));
        let second = std::thread::spawn(|| scan_bluetooth(Duration::from_millis(150)));
        for result in [first.join(), second.join()] {
            let found = result.expect("scan thread panicked").expect("scan failed");
            assert!(
                found.iter().any(|candidate| candidate.address == expected),
                "missing mock device in {found:?}"
            );
        }
    }

    fn mock_device(
        address: &str,
        name: &str,
        rssi: Option<i16>,
        services: Vec<Uuid>,
    ) -> blec::models::BleDevice {
        blec::models::BleDevice {
            address: address.into(),
            name: name.into(),
            is_connected: false,
            is_bonded: false,
            manufacturer_data: Default::default(),
            service_data: Default::default(),
            services,
            rssi,
            tx_power_level: None,
        }
    }

    #[test]
    fn merge_keeps_names_and_unions_partial_advertisements() {
        let other = Uuid::from_u128(0x1234);
        let mut found = BTreeMap::new();
        merge_device(
            &mut found,
            mock_device("AA:BB", "StompStation PRO", Some(-70), vec![NUS_SERVICE]),
        );
        merge_device(&mut found, mock_device("AA:BB", "", Some(-40), vec![other]));
        let merged = found.get("AA:BB").expect("device");
        assert_eq!(merged.name, "StompStation PRO");
        assert_eq!(merged.rssi, Some(-40));
        assert!(merged.services.contains(&NUS_SERVICE));
        assert!(merged.services.contains(&other));
    }

    #[test]
    fn starting_handler_is_visible_and_retryable() {
        let status = status_for_error(ProtocolError::Io(BLUETOOTH_STARTING_MESSAGE.into()));
        assert!(status.available);
        assert_eq!(status.state, BluetoothState::Starting);
    }
}
