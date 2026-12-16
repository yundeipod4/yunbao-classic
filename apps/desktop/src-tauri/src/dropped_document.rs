//! Wry consumes OS drops and only exposes paths to WebKit. Give the receiving
//! composer one read of the actual drop, without a general filesystem command.
use std::collections::HashMap;
use std::fs::{self, File};
use std::io::Read;
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::{Duration, Instant};
use tauri::{ipc::Response, DragDropEvent, Manager, Window, WindowEvent};

const MAX_BYTES: u64 = 12 * 1024 * 1024; // Same bound as uploadRunDocumentAttachment.
const LIFETIME: Duration = Duration::from_secs(30);

#[derive(Default)]
pub struct Drops(Mutex<HashMap<(String, PathBuf), Instant>>);

impl Drops {
    fn remember(&self, label: &str, paths: &[PathBuf], now: Instant) {
        let mut pending = self.0.lock().unwrap();
        pending.retain(|_, time| now.duration_since(*time) < LIFETIME);
        for path in paths {
            pending.insert((label.to_owned(), path.clone()), now);
        }
    }

    fn take(&self, label: &str, path: &Path) -> bool {
        self.0
            .lock()
            .unwrap()
            .remove(&(label.to_owned(), path.to_owned()))
            .is_some_and(|time| time.elapsed() < LIFETIME)
    }
}

pub fn record(window: &Window, event: &WindowEvent) {
    match event {
        WindowEvent::DragDrop(DragDropEvent::Drop { paths, .. }) => {
            window
                .state::<Drops>()
                .remember(window.label(), paths, Instant::now());
        }
        WindowEvent::Destroyed => {
            window
                .state::<Drops>()
                .0
                .lock()
                .unwrap()
                .retain(|(label, _), _| label != window.label());
        }
        _ => {}
    }
}

fn read_document(path: &Path) -> Result<Option<Vec<u8>>, String> {
    let details = fs::symlink_metadata(path).map_err(|e| format!("无法读取拖入文件：{e}"))?;
    if details.is_dir() {
        return Ok(None); // A folder may itself be named e.g. "reports.log".
    }
    if !details.is_file() {
        return Err("请拖入普通文件，不支持链接或特殊文件。".into());
    }
    if details.len() == 0 || details.len() > MAX_BYTES {
        return Err("附件为空或超过 12 MB。".into());
    }
    let mut bytes = Vec::with_capacity(details.len() as usize);
    File::open(path)
        .and_then(|file| file.take(MAX_BYTES + 1).read_to_end(&mut bytes))
        .map_err(|e| format!("无法读取拖入文件：{e}"))?;
    if bytes.len() as u64 != details.len() {
        return Err("文件在读取时发生变化，请重新拖入。".into());
    }
    Ok(Some(bytes))
}

#[tauri::command]
pub async fn clutch_take_dropped_document(
    window: tauri::WebviewWindow,
    path: PathBuf,
) -> Result<Response, String> {
    if !window.state::<Drops>().take(window.label(), &path) {
        return Err("该文件不属于当前窗口的有效拖放，请重新拖入。".into());
    }
    let contents = tauri::async_runtime::spawn_blocking(move || read_document(&path))
        .await
        .map_err(|e| format!("读取拖入文件失败：{e}"))??;
    Ok(match contents {
        Some(bytes) => Response::new(bytes),
        None => Response::new("null".to_owned()),
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_dropped_paths_in_the_receiving_window_are_consumable_once() {
        let drops = Drops::default();
        let a = PathBuf::from("/first/log.txt");
        let b = PathBuf::from("/second/log.txt");
        drops.remember("main", std::slice::from_ref(&a), Instant::now());
        assert!(!drops.take("main", &b));
        assert!(!drops.take("notes", &a));
        drops.remember("main", std::slice::from_ref(&b), Instant::now());
        assert!(drops.take("main", &b));
        assert!(drops.take("main", &a));
        assert!(!drops.take("main", &a));
        drops.remember("main", std::slice::from_ref(&a), Instant::now() - LIFETIME);
        assert!(!drops.take("main", &a));
    }

    #[test]
    fn folders_are_references_and_documents_have_bounded_exact_bytes() {
        let dir = std::env::temp_dir().join(format!("{}.log", uuid::Uuid::new_v4()));
        fs::create_dir(&dir).unwrap();
        assert_eq!(read_document(&dir).unwrap(), None);
        let path = dir.join("followup.log");
        fs::write(&path, "日志\r\n").unwrap();
        assert_eq!(
            read_document(&path).unwrap().unwrap(),
            "日志\r\n".as_bytes()
        );
        File::create(&path).unwrap().set_len(MAX_BYTES + 1).unwrap();
        assert!(read_document(&path).is_err());
        fs::write(&path, []).unwrap();
        assert!(read_document(&path).is_err());
        fs::remove_dir_all(&dir).unwrap();
    }
}
