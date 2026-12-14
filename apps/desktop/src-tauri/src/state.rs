use std::sync::atomic::AtomicBool;
use std::sync::Arc;

use crate::actor::ActorHandle;
use crate::tone3000::Tone3000Service;
use crate::upload_cache::UploadPrepCache;

#[derive(Clone)]
pub struct AppState {
    /// Single owner of the device transport, command queue, poller, and
    /// reconnect scheduler.
    pub actor: ActorHandle,
    /// The simulator/browser board is only auto-loaded when the app is started
    /// with `--demo` or `STOMPSTATION_DEMO=1`.
    pub demo_allowed: Arc<AtomicBool>,
    /// TONE3000 OAuth session and download library.
    pub tone3000: Arc<Tone3000Service>,
    /// One prepared upload reused between preflight and begin.
    pub upload_cache: Arc<UploadPrepCache>,
}

impl Default for AppState {
    fn default() -> Self {
        Self {
            actor: ActorHandle::spawn(),
            demo_allowed: Arc::new(AtomicBool::new(false)),
            tone3000: Arc::new(Tone3000Service::new()),
            upload_cache: Arc::new(UploadPrepCache::default()),
        }
    }
}

impl AppState {
    pub fn is_connected(&self) -> bool {
        self.actor.is_connected()
    }
}
