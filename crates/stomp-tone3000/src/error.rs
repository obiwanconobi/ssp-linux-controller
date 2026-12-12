use thiserror::Error;

#[derive(Debug, Error)]
pub enum Tone3000Error {
    #[error("TONE3000 request failed: {0}")]
    Http(String),
    #[error("TONE3000 sign-in is required")]
    Unauthorized,
    #[error("TONE3000 session expired; reconnect")]
    InvalidGrant,
    #[error("TONE3000 is rate-limiting requests; wait and retry")]
    RateLimited,
    #[error("TONE3000 server error: {0}")]
    Server(String),
    #[error("TONE3000 item was not found")]
    NotFound,
    #[error("TONE3000 sign-in was cancelled")]
    Cancelled,
    #[error("TONE3000 sign-in timed out")]
    Timeout,
    #[error("TONE3000 sign-in state did not match")]
    StateMismatch,
    #[error("TONE3000 returned an error: {0}")]
    Api(String),
    #[error("TONE3000 returned an unusable response: {0}")]
    InvalidResponse(String),
    #[error("this model is larger than the StompStation slot limit")]
    TooLarge,
    #[error("TONE3000 returned a file StompStation cannot load: {0}")]
    InvalidCapture(String),
    #[error("invalid TONE3000 URL: {0}")]
    Url(String),
    #[error("I/O error: {0}")]
    Io(#[from] std::io::Error),
    #[error("JSON error: {0}")]
    Json(#[from] serde_json::Error),
}

impl Tone3000Error {
    pub fn code(&self) -> &'static str {
        match self {
            Self::Unauthorized | Self::InvalidGrant => "tone3000_auth_required",
            Self::RateLimited => "tone3000_rate_limited",
            Self::Cancelled | Self::Timeout => "tone3000_cancelled",
            Self::StateMismatch => "tone3000_state_mismatch",
            Self::TooLarge => "tone3000_model_too_large",
            Self::InvalidCapture(_) => "tone3000_capture_invalid",
            Self::NotFound => "tone3000_not_found",
            Self::Api(_)
            | Self::Server(_)
            | Self::Http(_)
            | Self::InvalidResponse(_)
            | Self::Url(_) => "tone3000_request_failed",
            Self::Io(_) | Self::Json(_) => "tone3000_io",
        }
    }

    pub fn retryable(&self) -> bool {
        matches!(
            self,
            Self::RateLimited | Self::Server(_) | Self::Http(_) | Self::Io(_)
        )
    }
}

pub type Result<T> = std::result::Result<T, Tone3000Error>;
