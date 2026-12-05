//! Bluetooth LE transport over the pedal's Nordic UART Service.

use std::collections::VecDeque;
use std::sync::mpsc::{Receiver, RecvTimeoutError, Sender};
use std::sync::OnceLock;
use std::time::Duration;
#[cfg(target_os = "android")]
use std::time::Instant;

use stomp_protocol::ProtocolError;
use uuid::{uuid, Uuid};

use crate::{Result, Transport};

pub const NUS_SERVICE: Uuid = uuid!("6e400001-b5a3-f393-e0a9-e50e24dcca9e");
pub const NUS_WRITE: Uuid = uuid!("6e400002-b5a3-f393-e0a9-e50e24dcca9e");
pub const NUS_NOTIFY: Uuid = uuid!("6e400003-b5a3-f393-e0a9-e50e24dcca9e");

/// ATT writes carry a 3-byte header; the BLE minimum payload is 20 bytes.
pub fn write_chunk_size(mtu: u16) -> usize {
    usize::from(mtu.saturating_sub(3)).max(20)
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
        link.subscribe()?;
        Ok(())
    }

    fn close(&mut self) {
        if let Some(link) = self.link.as_mut() {
            link.disconnect();
        }
        self.link = None;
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
                return Err(ProtocolError::Io(
                    "Bluetooth is still starting; retry in a moment".into(),
                ));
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
    fn chunk_size_keeps_att_overhead_and_a_20_byte_floor() {
        assert_eq!(write_chunk_size(23), 20);
        assert_eq!(write_chunk_size(247), 244);
        assert_eq!(write_chunk_size(0), 20);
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
}
