use std::fs;
use std::path::{Path, PathBuf};

use crate::error::{Result, Tone3000Error};
use crate::types::DownloadRecord;

pub fn model_path(root: &Path, record: &DownloadRecord) -> PathBuf {
    let tone_dir = root.join(sanitize(&record.tone_id));
    let extension = if record.format == "ir" { "wav" } else { "nam" };
    let file_name = format!(
        "{}-{}.{}",
        sanitize(&record.model_id),
        sanitize(&record.model_name),
        extension
    );
    tone_dir.join(file_name)
}

/// Move a fully downloaded and validated `.part` file into place and write
/// its sidecar record.
pub fn finish_model(
    root: &Path,
    record: &DownloadRecord,
    part: &Path,
    bytes: u64,
) -> Result<PathBuf> {
    let path = model_path(root, record);
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent)?;
    }
    fs::rename(part, &path)?;
    let stored = DownloadRecord {
        path: path.to_string_lossy().to_string(),
        bytes: bytes as usize,
        ..record.clone()
    };
    let sidecar = path
        .parent()
        .map(|directory| directory.join(format!("{}.json", sanitize(&record.model_id))))
        .unwrap_or_else(|| root.join(format!("{}.json", sanitize(&record.model_id))));
    fs::write(sidecar, serde_json::to_vec_pretty(&stored)?)?;
    Ok(path)
}

pub fn save_model(root: &Path, record: &DownloadRecord, bytes: &[u8]) -> Result<PathBuf> {
    let path = model_path(root, record);
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent)?;
    }
    let extension = if record.format == "ir" { "wav" } else { "nam" };
    let part = path.with_extension(format!("{extension}.part"));
    fs::write(&part, bytes)?;
    finish_model(root, record, &part, bytes.len() as u64)
}

pub fn list_downloads(root: &Path) -> Result<Vec<DownloadRecord>> {
    if !root.exists() {
        return Ok(Vec::new());
    }
    let mut records = Vec::new();
    for entry in fs::read_dir(root)? {
        let entry = entry?;
        if !entry.file_type()?.is_dir() {
            continue;
        }
        for sidecar in fs::read_dir(entry.path())? {
            let sidecar = sidecar?;
            let path = sidecar.path();
            if path.extension().and_then(|value| value.to_str()) != Some("json") {
                continue;
            }
            let Ok(bytes) = fs::read(&path) else {
                continue;
            };
            if let Ok(record) = serde_json::from_slice::<DownloadRecord>(&bytes) {
                records.push(record);
            }
        }
    }
    records.sort_by(|left, right| right.downloaded_at.cmp(&left.downloaded_at));
    Ok(records)
}

pub fn delete_download(root: &Path, id: &str) -> Result<bool> {
    let records = list_downloads(root)?;
    let Some(record) = records.into_iter().find(|record| record.id == id) else {
        return Ok(false);
    };
    remove_record(root, &record)?;
    Ok(true)
}

pub fn clear_downloads(root: &Path) -> Result<usize> {
    let records = list_downloads(root)?;
    let count = records.len();
    for record in records {
        remove_record(root, &record)?;
    }
    Ok(count)
}

/// Move every TONE3000 download and its sidecar from `from` into `to`.
///
/// The on-disk layout is preserved, and each sidecar is rewritten with the new
/// absolute model path so the moved library remains listable and deletable.
pub fn move_downloads(from: &Path, to: &Path) -> Result<usize> {
    if from == to {
        return Ok(0);
    }
    let records = list_downloads(from)?;
    if records.is_empty() {
        ensure_root(to)?;
        return Ok(0);
    }
    ensure_root(to)?;

    for record in &records {
        let source = PathBuf::from(&record.path);
        let relative = source.strip_prefix(from).map(Path::to_path_buf).ok();
        let target = to.join(relative.unwrap_or_else(|| {
            let file_name = source
                .file_name()
                .map(PathBuf::from)
                .unwrap_or_else(|| PathBuf::from(format!("{}.bin", sanitize(&record.model_id))));
            PathBuf::from(sanitize(&record.tone_id)).join(file_name)
        }));
        if let Some(parent) = target.parent() {
            fs::create_dir_all(parent)?;
        }

        let source_sidecar = source
            .parent()
            .map(|directory| directory.join(format!("{}.json", sanitize(&record.model_id))));

        if source.exists() {
            fs::copy(&source, &target)?;
        }

        if let Some(sidecar) = source_sidecar.filter(|path| path.exists()) {
            let Some(parent) = target.parent() else {
                continue;
            };
            let target_sidecar = parent.join(format!("{}.json", sanitize(&record.model_id)));
            let moved = DownloadRecord {
                path: target.to_string_lossy().to_string(),
                ..record.clone()
            };
            fs::write(&target_sidecar, serde_json::to_vec_pretty(&moved)?)?;
            let _ = fs::remove_file(sidecar);
        }

        if source.exists() {
            let _ = fs::remove_file(source);
        }
    }

    remove_empty_directories(from);
    Ok(records.len())
}

fn remove_empty_directories(directory: &Path) {
    let Ok(entries) = fs::read_dir(directory) else {
        return;
    };
    for entry in entries.flatten() {
        if entry.file_type().map(|kind| kind.is_dir()).unwrap_or(false) {
            remove_empty_directories(&entry.path());
        }
    }
    let _ = fs::remove_dir(directory);
}

fn remove_record(root: &Path, record: &DownloadRecord) -> Result<()> {
    let root = root.canonicalize().unwrap_or_else(|_| root.to_path_buf());
    let path = PathBuf::from(&record.path);
    if path.starts_with(&root) {
        let _ = fs::remove_file(&path);
    }
    let sidecar = PathBuf::from(&record.path)
        .parent()
        .map(|dir| dir.join(format!("{}.json", sanitize(&record.model_id))));
    if let Some(sidecar) = sidecar {
        if sidecar.starts_with(&root) {
            let _ = fs::remove_file(&sidecar);
        }
        if let Some(dir) = sidecar.parent() {
            let _ = fs::remove_dir(dir);
        }
    }
    Ok(())
}

fn sanitize(value: &str) -> String {
    let mut result = String::new();
    for character in value.chars() {
        if character.is_ascii_alphanumeric() || matches!(character, '-' | '_' | '.' | ' ') {
            result.push(character);
        } else {
            result.push('-');
        }
        if result.len() >= 80 {
            break;
        }
    }
    let trimmed = result.trim().trim_matches('.').trim();
    if trimmed.is_empty() {
        "capture".to_string()
    } else {
        trimmed.to_string()
    }
}

pub fn record_id(tone_id: &str, model_id: &str) -> String {
    format!("{tone_id}:{model_id}")
}

pub fn display_time() -> String {
    time::OffsetDateTime::now_utc()
        .format(&time::format_description::well_known::Rfc3339)
        .unwrap_or_else(|_| String::new())
}

pub fn ensure_root(root: &Path) -> Result<()> {
    fs::create_dir_all(root).map_err(Tone3000Error::Io)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::{SystemTime, UNIX_EPOCH};

    fn temp_dir(label: &str) -> PathBuf {
        let stamp = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        std::env::temp_dir().join(format!("stomp-t3k-{label}-{stamp}"))
    }

    fn record() -> DownloadRecord {
        DownloadRecord {
            id: record_id("42", "7"),
            tone_id: "42".into(),
            model_id: "7".into(),
            tone_title: "Amber Ford".into(),
            model_name: "Amber Ford Standard".into(),
            creator_handle: "@nightowl".into(),
            format: "nam".into(),
            target: Some("nam_amp".into()),
            slot: Some(2),
            downloaded_at: display_time(),
            path: String::new(),
            bytes: 4,
            license: "T3K".into(),
        }
    }

    #[test]
    fn saves_lists_and_deletes_a_model() {
        let root = temp_dir("store");
        let path = save_model(&root, &record(), b"test").unwrap();
        assert!(path.exists());
        let records = list_downloads(&root).unwrap();
        assert_eq!(records.len(), 1);
        assert_eq!(records[0].tone_id, "42");
        assert!(delete_download(&root, "42:7").unwrap());
        assert!(list_downloads(&root).unwrap().is_empty());
        let _ = fs::remove_dir_all(root);
    }

    #[test]
    fn sanitizes_paths() {
        assert_eq!(sanitize("a/b:c"), "a-b-c");
        assert_eq!(sanitize(""), "capture");
    }

    #[test]
    fn moves_downloads_and_rewrites_sidecars() {
        let from = temp_dir("move-from");
        let to = temp_dir("move-to");
        let path = save_model(&from, &record(), b"test-model").unwrap();
        assert!(path.exists());

        assert_eq!(move_downloads(&from, &to).unwrap(), 1);
        assert!(!path.exists());
        assert!(list_downloads(&from).unwrap().is_empty());

        let moved = list_downloads(&to).unwrap();
        assert_eq!(moved.len(), 1);
        assert_eq!(moved[0].tone_id, "42");
        assert!(Path::new(&moved[0].path).exists());
        assert!(Path::new(&moved[0].path).starts_with(&to));
        assert!(delete_download(&to, "42:7").unwrap());
        let _ = fs::remove_dir_all(from);
        let _ = fs::remove_dir_all(to);
    }
}
