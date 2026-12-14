use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::{Duration, Instant, SystemTime};

use stomp_upload::{PreparedUpload, UploadKind};

/// Identity of one source file. A changed mtime or length invalidates the
/// prepared upload so a stale chunk set can never be sent.
#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) struct UploadPrepKey {
    pub path: PathBuf,
    pub len: u64,
    pub modified: Option<SystemTime>,
}

struct CachedUpload {
    key: UploadPrepKey,
    target: String,
    kind: UploadKind,
    slot_size: usize,
    prepared: PreparedUpload,
    stored_at: Instant,
}

/// One-entry cache for the preflight -> begin handoff.
pub(crate) struct UploadPrepCache {
    ttl: Duration,
    entry: Mutex<Option<CachedUpload>>,
}

impl UploadPrepCache {
    pub(crate) fn new(ttl: Duration) -> Self {
        Self {
            ttl,
            entry: Mutex::new(None),
        }
    }

    pub(crate) fn store(
        &self,
        key: UploadPrepKey,
        target: String,
        kind: UploadKind,
        slot_size: usize,
        prepared: PreparedUpload,
    ) {
        if let Ok(mut entry) = self.entry.lock() {
            *entry = Some(CachedUpload {
                key,
                target,
                kind,
                slot_size,
                prepared,
                stored_at: Instant::now(),
            });
        }
    }

    pub(crate) fn take(
        &self,
        key: &UploadPrepKey,
        target: &str,
        kind: UploadKind,
        slot_size: usize,
    ) -> Option<PreparedUpload> {
        let mut entry = self.entry.lock().ok()?;
        let cached = entry.as_ref()?;
        if cached.stored_at.elapsed() >= self.ttl
            || cached.key != *key
            || cached.target != target
            || cached.kind != kind
            || cached.slot_size != slot_size
        {
            *entry = None;
            return None;
        }
        entry.take().map(|cached| cached.prepared)
    }

    /// Take a preflight entry by path when the source file has since been
    /// deleted or moved. Metadata checks still apply to every other lookup.
    pub(crate) fn take_for_path(
        &self,
        path: &Path,
        target: &str,
        kind: UploadKind,
        slot_size: usize,
    ) -> Option<PreparedUpload> {
        let mut entry = self.entry.lock().ok()?;
        let cached = entry.as_ref()?;
        if cached.stored_at.elapsed() >= self.ttl
            || cached.key.path != path
            || cached.target != target
            || cached.kind != kind
            || cached.slot_size != slot_size
        {
            *entry = None;
            return None;
        }
        entry.take().map(|cached| cached.prepared)
    }

    pub(crate) fn clear(&self) {
        if let Ok(mut entry) = self.entry.lock() {
            *entry = None;
        }
    }
}

impl Default for UploadPrepCache {
    fn default() -> Self {
        Self::new(Duration::from_secs(60))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::{Duration, SystemTime};

    const TEST_RAW: &[u8] = br#"{"version":"0.5.4","architecture":"WaveNet","config":{},"weights":[0.0,0.1],"sample_rate":48000,"metadata":{"name":"Cache Test","gear_type":"amp"}}"#;

    fn test_key(path: &str, len: u64, secs: u64) -> UploadPrepKey {
        UploadPrepKey {
            path: std::path::PathBuf::from(path),
            len,
            modified: Some(SystemTime::UNIX_EPOCH + Duration::from_secs(secs)),
        }
    }

    fn test_prepared() -> PreparedUpload {
        stomp_upload::prepare_upload(UploadKind::Nam, TEST_RAW, "Cache Test", Some(65536)).unwrap()
    }

    #[test]
    fn cache_takes_only_a_matching_fresh_entry() {
        let cache = UploadPrepCache::new(Duration::from_secs(60));
        let key = test_key("a.nam", 3, 10);
        let prepared = test_prepared();
        cache.store(
            key.clone(),
            "root\\nam_amp".to_string(),
            UploadKind::Nam,
            65536,
            prepared.clone(),
        );
        assert_eq!(
            cache.take(&key, "root\\nam_amp", UploadKind::Nam, 65536),
            Some(prepared)
        );
        assert_eq!(
            cache.take(&key, "root\\nam_amp", UploadKind::Nam, 65536),
            None
        );

        cache.store(
            key.clone(),
            "root\\nam_amp".to_string(),
            UploadKind::Nam,
            65536,
            test_prepared(),
        );
        assert_eq!(
            cache.take(
                &test_key("a.nam", 4, 10),
                "root\\nam_amp",
                UploadKind::Nam,
                65536
            ),
            None
        );
        assert_eq!(
            cache.take(&key, "root\\nam_amp", UploadKind::Nam, 32768),
            None
        );
    }

    #[test]
    fn cache_can_be_taken_by_path_after_the_file_disappears() {
        let cache = UploadPrepCache::new(Duration::from_secs(60));
        let key = test_key("a.nam", 3, 10);
        let prepared = test_prepared();
        cache.store(
            key.clone(),
            "root\\nam_amp".to_string(),
            UploadKind::Nam,
            65536,
            prepared.clone(),
        );

        assert_eq!(
            cache.take_for_path(&key.path, "root\\nam_amp", UploadKind::Nam, 65536),
            Some(prepared)
        );
        assert_eq!(
            cache.take_for_path(&key.path, "root\\nam_amp", UploadKind::Nam, 65536),
            None
        );
    }

    #[test]
    fn cache_expires_and_clears() {
        let cache = UploadPrepCache::new(Duration::ZERO);
        cache.store(
            test_key("a.nam", 1, 1),
            "root\\nam_amp".to_string(),
            UploadKind::Nam,
            65536,
            test_prepared(),
        );
        assert_eq!(
            cache.take(
                &test_key("a.nam", 1, 1),
                "root\\nam_amp",
                UploadKind::Nam,
                65536
            ),
            None
        );

        let cache = UploadPrepCache::new(Duration::from_secs(60));
        cache.store(
            test_key("a.nam", 1, 1),
            "root\\nam_amp".to_string(),
            UploadKind::Nam,
            65536,
            test_prepared(),
        );
        cache.clear();
        assert_eq!(
            cache.take(
                &test_key("a.nam", 1, 1),
                "root\\nam_amp",
                UploadKind::Nam,
                65536
            ),
            None
        );
    }
}
