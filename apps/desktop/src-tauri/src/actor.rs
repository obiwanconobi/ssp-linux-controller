//! Single-owner device actor.
//!
//! All transport work runs on one thread. Commands arrive through a queue,
//! polling and reconnect backoff run from the same scheduler, and every write
//! carries the connection generation it was issued against. A write queued
//! before a disconnect or reconnect is rejected instead of being applied to a
//! fresh connection.

use std::sync::atomic::{AtomicBool, AtomicU64, AtomicUsize, Ordering};
use std::sync::mpsc::{self, Receiver, RecvTimeoutError, Sender};
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::{Duration, Instant};

use serde::Serialize;
use serde_json::Value;
use stomp_device::{
    midi::MidiPcMapApplyResult, parse_host_port, AuthStatus, ChainEdit, ConnectionInfo, Device,
    DeviceSnapshot, UploadProgress, WifiStatus,
};
use stomp_protocol::editor::BlockEditor;
use stomp_protocol::ProtocolError;
use stomp_protocol::TUNER_ON_PATH;
use stomp_upload::{PreparedUpload, UploadKind};
use tauri::{AppHandle, Emitter};
use tokio::sync::oneshot;

use crate::commands::{
    read_tuner, unavailable_tuner, DownloadCompletion, DownloadFile, DownloadProgressEvent,
    ExportCompletion, ImportCompletion, TunerView, UploadCompletion, UploadProgressEvent,
};
use crate::error::{IpcError, IpcResult};

const POLL_INTERVAL: Duration = Duration::from_millis(500);
/// A hidden window still polls so a dropped link is detected and a remote
/// change is not missed, but no event it would ignore is emitted. The poll
/// slows from twice a second to once every five seconds, and a full browse
/// from every two seconds to every thirty.
const HIDDEN_POLL_INTERVAL: Duration = Duration::from_secs(5);
const HIDDEN_BROWSE_INTERVAL: Duration = Duration::from_secs(30);
/// Meter-only updates ride this event so the 500 ms poll never has to ship a
/// whole snapshot just to move the bars.
const METERS_EVENT: &str = "device://meters";
/// Sentinel `last_store_revision` that forces the next stamped snapshot to
/// bump. Used on (re)connect, where the new store may coincidentally carry the
/// same revision as the one it replaced.
const FORCE_REVISION: u64 = u64::MAX;
const NETWORK_BROWSE_INTERVAL: Duration = Duration::from_secs(2);
const WRITE_COOLDOWN: Duration = Duration::from_millis(250);
const DESTRUCTIVE_COOLDOWN: Duration = Duration::from_millis(750);
const UPLOAD_COOLDOWN: Duration = Duration::from_millis(900);
const MAX_BACKOFF: Duration = Duration::from_secs(30);
const AUTO_CONNECT_BUDGET: Duration = Duration::from_secs(20);
/// Non-fatal device event. The UI keeps the connection state on this channel;
/// `device://error` stays reserved for a real link loss.
const WARNING_EVENT: &str = "device://warning";
/// Link-loss event. The UI marks the device offline when it arrives.
const ERROR_EVENT: &str = "device://error";
/// How long to wait before retrying a tuner-off write the pedal ignored.
const TUNER_CLOSE_RETRY_DELAY: Duration = Duration::from_millis(80);
/// Tuner-off writes before the close is reported as stuck: the immediate write
/// plus one scheduled retry, the same pair the old in-line loop performed.
const TUNER_CLOSE_MAX_ATTEMPTS: u8 = 2;
/// Read-back timeout for the tuner enable flag while closing.
const TUNER_CLOSE_READ_TIMEOUT: Duration = Duration::from_millis(300);
/// Shown when the pedal keeps reporting the tuner on after every close write.
const TUNER_CLOSE_STUCK: &str =
    "the device still reports the tuner as ON; press a footswitch on the pedal to close it";

pub type Reply<T> = oneshot::Sender<IpcResult<T>>;

/// Read-only target metadata used to prepare an upload off the actor thread.
#[derive(Debug, Clone, Serialize)]
pub struct UploadTarget {
    pub names: Vec<String>,
    pub slot_size: usize,
}

#[derive(Debug, Clone, Serialize)]
pub struct ActorStatus {
    pub connected: bool,
    pub transport: String,
    pub address: String,
    pub reconnect_attempt: u32,
    pub retry_in_ms: Option<u64>,
    pub pending_writes: usize,
    pub last_error: Option<String>,
    pub requires_password: bool,
    pub authenticated: bool,
}

#[derive(Debug, Clone, Serialize)]
pub struct ActorDiagnostics {
    pub status: ActorStatus,
    pub snapshot: Option<DeviceSnapshot>,
}

pub enum ActorCommand {
    Connect {
        address: String,
        password: Option<String>,
        reply: Reply<ConnectionInfo>,
    },
    AutoConnect {
        password: Option<String>,
        reply: Reply<ConnectionInfo>,
    },
    Reconnect {
        reply: Reply<ConnectionInfo>,
    },
    SetPassword {
        password: Option<String>,
        reply: Reply<AuthStatus>,
    },
    Disconnect {
        reply: Reply<()>,
    },
    Snapshot {
        reply: Reply<DeviceSnapshot>,
    },
    Diagnostics {
        reply: Reply<ActorDiagnostics>,
    },
    Refresh {
        reply: Reply<DeviceSnapshot>,
    },
    /// The window was shown or hidden. Read-only: it only changes the polling
    /// cadence and never reaches the device.
    SetForeground {
        foreground: bool,
    },
    /// Android activity paused/resumed. Unlike a hidden desktop window, a
    /// paused activity performs no polling, browsing, or reconnects at all.
    SetPaused {
        paused: bool,
    },
    BlockEditor {
        path: String,
        reply: Reply<BlockEditor>,
    },
    SetValue {
        path: String,
        value: Value,
        reply: Reply<DeviceSnapshot>,
    },
    SetBlock {
        path: String,
        on: bool,
        reply: Reply<DeviceSnapshot>,
    },
    SetPreset {
        name: String,
        reply: Reply<DeviceSnapshot>,
    },
    SavePreset {
        name: Option<String>,
        reply: Reply<DeviceSnapshot>,
    },
    RenamePreset {
        old_name: String,
        new_name: String,
        reply: Reply<DeviceSnapshot>,
    },
    MovePreset {
        from: usize,
        to: usize,
        reply: Reply<DeviceSnapshot>,
    },
    MoveListItem {
        list_path: String,
        from: usize,
        to: usize,
        reply: Reply<DeviceSnapshot>,
    },
    EditChain {
        edit: ChainEdit,
        reply: Reply<DeviceSnapshot>,
    },
    SetMaster {
        control: String,
        value: f64,
        reply: Reply<DeviceSnapshot>,
    },
    SetInputGain {
        channel: u8,
        value: f64,
        reply: Reply<DeviceSnapshot>,
    },
    SetEqBand {
        index: usize,
        field: String,
        value: f64,
        reply: Reply<DeviceSnapshot>,
    },
    SetEqType {
        index: usize,
        value: String,
        reply: Reply<DeviceSnapshot>,
    },
    SetEqEnabled {
        enabled: bool,
        reply: Reply<DeviceSnapshot>,
    },
    SetAlias {
        alias: String,
        reply: Reply<DeviceSnapshot>,
    },
    SetMidiChannel {
        value: u8,
        reply: Reply<DeviceSnapshot>,
    },
    SetControllerSource {
        controller_path: String,
        source: String,
        reply: Reply<DeviceSnapshot>,
    },
    SetControllerAddress {
        controller_path: String,
        value: f64,
        reply: Reply<DeviceSnapshot>,
    },
    SetControllerLearn {
        controller_path: String,
        on: bool,
        reply: Reply<DeviceSnapshot>,
    },
    SetControllerLink {
        controller_path: String,
        slot: u8,
        target: Option<String>,
        reply: Reply<DeviceSnapshot>,
    },
    SetControllerRange {
        controller_path: String,
        slot: u8,
        min: f64,
        max: f64,
        reply: Reply<DeviceSnapshot>,
    },
    SetMidiPcMap {
        entries: Vec<usize>,
        expected_base: Option<Vec<usize>>,
        force: bool,
        reply: Reply<MidiPcMapApplyResult>,
    },
    WifiStatus {
        reply: Reply<WifiStatus>,
    },
    SetWifiCredentials {
        ssid: String,
        password: Option<String>,
        reply: Reply<WifiStatus>,
    },
    FactoryReset {
        reply: Reply<()>,
    },
    UploadTargetInfo {
        kind: UploadKind,
        target: String,
        reply: Reply<UploadTarget>,
    },
    BeginPreparedUpload {
        id: String,
        prepared: PreparedUpload,
        target: String,
        slot: Option<usize>,
        cancelled: bool,
        reply: Reply<UploadCompletion>,
    },
    DownloadListItem {
        id: String,
        list_path: String,
        index: usize,
        destination: String,
        overwrite: bool,
        reply: Reply<DownloadCompletion>,
    },
    ExportPreset {
        index: usize,
        destination: String,
        overwrite: bool,
        reply: Reply<ExportCompletion>,
    },
    PreflightPresetImport {
        bundle_path: String,
        target_slot: Option<usize>,
        reply: Reply<stomp_device::ImportPreflight>,
    },
    ImportPresetBundle {
        bundle_path: String,
        target_slot: usize,
        overwrite_preset: bool,
        overwrite_dependencies: bool,
        reply: Reply<ImportCompletion>,
    },
    RenameListItem {
        list_path: String,
        index: usize,
        new_name: String,
        reply: Reply<DeviceSnapshot>,
    },
    DeleteListItem {
        list_path: String,
        index: usize,
        reply: Reply<DeviceSnapshot>,
    },
    TunerOpen {
        reply: Reply<TunerView>,
    },
    TunerPoll {
        reply: Reply<TunerView>,
    },
    TunerClose {
        reply: Reply<()>,
    },
}

impl ActorCommand {
    fn is_write(&self) -> bool {
        // Deny by default: only the explicitly read-only commands below are
        // exempt from the hardware write guard. Anything not listed is a
        // write, so a new `ActorCommand` variant is guarded before anyone
        // classifies it. Keep this list exhaustive and intentionally small.
        !matches!(
            self,
            Self::Connect { .. }
                | Self::AutoConnect { .. }
                | Self::Reconnect { .. }
                | Self::SetPassword { .. }
                | Self::Disconnect { .. }
                | Self::Snapshot { .. }
                | Self::Diagnostics { .. }
                | Self::Refresh { .. }
                | Self::SetForeground { .. }
                | Self::SetPaused { .. }
                | Self::BlockEditor { .. }
                | Self::WifiStatus { .. }
                | Self::UploadTargetInfo { .. }
                | Self::PreflightPresetImport { .. }
                | Self::TunerPoll { .. }
        )
    }
}

struct ActorRequest {
    generation: u64,
    command: ActorCommand,
}

struct PendingWriteGuard(Arc<AtomicUsize>);

impl Drop for PendingWriteGuard {
    fn drop(&mut self) {
        self.0.fetch_sub(1, Ordering::SeqCst);
    }
}

#[derive(Clone)]
pub struct ActorHandle {
    tx: Sender<ActorRequest>,
    generation: Arc<AtomicU64>,
    connected: Arc<AtomicBool>,
    pending_writes: Arc<AtomicUsize>,
    upload_active: Arc<AtomicBool>,
    upload_preparing: Arc<AtomicBool>,
    upload_cancel: Arc<AtomicBool>,
    download_active: Arc<AtomicBool>,
    download_cancel: Arc<AtomicBool>,
    app: Arc<Mutex<Option<AppHandle>>>,
}

impl ActorHandle {
    pub fn spawn() -> Self {
        // Read-only readiness marker: the hardware wrapper fails closed unless
        // it sees this while STOMPSTATION_READONLY=1 is set. It is emitted
        // independently of STOMPSTATION_PERF_LOG so the guard cannot be
        // silently absent from the log.
        if crate::perf_readonly_enabled() {
            crate::perf_log_always("readonly-on");
        }
        let (tx, rx) = mpsc::channel();
        let generation = Arc::new(AtomicU64::new(0));
        let connected = Arc::new(AtomicBool::new(false));
        let pending_writes = Arc::new(AtomicUsize::new(0));
        let upload_active = Arc::new(AtomicBool::new(false));
        let upload_preparing = Arc::new(AtomicBool::new(false));
        let upload_cancel = Arc::new(AtomicBool::new(false));
        let download_active = Arc::new(AtomicBool::new(false));
        let download_cancel = Arc::new(AtomicBool::new(false));
        let app = Arc::new(Mutex::new(None));

        let actor = Actor {
            rx,
            app: app.clone(),
            generation: generation.clone(),
            connected: connected.clone(),
            pending_writes: pending_writes.clone(),
            upload_active: upload_active.clone(),
            upload_cancel: upload_cancel.clone(),
            download_active: download_active.clone(),
            download_cancel: download_cancel.clone(),
            device: None,
            last_target: None,
            last_password: None,
            last_info: None,
            last_snapshot: None,
            revision: 0,
            last_store_revision: FORCE_REVISION,
            last_connected: false,
            last_auth: AuthStatus::default(),
            last_poll: Instant::now(),
            last_browse: Instant::now(),
            poll_resume_at: Instant::now(),
            reconnect_at: None,
            reconnect_attempts: 0,
            consecutive_errors: 0,
            tuner_close_due: None,
            tuner_close_attempts: 0,
            last_error: None,
            foreground: true,
            paused: false,
            force_browse: false,
            force_full: false,
            perf_first_snapshot_logged: !crate::perf_log_enabled(),
        };

        thread::Builder::new()
            .name("stomp-actor".to_string())
            .spawn(move || actor.run())
            .expect("could not start the device actor");

        Self {
            tx,
            generation,
            connected,
            pending_writes,
            upload_active,
            upload_preparing,
            upload_cancel,
            download_active,
            download_cancel,
            app,
        }
    }

    pub fn attach_app(&self, app: AppHandle) {
        if let Ok(mut guard) = self.app.lock() {
            *guard = Some(app);
        }
    }

    pub fn is_connected(&self) -> bool {
        self.connected.load(Ordering::SeqCst)
    }

    /// Tell the actor whether the window is visible. This is a read-only
    /// cadence hint: it never counts as a pending write and has no reply, so a
    /// resize/focus burst cannot leave the UI waiting on the queue.
    pub fn set_foreground(&self, foreground: bool) {
        let request = ActorRequest {
            generation: self.generation.load(Ordering::SeqCst),
            command: ActorCommand::SetForeground { foreground },
        };
        let _ = self.tx.send(request);
    }

    /// Full suspend for a backgrounded Android activity. Read-only, like
    /// `set_foreground`, but it stops polling and reconnects entirely.
    pub fn set_paused(&self, paused: bool) {
        let request = ActorRequest {
            generation: self.generation.load(Ordering::SeqCst),
            command: ActorCommand::SetPaused { paused },
        };
        let _ = self.tx.send(request);
    }

    /// Claim the upload slot before file preparation starts. Returns false
    /// when another upload is active or already preparing.
    pub fn begin_preparing(&self) -> bool {
        if self.upload_active.load(Ordering::SeqCst)
            || self.upload_preparing.swap(true, Ordering::SeqCst)
        {
            return false;
        }
        self.upload_cancel.store(false, Ordering::SeqCst);
        true
    }

    pub fn finish_preparing(&self) {
        self.upload_preparing.store(false, Ordering::SeqCst);
    }

    pub fn cancel_requested(&self) -> bool {
        self.upload_cancel.load(Ordering::SeqCst)
    }

    pub fn cancel_upload(&self) -> bool {
        if self.upload_active.load(Ordering::SeqCst) || self.upload_preparing.load(Ordering::SeqCst)
        {
            self.upload_cancel.store(true, Ordering::SeqCst);
            true
        } else {
            false
        }
    }

    pub fn cancel_download(&self) -> bool {
        if self.download_active.load(Ordering::SeqCst) {
            self.download_cancel.store(true, Ordering::SeqCst);
            true
        } else {
            false
        }
    }

    pub async fn call<T, F>(&self, build: F) -> IpcResult<T>
    where
        T: Send + 'static,
        F: FnOnce(Reply<T>) -> ActorCommand,
    {
        let (reply, response) = oneshot::channel();
        let command = build(reply);
        // Hardware read-only harness guard: refuse every write path before it
        // reaches the actor. Inert unless the opt-in env var is set.
        if command.is_write() && crate::perf_readonly_enabled() {
            crate::perf_log("readonly-blocked");
            return Err(IpcError::internal(
                "STOMPSTATION_READONLY is set; device write commands are disabled",
            ));
        }
        let write = command.is_write();
        let _pending = write.then(|| {
            self.pending_writes.fetch_add(1, Ordering::SeqCst);
            PendingWriteGuard(self.pending_writes.clone())
        });
        let request = ActorRequest {
            generation: self.generation.load(Ordering::SeqCst),
            command,
        };
        self.tx
            .send(request)
            .map_err(|_| IpcError::internal("device actor is not running"))?;
        response
            .await
            .map_err(|_| IpcError::internal("device actor dropped the reply"))?
    }
}

impl Default for ActorHandle {
    fn default() -> Self {
        Self::spawn()
    }
}

#[derive(Clone, Debug)]
enum Target {
    Serial { port: String, baud: u32 },
    Tcp { host: String, port: u16 },
    Ble { address: String },
}

impl Target {
    fn parse(address: &str) -> IpcResult<Self> {
        if let Some(text) = address.strip_prefix("serial:") {
            let (port, baud) = text
                .split_once('@')
                .map(|(port, baud)| (port, baud.parse().unwrap_or(115_200)))
                .unwrap_or((text, 115_200));
            return Ok(Self::Serial {
                port: port.to_string(),
                baud,
            });
        }
        if let Some(text) = address.strip_prefix("ble:") {
            if text.is_empty() {
                return Err(IpcError::from(ProtocolError::InvalidRequest(
                    "Bluetooth address is empty".to_string(),
                )));
            }
            return Ok(Self::Ble {
                address: text.to_string(),
            });
        }
        let address = address.strip_prefix("tcp:").unwrap_or(address);
        let (host, port) = parse_host_port(address).map_err(IpcError::from)?;
        Ok(Self::Tcp { host, port })
    }

    fn open(&self, request_permission: bool) -> Device {
        match self {
            Self::Serial { port, baud } => serial_device(port, *baud, request_permission),
            Self::Tcp { host, port } => Device::tcp(host.clone(), *port),
            Self::Ble { address } => Device::ble(address.clone()),
        }
    }

    fn label(&self) -> String {
        match self {
            Self::Serial { port, baud } => format!("serial:{port}@{baud}"),
            Self::Tcp { host, port } => format!("tcp:{host}:{port}"),
            Self::Ble { address } => format!("ble:{address}"),
        }
    }
}

fn serial_device(port: &str, baud: u32, request_permission: bool) -> Device {
    #[cfg(target_os = "android")]
    {
        Device::new(crate::android_usb::AndroidSerialTransport::new(
            port,
            baud,
            request_permission,
        ))
    }
    #[cfg(not(target_os = "android"))]
    {
        let _ = request_permission;
        Device::serial(port, baud)
    }
}

fn available_serial_ports() -> Vec<stomp_transport::PortInfo> {
    #[cfg(target_os = "android")]
    {
        crate::android_usb::enumerate_ports()
    }
    #[cfg(not(target_os = "android"))]
    {
        stomp_transport::list_serial_ports()
    }
}

fn open_target(target: &Target, password: Option<&str>) -> IpcResult<(Device, ConnectionInfo)> {
    let mut device = target.open(true);
    if let Some(password) = password {
        device.set_password(Some(password.to_string()));
    }
    let mut info = device.connect().map_err(IpcError::from)?;

    // A remembered password is a convenience, not a requirement. If the
    // keyring is unavailable or the password changed, keep the read-only
    // connection and let the UI prompt for a new one.
    if info.auth.required && !info.auth.authenticated && password.is_none() {
        if let Some(saved) = crate::credentials::load(&target.label()) {
            device.set_password(Some(saved));
            info = device.connection_info();
        }
    }
    Ok((device, info))
}

fn open_probe_target(
    target: &Target,
    password: Option<&str>,
) -> IpcResult<(Device, ConnectionInfo)> {
    let mut device = target.open(false);
    if let Some(password) = password {
        device.set_password(Some(password.to_string()));
    }
    let mut info = device.connect_probe().map_err(IpcError::from)?;
    // The probe path must keep the remembered-password convenience of
    // `open_target`; otherwise boot auto-connect leaves a protected pedal
    // locked until the user types the password again.
    if info.auth.required && !info.auth.authenticated && password.is_none() {
        if let Some(saved) = crate::credentials::load(&target.label()) {
            device.set_password(Some(saved));
            info = device.connection_info();
        }
    }
    Ok((device, info))
}

fn stale_error() -> IpcError {
    IpcError {
        code: "stale_connection".to_string(),
        message: "the connection changed before this write was sent; retry".to_string(),
        retryable: true,
    }
}

fn is_connection_loss(error: &ProtocolError) -> bool {
    matches!(
        error,
        ProtocolError::NotConnected | ProtocolError::ConnectionClosed | ProtocolError::Io(_)
    )
}

/// True for paths whose value only feeds the meters view. A poll that touched
/// nothing else needs the `device://meters` event, not a full snapshot.
fn is_meter_path(path: &str) -> bool {
    path.starts_with(r"root\sys\_meters\")
}

/// Poll cadence for the current window state. Visible windows keep the fast
/// 500 ms feedback; hidden windows drop to 5 s.
fn poll_interval(foreground: bool) -> Duration {
    if foreground {
        POLL_INTERVAL
    } else {
        HIDDEN_POLL_INTERVAL
    }
}

/// Full-browse cadence for the current window state. Visible network sessions
/// browse every 2 s; hidden ones every 30 s.
fn browse_interval(foreground: bool) -> Duration {
    if foreground {
        NETWORK_BROWSE_INTERVAL
    } else {
        HIDDEN_BROWSE_INTERVAL
    }
}

/// Write the tuner OFF and read the flag back once.
///
/// Returns `true` when the pedal reports the tuner off. A read-back that fails
/// leaves the cached write in place, matching the old close path, which only
/// treated an explicit ON as a failure.
fn write_tuner_off(device: &mut Device) -> Result<bool, ProtocolError> {
    device.set_value(TUNER_ON_PATH, serde_json::json!("OFF"))?;
    let still_on = device
        .read_path(TUNER_ON_PATH, TUNER_CLOSE_READ_TIMEOUT)
        .ok()
        .and_then(|_| device.nodes().value_str(TUNER_ON_PATH))
        .is_some_and(|value| value.eq_ignore_ascii_case("ON"));
    Ok(!still_on)
}

/// What a tuner-off write means for the connection and the user.
#[derive(Debug, PartialEq, Eq)]
enum TunerCloseEvent {
    /// The pedal acknowledged the OFF write.
    Closed,
    /// It is still on; one scheduled retry remains.
    Retry,
    /// The link is gone: close the session on `device://error`.
    Lost(String),
    /// A non-fatal failure (timeout, or a pedal that will not close): warn
    /// without touching the connection state.
    Warn(String),
}

impl TunerCloseEvent {
    /// Event channel this outcome travels on. `None` for outcomes that stay
    /// inside the actor.
    #[cfg(test)]
    fn channel(&self) -> Option<&'static str> {
        match self {
            Self::Closed | Self::Retry => None,
            Self::Lost(_) => Some(ERROR_EVENT),
            Self::Warn(_) => Some(WARNING_EVENT),
        }
    }
}

/// Classify a tuner-off outcome. Only a real connection loss may reach
/// `device://error`: the UI drops the device to offline on that event, which
/// would be a lie for a timeout or a pedal that refuses to close.
fn tuner_close_event(outcome: &Result<bool, ProtocolError>, attempts: u8) -> TunerCloseEvent {
    match outcome {
        Ok(true) => TunerCloseEvent::Closed,
        Ok(false) if attempts + 1 >= TUNER_CLOSE_MAX_ATTEMPTS => {
            TunerCloseEvent::Warn(TUNER_CLOSE_STUCK.to_string())
        }
        Ok(false) => TunerCloseEvent::Retry,
        Err(error) if is_connection_loss(error) => TunerCloseEvent::Lost(error.to_string()),
        Err(error) => TunerCloseEvent::Warn(error.to_string()),
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum PollEmission {
    /// A non-meter value changed: emit the full snapshot.
    Full,
    /// Only meter values changed: emit the meters event.
    MetersOnly,
    /// Nothing changed: still emit meters so the bars never freeze.
    NoChange,
}

/// Decide what a successful poll must emit. The store revision is the change
/// oracle; meter paths are excluded from the full-snapshot decision.
fn poll_emission(
    changed: &[String],
    store_revision: u64,
    last_store_revision: u64,
) -> PollEmission {
    if changed.iter().any(|path| !is_meter_path(path)) {
        return PollEmission::Full;
    }
    if !changed.is_empty() || store_revision != last_store_revision {
        return PollEmission::MetersOnly;
    }
    PollEmission::NoChange
}

struct Actor {
    rx: Receiver<ActorRequest>,
    app: Arc<Mutex<Option<AppHandle>>>,
    generation: Arc<AtomicU64>,
    connected: Arc<AtomicBool>,
    pending_writes: Arc<AtomicUsize>,
    upload_active: Arc<AtomicBool>,
    upload_cancel: Arc<AtomicBool>,
    download_active: Arc<AtomicBool>,
    download_cancel: Arc<AtomicBool>,
    device: Option<Device>,
    last_target: Option<Target>,
    last_password: Option<String>,
    last_info: Option<ConnectionInfo>,
    last_snapshot: Option<DeviceSnapshot>,
    revision: u64,
    /// Store revision acknowledged by the last poll or stamped snapshot.
    /// `FORCE_REVISION` makes the next stamp bump regardless.
    last_store_revision: u64,
    last_connected: bool,
    last_auth: AuthStatus,
    last_poll: Instant,
    last_browse: Instant,
    poll_resume_at: Instant,
    reconnect_at: Option<Instant>,
    reconnect_attempts: u32,
    consecutive_errors: u8,
    /// When a tuner-off write the pedal ignored should be retried. The retry
    /// runs from the scheduler so a slow pedal never parks the actor thread.
    tuner_close_due: Option<Instant>,
    /// Scheduled tuner-off retries already made for the current close.
    tuner_close_attempts: u8,
    last_error: Option<String>,
    /// Whether the window is visible enough to feed events. Hidden windows
    /// keep polling for link loss and remote changes but emit nothing.
    foreground: bool,
    /// Android activity paused. No poll, browse, or reconnect runs until the
    /// activity resumes; the first resume tick refreshes the full state.
    paused: bool,
    /// Showing the window buys one full browse attempt. Consumed when the
    /// attempt is made, so a failing link cannot browse on every tick.
    force_browse: bool,
    /// A hidden window may have advanced the store without sending an event,
    /// so showing it asks for a full snapshot even when the change-only path
    /// would say nothing happened. Kept until a full snapshot is emitted, so a
    /// failed attempt still refreshes once the link recovers.
    force_full: bool,
    /// Set once the perf startup marker has been emitted. Starts as `true`
    /// when `STOMPSTATION_PERF_LOG` is unset, so the hook is inert.
    perf_first_snapshot_logged: bool,
}

impl Actor {
    fn run(mut self) {
        loop {
            let wait = self.wait_duration();
            match self.rx.recv_timeout(wait) {
                Ok(request) => self.handle(request),
                Err(RecvTimeoutError::Timeout) => {}
                Err(RecvTimeoutError::Disconnected) => break,
            }
            self.tick();
        }
    }

    /// Apply a window visibility change.
    ///
    /// Hiding only slows the cadence; the timestamps are left alone so hiding
    /// never triggers an extra poll of its own. Showing the window asks for one
    /// browse attempt and a full snapshot: hidden polls may have advanced the
    /// store while no event was emitted, so the change-only path cannot be
    /// trusted to catch the UI up.
    fn set_foreground(&mut self, foreground: bool) {
        if self.foreground == foreground {
            return;
        }
        self.foreground = foreground;
        crate::perf_log(if foreground {
            "foreground"
        } else {
            "background"
        });
        if foreground {
            let now = Instant::now();
            self.last_poll = now.checked_sub(poll_interval(true)).unwrap_or(now);
            self.last_browse = now.checked_sub(browse_interval(true)).unwrap_or(now);
            self.force_browse = true;
            self.force_full = true;
        } else {
            // A show refresh that never ran is stale once the window hides
            // again; the next show restarts it.
            self.force_browse = false;
        }
    }

    /// Apply an Android activity pause/resume.
    ///
    /// Pausing stops every timer-driven wakeup, including reconnect attempts.
    /// Resuming schedules the same immediate full refresh a hidden desktop
    /// window gets on show, and kicks a pending reconnect so the first resume
    /// tick goes straight at the remembered target.
    fn set_paused(&mut self, paused: bool) {
        if self.paused == paused {
            return;
        }
        self.paused = paused;
        crate::perf_log(if paused { "paused" } else { "resumed" });
        if !paused {
            let now = Instant::now();
            self.last_poll = now.checked_sub(poll_interval(true)).unwrap_or(now);
            self.last_browse = now.checked_sub(browse_interval(true)).unwrap_or(now);
            self.force_browse = true;
            self.force_full = true;
            if self.device.is_none() && self.last_target.is_some() {
                self.reconnect_at = Some(now);
            }
        }
    }

    fn wait_duration(&self) -> Duration {
        if self.paused {
            // Nothing schedule-driven may wake the actor while Android has the
            // activity paused; an explicit SetPaused(false) ends this wait.
            return Duration::from_secs(3_600);
        }
        let now = Instant::now();
        let interval = poll_interval(self.foreground);
        let mut next = now + interval;
        if let Some(at) = self.reconnect_at {
            if at < next {
                next = at;
            }
        }
        if self.device.is_some() {
            // The earliest poll must satisfy both the cadence and any write
            // cooldown. Folding the cooldown into the poll deadline avoids
            // waking every 10 ms while a passed cooldown sits in the past.
            let poll_at = (self.last_poll + interval).max(self.poll_resume_at);
            if poll_at < next {
                next = poll_at;
            }
            if self.is_network() {
                let browse_at = self.last_browse + browse_interval(self.foreground);
                if browse_at < next {
                    next = browse_at;
                }
            }
            if let Some(at) = self.tuner_close_due {
                if at < next {
                    next = at;
                }
            }
        }
        next.saturating_duration_since(now)
            .max(Duration::from_millis(10))
    }

    fn tick(&mut self) {
        if self.paused {
            return;
        }
        if self.device.is_none() {
            self.tuner_close_due = None;
            self.tuner_close_attempts = 0;
            if let Some(at) = self.reconnect_at {
                if Instant::now() >= at {
                    self.try_reconnect();
                }
            }
            return;
        }
        self.retry_tuner_close();
        let now = Instant::now();
        if now < self.poll_resume_at {
            return;
        }
        let interval = poll_interval(self.foreground);
        if now.duration_since(self.last_poll) < interval {
            return;
        }
        let network = self.is_network();
        // A full browse can block for BROWSE_TIMEOUT. While the link is
        // already failing, keep probing with the short `read root` poll so
        // the strike counter can reach a decision instead of spending the
        // whole budget inside browse timeouts. Showing the window is the
        // exception: one browse is the fastest way to resynchronise it.
        let browse = network
            && (self.force_browse
                || (self.consecutive_errors == 0
                    && now.duration_since(self.last_browse) >= browse_interval(self.foreground)));
        // The show intent buys exactly one attempt. Consume it before the I/O
        // so a failing link falls back to the short poll on the next tick
        // instead of browsing again and again.
        self.force_browse = false;

        // A browse already builds the full snapshot; keep it so the emission
        // below can reuse it instead of calling `state()` a second time. A
        // plain poll emits no snapshot of its own.
        let result = {
            let Some(device) = self.device.as_mut() else {
                return;
            };
            if browse {
                device.refresh_full_state().map(Some)
            } else {
                device.read_root().map(|_| None)
            }
        };

        // Stamp after the blocking read returns. Recording the pre-call
        // instant made a slow browse immediately due again, so the actor
        // polled back-to-back and never recovered.
        let finished = Instant::now();
        self.last_poll = finished;
        if browse {
            self.last_browse = finished;
        }
        match result {
            Ok(refreshed) => {
                self.consecutive_errors = 0;
                // One short borrow collects what the poll changed; building a
                // full snapshot only happens when a non-meter value moved.
                let polled = {
                    let Some(device) = self.device.as_mut() else {
                        return;
                    };
                    let changed = device.take_changed();
                    let store_revision = device.store_revision();
                    let meters = stomp_device::snapshot::meters(device.nodes());
                    let auth = device.auth_status();
                    let auth_changed = auth != self.last_auth;
                    (changed, store_revision, meters, auth_changed, auth)
                };
                let (changed, store_revision, meters, auth_changed, auth) = polled;
                if !self.foreground {
                    // Hidden windows keep polling so link loss and remote
                    // changes are noticed, but the UI cannot use an event. The
                    // forced refresh on show reads the state again.
                    self.last_store_revision = store_revision;
                    self.last_auth = auth;
                    self.last_connected = true;
                    if let Some(last) = self.last_snapshot.as_mut() {
                        last.meters = meters;
                    }
                    return;
                }
                let emission = if self.force_full || auth_changed {
                    PollEmission::Full
                } else {
                    poll_emission(&changed, store_revision, self.last_store_revision)
                };
                match emission {
                    PollEmission::Full => {
                        let forced = self.force_full;
                        let snapshot =
                            refreshed.or_else(|| self.device.as_ref().map(Device::state));
                        if let Some(snapshot) = snapshot {
                            // A show refresh may be the first snapshot since
                            // the window was hidden. Stamp it as changed so its
                            // revision is one the UI has not applied yet; the
                            // unchanged-revision early-out would drop it.
                            self.force_full = false;
                            if forced {
                                crate::perf_log("foreground-refresh");
                            }
                            self.emit_snapshot(snapshot, store_revision, true);
                        }
                    }
                    PollEmission::MetersOnly | PollEmission::NoChange => {
                        // Acknowledge meter-only movement so it can never
                        // trigger a later spurious revision bump when a
                        // refresh or get_snapshot stamps without board change.
                        self.last_store_revision = store_revision;
                        if let Some(last) = self.last_snapshot.as_mut() {
                            last.meters = meters.clone();
                        }
                        self.emit(METERS_EVENT, meters);
                    }
                }
            }
            Err(error) => {
                self.consecutive_errors = self.consecutive_errors.saturating_add(1);
                if self.consecutive_errors >= 3 || is_connection_loss(&error) {
                    self.connection_lost(&error.to_string());
                }
            }
        }
    }

    fn handle(&mut self, request: ActorRequest) {
        let ActorRequest {
            generation,
            command,
        } = request;
        match command {
            ActorCommand::Connect {
                address,
                password,
                reply,
            } => {
                let _ = reply.send(self.connect(&address, password));
            }
            ActorCommand::AutoConnect { password, reply } => {
                let _ = reply.send(self.auto_connect(password));
            }
            ActorCommand::Reconnect { reply } => {
                let _ = reply.send(self.reconnect());
            }
            ActorCommand::SetPassword { password, reply } => {
                let _ = reply.send(self.set_password(password));
            }
            ActorCommand::Disconnect { reply } => {
                self.disconnect();
                let _ = reply.send(Ok(()));
            }
            ActorCommand::Snapshot { reply } => {
                let _ = reply.send(self.snapshot());
            }
            ActorCommand::Diagnostics { reply } => {
                let _ = reply.send(Ok(ActorDiagnostics {
                    status: self.status(),
                    snapshot: self.last_snapshot.clone(),
                }));
            }
            ActorCommand::Refresh { reply } => {
                let _ = reply.send(self.refresh());
            }
            ActorCommand::SetForeground { foreground } => {
                self.set_foreground(foreground);
            }
            ActorCommand::SetPaused { paused } => {
                self.set_paused(paused);
            }
            ActorCommand::BlockEditor { path, reply } => {
                let result = self.with_device(|device| Ok(device.block_editor(&path)));
                let _ = reply.send(result);
            }
            ActorCommand::SetValue { path, value, reply } => {
                self.write_snapshot(generation, reply, WRITE_COOLDOWN, |device| {
                    device.set_value(&path, value)
                });
            }
            ActorCommand::SetBlock { path, on, reply } => {
                self.write_snapshot(generation, reply, WRITE_COOLDOWN, |device| {
                    device.set_block(&path, on)
                });
            }
            ActorCommand::SetPreset { name, reply } => {
                self.write_snapshot(generation, reply, WRITE_COOLDOWN, |device| {
                    device.set_preset(&name)
                });
            }
            ActorCommand::SavePreset { name, reply } => {
                self.write_snapshot(generation, reply, WRITE_COOLDOWN, |device| {
                    device.save_preset(name.as_deref())
                });
            }
            ActorCommand::RenamePreset {
                old_name,
                new_name,
                reply,
            } => {
                self.write_snapshot(generation, reply, WRITE_COOLDOWN, |device| {
                    device.rename_preset(&old_name, &new_name)
                });
            }
            ActorCommand::MovePreset { from, to, reply } => {
                self.write_snapshot(generation, reply, WRITE_COOLDOWN, |device| {
                    device.move_preset(from, to)
                });
            }
            ActorCommand::MoveListItem {
                list_path,
                from,
                to,
                reply,
            } => {
                self.write_snapshot(generation, reply, WRITE_COOLDOWN, |device| {
                    device.move_list_item(&list_path, from, to)
                });
            }
            ActorCommand::EditChain { edit, reply } => {
                let cooldown = match edit {
                    ChainEdit::Clear => DESTRUCTIVE_COOLDOWN,
                    _ => WRITE_COOLDOWN,
                };
                self.write_snapshot(generation, reply, cooldown, |device| {
                    device.edit_chain(edit)
                });
            }
            ActorCommand::SetMaster {
                control,
                value,
                reply,
            } => {
                self.write_snapshot(generation, reply, WRITE_COOLDOWN, |device| {
                    device.set_master(&control, value)
                });
            }
            ActorCommand::SetInputGain {
                channel,
                value,
                reply,
            } => {
                self.write_snapshot(generation, reply, WRITE_COOLDOWN, |device| {
                    device.set_input_gain(channel, value)
                });
            }
            ActorCommand::SetEqBand {
                index,
                field,
                value,
                reply,
            } => {
                self.write_snapshot(generation, reply, WRITE_COOLDOWN, |device| {
                    device.set_eq_band(index, &field, value)
                });
            }
            ActorCommand::SetEqType {
                index,
                value,
                reply,
            } => {
                self.write_snapshot(generation, reply, WRITE_COOLDOWN, |device| {
                    device.set_eq_type(index, &value)
                });
            }
            ActorCommand::SetEqEnabled { enabled, reply } => {
                self.write_snapshot(generation, reply, WRITE_COOLDOWN, |device| {
                    device.set_eq_enabled(enabled)
                });
            }
            ActorCommand::SetAlias { alias, reply } => {
                self.write_snapshot(generation, reply, WRITE_COOLDOWN, |device| {
                    device.set_value(r"root\sys\alias", serde_json::json!(alias))
                });
            }
            ActorCommand::SetMidiChannel { value, reply } => {
                self.write_snapshot(generation, reply, WRITE_COOLDOWN, |device| {
                    device.set_midi_channel(value)
                });
            }
            ActorCommand::SetControllerSource {
                controller_path,
                source,
                reply,
            } => {
                self.write_snapshot(generation, reply, WRITE_COOLDOWN, |device| {
                    device.set_controller_source(&controller_path, &source)
                });
            }
            ActorCommand::SetControllerAddress {
                controller_path,
                value,
                reply,
            } => {
                self.write_snapshot(generation, reply, WRITE_COOLDOWN, |device| {
                    device.set_controller_address(&controller_path, value)
                });
            }
            ActorCommand::SetControllerLearn {
                controller_path,
                on,
                reply,
            } => {
                self.write_snapshot(generation, reply, WRITE_COOLDOWN, |device| {
                    device.set_controller_learn(&controller_path, on)
                });
            }
            ActorCommand::SetControllerLink {
                controller_path,
                slot,
                target,
                reply,
            } => {
                self.write_snapshot(generation, reply, WRITE_COOLDOWN, |device| {
                    device.set_controller_link(&controller_path, slot, target.as_deref())
                });
            }
            ActorCommand::SetControllerRange {
                controller_path,
                slot,
                min,
                max,
                reply,
            } => {
                self.write_snapshot(generation, reply, WRITE_COOLDOWN, |device| {
                    device.set_controller_range(&controller_path, slot, min, max)
                });
            }
            ActorCommand::SetMidiPcMap {
                entries,
                expected_base,
                force,
                reply,
            } => {
                self.write_midi_pc_map(
                    generation,
                    reply,
                    &entries,
                    expected_base.as_deref(),
                    force,
                );
            }
            ActorCommand::WifiStatus { reply } => {
                let result = self.with_device(|device| device.refresh_wifi());
                let _ = reply.send(result);
            }
            ActorCommand::SetWifiCredentials {
                ssid,
                password,
                reply,
            } => {
                self.write_wifi(generation, reply, &ssid, password.as_deref());
            }
            ActorCommand::FactoryReset { reply } => {
                self.write_unit(generation, reply, DESTRUCTIVE_COOLDOWN, |device| {
                    device.set_value(
                        r"root\settings\misc\action\factory",
                        serde_json::json!("run"),
                    )
                });
            }
            ActorCommand::UploadTargetInfo {
                kind,
                target,
                reply,
            } => {
                let result = self.with_device(|device| {
                    device
                        .upload_target(kind, &target)
                        .map(|(names, slot_size)| UploadTarget { names, slot_size })
                });
                let _ = reply.send(result);
            }
            ActorCommand::BeginPreparedUpload {
                id,
                prepared,
                target,
                slot,
                cancelled,
                reply,
            } => {
                let _ = reply.send(
                    self.begin_prepared_upload(generation, id, prepared, &target, slot, cancelled),
                );
            }
            ActorCommand::DownloadListItem {
                id,
                list_path,
                index,
                destination,
                overwrite,
                reply,
            } => {
                let _ = reply.send(self.download_list_item(
                    generation,
                    id,
                    &list_path,
                    index,
                    &destination,
                    overwrite,
                ));
            }
            ActorCommand::ExportPreset {
                index,
                destination,
                overwrite,
                reply,
            } => {
                let _ = reply.send(self.export_preset(generation, index, &destination, overwrite));
            }
            ActorCommand::PreflightPresetImport {
                bundle_path,
                target_slot,
                reply,
            } => {
                let result = std::fs::read(&bundle_path)
                    .map_err(|error| {
                        IpcError::internal(format!("could not read the bundle: {error}"))
                    })
                    .and_then(|bytes| {
                        self.with_device(|device| device.import_preflight(bytes, target_slot))
                    });
                let _ = reply.send(result);
            }
            ActorCommand::ImportPresetBundle {
                bundle_path,
                target_slot,
                overwrite_preset,
                overwrite_dependencies,
                reply,
            } => {
                let _ = reply.send(self.import_preset_bundle(
                    generation,
                    &bundle_path,
                    target_slot,
                    overwrite_preset,
                    overwrite_dependencies,
                ));
            }
            ActorCommand::RenameListItem {
                list_path,
                index,
                new_name,
                reply,
            } => {
                self.write_snapshot(generation, reply, WRITE_COOLDOWN, |device| {
                    device.rename_list_item(&list_path, index, &new_name)
                });
            }
            ActorCommand::DeleteListItem {
                list_path,
                index,
                reply,
            } => {
                self.write_snapshot(generation, reply, DESTRUCTIVE_COOLDOWN, |device| {
                    device.delete_list_item(&list_path, index)
                });
            }
            ActorCommand::TunerOpen { reply } => {
                let _ = reply.send(self.tuner_open(generation));
            }
            ActorCommand::TunerPoll { reply } => {
                let result = self.with_device(|device| Ok(read_tuner(device, false)));
                let _ = reply.send(result);
            }
            ActorCommand::TunerClose { reply } => {
                let _ = reply.send(self.tuner_close(generation));
            }
        }
    }

    fn connect(&mut self, address: &str, password: Option<String>) -> IpcResult<ConnectionInfo> {
        let target = Target::parse(address)?;
        // Open the new link before disturbing the current one: a failed manual
        // connect must leave a working session (and its polling) intact.
        match open_target(&target, password.as_deref()) {
            Ok((device, info)) => {
                self.last_target = None;
                self.last_password = None;
                self.last_info = None;
                self.reconnect_at = None;
                self.reconnect_attempts = 0;
                self.close_current();
                self.last_password = if info.auth.authenticated {
                    password
                } else {
                    None
                };
                self.install(device, info.clone(), target);
                Ok(info)
            }
            Err(error) => {
                self.last_error = Some(error.message.clone());
                self.emit_status();
                Err(error)
            }
        }
    }

    fn auto_connect(&mut self, password: Option<String>) -> IpcResult<ConnectionInfo> {
        // A recreated WebView re-runs the boot auto-connect while the actor may
        // still own a live session. Adopt it instead of tearing it down and
        // rediscovering, which made Android briefly show Offline after Chrome
        // opened and the activity was recreated.
        if let (Some(info), true) = (self.last_info.clone(), self.device.is_some()) {
            return Ok(info);
        }
        if crate::perf_no_device_enabled() {
            let message = "No device search performed (STOMPSTATION_NO_DEVICE=1).".to_string();
            self.last_error = Some(message.clone());
            self.emit_status();
            return Err(IpcError::no_device(message));
        }
        self.last_target = None;
        self.last_password = None;
        self.last_info = None;
        self.reconnect_at = None;
        self.reconnect_attempts = 0;
        self.close_current();
        let mut last_error: Option<String> = None;
        let started = Instant::now();

        for found in stomp_transport::discover_mdns(Duration::from_millis(2_500))
            .into_iter()
            .filter(|found| found.valid)
        {
            if started.elapsed() >= AUTO_CONNECT_BUDGET {
                break;
            }
            let target = Target::Tcp {
                host: found.host.clone(),
                port: found.port,
            };
            match open_probe_target(&target, password.as_deref()) {
                Ok((mut device, _)) => {
                    if let Err(error) = device.refresh_full_state() {
                        last_error = Some(format!("{}:{} ({})", found.host, found.port, error));
                        continue;
                    }
                    // The probe only read the device name; report the fully
                    // refreshed info so node counts and firmware are correct.
                    let info = device.connection_info();
                    self.last_password = if info.auth.authenticated {
                        password.clone()
                    } else {
                        None
                    };
                    self.install(device, info.clone(), target);
                    return Ok(info);
                }
                Err(error) => {
                    last_error = Some(format!("{}:{} ({})", found.host, found.port, error.message));
                }
            }
        }

        let ports = available_serial_ports();
        let mut tried = Vec::new();
        for port in ports {
            if started.elapsed() >= AUTO_CONNECT_BUDGET {
                break;
            }
            if !(port.usb || stomp_transport::is_usb_serial_device(&port.device)) {
                continue;
            }
            if tried.len() >= 8 {
                break;
            }
            tried.push(port.device.clone());
            let target = Target::Serial {
                port: port.device.clone(),
                baud: 115_200,
            };
            match open_probe_target(&target, password.as_deref()) {
                Ok((mut device, _)) => {
                    if let Err(error) = device.refresh_full_state() {
                        last_error = Some(format!("{} ({})", port.device, error));
                        continue;
                    }
                    let info = device.connection_info();
                    self.last_password = if info.auth.authenticated {
                        password.clone()
                    } else {
                        None
                    };
                    self.install(device, info.clone(), target);
                    return Ok(info);
                }
                Err(error) => {
                    last_error = Some(format!("{} ({})", port.device, error.message));
                }
            }
        }

        let bluetooth = stomp_transport::bluetooth_status(false);
        if bluetooth.available
            && matches!(
                bluetooth.state,
                stomp_transport::BluetoothState::Ready | stomp_transport::BluetoothState::Starting
            )
        {
            match stomp_transport::scan_bluetooth(Duration::from_secs(3)) {
                Ok(devices) => {
                    for found in devices {
                        if started.elapsed() >= AUTO_CONNECT_BUDGET {
                            break;
                        }
                        let target = Target::Ble {
                            address: found.address.clone(),
                        };
                        match open_probe_target(&target, password.as_deref()) {
                            Ok((mut device, _)) => {
                                if let Err(error) = device.refresh_full_state() {
                                    last_error = Some(format!("BLE {} ({})", found.name, error));
                                    continue;
                                }
                                let info = device.connection_info();
                                self.last_password = if info.auth.authenticated {
                                    password.clone()
                                } else {
                                    None
                                };
                                self.install(device, info.clone(), target);
                                return Ok(info);
                            }
                            Err(error) => {
                                last_error =
                                    Some(format!("BLE {} ({})", found.name, error.message));
                            }
                        }
                    }
                }
                Err(error) => {
                    last_error = Some(error.to_string());
                }
            }
        }

        let detail = last_error
            .map(|error| format!(" Last error: {error}."))
            .unwrap_or_default();
        let bluetooth_available = bluetooth.available;
        let message = if cfg!(mobile) {
            if bluetooth_available {
                format!("No StompStation found over Wi-Fi, USB, or Bluetooth.{detail} Enter the pedal's Wi-Fi address or connect over USB-OTG.")
            } else {
                format!(
                    "No StompStation found over Wi-Fi or USB.{detail} Enter the pedal's Wi-Fi address or connect over USB-OTG."
                )
            }
        } else {
            let ports = if tried.is_empty() {
                "no USB serial ports were found".to_string()
            } else {
                format!("USB ports tried: {}.", tried.join(", "))
            };
            let transports = if bluetooth_available {
                "Wi-Fi, USB, or Bluetooth"
            } else {
                "Wi-Fi or USB"
            };
            format!(
                "No StompStation found over {transports} ({ports}).{detail} Connect manually, or launch with --demo for the simulator."
            )
        };
        self.last_error = Some(message.clone());
        self.emit_status();
        Err(IpcError::no_device(message))
    }

    fn reconnect(&mut self) -> IpcResult<ConnectionInfo> {
        if let (Some(info), true) = (self.last_info.clone(), self.device.is_some()) {
            return Ok(info);
        }
        let Some(target) = self.last_target.clone() else {
            return Err(IpcError::no_device("no previous device to reconnect to"));
        };
        let password = self.last_password.clone();
        match open_target(&target, password.as_deref()) {
            Ok((device, info)) => {
                self.install(device, info.clone(), target);
                Ok(info)
            }
            Err(error) => {
                self.last_error = Some(error.message.clone());
                self.schedule_reconnect();
                self.emit_status();
                Err(error)
            }
        }
    }

    fn set_password(&mut self, password: Option<String>) -> IpcResult<AuthStatus> {
        let Some(device) = self.device.as_mut() else {
            return Err(IpcError::from(stomp_protocol::ProtocolError::NotConnected));
        };
        let status = match password.clone() {
            Some(password) => match device.authenticate(&password) {
                Ok(status) => status,
                Err(error) => {
                    let status = device.clear_password();
                    self.last_password = None;
                    if let Some(info) = self.last_info.as_mut() {
                        info.auth = status;
                    }
                    return Err(IpcError::from(error));
                }
            },
            None => device.clear_password(),
        };
        if let Some(info) = self.last_info.as_mut() {
            info.auth = status.clone();
        }
        self.last_password = if status.authenticated { password } else { None };
        self.emit_status();
        Ok(status)
    }

    fn install(&mut self, device: Device, info: ConnectionInfo, target: Target) {
        self.device = Some(device);
        self.last_target = Some(target);
        self.last_info = Some(info);
        self.generation.fetch_add(1, Ordering::SeqCst);
        self.connected.store(true, Ordering::SeqCst);
        self.reconnect_at = None;
        self.reconnect_attempts = 0;
        self.consecutive_errors = 0;
        self.tuner_close_due = None;
        self.tuner_close_attempts = 0;
        self.last_error = None;
        self.last_poll = Instant::now();
        self.last_browse = Instant::now();
        self.poll_resume_at = Instant::now();
        // A (re)connect always emits a full snapshot below, so any pending
        // show refresh is satisfied.
        self.force_browse = false;
        self.force_full = false;
        if let Some(device) = self.device.as_ref() {
            // A (re)connect always starts a new full snapshot, even when the
            // new store happens to share the old revision.
            self.last_store_revision = FORCE_REVISION;
            let store_revision = device.store_revision();
            self.emit_snapshot(device.state(), store_revision, true);
        }
        if !self.perf_first_snapshot_logged {
            crate::perf_log("first-snapshot");
            self.perf_first_snapshot_logged = true;
        }
        self.emit_status();
    }

    fn close_current(&mut self) {
        if let Some(mut device) = self.device.take() {
            device.close();
        }
        self.connected.store(false, Ordering::SeqCst);
        self.generation.fetch_add(1, Ordering::SeqCst);
        self.upload_active.store(false, Ordering::SeqCst);
        self.download_active.store(false, Ordering::SeqCst);
        // A pending tuner-off retry belongs to the connection that was just
        // closed; never write it to a fresh session.
        self.tuner_close_due = None;
        self.tuner_close_attempts = 0;
        // The next connection must emit a full snapshot and a fresh revision
        // even if it rebuilds an identical store.
        self.last_store_revision = FORCE_REVISION;
        self.force_browse = false;
        self.force_full = false;
        self.last_connected = false;
    }

    fn disconnect(&mut self) {
        self.close_current();
        self.last_target = None;
        self.last_password = None;
        self.last_info = None;
        self.reconnect_at = None;
        self.reconnect_attempts = 0;
        self.last_error = None;
        self.emit_status();
    }

    fn connection_lost(&mut self, message: &str) {
        self.close_current();
        self.last_error = Some(message.to_string());
        self.emit(ERROR_EVENT, message.to_string());
        self.schedule_reconnect();
        self.emit_status();
    }

    fn schedule_reconnect(&mut self) {
        if self.last_target.is_none() {
            self.reconnect_at = None;
            return;
        }
        let delay = Duration::from_millis(1_000)
            .saturating_mul(1u32 << self.reconnect_attempts.min(5))
            .min(MAX_BACKOFF);
        let jitter_ms = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|elapsed| u64::from(elapsed.subsec_nanos() % 200))
            .unwrap_or(0);
        self.reconnect_attempts = self.reconnect_attempts.saturating_add(1);
        self.reconnect_at =
            Some(Instant::now() + delay.min(MAX_BACKOFF) + Duration::from_millis(jitter_ms));
    }

    fn try_reconnect(&mut self) {
        // A pedal may have moved (DHCP lease change, new access point). After
        // three failed attempts at the remembered address, rediscover with the
        // same bounded candidate loop as boot auto-connect. Restore the old
        // target if rediscovery fails so the next retry still has an address.
        if self.should_rediscover() {
            let previous_target = self.last_target.clone();
            let previous_password = self.last_password.clone();
            let password = self.last_password.clone();
            match self.auto_connect(password) {
                Ok(info) => {
                    self.emit("device://reconnected", info.address);
                    return;
                }
                Err(error) => {
                    self.last_target = previous_target;
                    self.last_password = previous_password;
                    self.last_error = Some(error.message);
                    self.schedule_reconnect();
                    self.emit_status();
                    return;
                }
            }
        }
        let Some(target) = self.last_target.clone() else {
            self.reconnect_at = None;
            return;
        };
        let password = self.last_password.clone();
        match open_target(&target, password.as_deref()) {
            Ok((device, info)) => {
                self.install(device, info, target);
                self.emit(
                    "device://reconnected",
                    self.last_info
                        .as_ref()
                        .map(|info| info.address.clone())
                        .unwrap_or_default(),
                );
            }
            Err(error) => {
                self.last_error = Some(error.message);
                self.schedule_reconnect();
                self.emit_status();
            }
        }
    }

    fn should_rediscover(&self) -> bool {
        self.reconnect_attempts >= 3
    }

    fn snapshot(&mut self) -> IpcResult<DeviceSnapshot> {
        // A cached-snapshot read touches no device I/O, so it must not clear
        // the connection-loss strike counter: that is what postponed the
        // reconnect when every poll was failing.
        let snapshot = self.with_device(|device| Ok(device.state()))?;
        let snapshot = self.stamp(snapshot);
        self.last_snapshot = Some(snapshot.clone());
        Ok(snapshot)
    }

    fn refresh(&mut self) -> IpcResult<DeviceSnapshot> {
        let snapshot = self.with_device(|device| device.refresh_full_state())?;
        self.consecutive_errors = 0;
        let snapshot = self.stamp(snapshot);
        self.last_snapshot = Some(snapshot.clone());
        self.last_poll = Instant::now();
        self.last_browse = Instant::now();
        Ok(snapshot)
    }

    fn begin_prepared_upload(
        &mut self,
        generation: u64,
        id: String,
        prepared: PreparedUpload,
        target: &str,
        slot: Option<usize>,
        cancelled: bool,
    ) -> IpcResult<UploadCompletion> {
        if cancelled {
            let snapshot = self.snapshot()?;
            return Ok(UploadCompletion {
                cancelled: true,
                result: None,
                snapshot,
            });
        }
        if generation != self.generation.load(Ordering::SeqCst) {
            return Err(stale_error());
        }
        if self.upload_active.swap(true, Ordering::SeqCst) {
            return Err(IpcError::from(ProtocolError::InvalidRequest(
                "another upload is already in flight".into(),
            )));
        }
        if self.upload_cancel.swap(false, Ordering::SeqCst) {
            self.upload_active.store(false, Ordering::SeqCst);
            let snapshot = self.snapshot()?;
            return Ok(UploadCompletion {
                cancelled: true,
                result: None,
                snapshot,
            });
        }

        let app = self.app.lock().ok().and_then(|guard| guard.clone());
        let cancel = self.upload_cancel.clone();
        let target_label = target.to_string();
        let upload_id = id.clone();
        let result = {
            let Some(device) = self.device.as_mut() else {
                self.upload_active.store(false, Ordering::SeqCst);
                return Err(IpcError::from(ProtocolError::NotConnected));
            };
            let mut last_upload_emit = Instant::now()
                .checked_sub(Duration::from_millis(200))
                .unwrap_or_else(Instant::now);
            let mut last_upload_percent = -1i32;
            let outcome = device.upload_prepared_with_progress(
                prepared,
                target,
                slot,
                |progress: &UploadProgress| {
                    let total = progress.total_acks.max(1);
                    let percent = ((progress.ack as f64 / total as f64) * 100.0) as i32;
                    let final_ack = progress.ack >= progress.total_acks;
                    if !final_ack
                        && (percent == last_upload_percent
                            || last_upload_emit.elapsed() < Duration::from_millis(100))
                    {
                        return !cancel.load(Ordering::SeqCst);
                    }
                    last_upload_emit = Instant::now();
                    last_upload_percent = percent;
                    if let Some(app) = app.as_ref() {
                        let _ = app.emit(
                            "device://upload",
                            UploadProgressEvent {
                                id: upload_id.clone(),
                                kind: progress.kind,
                                target: target_label.clone(),
                                slot: progress.slot,
                                name: progress.name.clone(),
                                ack: progress.ack,
                                total_acks: progress.total_acks,
                                progress: (progress.ack as f64 / total as f64) * 100.0,
                                bytes_sent: progress.bytes_sent,
                                total_bytes: progress.total_bytes,
                            },
                        );
                    }
                    !cancel.load(Ordering::SeqCst)
                },
            );
            match outcome {
                Ok(outcome) => Ok((outcome, device.state())),
                Err(error) => Err(error),
            }
        };
        self.upload_active.store(false, Ordering::SeqCst);

        match result {
            Ok((outcome, snapshot)) => {
                self.after_write(UPLOAD_COOLDOWN);
                let snapshot = self.stamp(snapshot);
                self.last_snapshot = Some(snapshot.clone());
                Ok(UploadCompletion {
                    cancelled: outcome.is_none(),
                    result: outcome,
                    snapshot,
                })
            }
            Err(error) => {
                self.after_write(UPLOAD_COOLDOWN);
                let fatal = is_connection_loss(&error);
                let message = error.to_string();
                if fatal {
                    self.connection_lost(&message);
                }
                Err(error.into())
            }
        }
    }

    fn download_list_item(
        &mut self,
        generation: u64,
        id: String,
        list_path: &str,
        index: usize,
        destination: &str,
        overwrite: bool,
    ) -> IpcResult<DownloadCompletion> {
        if generation != self.generation.load(Ordering::SeqCst) {
            return Err(stale_error());
        }
        if self.download_active.swap(true, Ordering::SeqCst) {
            return Err(IpcError::from(ProtocolError::InvalidRequest(
                "another download is already in flight".into(),
            )));
        }
        self.download_cancel.store(false, Ordering::SeqCst);

        let destination_path = std::path::PathBuf::from(destination);
        if destination_path.as_os_str().is_empty() {
            self.download_active.store(false, Ordering::SeqCst);
            return Err(IpcError::from(ProtocolError::InvalidRequest(
                "choose a destination file".into(),
            )));
        }
        if destination_path.exists() && !overwrite {
            self.download_active.store(false, Ordering::SeqCst);
            return Err(IpcError::from(ProtocolError::InvalidRequest(format!(
                "{} already exists; choose another name",
                destination_path.display()
            ))));
        }

        let app = self.app.lock().ok().and_then(|guard| guard.clone());
        let cancel = self.download_cancel.clone();
        let download_id = id.clone();
        let target_label = list_path.to_string();
        let result = {
            let Some(device) = self.device.as_mut() else {
                self.download_active.store(false, Ordering::SeqCst);
                return Err(IpcError::from(ProtocolError::NotConnected));
            };
            device.download_list_item_with_progress(list_path, index, |progress| {
                if let Some(app) = app.as_ref() {
                    let total = progress.total_chunks.max(1);
                    let _ = app.emit(
                        "device://download",
                        DownloadProgressEvent {
                            id: download_id.clone(),
                            list_path: target_label.clone(),
                            index: progress.index,
                            name: progress.name.clone(),
                            kind: progress.kind.clone(),
                            chunk: progress.chunk,
                            total_chunks: progress.total_chunks,
                            progress: (progress.chunk as f64 / total as f64) * 100.0,
                            bytes: progress.bytes,
                            total_bytes: progress.total_bytes,
                        },
                    );
                }
                !cancel.load(Ordering::SeqCst)
            })
        };
        self.download_active.store(false, Ordering::SeqCst);

        let file = match result {
            Ok(Some(file)) => file,
            Ok(None) => {
                return Ok(DownloadCompletion {
                    cancelled: true,
                    file: None,
                })
            }
            Err(error) => {
                let fatal = is_connection_loss(&error);
                let message = error.to_string();
                if fatal {
                    self.connection_lost(&message);
                }
                return Err(error.into());
            }
        };

        if let Some(parent) = destination_path.parent() {
            if !parent.as_os_str().is_empty() {
                std::fs::create_dir_all(parent).map_err(|error| {
                    IpcError::internal(format!("could not create the destination folder: {error}"))
                })?;
            }
        }
        let temp = destination_path.with_file_name(format!(
            ".{}.{}.part",
            destination_path
                .file_name()
                .and_then(|name| name.to_str())
                .unwrap_or("download"),
            std::process::id()
        ));
        if let Err(error) = std::fs::write(&temp, &file.raw) {
            let _ = std::fs::remove_file(&temp);
            return Err(IpcError::internal(format!(
                "could not write the download: {error}"
            )));
        }
        if destination_path.exists() {
            if let Err(error) = std::fs::remove_file(&destination_path) {
                let _ = std::fs::remove_file(&temp);
                return Err(IpcError::internal(format!(
                    "could not replace the existing file: {error}"
                )));
            }
        }
        if let Err(error) = std::fs::rename(&temp, &destination_path) {
            let _ = std::fs::remove_file(&temp);
            return Err(IpcError::internal(format!(
                "could not finish the download: {error}"
            )));
        }

        Ok(DownloadCompletion {
            cancelled: false,
            file: Some(DownloadFile {
                path: destination_path.to_string_lossy().to_string(),
                list_path: file.list_path,
                index: file.index,
                name: file.name,
                kind: file.kind,
                extension: file.extension,
                bytes: file.bytes,
            }),
        })
    }

    fn export_preset(
        &mut self,
        generation: u64,
        index: usize,
        destination: &str,
        overwrite: bool,
    ) -> IpcResult<ExportCompletion> {
        if generation != self.generation.load(Ordering::SeqCst) {
            return Err(stale_error());
        }
        let destination_path = std::path::PathBuf::from(destination);
        if destination_path.as_os_str().is_empty() {
            return Err(IpcError::from(ProtocolError::InvalidRequest(
                "choose a destination file".into(),
            )));
        }
        if destination_path.exists() && !overwrite {
            return Err(IpcError::from(ProtocolError::InvalidRequest(format!(
                "{} already exists; choose another name",
                destination_path.display()
            ))));
        }
        let export = self.with_device(|device| device.export_preset_bundle(index))?;

        if let Some(parent) = destination_path.parent() {
            if !parent.as_os_str().is_empty() {
                std::fs::create_dir_all(parent).map_err(|error| {
                    IpcError::internal(format!("could not create the destination folder: {error}"))
                })?;
            }
        }
        let temp = destination_path.with_file_name(format!(
            ".{}.{}.part",
            destination_path
                .file_name()
                .and_then(|name| name.to_str())
                .unwrap_or("preset"),
            std::process::id()
        ));
        if let Err(error) = std::fs::write(&temp, &export.archive) {
            let _ = std::fs::remove_file(&temp);
            return Err(IpcError::internal(format!(
                "could not write the preset bundle: {error}"
            )));
        }
        if destination_path.exists() {
            if let Err(error) = std::fs::remove_file(&destination_path) {
                let _ = std::fs::remove_file(&temp);
                return Err(IpcError::internal(format!(
                    "could not replace the existing file: {error}"
                )));
            }
        }
        if let Err(error) = std::fs::rename(&temp, &destination_path) {
            let _ = std::fs::remove_file(&temp);
            return Err(IpcError::internal(format!(
                "could not finish the preset bundle: {error}"
            )));
        }
        self.after_write(WRITE_COOLDOWN);
        Ok(ExportCompletion {
            path: destination_path.to_string_lossy().to_string(),
            preset_name: export.preset_name,
            dependencies: export.dependencies,
            bytes: export.archive_bytes,
        })
    }

    fn import_preset_bundle(
        &mut self,
        generation: u64,
        bundle_path: &str,
        target_slot: usize,
        overwrite_preset: bool,
        overwrite_dependencies: bool,
    ) -> IpcResult<ImportCompletion> {
        if generation != self.generation.load(Ordering::SeqCst) {
            return Err(stale_error());
        }
        let bytes = std::fs::read(bundle_path)
            .map_err(|error| IpcError::internal(format!("could not read the bundle: {error}")))?;
        let result = self.with_device(|device| {
            let report = device.import_bundle(
                bytes,
                stomp_device::ImportOptions {
                    target_slot,
                    overwrite_preset,
                    overwrite_dependencies,
                },
            )?;
            Ok((report, device.state()))
        });
        self.after_write(UPLOAD_COOLDOWN);
        match result {
            Ok((report, snapshot)) => {
                let snapshot = self.stamp(snapshot);
                self.last_snapshot = Some(snapshot.clone());
                Ok(ImportCompletion { report, snapshot })
            }
            Err(error) => Err(error),
        }
    }

    fn tuner_open(&mut self, generation: u64) -> IpcResult<TunerView> {
        if generation != self.generation.load(Ordering::SeqCst) {
            return Err(stale_error());
        }
        // A pending tuner-off retry belongs to the previous close. Opening the
        // deck again must not be undone by it a tick later.
        self.tuner_close_due = None;
        self.tuner_close_attempts = 0;
        let result = self.with_device(|device| {
            let on_path = TUNER_ON_PATH;
            if !device.nodes().contains(on_path) {
                return Ok((false, unavailable_tuner()));
            }
            // Opening is idempotent: a repeated open must not rewrite the
            // tuner or leave the deck unable to close it.
            let is_on = device
                .nodes()
                .value_str(on_path)
                .is_some_and(|value| value.eq_ignore_ascii_case("ON"));
            if !is_on {
                device.set_value(on_path, serde_json::json!("ON"))?;
            }
            Ok((true, read_tuner(device, true)))
        });
        match result {
            Ok((available, view)) => {
                if available {
                    self.after_write(WRITE_COOLDOWN);
                }
                Ok(view)
            }
            Err(error) => {
                self.after_write(WRITE_COOLDOWN);
                Err(error)
            }
        }
    }

    fn tuner_close(&mut self, generation: u64) -> IpcResult<()> {
        if generation != self.generation.load(Ordering::SeqCst) {
            return Err(stale_error());
        }
        // Each explicit close gets its own retry budget.
        self.tuner_close_attempts = 0;
        // Closing the deck is an explicit user action: always write OFF so the
        // pedal tuner cannot stay on because it was already on before opening.
        let outcome = self.with_device(|device| {
            if !device.nodes().contains(TUNER_ON_PATH) {
                return Ok(None);
            }
            write_tuner_off(device).map(Some)
        });
        self.after_write(WRITE_COOLDOWN);
        match outcome {
            // The write landed (or there is no tuner to close). Clear any
            // retry left by a previous close.
            Ok(Some(true)) | Ok(None) => {
                self.tuner_close_due = None;
                self.tuner_close_attempts = 0;
                Ok(())
            }
            // The pedal still reports ON. Answer the caller and retry from the
            // scheduler: sleeping here parked every queued command behind a
            // pedal that may take a while to honour the write.
            Ok(Some(false)) => {
                self.apply_tuner_close_event(tuner_close_event(
                    &Ok(false),
                    self.tuner_close_attempts,
                ));
                Ok(())
            }
            Err(error) => {
                self.tuner_close_due = None;
                self.tuner_close_attempts = 0;
                Err(error)
            }
        }
    }

    /// Retry a tuner-off write the pedal ignored the first time. Called from
    /// the scheduler before polling so the actor is never parked.
    fn retry_tuner_close(&mut self) {
        let Some(due) = self.tuner_close_due else {
            return;
        };
        if Instant::now() < due {
            return;
        }
        self.tuner_close_due = None;
        let outcome = match self.device.as_mut() {
            Some(device) if device.nodes().contains(TUNER_ON_PATH) => write_tuner_off(device),
            _ => Ok(true),
        };
        self.apply_tuner_close_event(tuner_close_event(&outcome, self.tuner_close_attempts));
    }

    fn apply_tuner_close_event(&mut self, event: TunerCloseEvent) {
        match event {
            TunerCloseEvent::Closed => self.tuner_close_attempts = 0,
            TunerCloseEvent::Retry => {
                self.tuner_close_attempts += 1;
                self.tuner_close_due = Some(Instant::now() + TUNER_CLOSE_RETRY_DELAY);
            }
            TunerCloseEvent::Lost(message) => {
                self.tuner_close_attempts = 0;
                self.connection_lost(&message);
            }
            TunerCloseEvent::Warn(message) => {
                self.tuner_close_attempts = 0;
                // Never `device://error`: the UI would report a lost link and
                // stay offline until it reconnected for real.
                self.emit(WARNING_EVENT, message);
            }
        }
    }

    fn write_snapshot<F>(
        &mut self,
        generation: u64,
        reply: Reply<DeviceSnapshot>,
        cooldown: Duration,
        operation: F,
    ) where
        F: FnOnce(&mut Device) -> Result<(), ProtocolError>,
    {
        let Some(reply) = self.gate(generation, reply) else {
            return;
        };
        let result = self.with_device(|device| {
            operation(device)?;
            Ok(device.state())
        });
        match result {
            Ok(snapshot) => {
                self.after_write(cooldown);
                let snapshot = self.stamp(snapshot);
                self.last_snapshot = Some(snapshot.clone());
                let _ = reply.send(Ok(snapshot));
            }
            Err(error) => {
                self.after_write(cooldown);
                let _ = reply.send(Err(error));
            }
        }
    }

    fn write_unit<F>(&mut self, generation: u64, reply: Reply<()>, cooldown: Duration, operation: F)
    where
        F: FnOnce(&mut Device) -> Result<(), ProtocolError>,
    {
        let Some(reply) = self.gate(generation, reply) else {
            return;
        };
        let result = self.with_device(operation);
        self.after_write(cooldown);
        let _ = reply.send(result);
    }

    /// Write Wi-Fi credentials through the generation guard.
    ///
    /// Changing credentials over the pedal's own Wi-Fi session would cut the
    /// link that is carrying the write, so reject it at the actor layer even
    /// when a caller bypasses the UI guard.
    fn write_wifi(
        &mut self,
        generation: u64,
        reply: Reply<WifiStatus>,
        ssid: &str,
        password: Option<&str>,
    ) {
        let Some(reply) = self.gate(generation, reply) else {
            return;
        };
        if self.is_network() {
            let _ = reply.send(Err(IpcError::from(ProtocolError::Unsupported(
                "change Wi-Fi settings over USB or Bluetooth; applying them over the current \
                 Wi-Fi session would disconnect the pedal"
                    .into(),
            ))));
            return;
        }
        let result = self.with_device(|device| device.set_wifi_credentials(ssid, password));
        self.after_write(WRITE_COOLDOWN);
        let _ = reply.send(result);
    }

    /// Apply a full 60-entry PC map through the generation guard, returning the
    /// typed [`MidiPcMapApplyResult`] instead of a bare snapshot.
    ///
    /// A conflict is not an IPC error and never writes; it reads the current
    /// array and returns it together with a fresh snapshot. Only an applied
    /// write updates `last_snapshot` and pauses polling.
    fn write_midi_pc_map(
        &mut self,
        generation: u64,
        reply: Reply<MidiPcMapApplyResult>,
        entries: &[usize],
        expected_base: Option<&[usize]>,
        force: bool,
    ) {
        let Some(reply) = self.gate(generation, reply) else {
            return;
        };
        let result =
            self.with_device(|device| device.apply_midi_pc_map(entries, expected_base, force));
        match result {
            Ok(MidiPcMapApplyResult::Applied { snapshot }) => {
                self.after_write(WRITE_COOLDOWN);
                let snapshot = self.stamp(snapshot);
                self.last_snapshot = Some(snapshot.clone());
                let _ = reply.send(Ok(MidiPcMapApplyResult::Applied { snapshot }));
            }
            Ok(MidiPcMapApplyResult::Conflict { current, snapshot }) => {
                // The base was stale: nothing was written, so no cooldown is
                // needed. Still stamp the snapshot for a consistent revision,
                // but leave `last_snapshot` to the next poll/refresh.
                let snapshot = self.stamp(snapshot);
                let _ = reply.send(Ok(MidiPcMapApplyResult::Conflict { current, snapshot }));
            }
            Err(error) => {
                // A read-back mismatch may leave the device half-written, so
                // pause polling like any other failed write.
                self.after_write(WRITE_COOLDOWN);
                let _ = reply.send(Err(error));
            }
        }
    }

    fn gate<T>(&self, generation: u64, reply: Reply<T>) -> Option<Reply<T>> {
        if generation == self.generation.load(Ordering::SeqCst) {
            Some(reply)
        } else {
            let _ = reply.send(Err(stale_error()));
            None
        }
    }

    fn with_device<T, F>(&mut self, operation: F) -> IpcResult<T>
    where
        F: FnOnce(&mut Device) -> Result<T, ProtocolError>,
    {
        let result = {
            let Some(device) = self.device.as_mut() else {
                return Err(IpcError::from(ProtocolError::NotConnected));
            };
            operation(device)
        };
        match result {
            Ok(value) => Ok(value),
            Err(error) => {
                if is_connection_loss(&error) {
                    self.connection_lost(&error.to_string());
                }
                Err(error.into())
            }
        }
    }

    fn after_write(&mut self, cooldown: Duration) {
        let now = Instant::now();
        self.consecutive_errors = 0;
        self.last_poll = now;
        self.last_browse = now;
        self.poll_resume_at = now + cooldown;
    }

    fn is_network(&self) -> bool {
        self.device
            .as_ref()
            .is_some_and(|device| device.transport_description().starts_with("network"))
    }

    /// Stamp a snapshot for a non-tick reply path (refresh, write replies,
    /// get_snapshot, ...). This path drains the change list itself so the next
    /// poll does not repeat the same change, and so a meter-only movement
    /// cannot be mistaken for a board change.
    fn stamp(&mut self, snapshot: DeviceSnapshot) -> DeviceSnapshot {
        let auth_changed = snapshot.auth != self.last_auth;
        let (store_revision, non_meter_changed, connected) = match self.device.as_mut() {
            Some(device) => {
                let non_meter_changed = device
                    .take_changed()
                    .iter()
                    .any(|path| !is_meter_path(path));
                (device.store_revision(), non_meter_changed, true)
            }
            // No live device: nothing this actor can observe has a store, so
            // fall back to the snapshot's own revision (0 in tests).
            None => (snapshot.revision, false, false),
        };
        self.stamp_with(
            snapshot,
            store_revision,
            connected,
            auth_changed,
            non_meter_changed,
        )
    }

    /// Bump the snapshot revision only when a non-meter value, the connection
    /// state, or authentication actually changed. The revision never moves for
    /// a meter-only poll or refresh, even though meter nodes advance the store
    /// revision. `last_store_revision` is always acknowledged so a later stamp
    /// cannot re-bump on the same movement.
    fn stamp_with(
        &mut self,
        mut snapshot: DeviceSnapshot,
        store_revision: u64,
        connected: bool,
        auth_changed: bool,
        non_meter_changed: bool,
    ) -> DeviceSnapshot {
        let forced = self.last_store_revision == FORCE_REVISION;
        let changed =
            forced || non_meter_changed || connected != self.last_connected || auth_changed;
        if changed {
            self.revision = self.revision.saturating_add(1).max(1);
        }
        self.last_store_revision = store_revision;
        self.last_connected = connected;
        self.last_auth = snapshot.auth.clone();
        snapshot.revision = self.revision;
        snapshot
    }

    /// Emit a full snapshot. `non_meter_changed` is explicit: the tick path
    /// already drained and classified the change list, so emit must not drain
    /// it a second time.
    fn emit_snapshot(
        &mut self,
        snapshot: DeviceSnapshot,
        store_revision: u64,
        non_meter_changed: bool,
    ) {
        let connected = self.device.is_some();
        let auth_changed = snapshot.auth != self.last_auth;
        let snapshot = self.stamp_with(
            snapshot,
            store_revision,
            connected,
            auth_changed,
            non_meter_changed,
        );
        self.last_snapshot = Some(snapshot.clone());
        self.emit("device://snapshot", snapshot.clone());
        // Mirror the meters once so a bar that changes between now and the
        // next poll is never stale until the following snapshot.
        self.emit(METERS_EVENT, snapshot.meters);
    }

    fn emit_status(&self) {
        self.emit("device://status", self.status());
    }

    fn status(&self) -> ActorStatus {
        let now = Instant::now();
        let auth = self
            .device
            .as_ref()
            .map(|device| device.auth_status())
            .or_else(|| self.last_info.as_ref().map(|info| info.auth.clone()))
            .unwrap_or_default();
        ActorStatus {
            connected: self.device.is_some(),
            transport: self
                .device
                .as_ref()
                .map(Device::transport_description)
                .or_else(|| self.last_info.as_ref().map(|info| info.transport.clone()))
                .unwrap_or_else(|| "disconnected".to_string()),
            address: self
                .device
                .as_ref()
                .map(|device| device.connection_info().address)
                .or_else(|| self.last_info.as_ref().map(|info| info.address.clone()))
                .or_else(|| self.last_target.as_ref().map(Target::label))
                .unwrap_or_default(),
            reconnect_attempt: self.reconnect_attempts,
            retry_in_ms: self
                .reconnect_at
                .map(|at| at.saturating_duration_since(now).as_millis() as u64),
            pending_writes: self.pending_writes.load(Ordering::SeqCst),
            last_error: self.last_error.clone(),
            requires_password: auth.required,
            authenticated: auth.authenticated,
        }
    }

    fn emit<S>(&self, event: &str, payload: S)
    where
        S: Serialize + Clone,
    {
        if let Some(app) = self.app.lock().ok().and_then(|guard| guard.clone()) {
            let _ = app.emit(event, payload);
        }
    }
}

#[cfg(test)]
mod write_classification_tests {
    use super::ActorCommand;
    use stomp_device::ChainEdit;
    use stomp_upload::{PreparedUpload, UploadKind};
    use tokio::sync::oneshot;

    fn reply<T>() -> oneshot::Sender<crate::error::IpcResult<T>> {
        oneshot::channel().0
    }

    /// Every non-mutating `ActorCommand`. The hardware read-only guard must
    /// let these through. This is the explicit allow-list inside `is_write`;
    /// anything not listed there is treated as a write, so a new variant is
    /// guarded without a second edit here.
    #[test]
    fn every_read_only_command_is_not_a_write() {
        let commands = [
            ActorCommand::Connect {
                address: "tcp:127.0.0.1:45678".into(),
                password: None,
                reply: reply(),
            },
            ActorCommand::AutoConnect {
                password: None,
                reply: reply(),
            },
            ActorCommand::Reconnect { reply: reply() },
            ActorCommand::SetPassword {
                password: None,
                reply: reply(),
            },
            ActorCommand::Disconnect { reply: reply() },
            ActorCommand::Snapshot { reply: reply() },
            ActorCommand::Diagnostics { reply: reply() },
            ActorCommand::Refresh { reply: reply() },
            ActorCommand::SetForeground { foreground: false },
            ActorCommand::BlockEditor {
                path: "root\\app\\amp".into(),
                reply: reply(),
            },
            ActorCommand::WifiStatus { reply: reply() },
            ActorCommand::UploadTargetInfo {
                kind: UploadKind::Nam,
                target: "root\\nam_amp".into(),
                reply: reply(),
            },
            ActorCommand::PreflightPresetImport {
                bundle_path: "/tmp/x.zip".into(),
                target_slot: None,
                reply: reply(),
            },
            ActorCommand::TunerPoll { reply: reply() },
        ];
        assert_eq!(commands.len(), 14, "read-only command list is out of date");
        for command in commands {
            assert!(!command.is_write(), "read command classified as a write");
        }
    }

    /// Every mutating `ActorCommand`. `STOMPSTATION_READONLY` refuses exactly
    /// this set before it reaches the actor, so the hardware wrapper cannot
    /// write to a pedal even if the UI sends a command. `is_write` is a
    /// read-only allow-list (deny by default), so an unclassified new variant
    /// is a write at runtime; the count assertions keep these lists complete.
    #[test]
    fn every_mutating_command_is_a_write() {
        let commands = [
            ActorCommand::SetValue {
                path: "root\\app\\amp\\gain".into(),
                value: serde_json::json!(1.0),
                reply: reply(),
            },
            ActorCommand::SetBlock {
                path: "root\\app\\drive".into(),
                on: true,
                reply: reply(),
            },
            ActorCommand::SetPreset {
                name: "Clean".into(),
                reply: reply(),
            },
            ActorCommand::SavePreset {
                name: None,
                reply: reply(),
            },
            ActorCommand::RenamePreset {
                old_name: "Clean".into(),
                new_name: "Crunch".into(),
                reply: reply(),
            },
            ActorCommand::MovePreset {
                from: 0,
                to: 1,
                reply: reply(),
            },
            ActorCommand::MoveListItem {
                list_path: "root\\nam_amp".into(),
                from: 0,
                to: 1,
                reply: reply(),
            },
            ActorCommand::EditChain {
                edit: ChainEdit::Clear,
                reply: reply(),
            },
            ActorCommand::SetMaster {
                control: "level".into(),
                value: 0.5,
                reply: reply(),
            },
            ActorCommand::SetInputGain {
                channel: 0,
                value: 0.5,
                reply: reply(),
            },
            ActorCommand::SetEqBand {
                index: 0,
                field: "gain".into(),
                value: 0.5,
                reply: reply(),
            },
            ActorCommand::SetEqType {
                index: 0,
                value: "peak".into(),
                reply: reply(),
            },
            ActorCommand::SetEqEnabled {
                enabled: true,
                reply: reply(),
            },
            ActorCommand::SetAlias {
                alias: "Studio".into(),
                reply: reply(),
            },
            ActorCommand::SetMidiChannel {
                value: 1,
                reply: reply(),
            },
            ActorCommand::SetControllerSource {
                controller_path: "root\\ctrl\\0".into(),
                source: "midi".into(),
                reply: reply(),
            },
            ActorCommand::SetControllerAddress {
                controller_path: "root\\ctrl\\0".into(),
                value: 1.0,
                reply: reply(),
            },
            ActorCommand::SetControllerLearn {
                controller_path: "root\\ctrl\\0".into(),
                on: true,
                reply: reply(),
            },
            ActorCommand::SetControllerLink {
                controller_path: "root\\ctrl\\0".into(),
                slot: 0,
                target: None,
                reply: reply(),
            },
            ActorCommand::SetControllerRange {
                controller_path: "root\\ctrl\\0".into(),
                slot: 0,
                min: 0.0,
                max: 1.0,
                reply: reply(),
            },
            ActorCommand::SetMidiPcMap {
                entries: vec![0, 1],
                expected_base: None,
                force: false,
                reply: reply(),
            },
            ActorCommand::SetWifiCredentials {
                ssid: "Studio".into(),
                password: None,
                reply: reply(),
            },
            ActorCommand::FactoryReset { reply: reply() },
            ActorCommand::BeginPreparedUpload {
                id: "x".into(),
                prepared: PreparedUpload {
                    kind: UploadKind::Nam,
                    name: "x".into(),
                    raw_bytes: 1,
                    slot_size: 65536,
                    payload_bytes: 1,
                    chunks: Vec::new(),
                    marker_chunk: false,
                },
                target: "root\\nam_amp".into(),
                slot: None,
                cancelled: false,
                reply: reply(),
            },
            ActorCommand::DownloadListItem {
                id: "x".into(),
                list_path: "root\\nam_amp".into(),
                index: 0,
                destination: "/tmp/x.nam".into(),
                overwrite: false,
                reply: reply(),
            },
            ActorCommand::ExportPreset {
                index: 0,
                destination: "/tmp/x.pst".into(),
                overwrite: false,
                reply: reply(),
            },
            ActorCommand::ImportPresetBundle {
                bundle_path: "/tmp/x.zip".into(),
                target_slot: 0,
                overwrite_preset: false,
                overwrite_dependencies: false,
                reply: reply(),
            },
            ActorCommand::RenameListItem {
                list_path: "root\\nam_amp".into(),
                index: 0,
                new_name: "Studio".into(),
                reply: reply(),
            },
            ActorCommand::DeleteListItem {
                list_path: "root\\nam_amp".into(),
                index: 0,
                reply: reply(),
            },
            ActorCommand::TunerOpen { reply: reply() },
            ActorCommand::TunerClose { reply: reply() },
        ];
        assert_eq!(commands.len(), 31, "mutating command list is out of date");
        for command in commands {
            assert!(command.is_write(), "mutating command classified as read");
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::commands::test_transport::{device as linked_device, TestTransport};
    use stomp_protocol::command;
    use stomp_protocol::{TUNER_FREQ_PATH, TUNER_LEVEL_PATH, TUNER_ON_PATH, TUNER_REF_PATH};
    use stomp_transport::{ScriptedTransport, Step, TcpTransport, Transport};

    #[test]
    fn wifi_commands_are_classified_for_the_pending_write_counter() {
        let (write_tx, _) = oneshot::channel::<crate::error::IpcResult<stomp_device::WifiStatus>>();
        let write = ActorCommand::SetWifiCredentials {
            ssid: "Studio Wi-Fi".to_string(),
            password: Some("password1".to_string()),
            reply: write_tx,
        };
        assert!(write.is_write());

        let (read_tx, _) = oneshot::channel::<crate::error::IpcResult<stomp_device::WifiStatus>>();
        let read = ActorCommand::WifiStatus { reply: read_tx };
        assert!(!read.is_write());
    }

    #[test]
    fn parses_serial_and_tcp_targets() {
        let serial = Target::parse("serial:/dev/ttyACM0@115200").unwrap();
        assert!(matches!(
            serial,
            Target::Serial { ref port, baud }
                if port == "/dev/ttyACM0" && baud == 115_200
        ));
        let tcp = Target::parse("tcp:192.168.1.97:8080").unwrap();
        assert!(matches!(
            tcp,
            Target::Tcp { ref host, port }
                if host == "192.168.1.97" && port == 8080
        ));
    }

    #[test]
    fn parses_ble_targets() {
        let ble = Target::parse("ble:AA:BB:CC:DD:EE:FF").unwrap();
        assert!(matches!(
            ble,
            Target::Ble { ref address } if address == "AA:BB:CC:DD:EE:FF"
        ));
        assert_eq!(ble.label(), "ble:AA:BB:CC:DD:EE:FF");
    }

    #[test]
    fn should_rediscover_after_three_failed_attempts() {
        let mut actor = test_actor();
        actor.reconnect_attempts = 2;
        assert!(!actor.should_rediscover());
        actor.reconnect_attempts = 3;
        assert!(actor.should_rediscover());
    }

    #[test]
    fn paused_actor_has_no_poll_deadline_until_resumed() {
        let mut actor = test_actor();
        actor.set_paused(true);
        assert!(actor.wait_duration() >= Duration::from_secs(3_000));
        actor.set_paused(false);
        assert!(actor.wait_duration() <= POLL_INTERVAL);
        assert!(actor.force_browse);
        assert!(actor.force_full);
    }

    #[test]
    fn reconnect_without_a_target_is_rejected() {
        let mut actor = test_actor();
        actor.last_target = None;
        let error = actor.reconnect().unwrap_err();
        assert_eq!(error.code, "no_device");
    }

    #[test]
    fn auto_connect_reuses_an_already_live_session() {
        let mut actor = test_actor();
        actor.device = Some(Device::scripted(Vec::new()));
        actor.last_info = Some(test_info());
        actor.connected.store(true, Ordering::SeqCst);

        let started = Instant::now();
        let info = actor
            .auto_connect(None)
            .expect("the live session should be adopted");
        assert_eq!(info.address, "tcp:127.0.0.1:45678");
        assert!(actor.device.is_some());
        assert!(
            started.elapsed() < Duration::from_secs(1),
            "auto-connect should not rediscover while the actor is still connected"
        );
    }

    #[test]
    fn classifies_connection_errors() {
        assert!(is_connection_loss(&ProtocolError::NotConnected));
        assert!(is_connection_loss(&ProtocolError::ConnectionClosed));
        assert!(!is_connection_loss(&ProtocolError::Timeout));
        assert!(!is_connection_loss(&ProtocolError::InvalidRequest(
            "bad".into()
        )));
    }

    #[test]
    fn backoff_grows_and_is_capped() {
        let mut actor = test_actor();
        actor.schedule_reconnect();
        assert_eq!(actor.reconnect_attempts, 1);
        for _ in 0..10 {
            actor.schedule_reconnect();
        }
        assert!(actor.reconnect_attempts >= 10);
        assert!(
            actor.reconnect_at.unwrap()
                <= Instant::now() + MAX_BACKOFF + Duration::from_millis(250)
        );
    }

    #[test]
    fn stale_generation_rejects_a_snapshot_write_before_touching_the_device() {
        let mut actor = test_actor();
        actor.generation.store(3, Ordering::SeqCst);
        let (reply, mut response) = oneshot::channel();
        actor.write_snapshot(2, reply, WRITE_COOLDOWN, |_device| {
            panic!("a stale write reached the device");
        });
        let error = response
            .try_recv()
            .expect("stale write reply")
            .expect_err("stale write should fail");
        assert_eq!(error.code, "stale_connection");
    }

    #[test]
    fn stale_generation_rejects_a_unit_write_before_touching_the_device() {
        let mut actor = test_actor();
        actor.generation.store(4, Ordering::SeqCst);
        let (reply, mut response) = oneshot::channel();
        actor.write_unit(3, reply, WRITE_COOLDOWN, |_device| {
            panic!("a stale unit write reached the device");
        });
        let error = response
            .try_recv()
            .expect("stale unit write reply")
            .expect_err("stale unit write should fail");
        assert_eq!(error.code, "stale_connection");
    }

    #[test]
    fn stale_generation_rejects_a_wifi_write() {
        let mut actor = test_actor();
        actor.generation.store(4, Ordering::SeqCst);
        let (reply, mut response) = oneshot::channel();
        actor.write_wifi(3, reply, "Studio Wi-Fi", Some("password1"));
        let error = response
            .try_recv()
            .expect("stale wifi write reply")
            .expect_err("stale wifi write should fail");
        assert_eq!(error.code, "stale_connection");
    }

    #[test]
    fn wifi_write_is_rejected_over_a_network_session() {
        let mut actor = test_actor();
        // A live TCP device reports a network transport, so the credential
        // write must be rejected before it can cut the session.
        actor.device = Some(Device::new(TcpTransport::new("127.0.0.1", 45678)));
        let (reply, mut response) = oneshot::channel();
        actor.write_wifi(0, reply, "Studio Wi-Fi", Some("password1"));
        let error = response
            .try_recv()
            .expect("network wifi write reply")
            .expect_err("network wifi write should fail");
        assert_eq!(error.code, "unsupported");
        assert!(error.message.contains("USB or Bluetooth"));
    }

    #[test]
    fn rapid_reconnect_losses_keep_generation_monotonic_and_backoff_capped() {
        let mut actor = test_actor();
        actor.device = Some(Device::scripted(Vec::new()));
        actor.last_info = Some(test_info());
        actor.connected.store(true, Ordering::SeqCst);
        let generation = actor.generation.load(Ordering::SeqCst);

        for _ in 0..20 {
            actor.connection_lost("chaos socket close");
        }

        assert!(actor.generation.load(Ordering::SeqCst) > generation);
        assert!(actor.reconnect_attempts >= 20);
        assert!(actor.reconnect_at.is_some());
        assert!(
            actor.reconnect_at.unwrap()
                <= Instant::now() + MAX_BACKOFF + Duration::from_millis(250)
        );
    }

    #[test]
    fn meter_paths_are_meters_only() {
        let changed = vec![
            r"root\sys\_meters\_in0".to_string(),
            r"root\sys\_meters\_out1".to_string(),
        ];
        assert_eq!(poll_emission(&changed, 5, 5), PollEmission::MetersOnly);
    }

    #[test]
    fn meter_paths_stay_meters_only_even_when_the_store_revision_moves() {
        // Trap: a revision-first classifier returns Full here because meter
        // nodes advance the store revision. Meter paths must win, or a manual
        // refresh after a meter-only change would bump the snapshot revision.
        let changed = vec![
            r"root\sys\_meters\_in0".to_string(),
            r"root\sys\_meters\_out1".to_string(),
        ];
        assert_eq!(poll_emission(&changed, 6, 5), PollEmission::MetersOnly);
    }

    #[test]
    fn a_board_path_forces_a_full_snapshot() {
        let changed = vec![r"root\app\amp\gain".to_string()];
        assert_eq!(poll_emission(&changed, 6, 5), PollEmission::Full);
    }

    #[test]
    fn unchanged_store_revision_emits_nothing_but_meters() {
        assert_eq!(poll_emission(&[], 5, 5), PollEmission::NoChange);
    }

    #[test]
    fn interval_helpers_follow_the_window_state() {
        assert_eq!(poll_interval(true), POLL_INTERVAL);
        assert_eq!(poll_interval(true), Duration::from_millis(500));
        assert_eq!(poll_interval(false), HIDDEN_POLL_INTERVAL);
        assert_eq!(poll_interval(false), Duration::from_secs(5));
        assert_eq!(browse_interval(true), NETWORK_BROWSE_INTERVAL);
        assert_eq!(browse_interval(true), Duration::from_secs(2));
        assert_eq!(browse_interval(false), HIDDEN_BROWSE_INTERVAL);
        assert_eq!(browse_interval(false), Duration::from_secs(30));
    }

    #[test]
    fn hidden_waits_use_the_slow_interval() {
        let mut actor = test_actor();
        actor.device = Some(Device::scripted(Vec::new()));
        actor.foreground = false;
        actor.last_poll = Instant::now();
        actor.last_browse = Instant::now();
        actor.poll_resume_at = Instant::now();

        let wait = actor.wait_duration();

        assert!(
            wait >= Duration::from_secs(4),
            "a hidden window must not poll at the visible cadence (waited {wait:?})"
        );
        assert!(
            wait <= HIDDEN_POLL_INTERVAL,
            "a hidden window should wake for its 5 s poll (waited {wait:?})"
        );
    }

    #[test]
    fn visible_waits_keep_the_fast_interval() {
        let mut actor = test_actor();
        actor.device = Some(Device::scripted(Vec::new()));
        actor.foreground = true;
        actor.last_poll = Instant::now();
        actor.last_browse = Instant::now();
        actor.poll_resume_at = Instant::now();

        let wait = actor.wait_duration();

        assert!(
            wait >= Duration::from_millis(250),
            "a visible window must keep its 500 ms poll (waited {wait:?})"
        );
        assert!(
            wait <= POLL_INTERVAL,
            "a visible window should wake for its 500 ms poll (waited {wait:?})"
        );
    }

    #[test]
    fn foreground_transition_requests_an_immediate_refresh() {
        let mut actor = test_actor();
        actor.device = Some(Device::scripted(Vec::new()));
        actor.foreground = false;

        actor.set_foreground(true);

        assert!(actor.foreground);
        assert!(
            actor.last_poll <= Instant::now() - POLL_INTERVAL,
            "showing the window must make the next poll immediately due"
        );
        assert!(
            actor.last_browse <= Instant::now() - NETWORK_BROWSE_INTERVAL,
            "showing the window must make a full browse immediately due"
        );
        assert!(
            actor.force_browse && actor.force_full,
            "showing the window must force one browse and one full snapshot"
        );
    }

    #[test]
    fn a_hidden_poll_does_not_emit_or_advance_the_revision() {
        let mut actor = test_actor();
        actor.foreground = false;
        actor.device = Some(scripted_device(vec![Step::new(
            command::read("root"),
            root_reply(&[(r"root\app\amp\gain", 5.0)]),
        )]));
        actor.last_poll = Instant::now() - HIDDEN_POLL_INTERVAL;

        actor.tick();

        assert!(
            actor.last_snapshot.is_none(),
            "a hidden poll must not emit a snapshot"
        );
        assert_eq!(
            actor.revision, 0,
            "a hidden poll must not bump the revision"
        );
        assert_ne!(
            actor.last_store_revision, FORCE_REVISION,
            "the hidden poll should still acknowledge the store it read"
        );
    }

    #[test]
    fn showing_the_window_emits_a_full_snapshot_without_a_store_change() {
        let mut actor = test_actor();
        actor.foreground = false;
        // Both polls deliver the same board value, so the store revision does
        // not move between hiding and showing. Without a forced refresh the
        // change-only path would emit nothing.
        actor.device = Some(scripted_device(vec![
            Step::new(
                command::read("root"),
                root_reply(&[(r"root\app\amp\gain", 5.0)]),
            ),
            Step::new(
                command::read("root"),
                root_reply(&[(r"root\app\amp\gain", 5.0)]),
            ),
        ]));
        actor.last_poll = Instant::now() - HIDDEN_POLL_INTERVAL;

        actor.tick();
        assert!(actor.last_snapshot.is_none());

        actor.set_foreground(true);
        actor.tick();

        let snapshot = actor
            .last_snapshot
            .as_ref()
            .expect("showing the window must emit a snapshot even when nothing changed");
        assert_eq!(
            snapshot.revision, 1,
            "the forced snapshot must carry a revision the UI has not applied"
        );
        assert!(!actor.force_full);
        assert!(!actor.force_browse);
    }

    #[test]
    fn a_show_against_a_failing_link_browses_once_and_refreshes_on_recovery() {
        let failing = Arc::new(AtomicBool::new(true));
        let transport = FlakyNetworkTransport::new(failing.clone());
        let writes = transport.writes.clone();
        let mut actor = test_actor();
        actor.foreground = false;
        actor.device = Some(Device::new(transport));
        actor.last_poll = Instant::now() - HIDDEN_POLL_INTERVAL;
        actor.last_browse = actor.last_poll;

        actor.set_foreground(true);
        actor.tick();

        assert_eq!(browse_writes(&writes), 1, "the show must try one browse");
        assert_eq!(actor.consecutive_errors, 1);
        assert!(actor.force_full, "a failed show refresh stays pending");
        assert!(
            !actor.force_browse,
            "the browse intent is consumed by the attempt"
        );

        // The link is still failing. The next tick must use the short poll,
        // not browse again and again.
        actor.last_poll = Instant::now() - POLL_INTERVAL;
        actor.tick();
        assert_eq!(
            browse_writes(&writes),
            1,
            "a failing link must not browse on every tick"
        );
        assert!(actor.force_full);

        // The link recovers: the pending full refresh is emitted exactly once.
        failing.store(false, Ordering::SeqCst);
        actor.last_poll = Instant::now() - POLL_INTERVAL;
        actor.tick();

        assert_eq!(browse_writes(&writes), 1);
        let snapshot = actor
            .last_snapshot
            .as_ref()
            .expect("the first successful poll must emit the pending snapshot");
        assert_eq!(
            snapshot.revision, 1,
            "recovery emits one full snapshot with a fresh revision"
        );
        assert!(!actor.force_full);
    }

    #[test]
    fn a_hidden_auth_change_is_acknowledged_before_the_show_refresh() {
        let mut actor = test_actor();
        actor.foreground = false;
        actor.device = Some(scripted_device(vec![
            Step::new(
                command::read("root"),
                root_reply(&[(r"root\app\amp\gain", 5.0)]),
            ),
            Step::new(
                command::read("root"),
                root_reply(&[(r"root\app\amp\gain", 5.0)]),
            ),
        ]));
        // The scripted device reports required=false/authenticated=true;
        // pretend the actor last saw a login prompt.
        actor.last_auth = AuthStatus {
            required: true,
            authenticated: false,
        };
        actor.last_poll = Instant::now() - HIDDEN_POLL_INTERVAL;

        actor.tick();

        assert_eq!(
            actor.last_auth,
            actor.device.as_ref().unwrap().auth_status(),
            "a hidden poll must acknowledge the auth it just read"
        );
        assert!(
            actor.last_connected,
            "a successful hidden poll proves the link is up"
        );
        assert!(actor.last_snapshot.is_none());
        assert!(!actor.force_full);

        // Showing forces exactly one full snapshot; the auth change is already
        // acknowledged, so it does not add a second one.
        actor.set_foreground(true);
        actor.tick();

        let snapshot = actor
            .last_snapshot
            .as_ref()
            .expect("showing the window must emit the forced snapshot");
        assert_eq!(
            snapshot.revision, 1,
            "only the single forced full is emitted"
        );
        assert!(!actor.force_full);
    }

    #[test]
    fn a_hidden_poll_still_detects_connection_loss() {
        let mut actor = test_actor();
        actor.foreground = false;
        actor.device = Some(Device::new(OffTransport));
        actor.last_info = Some(test_info());
        actor.connected.store(true, Ordering::SeqCst);
        actor.last_poll = Instant::now() - HIDDEN_POLL_INTERVAL;
        actor.last_browse = actor.last_poll;

        actor.tick();

        assert!(
            actor.device.is_none(),
            "a hidden poll must still notice the link is gone"
        );
        assert!(!actor.connected.load(Ordering::SeqCst));
        assert!(actor.reconnect_at.is_some());
    }

    #[test]
    fn cancel_during_preparation_is_observed() {
        let handle = ActorHandle::spawn();
        assert!(handle.begin_preparing());
        assert!(handle.cancel_upload());
        assert!(handle.cancel_requested());
        assert!(
            !handle.begin_preparing(),
            "a second preparation must be rejected"
        );
        handle.finish_preparing();
        assert!(!handle.cancel_upload(), "an idle actor is not cancellable");
    }

    #[test]
    fn set_foreground_does_not_count_as_a_pending_write() {
        let (tx, rx) = mpsc::channel();
        let handle = ActorHandle {
            tx,
            generation: Arc::new(AtomicU64::new(7)),
            connected: Arc::new(AtomicBool::new(false)),
            pending_writes: Arc::new(AtomicUsize::new(0)),
            upload_active: Arc::new(AtomicBool::new(false)),
            upload_preparing: Arc::new(AtomicBool::new(false)),
            upload_cancel: Arc::new(AtomicBool::new(false)),
            download_active: Arc::new(AtomicBool::new(false)),
            download_cancel: Arc::new(AtomicBool::new(false)),
            app: Arc::new(Mutex::new(None)),
        };

        handle.set_foreground(false);

        assert_eq!(
            handle.pending_writes.load(Ordering::SeqCst),
            0,
            "a visibility hint must not count as a device write"
        );
        let request = rx
            .try_recv()
            .expect("a foreground command should be queued");
        assert_eq!(request.generation, 7);
        assert!(matches!(
            request.command,
            ActorCommand::SetForeground { foreground: false }
        ));
    }

    #[test]
    fn stamp_bumps_revision_only_on_a_real_change() {
        let mut actor = test_actor();
        actor.revision = 4;
        actor.last_store_revision = 10;
        actor.last_connected = true;
        let mut snapshot = test_snapshot();
        snapshot.revision = 0;
        // A store-revision move with no non-meter change must not bump.
        let same = actor.stamp_with(snapshot.clone(), 11, true, false, false);
        assert_eq!(same.revision, 4);
        let changed = actor.stamp_with(snapshot, 12, true, false, true);
        assert_eq!(changed.revision, 5);
    }

    #[test]
    fn revisions_are_monotonic_across_a_reconnect() {
        let mut actor = test_actor();
        let first = actor.stamp(DeviceSnapshot::default());
        assert_eq!(first.revision, 1);

        let same = actor.stamp(DeviceSnapshot::default());
        assert_eq!(same.revision, 1);

        actor.close_current();
        let after_reconnect = actor.stamp(DeviceSnapshot::default());
        assert_eq!(after_reconnect.revision, 2);
    }

    #[test]
    fn meters_do_not_bump_the_revision_but_state_changes_do() {
        // A non-meter change signal — not the snapshot body, and not the raw
        // store revision (meter nodes advance that too) — drives the bump.
        // Meter values differ with no non-meter path changed, so the revision
        // holds; a non-meter change moves it.
        let mut actor = test_actor();
        let first = actor.stamp_with(DeviceSnapshot::default(), 7, true, false, true);
        assert_eq!(first.revision, 1);

        let mut meters_only = DeviceSnapshot::default();
        meters_only.meters.input = [-20.0, -21.0];
        meters_only.meters.output = [-10.0, -11.0];
        assert_eq!(
            actor
                .stamp_with(meters_only, 8, true, false, false)
                .revision,
            1
        );

        let changed = actor.stamp_with(DeviceSnapshot::default(), 9, true, false, true);
        assert_eq!(changed.revision, 2);
    }

    #[test]
    fn a_meter_only_device_change_does_not_bump_the_revision() {
        let mut actor = test_actor();
        actor.device = Some(scripted_device(vec![
            Step::new(
                command::read("root"),
                root_reply(&[(r"root\sys\_meters\_in0", -20.0)]),
            ),
            Step::new(
                command::read("root"),
                root_reply(&[(r"root\sys\_meters\_in0", -21.0)]),
            ),
        ]));

        actor.device.as_mut().unwrap().read_root().unwrap();
        let snapshot = actor.device.as_ref().unwrap().state();
        let first = actor.stamp(snapshot);
        assert_eq!(first.revision, 1);
        let stamped_revision = actor.last_store_revision;

        // Only a meter leaf changed: the store revision moves, the actor
        // revision must not.
        actor.device.as_mut().unwrap().read_root().unwrap();
        assert_ne!(
            actor.device.as_ref().unwrap().store_revision(),
            stamped_revision
        );
        let snapshot = actor.device.as_ref().unwrap().state();
        let same = actor.stamp(snapshot);
        assert_eq!(same.revision, 1);
    }

    #[test]
    fn a_board_device_change_bumps_the_revision() {
        let mut actor = test_actor();
        actor.device = Some(scripted_device(vec![
            Step::new(
                command::read("root"),
                root_reply(&[(r"root\app\amp\gain", 5.0)]),
            ),
            Step::new(
                command::read("root"),
                root_reply(&[(r"root\app\amp\gain", 7.2)]),
            ),
        ]));

        actor.device.as_mut().unwrap().read_root().unwrap();
        let snapshot = actor.device.as_ref().unwrap().state();
        let first = actor.stamp(snapshot);
        assert_eq!(first.revision, 1);

        actor.device.as_mut().unwrap().read_root().unwrap();
        let snapshot = actor.device.as_ref().unwrap().state();
        let changed = actor.stamp(snapshot);
        assert_eq!(changed.revision, 2);
    }

    #[test]
    fn connection_loss_schedules_a_reconnect_and_bumps_generation() {
        let mut actor = test_actor();
        actor.device = Some(Device::scripted(Vec::new()));
        actor.last_info = Some(test_info());
        actor.connected.store(true, Ordering::SeqCst);
        let generation = actor.generation.load(Ordering::SeqCst);

        actor.connection_lost("socket closed");

        assert!(actor.device.is_none());
        assert!(!actor.connected.load(Ordering::SeqCst));
        assert!(actor.generation.load(Ordering::SeqCst) > generation);
        assert!(actor.reconnect_at.is_some());
        assert_eq!(actor.last_error.as_deref(), Some("socket closed"));
    }

    #[test]
    fn disconnect_cancels_reconnect() {
        let mut actor = test_actor();
        actor.device = Some(Device::scripted(Vec::new()));
        actor.reconnect_at = Some(Instant::now());
        actor.disconnect();
        assert!(actor.last_target.is_none());
        assert!(actor.reconnect_at.is_none());
        assert!(!actor.connected.load(Ordering::SeqCst));
    }

    #[test]
    fn install_marks_connected_and_clears_backoff() {
        let mut actor = test_actor();
        actor.reconnect_at = Some(Instant::now());
        actor.reconnect_attempts = 3;
        let generation = actor.generation.load(Ordering::SeqCst);
        actor.install(
            Device::scripted(Vec::new()),
            test_info(),
            Target::Tcp {
                host: "127.0.0.1".to_string(),
                port: 45678,
            },
        );
        assert!(actor.connected.load(Ordering::SeqCst));
        assert!(actor.generation.load(Ordering::SeqCst) > generation);
        assert!(actor.reconnect_at.is_none());
        assert_eq!(actor.reconnect_attempts, 0);
    }

    fn test_info() -> ConnectionInfo {
        ConnectionInfo {
            address: "tcp:127.0.0.1:45678".to_string(),
            transport: "network 127.0.0.1:45678".to_string(),
            device_name: "Simulator".to_string(),
            firmware: "test".to_string(),
            node_count: 0,
            auth: Default::default(),
        }
    }

    /// A transport whose link is already gone: every command write fails.
    struct OffTransport;

    impl Transport for OffTransport {
        fn description(&self) -> String {
            "off test link".to_string()
        }

        fn open(&mut self) -> Result<(), ProtocolError> {
            Ok(())
        }

        fn close(&mut self) {}

        fn write_all(&mut self, _bytes: &[u8]) -> Result<(), ProtocolError> {
            Err(ProtocolError::Io("the device is off".to_string()))
        }

        fn read(&mut self, _buffer: &mut [u8], _timeout: Duration) -> Result<usize, ProtocolError> {
            Ok(0)
        }
    }

    /// A network link that can fail transiently and recover. The failure is a
    /// protocol error, not a lost link, so the actor's strike counter decides
    /// when to close the session instead of closing it on the first tick.
    struct FlakyNetworkTransport {
        failing: Arc<AtomicBool>,
        writes: Arc<Mutex<Vec<String>>>,
        pending: Vec<u8>,
    }

    impl FlakyNetworkTransport {
        fn new(failing: Arc<AtomicBool>) -> Self {
            Self {
                failing,
                writes: Arc::new(Mutex::new(Vec::new())),
                pending: Vec::new(),
            }
        }
    }

    fn browse_writes(writes: &Arc<Mutex<Vec<String>>>) -> usize {
        writes
            .lock()
            .unwrap()
            .iter()
            .filter(|write| write.starts_with("browse root"))
            .count()
    }

    impl Transport for FlakyNetworkTransport {
        fn description(&self) -> String {
            "network flaky test".to_string()
        }

        fn open(&mut self) -> Result<(), ProtocolError> {
            Ok(())
        }

        fn close(&mut self) {}

        fn write_all(&mut self, bytes: &[u8]) -> Result<(), ProtocolError> {
            self.writes
                .lock()
                .unwrap()
                .push(String::from_utf8_lossy(bytes).into_owned());
            if self.failing.load(Ordering::SeqCst) {
                return Err(ProtocolError::Protocol("link busy".to_string()));
            }
            self.pending = root_reply(&[(r"root\app\amp\gain", 5.0)]);
            Ok(())
        }

        fn read(&mut self, buffer: &mut [u8], _timeout: Duration) -> Result<usize, ProtocolError> {
            if self.pending.is_empty() {
                return Ok(0);
            }
            let count = buffer.len().min(self.pending.len());
            buffer[..count].copy_from_slice(&self.pending[..count]);
            self.pending.drain(..count);
            Ok(count)
        }
    }

    #[test]
    fn a_failed_browse_refresh_reports_the_link_as_lost() {
        let mut actor = test_actor();
        actor.device = Some(Device::new(OffTransport));
        actor.last_info = Some(test_info());
        actor.connected.store(true, Ordering::SeqCst);
        actor.last_poll = Instant::now() - Duration::from_secs(10);
        actor.last_browse = Instant::now() - Duration::from_secs(10);

        actor.tick();

        assert!(
            actor.device.is_none(),
            "a refresh where nothing answered must close the connection"
        );
        assert!(!actor.connected.load(Ordering::SeqCst));
    }

    fn tuner_reply(path: &str, value: serde_json::Value) -> Vec<u8> {
        let mut text = format!(
            "{path}:{}\n",
            serde_json::json!({ "type": "item", "value": value })
        );
        text.push('\0');
        text.into_bytes()
    }

    fn read_command(path: &str) -> String {
        String::from_utf8_lossy(&command::read(path)).into_owned()
    }

    fn seed_tuner_on(device: &mut Device, transport: &TestTransport) {
        device
            .read_path(TUNER_ON_PATH, Duration::from_millis(150))
            .unwrap();
        transport.clear_writes();
    }

    #[test]
    fn poll_timestamps_are_recorded_after_io() {
        let transport = TestTransport::with_read_delay(
            vec![Step::new(
                command::read("root"),
                root_reply(&[(r"root\app\amp\gain", 5.0)]),
            )],
            Duration::from_millis(50),
        );
        let mut actor = test_actor();
        actor.device = Some(linked_device(transport));
        let stale = Instant::now() - Duration::from_secs(10);
        actor.last_poll = stale;
        actor.last_browse = stale;

        let started = Instant::now();
        actor.tick();

        assert!(
            actor.last_poll >= started + Duration::from_millis(50),
            "the poll timestamp must be stamped after the blocking read, not before it"
        );
    }

    #[test]
    fn snapshot_reads_do_not_reset_the_error_strikes() {
        let mut actor = test_actor();
        actor.device = Some(Device::scripted(Vec::new()));
        actor.consecutive_errors = 2;

        let _ = actor.snapshot();

        assert_eq!(
            actor.consecutive_errors, 2,
            "only device I/O may clear the connection-loss strikes"
        );
    }

    #[test]
    fn tuner_close_does_not_sleep_on_the_actor_thread() {
        let transport = TestTransport::new(vec![
            Step::new(
                command::read(TUNER_ON_PATH),
                tuner_reply(TUNER_ON_PATH, serde_json::json!("ON")),
            ),
            Step::new(
                command::write_value(TUNER_ON_PATH, &serde_json::json!("OFF")).unwrap(),
                tuner_reply(TUNER_ON_PATH, serde_json::json!("OFF")),
            ),
            // The pedal ignores the first OFF write; the scheduled retry (or,
            // before this fix, the 80 ms in-line sleep) handles the second.
            Step::new(
                command::read(TUNER_ON_PATH),
                tuner_reply(TUNER_ON_PATH, serde_json::json!("ON")),
            ),
            Step::new(
                command::write_value(TUNER_ON_PATH, &serde_json::json!("OFF")).unwrap(),
                tuner_reply(TUNER_ON_PATH, serde_json::json!("OFF")),
            ),
            Step::new(
                command::read(TUNER_ON_PATH),
                tuner_reply(TUNER_ON_PATH, serde_json::json!("OFF")),
            ),
        ]);
        let mut actor = test_actor();
        actor.device = Some(linked_device(transport.clone()));
        seed_tuner_on(actor.device.as_mut().unwrap(), &transport);

        let started = Instant::now();
        actor.tuner_close(0).unwrap();
        let elapsed = started.elapsed();

        assert!(
            elapsed < Duration::from_millis(50),
            "tuner_close parked the actor for {elapsed:?}; the retry belongs on the scheduler"
        );
    }

    #[test]
    fn tuner_close_retries_off_on_the_next_tick() {
        let transport = TestTransport::new(vec![
            Step::new(
                command::read(TUNER_ON_PATH),
                tuner_reply(TUNER_ON_PATH, serde_json::json!("ON")),
            ),
            Step::new(
                command::write_value(TUNER_ON_PATH, &serde_json::json!("OFF")).unwrap(),
                tuner_reply(TUNER_ON_PATH, serde_json::json!("OFF")),
            ),
            Step::new(
                command::read(TUNER_ON_PATH),
                tuner_reply(TUNER_ON_PATH, serde_json::json!("ON")),
            ),
            Step::new(
                command::write_value(TUNER_ON_PATH, &serde_json::json!("OFF")).unwrap(),
                tuner_reply(TUNER_ON_PATH, serde_json::json!("OFF")),
            ),
            Step::new(
                command::read(TUNER_ON_PATH),
                tuner_reply(TUNER_ON_PATH, serde_json::json!("OFF")),
            ),
        ]);
        let mut actor = test_actor();
        actor.device = Some(linked_device(transport.clone()));
        seed_tuner_on(actor.device.as_mut().unwrap(), &transport);

        actor.tuner_close(0).unwrap();

        assert_eq!(
            actor
                .device
                .as_ref()
                .unwrap()
                .nodes()
                .value_str(TUNER_ON_PATH),
            Some("ON")
        );
        assert!(
            actor.tuner_close_due.is_some(),
            "a close the pedal ignored must leave a retry scheduled"
        );

        // The scheduler would wake at the due instant; run that tick now so the
        // test does not wait out the real retry delay.
        actor.tuner_close_due = Some(Instant::now());
        actor.tick();

        assert_eq!(
            actor
                .device
                .as_ref()
                .unwrap()
                .nodes()
                .value_str(TUNER_ON_PATH),
            Some("OFF"),
            "the scheduled retry must still turn the tuner off"
        );
        assert!(actor.tuner_close_due.is_none());
        assert_eq!(actor.tuner_close_attempts, 0);
    }

    fn tuner_off_write_count(transport: &TestTransport) -> usize {
        transport
            .writes()
            .iter()
            .filter(|write| write.starts_with("write "))
            .count()
    }

    #[test]
    fn tuner_close_failures_warn_unless_the_link_is_gone() {
        // A timeout is not a lost link: the UI keeps the session and shows a
        // warning, or it would sit offline until a real reconnect.
        assert_eq!(
            tuner_close_event(&Err(ProtocolError::Timeout), 0).channel(),
            Some(WARNING_EVENT)
        );
        assert_eq!(
            tuner_close_event(&Err(ProtocolError::InvalidRequest("busy".into())), 0).channel(),
            Some(WARNING_EVENT)
        );
        // A pedal that keeps reporting ON is stuck, not disconnected.
        assert_eq!(
            tuner_close_event(&Ok(false), TUNER_CLOSE_MAX_ATTEMPTS - 1).channel(),
            Some(WARNING_EVENT)
        );
        // Only a genuine connection loss may reach the error channel.
        assert_eq!(
            tuner_close_event(&Err(ProtocolError::ConnectionClosed), 0).channel(),
            Some(ERROR_EVENT)
        );
        assert_eq!(
            tuner_close_event(&Err(ProtocolError::Io("gone".into())), 0).channel(),
            Some(ERROR_EVENT)
        );
    }

    #[test]
    fn tuner_close_retry_bounds_the_scheduler_wait() {
        let transport = TestTransport::new(vec![
            Step::new(
                command::read(TUNER_ON_PATH),
                tuner_reply(TUNER_ON_PATH, serde_json::json!("ON")),
            ),
            Step::new(
                command::write_value(TUNER_ON_PATH, &serde_json::json!("OFF")).unwrap(),
                tuner_reply(TUNER_ON_PATH, serde_json::json!("OFF")),
            ),
            Step::new(
                command::read(TUNER_ON_PATH),
                tuner_reply(TUNER_ON_PATH, serde_json::json!("ON")),
            ),
        ]);
        let mut actor = test_actor();
        actor.device = Some(linked_device(transport.clone()));
        seed_tuner_on(actor.device.as_mut().unwrap(), &transport);

        actor.tuner_close(0).unwrap();
        assert!(actor.tuner_close_due.is_some());

        let wait = actor.wait_duration();
        assert!(
            wait <= TUNER_CLOSE_RETRY_DELAY,
            "the scheduler must wake for the tuner retry, not the next poll (waited {wait:?})"
        );
    }

    #[test]
    fn tuner_close_stuck_reports_once_and_never_writes_again() {
        let transport = TestTransport::new(vec![
            Step::new(
                command::read(TUNER_ON_PATH),
                tuner_reply(TUNER_ON_PATH, serde_json::json!("ON")),
            ),
            Step::new(
                command::write_value(TUNER_ON_PATH, &serde_json::json!("OFF")).unwrap(),
                tuner_reply(TUNER_ON_PATH, serde_json::json!("OFF")),
            ),
            Step::new(
                command::read(TUNER_ON_PATH),
                tuner_reply(TUNER_ON_PATH, serde_json::json!("ON")),
            ),
            Step::new(
                command::write_value(TUNER_ON_PATH, &serde_json::json!("OFF")).unwrap(),
                tuner_reply(TUNER_ON_PATH, serde_json::json!("OFF")),
            ),
            Step::new(
                command::read(TUNER_ON_PATH),
                tuner_reply(TUNER_ON_PATH, serde_json::json!("ON")),
            ),
        ]);
        let mut actor = test_actor();
        actor.device = Some(linked_device(transport.clone()));
        seed_tuner_on(actor.device.as_mut().unwrap(), &transport);

        actor.tuner_close(0).unwrap();
        assert_eq!(tuner_off_write_count(&transport), 1);

        // Scheduled retry: the pedal still refuses, so the budget is spent and
        // the stuck outcome warns instead of writing again.
        actor.tuner_close_due = Some(Instant::now());
        actor.tick();
        assert_eq!(tuner_off_write_count(&transport), 2);
        assert!(actor.tuner_close_due.is_none());
        assert_eq!(actor.tuner_close_attempts, 0);

        actor.retry_tuner_close();
        assert_eq!(
            tuner_off_write_count(&transport),
            2,
            "a stuck close must not keep writing at every tick"
        );
    }

    #[test]
    fn tuner_open_cancels_a_pending_close_retry() {
        let transport = TestTransport::new(vec![
            Step::new(
                command::read(TUNER_ON_PATH),
                tuner_reply(TUNER_ON_PATH, serde_json::json!("ON")),
            ),
            Step::new(
                command::write_value(TUNER_ON_PATH, &serde_json::json!("OFF")).unwrap(),
                tuner_reply(TUNER_ON_PATH, serde_json::json!("OFF")),
            ),
            Step::new(
                command::read(TUNER_ON_PATH),
                tuner_reply(TUNER_ON_PATH, serde_json::json!("ON")),
            ),
            Step::new(
                command::read(TUNER_ON_PATH),
                tuner_reply(TUNER_ON_PATH, serde_json::json!("ON")),
            ),
            Step::new(
                command::read(TUNER_FREQ_PATH),
                tuner_reply(TUNER_FREQ_PATH, serde_json::json!(110.0)),
            ),
            Step::new(
                command::read(TUNER_LEVEL_PATH),
                tuner_reply(TUNER_LEVEL_PATH, serde_json::json!(-18.0)),
            ),
            Step::new(
                command::read(TUNER_REF_PATH),
                tuner_reply(TUNER_REF_PATH, serde_json::json!("440")),
            ),
        ]);
        let mut actor = test_actor();
        actor.device = Some(linked_device(transport.clone()));
        seed_tuner_on(actor.device.as_mut().unwrap(), &transport);

        actor.tuner_close(0).unwrap();
        assert!(actor.tuner_close_due.is_some());
        transport.clear_writes();

        let view = actor.tuner_open(0).unwrap();

        assert!(view.enabled);
        assert!(
            actor.tuner_close_due.is_none(),
            "re-opening the deck must cancel the pending OFF retry"
        );
        assert!(
            !transport
                .writes()
                .iter()
                .any(|write| write.starts_with("write ")),
            "an already-on tuner must not be rewritten, and the retry must not fire"
        );
    }

    #[test]
    fn tuner_reads_only_the_enabled_paths() {
        // OFF: the frequency, level, and reference leaves are not worth a
        // round trip while the tuner is closed.
        let transport = TestTransport::new(vec![
            Step::new(
                command::read(TUNER_ON_PATH),
                tuner_reply(TUNER_ON_PATH, serde_json::json!("ON")),
            ),
            Step::new(
                command::read(TUNER_ON_PATH),
                tuner_reply(TUNER_ON_PATH, serde_json::json!("OFF")),
            ),
        ]);
        let mut device = linked_device(transport.clone());
        seed_tuner_on(&mut device, &transport);

        let view = read_tuner(&mut device, false);

        assert!(!view.enabled);
        assert_eq!(transport.writes(), vec![read_command(TUNER_ON_PATH)]);

        // ON: the live leaves are read, but the reference is not re-read.
        let transport = TestTransport::new(vec![
            Step::new(
                command::read(TUNER_ON_PATH),
                tuner_reply(TUNER_ON_PATH, serde_json::json!("ON")),
            ),
            Step::new(
                command::read(TUNER_ON_PATH),
                tuner_reply(TUNER_ON_PATH, serde_json::json!("ON")),
            ),
            Step::new(
                command::read(TUNER_FREQ_PATH),
                tuner_reply(TUNER_FREQ_PATH, serde_json::json!(110.0)),
            ),
            Step::new(
                command::read(TUNER_LEVEL_PATH),
                tuner_reply(TUNER_LEVEL_PATH, serde_json::json!(-18.0)),
            ),
            Step::new(
                command::read(TUNER_REF_PATH),
                tuner_reply(TUNER_REF_PATH, serde_json::json!("432")),
            ),
        ]);
        let mut device = linked_device(transport.clone());
        seed_tuner_on(&mut device, &transport);

        let view = read_tuner(&mut device, false);

        assert!(view.enabled);
        assert_eq!(view.note, "A2");
        assert!((view.level + 18.0).abs() < f64::EPSILON);
        assert_eq!(
            transport.writes(),
            vec![
                read_command(TUNER_ON_PATH),
                read_command(TUNER_FREQ_PATH),
                read_command(TUNER_LEVEL_PATH),
            ]
        );
        assert_eq!(
            transport.remaining_steps(),
            1,
            "a poll must not re-read the reference pitch"
        );
    }

    #[test]
    fn tuner_open_reads_the_reference_pitch() {
        let transport = TestTransport::new(vec![
            Step::new(
                command::read(TUNER_ON_PATH),
                tuner_reply(TUNER_ON_PATH, serde_json::json!("ON")),
            ),
            Step::new(
                command::read(TUNER_ON_PATH),
                tuner_reply(TUNER_ON_PATH, serde_json::json!("ON")),
            ),
            Step::new(
                command::read(TUNER_FREQ_PATH),
                tuner_reply(TUNER_FREQ_PATH, serde_json::json!(432.0)),
            ),
            Step::new(
                command::read(TUNER_LEVEL_PATH),
                tuner_reply(TUNER_LEVEL_PATH, serde_json::json!(-20.0)),
            ),
            Step::new(
                command::read(TUNER_REF_PATH),
                tuner_reply(TUNER_REF_PATH, serde_json::json!("432")),
            ),
        ]);
        let mut device = linked_device(transport.clone());
        seed_tuner_on(&mut device, &transport);

        let view = read_tuner(&mut device, true);

        assert!((view.reference - 432.0).abs() < f64::EPSILON);
        assert_eq!(
            transport.writes().last(),
            Some(&read_command(TUNER_REF_PATH)),
            "opening the deck reads the reference once"
        );
        assert_eq!(transport.remaining_steps(), 0);
    }

    #[test]
    fn rejects_a_write_queued_before_a_reconnect() {
        let mut actor = test_actor();
        actor.close_current();

        let (reply, response) = oneshot::channel();
        actor.handle(ActorRequest {
            generation: 0,
            command: ActorCommand::SetValue {
                path: r"root\sys\alias".to_string(),
                value: serde_json::json!("Stale"),
                reply,
            },
        });
        let error = response.blocking_recv().unwrap().unwrap_err();
        assert_eq!(error.code, "stale_connection");
    }

    #[test]
    #[ignore = "requires STOMP_TEST_TCP and STOMP_TEST_PASSWORD for a real password-protected pedal"]
    fn connects_with_a_password_and_reconnects_against_hardware() {
        let Ok(address) = std::env::var("STOMP_TEST_TCP") else {
            return;
        };
        let Ok(password) = std::env::var("STOMP_TEST_PASSWORD") else {
            return;
        };
        tauri::async_runtime::block_on(async {
            let handle = ActorHandle::spawn();
            let info = handle
                .call(|reply| ActorCommand::Connect {
                    address: address.clone(),
                    password: Some(password.clone()),
                    reply,
                })
                .await
                .expect("password connect");
            assert!(info.auth.required, "pedal should require a password");
            assert!(info.auth.authenticated, "password should be accepted");

            let snapshot = handle
                .call(|reply| ActorCommand::Snapshot { reply })
                .await
                .expect("snapshot");
            assert!(snapshot.auth.required);
            assert!(snapshot.auth.authenticated);
            let drive = snapshot
                .chain
                .blocks
                .iter()
                .find(|block| block.path == r"root\app\drive")
                .expect("drive block");
            let before = drive.on.unwrap_or(false);

            let toggled = handle
                .call(|reply| ActorCommand::SetBlock {
                    path: r"root\app\drive".to_string(),
                    on: !before,
                    reply,
                })
                .await
                .expect("authenticated toggle");
            let after = toggled
                .chain
                .blocks
                .iter()
                .find(|block| block.path == r"root\app\drive")
                .expect("drive block after toggle")
                .on
                .unwrap_or(false);
            assert_ne!(before, after);

            let restored = handle
                .call(|reply| ActorCommand::SetBlock {
                    path: r"root\app\drive".to_string(),
                    on: before,
                    reply,
                })
                .await
                .expect("authenticated restore");
            assert_eq!(
                restored
                    .chain
                    .blocks
                    .iter()
                    .find(|block| block.path == r"root\app\drive")
                    .expect("drive block after restore")
                    .on
                    .unwrap_or(false),
                before
            );

            handle
                .call(|reply| ActorCommand::Disconnect { reply })
                .await
                .expect("disconnect");
            let reconnected = handle
                .call(|reply| ActorCommand::Connect {
                    address: address.clone(),
                    password: Some(password.clone()),
                    reply,
                })
                .await
                .expect("password reconnect");
            assert!(reconnected.auth.authenticated);

            // Exercise the keyring path the UI/reconnect flow uses when no
            // password is passed to connect().
            crate::credentials::save(&address, &password).expect("save keyring password");
            handle
                .call(|reply| ActorCommand::Disconnect { reply })
                .await
                .expect("disconnect before keyring reconnect");
            let keyring_connected = handle
                .call(|reply| ActorCommand::Connect {
                    address: address.clone(),
                    password: None,
                    reply,
                })
                .await
                .expect("keyring reconnect");
            assert!(keyring_connected.auth.authenticated);
            crate::credentials::forget(&address).expect("remove keyring password");
        });
    }

    #[test]
    #[ignore = "requires STOMP_TEST_TCP to point at a running simulator"]
    fn connects_reads_and_writes_against_a_simulator() {
        let Ok(address) = std::env::var("STOMP_TEST_TCP") else {
            return;
        };
        tauri::async_runtime::block_on(async {
            let handle = ActorHandle::spawn();
            let info = handle
                .call(|reply| ActorCommand::Connect {
                    address,
                    password: None,
                    reply,
                })
                .await
                .expect("actor connect");
            assert!(info.node_count > 0);
            let snapshot = handle
                .call(|reply| ActorCommand::Snapshot { reply })
                .await
                .expect("actor snapshot");
            assert!(snapshot.connected);
            assert!(!snapshot.chain.blocks.is_empty());
            let drive_before = snapshot
                .chain
                .blocks
                .iter()
                .find(|block| block.path == r"root\app\drive")
                .map(|block| block.control_revision)
                .expect("drive block");

            let updated = handle
                .call(|reply| ActorCommand::SetValue {
                    path: r"root\app\drive\gain".to_string(),
                    value: serde_json::json!(7.2),
                    reply,
                })
                .await
                .expect("actor write");
            let drive_after = updated
                .chain
                .blocks
                .iter()
                .find(|block| block.path == r"root\app\drive")
                .map(|block| block.control_revision)
                .expect("drive block after write");
            assert_ne!(drive_before, drive_after);
            let repeat = handle
                .call(|reply| ActorCommand::Snapshot { reply })
                .await
                .expect("repeat snapshot");
            assert_eq!(repeat.revision, updated.revision);

            let alias = handle
                .call(|reply| ActorCommand::SetAlias {
                    alias: "Actor Test".to_string(),
                    reply,
                })
                .await
                .expect("actor alias write");
            assert!(alias.revision >= 1);

            let tuner = handle
                .call(|reply| ActorCommand::TunerOpen { reply })
                .await
                .expect("tuner open");
            assert!(tuner.available);
            assert!(tuner.enabled);
            assert_eq!(tuner.note, "A2");
            assert!((tuner.frequency - 110.0).abs() < 0.1);
            let duplicate = handle
                .call(|reply| ActorCommand::TunerOpen { reply })
                .await
                .expect("second tuner open");
            assert!(duplicate.enabled);
            handle
                .call(|reply| ActorCommand::TunerClose { reply })
                .await
                .expect("tuner close");
            let polled = handle
                .call(|reply| ActorCommand::TunerPoll { reply })
                .await
                .expect("tuner poll after close");
            assert!(!polled.enabled, "tuner close must write OFF");

            // Even when the pedal tuner was already on before the deck opened,
            // closing the deck must still turn it off.
            handle
                .call(|reply| ActorCommand::SetValue {
                    path: TUNER_ON_PATH.to_string(),
                    value: serde_json::json!("ON"),
                    reply,
                })
                .await
                .expect("turn the tuner on outside the deck");
            let already_on = handle
                .call(|reply| ActorCommand::TunerOpen { reply })
                .await
                .expect("tuner open while already on");
            assert!(already_on.enabled);
            handle
                .call(|reply| ActorCommand::TunerClose { reply })
                .await
                .expect("tuner close while already on");
            let polled_again = handle
                .call(|reply| ActorCommand::TunerPoll { reply })
                .await
                .expect("tuner poll after closing an already-on tuner");
            assert!(!polled_again.enabled, "tuner close must force OFF");

            let diagnostics = handle
                .call(|reply| ActorCommand::Diagnostics { reply })
                .await
                .expect("actor diagnostics");
            assert!(diagnostics.status.connected);
            assert!(diagnostics.snapshot.is_some());

            handle
                .call(|reply| ActorCommand::Disconnect { reply })
                .await
                .expect("actor disconnect");
            assert!(!handle.is_connected());
        });
    }

    fn test_snapshot() -> DeviceSnapshot {
        DeviceSnapshot::default()
    }

    fn scripted_device(steps: Vec<Step>) -> Device {
        let mut transport = ScriptedTransport::new(steps);
        transport.open().unwrap();
        Device::new(transport)
    }

    /// Build a `read root` reply frame for the given node values.
    fn root_reply(values: &[(&str, f64)]) -> Vec<u8> {
        let mut text = String::new();
        for (path, value) in values {
            text.push_str(&format!(
                "{path}:{}\n",
                serde_json::json!({ "type": "item", "value": value })
            ));
        }
        text.push('\0');
        text.into_bytes()
    }

    fn test_actor() -> Actor {
        let (_tx, rx) = mpsc::channel();
        Actor {
            rx,
            app: Arc::new(Mutex::new(None)),
            generation: Arc::new(AtomicU64::new(0)),
            connected: Arc::new(AtomicBool::new(false)),
            pending_writes: Arc::new(AtomicUsize::new(0)),
            upload_active: Arc::new(AtomicBool::new(false)),
            upload_cancel: Arc::new(AtomicBool::new(false)),
            download_active: Arc::new(AtomicBool::new(false)),
            download_cancel: Arc::new(AtomicBool::new(false)),
            device: None,
            last_target: Some(Target::Tcp {
                host: "127.0.0.1".to_string(),
                port: 45678,
            }),
            last_password: None,
            last_info: None,
            last_snapshot: None,
            revision: 0,
            last_store_revision: FORCE_REVISION,
            last_connected: false,
            last_auth: AuthStatus::default(),
            last_poll: Instant::now(),
            last_browse: Instant::now(),
            poll_resume_at: Instant::now(),
            reconnect_at: None,
            reconnect_attempts: 0,
            consecutive_errors: 0,
            tuner_close_due: None,
            tuner_close_attempts: 0,
            last_error: None,
            foreground: true,
            paused: false,
            force_browse: false,
            force_full: false,
            perf_first_snapshot_logged: true,
        }
    }

    fn pc_map_identity() -> Vec<usize> {
        (0..60).collect()
    }

    fn cpst_reply(entries: &[usize]) -> Vec<u8> {
        let mut bytes = format!(
            r"root\cpst:{}",
            serde_json::json!({
                "type": "ctrl",
                "src": "midipc",
                "ref": "root\\app\\preset",
                "value": entries
            })
        )
        .into_bytes();
        bytes.push(0);
        bytes
    }

    fn pc_map_actor(steps: Vec<Step>) -> Actor {
        let mut transport = ScriptedTransport::new(steps);
        transport.open().unwrap();
        let mut actor = test_actor();
        actor.device = Some(Device::new(transport));
        actor
    }

    #[test]
    fn midi_pc_map_conflict_returns_the_current_array_without_writing() {
        let current = pc_map_identity();
        let stale_base = vec![7usize; 60];
        let mut actor = pc_map_actor(vec![Step::new(
            command::read(r"root\cpst"),
            cpst_reply(&current),
        )]);

        let (reply, response) = oneshot::channel();
        actor.handle(ActorRequest {
            generation: 0,
            command: ActorCommand::SetMidiPcMap {
                entries: stale_base.clone(),
                expected_base: Some(stale_base),
                force: false,
                reply,
            },
        });

        let result = response.blocking_recv().unwrap().unwrap();
        match result {
            MidiPcMapApplyResult::Conflict {
                current: got,
                snapshot,
            } => {
                assert_eq!(got, current);
                assert_eq!(snapshot.midi.pc_map.as_ref().unwrap().entries, current);
            }
            other => panic!("expected a conflict, got {other:?}"),
        }
        // The script only queued a read; a write would have exhausted the
        // script and failed the apply. The node store still holds the read.
        assert_eq!(
            stomp_device::midi::pc_entries(actor.device.as_ref().unwrap().nodes()),
            Some(current)
        );
    }

    #[test]
    fn midi_pc_map_applied_writes_and_returns_the_new_entries() {
        let current = pc_map_identity();
        let entries: Vec<usize> = (0..60).map(|i| (i + 3) % 60).collect();
        let mut actor = pc_map_actor(vec![
            Step::new(command::read(r"root\cpst"), cpst_reply(&current)),
            Step::new(
                command::write_value(r"root\cpst", &serde_json::json!(entries)).unwrap(),
                cpst_reply(&entries),
            ),
            Step::new(command::read(r"root\cpst"), cpst_reply(&entries)),
        ]);

        let (reply, response) = oneshot::channel();
        actor.handle(ActorRequest {
            generation: 0,
            command: ActorCommand::SetMidiPcMap {
                entries: entries.clone(),
                expected_base: Some(current),
                force: false,
                reply,
            },
        });

        let result = response.blocking_recv().unwrap().unwrap();
        match result {
            MidiPcMapApplyResult::Applied { snapshot } => {
                assert_eq!(snapshot.midi.pc_map.as_ref().unwrap().entries, entries);
            }
            other => panic!("expected applied, got {other:?}"),
        }
    }
}
