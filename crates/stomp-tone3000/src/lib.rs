//! TONE3000 OAuth, bounded catalog, and model download client.
//!
//! The client deliberately keeps the API contract narrow: Select-flow OAuth,
//! the bounded trending/latest lists, one tone/model lookup, and one model
//! download at a time. Tokens stay in the Rust side; the webview only receives
//! normalized metadata and paths.

pub mod auth;
pub mod client;
pub mod error;
pub mod loopback;
pub mod store;
pub mod types;

pub use client::{DownloadedFile, Tone3000Client};
pub use error::{Result, Tone3000Error};
pub use types::*;

pub const API_BASE: &str = "https://www.tone3000.com/api/v1";
pub const WEB_BASE: &str = "https://www.tone3000.com";
pub const NAM_MAX_BYTES: usize = 8 * 1024 * 1024;
pub const IR_MAX_BYTES: usize = 4 * 1024 * 1024;
pub const AUTH_TIMEOUT: std::time::Duration = std::time::Duration::from_secs(300);

/// Validate a downloaded capture with the same codec checks the uploader uses.
pub fn validate_download(format: &str, bytes: &[u8]) -> Result<()> {
    let kind = if format == "ir" {
        stomp_upload::UploadKind::Ir
    } else {
        stomp_upload::UploadKind::Nam
    };
    stomp_upload::validate_capture(kind, bytes)
        .map_err(|error| Tone3000Error::InvalidCapture(error.to_string()))
}

/// Validate a downloaded capture in place, without buffering the whole file.
pub fn validate_download_file(format: &str, path: &std::path::Path) -> Result<()> {
    let kind = if format == "ir" {
        stomp_upload::UploadKind::Ir
    } else {
        stomp_upload::UploadKind::Nam
    };
    stomp_upload::validate_capture_file(kind, path)
        .map_err(|error| Tone3000Error::InvalidCapture(error.to_string()))
}
