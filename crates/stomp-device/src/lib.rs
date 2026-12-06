//! Device orchestration: connect, browse, writes, chain edits, uploads, and
//! the derived snapshot the UI consumes.

pub mod device;
pub mod midi;
pub mod snapshot;

pub use device::{
    parse_host_port, preset_summary, setting_paths, validate_alias, validate_wifi_password,
    validate_wifi_ssid, AuthStatus, ChainEdit, ConnectionInfo, Device, DownloadProgress,
    DownloadedListFile, ImportOptions, ImportPreflight, ImportReport, PresetExport, UploadProgress,
    UploadResult, WifiStatus, BROWSE_TIMEOUT, DEFAULT_POLL_INTERVAL, DEFAULT_TIMEOUT,
    PRESET_SLOT_SIZE, WIFI_PASSWORD_PATH, WIFI_SSID_PATH, WIFI_STATE_PATH,
};
pub use snapshot::*;
