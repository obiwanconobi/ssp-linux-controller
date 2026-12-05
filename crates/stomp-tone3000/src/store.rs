use std::fs;
use std::path::{Path, PathBuf};

use crate::error::{Result, Tone3000Error};
use crate::types::DownloadRecord;

pub fn save_model(root: &Path, record: &DownloadRecord, bytes: &[u8]) -> Result<PathBuf> {
    let tone_dir = root.join(sanitize(&record.tone_id));
    fs::create_dir_all(&tone_dir)?;
    let extension = if record.format == "ir" { "wav" } else { "nam" };
    let file_name = format!(
        "{}-{}.{}",
        sanitize(&record.model_id),
        sanitize(&record.model_name),
        extension
    );
    let path = tone_dir.join(file_name);
    let part = path.with_extension(format!("{extension}.part"));
    fs::write(&part, bytes)?;
    fs::rename(&part, &path)?;

    let stored = DownloadRecord {
        path: path.to_string_lossy().to_string(),
        bytes: bytes.len(),
        ..record.clone()
    };
    let sidecar = tone_dir.join(format!("{}.json", sanitize(&record.model_id)));
    fs::write(sidecar, serde_json::to_vec_pretty(&stored)?)?;
    Ok(path)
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
}
