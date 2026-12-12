use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};
use stomp_tone3000::auth::{self, authorize_url, parse_callback};
use stomp_tone3000::loopback::LoopbackListener;
use stomp_tone3000::store;
use stomp_tone3000::types::{DownloadRecord, ToneDto, ToneListKind};
use stomp_tone3000::{
    Tone3000Client, Tone3000Error, API_BASE, AUTH_TIMEOUT, IR_MAX_BYTES, NAM_MAX_BYTES,
};
use tauri::{AppHandle, Emitter, Manager};
use tauri_plugin_opener::OpenerExt;
use tokio::sync::Mutex;

use crate::credentials;
use crate::error::IpcError;

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Tone3000Status {
    pub configured: bool,
    pub connected: bool,
    pub account: Option<String>,
    pub message: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Tone3000FlowEvent {
    pub status: String,
    pub tone_id: Option<String>,
    pub message: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Tone3000DownloadResult {
    pub path: String,
    pub name: String,
    pub size: usize,
    pub kind: String,
    pub record: DownloadRecord,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Tone3000DownloadSettings {
    pub downloads_dir: String,
    pub default_downloads_dir: String,
}

#[derive(Debug, Default, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
struct StoredSettings {
    downloads_dir: Option<String>,
}

#[derive(Default)]
struct Session {
    access_token: Option<String>,
    refresh_token: Option<String>,
    expires_at: Option<Instant>,
    account: Option<String>,
    /// Set when the refresh exchange returns a non-retryable error. The UI
    /// switches from a dead Disconnect button to the Connect panel.
    reconnect_required: bool,
}

struct PendingFlow {
    client_id: String,
    code: String,
    verifier: String,
    redirect_uri: String,
    tone_id: Option<String>,
    received_at: Instant,
}

pub struct Tone3000Service {
    client: Option<Tone3000Client>,
    client_id: Option<String>,
    api_base: String,
    session: Mutex<Session>,
    session_loaded: AtomicBool,
    session_load_lock: Mutex<()>,
    refresh_lock: Mutex<()>,
    flow: Mutex<Option<tokio::task::JoinHandle<()>>>,
    callback_received: AtomicBool,
    last_flow: Mutex<Option<Tone3000FlowEvent>>,
    pending_flow: Mutex<Option<PendingFlow>>,
    foreground: AtomicBool,
    /// Tests set this to false so a mock token exchange can never overwrite the
    /// real OS credential store.
    persist_credentials: bool,
}

impl Tone3000Service {
    pub fn new() -> Self {
        let client_id = std::env::var("STOMPSTATION_TONE3000_CLIENT_ID")
            .ok()
            .map(|value| value.trim().to_string())
            .filter(|value| !value.is_empty())
            .or_else(|| {
                option_env!("STOMPSTATION_TONE3000_CLIENT_ID")
                    .map(str::to_string)
                    .filter(|value| !value.trim().is_empty())
            });
        Self {
            client: Tone3000Client::new().ok(),
            client_id,
            api_base: API_BASE.to_string(),
            session: Mutex::new(Session {
                refresh_token: None,
                ..Session::default()
            }),
            session_loaded: AtomicBool::new(false),
            session_load_lock: Mutex::new(()),
            refresh_lock: Mutex::new(()),
            flow: Mutex::new(None),
            callback_received: AtomicBool::new(false),
            last_flow: Mutex::new(None),
            pending_flow: Mutex::new(None),
            // Desktop is always foreground. On Android MainActivity drives this
            // from onPause/onResume so a backgrounded callback is not exchanged
            // while the process can be frozen or cut off the network.
            foreground: AtomicBool::new(cfg!(not(target_os = "android"))),
            persist_credentials: true,
        }
    }

    fn client(&self) -> Result<&Tone3000Client, IpcError> {
        self.client
            .as_ref()
            .ok_or_else(|| IpcError::internal("TONE3000 client could not be created"))
    }

    /// Load the OS credential store on first session use rather than at app
    /// construction. On Linux the keyring can block on Secret Service during
    /// startup; this keeps it off the launch path and off the main thread.
    async fn ensure_session_loaded(&self) {
        if self
            .session_loaded
            .load(std::sync::atomic::Ordering::SeqCst)
        {
            return;
        }
        let _guard = self.session_load_lock.lock().await;
        if self
            .session_loaded
            .load(std::sync::atomic::Ordering::SeqCst)
        {
            return;
        }
        let refresh_token = credentials::load_tone3000();
        let mut session = self.session.lock().await;
        if session.refresh_token.is_none() {
            session.refresh_token = refresh_token;
        }
        drop(session);
        self.session_loaded
            .store(true, std::sync::atomic::Ordering::SeqCst);
    }

    fn client_id(&self) -> Result<String, IpcError> {
        self.client_id.clone().ok_or_else(|| {
            IpcError::internal("TONE3000 is not configured: set STOMPSTATION_TONE3000_CLIENT_ID")
        })
    }

    /// Records a flow result before emitting it. Android pauses the WebView
    /// while the system browser is open, so the event can be missed; the
    /// frontend reads this copy when the app resumes.
    async fn emit_flow(&self, app: &AppHandle, event: Tone3000FlowEvent) {
        self.record_flow(&event).await;
        let _ = app.emit("tone3000://flow", event);
    }

    async fn record_flow(&self, event: &Tone3000FlowEvent) {
        *self.last_flow.lock().await = Some(event.clone());
    }

    pub async fn take_flow(&self) -> Option<Tone3000FlowEvent> {
        self.last_flow.lock().await.take()
    }

    /// Completes a callback that arrived while the app was backgrounded. This
    /// only runs once the app is foreground again, because Android can freeze
    /// the process and revoke network access while Chrome is open. Exchanging
    /// the code in the background made the callback fail even though the
    /// browser had just delivered it.
    async fn take_pending_flow(&self) -> Option<Tone3000FlowEvent> {
        let pending = {
            let mut guard = self.pending_flow.lock().await;
            guard.take()
        }?;
        if pending.received_at.elapsed() > AUTH_TIMEOUT {
            return Some(Tone3000FlowEvent {
                status: "error".to_string(),
                tone_id: None,
                message: Some("TONE3000 sign-in expired; start again".to_string()),
            });
        }
        let client = match self.client() {
            Ok(client) => client,
            Err(error) => {
                return Some(Tone3000FlowEvent {
                    status: "error".to_string(),
                    tone_id: None,
                    message: Some(error.message),
                });
            }
        };
        let mut attempts = 0u32;
        let token = loop {
            match auth::exchange_code(
                client.http(),
                &self.api_base,
                &pending.client_id,
                &pending.code,
                &pending.verifier,
                &pending.redirect_uri,
            )
            .await
            {
                Ok(token) => break token,
                Err(error)
                    if matches!(error, Tone3000Error::Http(_) | Tone3000Error::Io(_))
                        && attempts < 2 =>
                {
                    attempts += 1;
                    tokio::time::sleep(Duration::from_millis(500 * u64::from(attempts))).await;
                }
                Err(error) => {
                    return Some(Tone3000FlowEvent {
                        status: "error".to_string(),
                        tone_id: None,
                        message: Some(error.to_string()),
                    });
                }
            }
        };
        {
            let mut session = self.session.lock().await;
            session.access_token = Some(token.access_token.clone());
            session.reconnect_required = false;
            session.account = None;
            session.expires_at = Some(
                Instant::now() + Duration::from_secs(token.expires_in.saturating_sub(60).max(30)),
            );
            if let Some(refresh) = token.refresh_token.clone() {
                session.refresh_token = Some(refresh.clone());
                if self.persist_credentials {
                    if let Err(error) = credentials::save_tone3000(&refresh) {
                        eprintln!("TONE3000 token save failed: {error}");
                    }
                }
            }
        }
        Some(Tone3000FlowEvent {
            status: "complete".to_string(),
            tone_id: pending.tone_id,
            message: None,
        })
    }

    /// Called from the Android lifecycle bridge. Pausing the activity clears
    /// the foreground flag; resuming completes any callback the browser left
    /// behind while Chrome was in front.
    pub async fn set_foreground(&self, app: &AppHandle, foreground: bool) {
        self.foreground.store(foreground, Ordering::SeqCst);
        if !foreground {
            return;
        }
        if let Some(event) = self.take_pending_flow().await {
            self.emit_flow(app, event).await;
        }
    }

    pub async fn status(&self) -> Tone3000Status {
        self.ensure_session_loaded().await;
        let (mut connected, mut account, mut reconnect_required) = self.session_state().await;
        if connected && account.is_none() {
            account = self.restore_account().await;
            let state = self.session_state().await;
            connected = state.0;
            account = account.or(state.1);
            reconnect_required = state.2;
        }
        Tone3000Status {
            configured: self.client_id.is_some() && self.client.is_some(),
            connected,
            account,
            message: if self.client_id.is_none() {
                Some(
                    "Set STOMPSTATION_TONE3000_CLIENT_ID to enable the live TONE3000 client."
                        .to_string(),
                )
            } else if connected {
                None
            } else if reconnect_required {
                Some("TONE3000 session expired; connect again.".to_string())
            } else {
                Some("Connect a TONE3000 account to load the live catalog.".to_string())
            },
        }
    }

    async fn session_state(&self) -> (bool, Option<String>, bool) {
        let session = self.session.lock().await;
        (
            (session.access_token.is_some() || session.refresh_token.is_some())
                && !session.reconnect_required,
            session.account.clone(),
            session.reconnect_required,
        )
    }

    /// Retry the stored session once, then report the resulting status.
    ///
    /// An expired refresh token is cleared by `access_token`; a network
    /// failure leaves the token intact so the user can retry without signing
    /// in again.
    pub async fn reconnect(&self) -> Tone3000Status {
        let has_refresh = {
            let mut session = self.session.lock().await;
            session.reconnect_required = false;
            session.access_token = None;
            session.expires_at = None;
            session.refresh_token.is_some()
        };
        if has_refresh {
            let _ = self.access_token().await;
        }
        self.status().await
    }

    /// Fetches the profile name for a session restored from the stored refresh
    /// token, so the session card can show the account before any other request.
    async fn restore_account(&self) -> Option<String> {
        let token = self.access_token().await.ok()?;
        let account = tokio::time::timeout(Duration::from_secs(5), self.fetch_account(&token))
            .await
            .ok()
            .flatten();
        if let Some(account) = &account {
            self.session.lock().await.account = Some(account.clone());
        }
        account
    }

    pub async fn begin_select(
        self: &Arc<Self>,
        app: &AppHandle,
        gear: Option<String>,
        format: Option<String>,
        prompt: Option<String>,
    ) -> Result<(), IpcError> {
        let client_id = self.client_id()?;
        let _ = self.client()?;
        let loopback = LoopbackListener::bind().await.map_err(ipc_error)?;
        let redirect_uri = loopback.redirect_uri();
        let pkce = auth::generate_pkce();
        let state = auth::random_state();

        if let Some(previous) = self.flow.lock().await.take() {
            previous.abort();
        }
        self.callback_received.store(false, Ordering::SeqCst);
        *self.last_flow.lock().await = None;
        *self.pending_flow.lock().await = None;

        let url = authorize_url(
            &client_id,
            &redirect_uri,
            &state,
            &pkce.challenge,
            gear.as_deref(),
            format.as_deref(),
            prompt.as_deref(),
        );
        app.opener()
            .open_url(url, Some("inAppBrowser"))
            .map_err(|error| {
                IpcError::internal(format!("could not open the TONE3000 sign-in page: {error}"))
            })?;

        let service = Arc::clone(self);
        let app_handle = app.clone();
        let task = tokio::spawn(async move {
            let result = run_select_flow(
                service.clone(),
                app_handle.clone(),
                loopback,
                client_id,
                state,
                pkce.verifier,
                redirect_uri,
            )
            .await;
            if let Err(error) = result {
                service
                    .emit_flow(
                        &app_handle,
                        Tone3000FlowEvent {
                            status: "error".to_string(),
                            tone_id: None,
                            message: Some(error.to_string()),
                        },
                    )
                    .await;
            }
            *service.flow.lock().await = None;
        });
        *self.flow.lock().await = Some(task);
        Ok(())
    }

    pub async fn cancel_flow(self: &Arc<Self>, app: &AppHandle) -> Result<(), IpcError> {
        let had_pending = self.pending_flow.lock().await.take().is_some();
        let aborted = self.cancel_pending_flow().await;
        if !had_pending && !aborted {
            return Ok(());
        }
        self.emit_flow(
            app,
            Tone3000FlowEvent {
                status: "cancelled".to_string(),
                tone_id: None,
                message: None,
            },
        )
        .await;
        Ok(())
    }

    /// Aborts a waiting flow unless the browser already delivered its callback,
    /// in which case the token exchange is allowed to finish.
    async fn cancel_pending_flow(&self) -> bool {
        if self.callback_received.load(Ordering::SeqCst) {
            return false;
        }
        if let Some(task) = self.flow.lock().await.take() {
            task.abort();
        }
        true
    }

    pub async fn list(
        &self,
        kind: String,
        gear: Option<String>,
        page: u32,
        page_size: u32,
    ) -> Result<Vec<ToneDto>, IpcError> {
        let kind = ToneListKind::parse(&kind)
            .ok_or_else(|| IpcError::internal("unknown TONE3000 list"))?;
        let client = self.client()?;
        let gear = gear.filter(|value| !value.trim().is_empty());

        let token = self.access_token().await?;
        match client
            .list_tones(&token, kind, gear.as_deref(), page, page_size)
            .await
        {
            Ok(tones) => Ok(tones),
            Err(Tone3000Error::Unauthorized) => {
                self.force_refresh(&token).await?;
                let token = self.access_token().await?;
                client
                    .list_tones(&token, kind, gear.as_deref(), page, page_size)
                    .await
                    .map_err(ipc_error)
            }
            Err(error) => Err(ipc_error(error)),
        }
    }

    pub async fn get_tone(&self, tone_id: String) -> Result<ToneDto, IpcError> {
        let client = self.client()?;
        let token = self.access_token().await?;
        match client.get_tone(&token, &tone_id).await {
            Ok(tone) => Ok(tone),
            Err(Tone3000Error::Unauthorized) => {
                self.force_refresh(&token).await?;
                let token = self.access_token().await?;
                client.get_tone(&token, &tone_id).await.map_err(ipc_error)
            }
            Err(error) => Err(ipc_error(error)),
        }
    }

    #[allow(clippy::too_many_arguments)]
    pub async fn download_model(
        &self,
        app: &AppHandle,
        tone_id: String,
        tone_title: String,
        creator_handle: String,
        license: String,
        model_id: String,
        target: Option<String>,
        slot: Option<usize>,
    ) -> Result<Tone3000DownloadResult, IpcError> {
        let client = self.client()?;
        let mut token = self.access_token().await?;

        let model = match client.find_model(&token, &tone_id, &model_id).await {
            Ok(model) => model,
            Err(Tone3000Error::Unauthorized) => {
                self.force_refresh(&token).await?;
                token = self.access_token().await?;
                client
                    .find_model(&token, &tone_id, &model_id)
                    .await
                    .map_err(ipc_error)?
            }
            Err(error) => return Err(ipc_error(error)),
        };

        let max_bytes = if model.format == "ir" {
            IR_MAX_BYTES
        } else {
            NAM_MAX_BYTES
        };
        let root = downloads_root(app)?;
        store::ensure_root(&root).map_err(ipc_error)?;
        let record = DownloadRecord {
            id: store::record_id(&tone_id, &model_id),
            tone_id: tone_id.clone(),
            model_id: model_id.clone(),
            tone_title,
            model_name: model.name.clone(),
            creator_handle,
            format: model.format.clone(),
            target,
            slot,
            downloaded_at: store::display_time(),
            path: String::new(),
            bytes: 0,
            license,
        };
        let path = store::model_path(&root, &record);
        let part = path.with_extension("part");
        let downloaded = match client
            .download_model_to(&token, &model, max_bytes, &part)
            .await
        {
            Ok(downloaded) => downloaded,
            Err(Tone3000Error::Unauthorized) => {
                self.force_refresh(&token).await?;
                token = self.access_token().await?;
                client
                    .download_model_to(&token, &model, max_bytes, &part)
                    .await
                    .map_err(ipc_error)?
            }
            Err(error) => return Err(ipc_error(error)),
        };
        if let Err(error) = stomp_tone3000::validate_download_file(&model.format, &part) {
            let _ = std::fs::remove_file(&part);
            return Err(ipc_error(error));
        }

        let path =
            store::finish_model(&root, &record, &part, downloaded.bytes).map_err(|error| {
                let _ = std::fs::remove_file(&part);
                ipc_error(error)
            })?;
        let record = DownloadRecord {
            path: path.to_string_lossy().to_string(),
            bytes: downloaded.bytes as usize,
            ..record
        };
        Ok(Tone3000DownloadResult {
            path: record.path.clone(),
            name: record.model_name.clone(),
            size: downloaded.bytes as usize,
            kind: record.format.clone(),
            record,
        })
    }

    pub async fn list_downloads(&self, app: &AppHandle) -> Result<Vec<DownloadRecord>, IpcError> {
        let root = downloads_root(app)?;
        store::list_downloads(&root).map_err(ipc_error)
    }

    pub async fn delete_download(&self, app: &AppHandle, id: String) -> Result<bool, IpcError> {
        let root = downloads_root(app)?;
        store::delete_download(&root, &id).map_err(ipc_error)
    }

    pub async fn clear_downloads(&self, app: &AppHandle) -> Result<usize, IpcError> {
        let root = downloads_root(app)?;
        store::clear_downloads(&root).map_err(ipc_error)
    }

    pub fn download_settings(&self, app: &AppHandle) -> Result<Tone3000DownloadSettings, IpcError> {
        let default = default_downloads_root(app)?;
        let root = downloads_root(app)?;
        Ok(Tone3000DownloadSettings {
            downloads_dir: root.to_string_lossy().to_string(),
            default_downloads_dir: default.to_string_lossy().to_string(),
        })
    }

    pub async fn set_downloads_dir(
        &self,
        app: &AppHandle,
        directory: String,
    ) -> Result<Tone3000DownloadSettings, IpcError> {
        #[cfg(target_os = "android")]
        {
            let _ = directory;
            return Err(IpcError::internal(
                "custom TONE3000 download folders are not supported on Android",
            ));
        }

        #[cfg(not(target_os = "android"))]
        {
            set_downloads_dir(app, directory)?;
            self.download_settings(app)
        }
    }

    pub async fn sign_out(&self) -> Result<(), IpcError> {
        self.reset_session(false).await;
        if self.persist_credentials {
            credentials::forget_tone3000().map_err(IpcError::internal)?;
        }
        Ok(())
    }

    /// Forget the in-memory session and, unless a caller is about to report the
    /// credential-store error, remove the stored refresh token too.
    async fn reset_session(&self, forget_credentials: bool) {
        {
            let mut session = self.session.lock().await;
            *session = Session::default();
        }
        *self.pending_flow.lock().await = None;
        *self.last_flow.lock().await = None;
        if forget_credentials && self.persist_credentials {
            if let Err(error) = credentials::forget_tone3000() {
                eprintln!("TONE3000 token removal failed: {error}");
            }
        }
    }

    async fn access_token(&self) -> Result<String, IpcError> {
        self.ensure_session_loaded().await;
        // Single-flight refresh: at most one token exchange runs at a time.
        let _refresh_guard = self.refresh_lock.lock().await;
        self.access_token_locked().await
    }

    /// Body of `access_token` with the refresh lock already held.
    async fn access_token_locked(&self) -> Result<String, IpcError> {
        let client_id = self.client_id()?;
        let client = self.client()?;
        let session = self.session.lock().await;
        let now = Instant::now();
        if let (Some(access), Some(expires_at)) = (&session.access_token, session.expires_at) {
            if expires_at > now + Duration::from_secs(30) {
                return Ok(access.clone());
            }
        }
        let refresh = session.refresh_token.clone().ok_or_else(|| IpcError {
            code: "tone3000_auth_required".to_string(),
            message: "TONE3000 sign-in is required".to_string(),
            retryable: false,
        })?;
        drop(session);

        let token =
            match auth::refresh_token(client.http(), &self.api_base, &client_id, &refresh).await {
                Ok(token) => token,
                Err(error @ Tone3000Error::InvalidGrant) => {
                    self.reset_session(true).await;
                    return Err(ipc_error(error));
                }
                Err(error @ Tone3000Error::Unauthorized) => {
                    // The token endpoint rejected this refresh token. Keep it only
                    // long enough for the user to see that reconnecting is needed;
                    // `status` reports disconnected so the UI offers Connect.
                    self.session.lock().await.reconnect_required = true;
                    return Err(ipc_error(error));
                }
                Err(error @ Tone3000Error::Api(_)) => {
                    // A transient token-endpoint failure must not discard a still
                    // valid refresh token or claim the session expired.
                    return Err(ipc_error(error));
                }
                Err(error) => return Err(ipc_error(error)),
            };
        let mut session = self.session.lock().await;
        session.access_token = Some(token.access_token.clone());
        session.reconnect_required = false;
        session.expires_at =
            Some(Instant::now() + Duration::from_secs(token.expires_in.saturating_sub(60).max(30)));
        if let Some(refresh) = token.refresh_token.clone() {
            session.refresh_token = Some(refresh.clone());
            if self.persist_credentials {
                if let Err(error) = credentials::save_tone3000(&refresh) {
                    eprintln!("TONE3000 token save failed: {error}");
                }
            }
        }
        Ok(token.access_token)
    }

    /// Refresh after a 401. Only clear the token that actually failed: a
    /// concurrent request may already have exchanged it, and a second
    /// exchange with the same (possibly rotated) refresh token can sign the
    /// user out.
    async fn force_refresh(&self, failed_token: &str) -> Result<(), IpcError> {
        self.ensure_session_loaded().await;
        let _refresh_guard = self.refresh_lock.lock().await;
        {
            let mut session = self.session.lock().await;
            if session.access_token.as_deref() != Some(failed_token) {
                return Ok(());
            }
            session.access_token = None;
            session.expires_at = None;
        }
        self.access_token_locked().await.map(|_| ())
    }

    async fn fetch_account(&self, token: &str) -> Option<String> {
        let client = self.client().ok()?;
        let profile = client.get_user(token).await.ok()?;
        profile.username.or(profile.display_name)
    }
}

async fn run_select_flow(
    service: Arc<Tone3000Service>,
    app: AppHandle,
    loopback: LoopbackListener,
    client_id: String,
    expected_state: String,
    verifier: String,
    redirect_uri: String,
) -> Result<(), Tone3000Error> {
    let query = loopback.wait_for_callback(AUTH_TIMEOUT).await?;
    service.callback_received.store(true, Ordering::SeqCst);
    let params = parse_callback(&query);
    if let Some(error) = params.error {
        let message = params.error_description.unwrap_or(error);
        return Err(Tone3000Error::Api(message));
    }
    if params.state.as_deref() != Some(expected_state.as_str()) {
        return Err(Tone3000Error::StateMismatch);
    }
    if params.canceled && params.code.is_none() {
        service
            .emit_flow(
                &app,
                Tone3000FlowEvent {
                    status: "cancelled".to_string(),
                    tone_id: None,
                    message: None,
                },
            )
            .await;
        return Ok(());
    }
    let Some(code) = params.code else {
        service
            .emit_flow(
                &app,
                Tone3000FlowEvent {
                    status: "cancelled".to_string(),
                    tone_id: None,
                    message: None,
                },
            )
            .await;
        return Ok(());
    };

    *service.pending_flow.lock().await = Some(PendingFlow {
        client_id,
        code,
        verifier,
        redirect_uri,
        tone_id: params.tone_id,
        received_at: Instant::now(),
    });
    // Desktop (and an Android flow that finished while the app was still
    // foreground) can complete immediately. On Android the browser leaves the
    // activity paused, so set_foreground(true) picks this up on return.
    if service.foreground.load(Ordering::SeqCst) {
        if let Some(event) = service.take_pending_flow().await {
            service.emit_flow(&app, event).await;
        }
    }
    Ok(())
}

pub(crate) fn downloads_root(app: &AppHandle) -> Result<PathBuf, IpcError> {
    let default = default_downloads_root(app)?;
    let stored = read_settings(app);
    Ok(stored
        .downloads_dir
        .map(PathBuf::from)
        .filter(|path| !path.as_os_str().is_empty())
        .unwrap_or(default))
}

fn default_downloads_root(app: &AppHandle) -> Result<PathBuf, IpcError> {
    app.path()
        .app_data_dir()
        .map(|directory| directory.join("tone3000"))
        .map_err(|error| {
            IpcError::internal(format!("could not resolve the app data folder: {error}"))
        })
}

fn settings_path(app: &AppHandle) -> Result<PathBuf, IpcError> {
    app.path()
        .app_config_dir()
        .map(|directory| directory.join("tone3000.json"))
        .map_err(|error| {
            IpcError::internal(format!("could not resolve the app config folder: {error}"))
        })
}

fn read_settings(app: &AppHandle) -> StoredSettings {
    let Ok(path) = settings_path(app) else {
        return StoredSettings::default();
    };
    let Ok(contents) = std::fs::read_to_string(path) else {
        return StoredSettings::default();
    };
    serde_json::from_str(&contents).unwrap_or_default()
}

fn write_settings(app: &AppHandle, settings: &StoredSettings) -> Result<(), IpcError> {
    let path = settings_path(app)?;
    let Some(parent) = path.parent() else {
        return Err(IpcError::internal("TONE3000 settings path has no parent"));
    };
    std::fs::create_dir_all(parent).map_err(|error| {
        IpcError::internal(format!("could not create the app config folder: {error}"))
    })?;
    let json = serde_json::to_string_pretty(settings)
        .map_err(|error| IpcError::internal(format!("could not encode settings: {error}")))?;
    let temporary = path.with_extension("json.tmp");
    std::fs::write(&temporary, format!("{json}\n"))
        .map_err(|error| IpcError::internal(format!("could not write settings: {error}")))?;
    if path.exists() {
        std::fs::remove_file(&path).map_err(|error| {
            let _ = std::fs::remove_file(&temporary);
            IpcError::internal(format!("could not replace settings: {error}"))
        })?;
    }
    std::fs::rename(&temporary, &path).map_err(|error| {
        let _ = std::fs::remove_file(&temporary);
        IpcError::internal(format!("could not finish settings write: {error}"))
    })
}

#[cfg(not(target_os = "android"))]
fn set_downloads_dir(app: &AppHandle, directory: String) -> Result<(), IpcError> {
    let trimmed = directory.trim();
    if trimmed.is_empty() {
        return Err(IpcError::internal("the downloads folder cannot be empty"));
    }
    let requested = PathBuf::from(trimmed);
    let requested = if requested.is_absolute() {
        requested
    } else {
        std::env::current_dir()
            .map_err(|error| IpcError::internal(format!("could not resolve the folder: {error}")))?
            .join(requested)
    };
    std::fs::create_dir_all(&requested).map_err(|error| {
        IpcError::internal(format!("could not create the downloads folder: {error}"))
    })?;

    let current = downloads_root(app)?;
    let current = current.canonicalize().unwrap_or(current);
    let requested = requested.canonicalize().unwrap_or(requested);
    if current == requested {
        return Ok(());
    }
    if current.starts_with(&requested) || requested.starts_with(&current) {
        return Err(IpcError::internal(
            "the TONE3000 downloads folder cannot contain or sit inside the current folder",
        ));
    }

    store::move_downloads(&current, &requested).map_err(ipc_error)?;
    write_settings(
        app,
        &StoredSettings {
            downloads_dir: Some(requested.to_string_lossy().to_string()),
        },
    )
}

fn ipc_error(error: Tone3000Error) -> IpcError {
    IpcError {
        code: error.code().to_string(),
        message: error.to_string(),
        retryable: error.retryable(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    use tokio::net::TcpListener;

    async fn mock_user_server() -> (String, tokio::task::JoinHandle<String>) {
        let listener = TcpListener::bind(("127.0.0.1", 0)).await.unwrap();
        let base = format!("http://127.0.0.1:{}", listener.local_addr().unwrap().port());
        let server = tokio::spawn(async move {
            let (mut socket, _) = listener.accept().await.unwrap();
            let mut buffer = [0u8; 4096];
            let count = socket.read(&mut buffer).await.unwrap();
            let request = String::from_utf8_lossy(&buffer[..count]).to_string();
            let body = br#"{"username":"nightowl"}"#;
            let response = format!(
                "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
                body.len()
            );
            socket.write_all(response.as_bytes()).await.unwrap();
            socket.write_all(body).await.unwrap();
            socket.shutdown().await.unwrap();
            request
        });
        (base, server)
    }

    async fn mock_token_server() -> (String, tokio::task::JoinHandle<Vec<String>>) {
        let listener = TcpListener::bind(("127.0.0.1", 0)).await.unwrap();
        let base = format!("http://127.0.0.1:{}", listener.local_addr().unwrap().port());
        let server = tokio::spawn(async move {
            let mut requests = Vec::new();
            let (mut socket, _) = listener.accept().await.unwrap();
            let mut buffer = [0u8; 8192];
            let count = socket.read(&mut buffer).await.unwrap();
            let request = String::from_utf8_lossy(&buffer[..count]).to_string();
            let body = br#"{"access_token":"access-2","refresh_token":"refresh-2","expires_in":3600,"token_type":"Bearer"}"#;
            let response = format!(
                "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
                body.len()
            );
            socket.write_all(response.as_bytes()).await.unwrap();
            socket.write_all(body).await.unwrap();
            socket.shutdown().await.unwrap();
            requests.push(request);
            requests
        });
        (base, server)
    }

    async fn mock_token_error_server() -> (String, tokio::task::JoinHandle<()>) {
        let listener = TcpListener::bind(("127.0.0.1", 0)).await.unwrap();
        let base = format!("http://127.0.0.1:{}", listener.local_addr().unwrap().port());
        let server = tokio::spawn(async move {
            let (mut socket, _) = listener.accept().await.unwrap();
            let mut buffer = [0u8; 4096];
            let _ = socket.read(&mut buffer).await.unwrap();
            let body = br#"{"error":"invalid_grant"}"#;
            let response = format!(
                "HTTP/1.1 400 Bad Request\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
                body.len()
            );
            socket.write_all(response.as_bytes()).await.unwrap();
            socket.write_all(body).await.unwrap();
            socket.shutdown().await.unwrap();
        });
        (base, server)
    }

    fn restored_service(base: &str) -> Tone3000Service {
        Tone3000Service {
            client: Some(Tone3000Client::with_bases(base, base).unwrap()),
            client_id: Some("client-id".to_string()),
            api_base: base.to_string(),
            session: Mutex::new(Session {
                access_token: Some("access-token".to_string()),
                refresh_token: Some("refresh-token".to_string()),
                expires_at: Some(Instant::now() + Duration::from_secs(3600)),
                account: None,
                reconnect_required: false,
            }),
            refresh_lock: Mutex::new(()),
            flow: Mutex::new(None),
            callback_received: AtomicBool::new(false),
            last_flow: Mutex::new(None),
            pending_flow: Mutex::new(None),
            foreground: AtomicBool::new(true),
            persist_credentials: false,
            session_loaded: AtomicBool::new(true),
            session_load_lock: Mutex::new(()),
        }
    }

    #[tokio::test(flavor = "current_thread")]
    async fn keeps_a_flow_that_already_received_the_browser_callback() {
        let service = restored_service("http://127.0.0.1:1");
        assert!(service.cancel_pending_flow().await);

        service.callback_received.store(true, Ordering::SeqCst);
        assert!(!service.cancel_pending_flow().await);
    }

    #[tokio::test(flavor = "current_thread")]
    async fn keeps_the_last_flow_for_resume_once() {
        let service = restored_service("http://127.0.0.1:1");
        service
            .record_flow(&Tone3000FlowEvent {
                status: "complete".to_string(),
                tone_id: Some("42".to_string()),
                message: None,
            })
            .await;

        let taken = service.take_flow().await.expect("flow");
        assert_eq!(taken.status, "complete");
        assert_eq!(taken.tone_id.as_deref(), Some("42"));
        assert!(service.take_flow().await.is_none());
    }

    #[tokio::test(flavor = "current_thread")]
    async fn completes_a_pending_callback_after_the_app_resumes() {
        let (base, server) = mock_token_server().await;
        let service = restored_service(&base);
        *service.pending_flow.lock().await = Some(PendingFlow {
            client_id: "client-id".to_string(),
            code: "test-code".to_string(),
            verifier: "test-verifier".to_string(),
            redirect_uri: "http://127.0.0.1:43210/callback".to_string(),
            tone_id: Some("117833".to_string()),
            received_at: Instant::now(),
        });

        let flow = service.take_pending_flow().await.expect("pending flow");

        assert_eq!(flow.status, "complete");
        assert_eq!(flow.tone_id.as_deref(), Some("117833"));
        assert!(service.pending_flow.lock().await.is_none());
        let session = service.session.lock().await;
        assert_eq!(session.access_token.as_deref(), Some("access-2"));
        assert_eq!(session.refresh_token.as_deref(), Some("refresh-2"));
        drop(session);

        let requests = server.await.unwrap();
        assert_eq!(requests.len(), 1);
        assert!(requests[0].starts_with("POST /oauth/token "));
        assert!(requests[0].contains("grant_type=authorization_code"));
        assert!(requests[0].contains("code=test-code"));
        assert!(requests[0].contains("code_verifier=test-verifier"));
    }

    #[tokio::test(flavor = "current_thread")]
    async fn clears_an_invalid_refresh_token_on_reconnect() {
        let (base, server) = mock_token_error_server().await;
        let service = restored_service(&base);

        let status = service.reconnect().await;

        assert!(!status.connected);
        let session = service.session.lock().await;
        assert!(session.access_token.is_none());
        assert!(session.refresh_token.is_none());
        drop(session);
        server.await.unwrap();
    }

    #[tokio::test(flavor = "current_thread")]
    async fn restores_the_account_name_for_a_stored_session() {
        let (base, server) = mock_user_server().await;
        let service = restored_service(&base);

        let status = service.status().await;

        assert!(status.connected);
        assert_eq!(status.account.as_deref(), Some("nightowl"));
        let request = server.await.unwrap();
        assert!(request.starts_with("GET /user "));
        assert!(request
            .to_ascii_lowercase()
            .contains("authorization: bearer access-token"));
    }
}
