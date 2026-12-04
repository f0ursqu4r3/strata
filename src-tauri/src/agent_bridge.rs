use std::fs;
use std::io::Read;
use std::path::{Path, PathBuf};
use std::time::{Duration, SystemTime};

use serde::Serialize;
use notify::{RecursiveMode, Watcher};
use tauri::{AppHandle, Emitter, Manager, WebviewWindow};

const MAX_REQUEST_BYTES: u64 = 32 * 1024;
const MAX_RESPONSE_BYTES: usize = 512 * 1024;
const HEARTBEAT_FILE: &str = "heartbeat";
const HEARTBEAT_INTERVAL: Duration = Duration::from_secs(1);
const SWEEP_EVERY_TICKS: u32 = 30;
const STALE_AFTER: Duration = Duration::from_secs(60);
const TRANSIENT_EXTENSIONS: [&str; 5] = ["sending", "request", "working", "answering", "response"];

#[derive(Serialize)]
pub(crate) struct Request {
    id: String,
    content: String,
    error: Option<String>,
}

fn mailbox(app: &AppHandle, window: &WebviewWindow) -> Result<PathBuf, String> {
    if window.label() != "main" {
        return Err("The agent bridge runs in the main window.".into());
    }
    mailbox_dir(app)
}

fn mailbox_dir(app: &AppHandle) -> Result<PathBuf, String> {
    let path = app
        .path()
        .app_data_dir()
        .map_err(|error| error.to_string())?
        .join("agent-bridge");
    let mut builder = fs::DirBuilder::new();
    builder.recursive(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::DirBuilderExt;
        builder.mode(0o700);
    }
    builder.create(&path).map_err(|error| error.to_string())?;
    #[cfg(unix)]
    {
        // `DirBuilder::mode` does not change a directory that already exists.
        use std::os::unix::fs::PermissionsExt;
        fs::set_permissions(&path, fs::Permissions::from_mode(0o700))
            .map_err(|error| error.to_string())?;
    }
    Ok(path)
}

/// Remove transient mailbox files that are older than `max_age`.
/// Late responses, killed helpers and app crashes leave such files behind.
fn sweep_stale(mailbox: &Path, now: SystemTime, max_age: Duration) {
    let Ok(entries) = fs::read_dir(mailbox) else {
        return;
    };
    for entry in entries.flatten() {
        let path = entry.path();
        let transient = path
            .extension()
            .and_then(|ext| ext.to_str())
            .is_some_and(|ext| TRANSIENT_EXTENSIONS.contains(&ext));
        if !transient || !entry.file_type().is_ok_and(|kind| kind.is_file()) {
            continue;
        }
        let age = entry
            .metadata()
            .and_then(|meta| meta.modified())
            .ok()
            .and_then(|modified| now.duration_since(modified).ok());
        if age.is_some_and(|age| age > max_age) {
            let _ = fs::remove_file(path);
        }
    }
}

/// Touch a heartbeat file so the MCP helper can tell that the app is running.
/// This runs on a native thread, so webview timer throttling does not affect it.
pub(crate) fn start_heartbeat(app: &AppHandle) {
    let Ok(path) = mailbox_dir(app) else {
        return;
    };
    let handle = app.clone();
    let watched = path.clone();
    std::thread::spawn(move || {
        // Wake the webview when a request arrives. Its poll timer can be throttled.
        let _watcher = notify::recommended_watcher(move |event: notify::Result<notify::Event>| {
            let is_request = event.is_ok_and(|event| {
                event
                    .paths
                    .iter()
                    .any(|path| path.extension().is_some_and(|ext| ext == "request"))
            });
            if is_request {
                let _ = handle.emit_to("main", "agent-request", ());
            }
        })
        .and_then(|mut watcher| {
            watcher.watch(&watched, RecursiveMode::NonRecursive)?;
            Ok(watcher)
        });
        let heartbeat = path.join(HEARTBEAT_FILE);
        let mut ticks = 0u32;
        loop {
            if ticks % SWEEP_EVERY_TICKS == 0 {
                sweep_stale(&path, SystemTime::now(), STALE_AFTER);
            }
            ticks = ticks.wrapping_add(1);
            let _ = fs::write(&heartbeat, b"");
            std::thread::sleep(HEARTBEAT_INTERVAL);
        }
    });
}

fn valid_id(id: &str) -> bool {
    id.len() == 32 && id.bytes().all(|byte| byte.is_ascii_hexdigit())
}

/// Find the oldest pending request, so that parallel agents are served in order.
fn oldest_request(mailbox: &Path) -> Option<(PathBuf, String)> {
    fs::read_dir(mailbox)
        .ok()?
        .flatten()
        .filter_map(|entry| {
            let path = entry.path();
            if path.extension().and_then(|ext| ext.to_str()) != Some("request")
                || !entry.file_type().is_ok_and(|kind| kind.is_file())
            {
                return None;
            }
            let id = path
                .file_stem()
                .and_then(|stem| stem.to_str())
                .filter(|id| valid_id(id))?
                .to_string();
            let modified = entry
                .metadata()
                .and_then(|meta| meta.modified())
                .unwrap_or(SystemTime::UNIX_EPOCH);
            Some((modified, id, path))
        })
        .min_by(|a, b| (a.0, &a.1).cmp(&(b.0, &b.1)))
        .map(|(_, id, path)| (path, id))
}

fn claim_request(input: &Path, id: &str) -> Option<Request> {
    let claimed = input.with_extension("working");
    fs::rename(input, &claimed).ok()?;
    let mut content = String::new();
    let read = fs::File::open(&claimed).and_then(|file| {
        file.take(MAX_REQUEST_BYTES + 1)
            .read_to_string(&mut content)
    });
    let _ = fs::remove_file(&claimed);
    let error = if read.is_err() {
        Some("Strata could not read the request.".to_string())
    } else if content.len() as u64 > MAX_REQUEST_BYTES {
        Some("The Strata request is too large.".to_string())
    } else {
        None
    };
    if error.is_some() {
        content.clear();
    }
    Some(Request {
        id: id.into(),
        content,
        error,
    })
}

#[tauri::command]
pub(crate) fn take_agent_request(
    app: AppHandle,
    window: WebviewWindow,
) -> Result<Option<Request>, String> {
    let path = mailbox(&app, &window)?;
    // Another poll can claim the file first. Then try the next request.
    while let Some((input, id)) = oldest_request(&path) {
        if let Some(request) = claim_request(&input, &id) {
            return Ok(Some(request));
        }
    }
    Ok(None)
}

#[tauri::command]
pub(crate) fn answer_agent_request(
    app: AppHandle,
    window: WebviewWindow,
    id: String,
    response: serde_json::Value,
) -> Result<(), String> {
    if !valid_id(&id) {
        return Err("Invalid request ID.".into());
    }
    let path = mailbox(&app, &window)?;
    let temporary = path.join(format!("{id}.answering"));
    let mut body = response.to_string();
    if body.len() > MAX_RESPONSE_BYTES {
        body = serde_json::json!({
            "ok": false,
            "error": "The result is too large to return. Use a smaller document."
        })
        .to_string();
    }
    fs::write(&temporary, body).map_err(|error| error.to_string())?;
    fs::rename(temporary, path.join(format!("{id}.response"))).map_err(|error| error.to_string())
}

fn helper_path() -> Result<PathBuf, String> {
    let name = if cfg!(windows) {
        "strata-mcp.exe"
    } else {
        "strata-mcp"
    };
    let path = std::env::current_exe()
        .map_err(|error| error.to_string())?
        .with_file_name(name);
    if !path.is_file() {
        return Err("The Strata MCP helper is missing. Reinstall or rebuild Strata.".into());
    }
    Ok(path)
}

#[tauri::command]
pub(crate) fn mcp_helper_path() -> Result<String, String> {
    helper_path()?
        .into_os_string()
        .into_string()
        .map_err(|_| "The Strata install path contains characters that cannot be displayed.".into())
}

#[tauri::command]
pub(crate) async fn test_mcp_connection() -> Result<(), String> {
    let helper = helper_path()?;
    tauri::async_runtime::spawn_blocking(move || {
        let mut command = std::process::Command::new(helper);
        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            const CREATE_NO_WINDOW: u32 = 0x08000000;
            command.creation_flags(CREATE_NO_WINDOW);
        }
        let result = command
            .arg("--test")
            .output()
            .map_err(|error| error.to_string())?;
        if result.status.success() {
            return Ok(());
        }
        let message = String::from_utf8_lossy(&result.stderr);
        Err(message
            .trim()
            .trim_start_matches("Error: ")
            .trim_matches('"')
            .to_string())
    })
    .await
    .map_err(|error| error.to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs::File;

    fn temp_mailbox() -> PathBuf {
        let path = std::env::temp_dir().join(format!("strata-bridge-{}", uuid::Uuid::new_v4()));
        fs::create_dir_all(&path).unwrap();
        path
    }

    fn age_file(path: &Path, age: Duration) {
        let file = File::options().write(true).open(path).unwrap();
        file.set_modified(SystemTime::now() - age).unwrap();
    }

    #[test]
    fn sweep_removes_old_transient_files_only() {
        let dir = temp_mailbox();
        let id = "a".repeat(32);
        for name in ["sending", "request", "working", "answering", "response"] {
            let path = dir.join(format!("{id}.{name}"));
            fs::write(&path, "x").unwrap();
            age_file(&path, Duration::from_secs(120));
        }
        let old_other = dir.join("notes.txt");
        fs::write(&old_other, "x").unwrap();
        age_file(&old_other, Duration::from_secs(120));
        let heartbeat = dir.join(HEARTBEAT_FILE);
        fs::write(&heartbeat, "").unwrap();
        age_file(&heartbeat, Duration::from_secs(120));

        sweep_stale(&dir, SystemTime::now(), STALE_AFTER);

        let mut left: Vec<_> = fs::read_dir(&dir)
            .unwrap()
            .flatten()
            .map(|entry| entry.file_name().into_string().unwrap())
            .collect();
        left.sort();
        assert_eq!(left, vec![HEARTBEAT_FILE.to_string(), "notes.txt".to_string()]);
        let _ = fs::remove_dir_all(dir);
    }

    #[test]
    fn sweep_keeps_fresh_files() {
        let dir = temp_mailbox();
        let fresh = dir.join(format!("{}.response", "b".repeat(32)));
        fs::write(&fresh, "x").unwrap();
        sweep_stale(&dir, SystemTime::now(), STALE_AFTER);
        assert!(fresh.exists());
        let _ = fs::remove_dir_all(dir);
    }

    #[test]
    fn sweep_ignores_missing_mailbox() {
        sweep_stale(Path::new("/nonexistent/strata-mailbox"), SystemTime::now(), STALE_AFTER);
    }

    #[test]
    fn oldest_request_is_served_first_and_junk_is_skipped() {
        let dir = temp_mailbox();
        let names = ["c", "a", "b"].map(|ch| ch.repeat(32));
        for (index, name) in names.iter().enumerate() {
            let path = dir.join(format!("{name}.request"));
            fs::write(&path, "x").unwrap();
            // names[0] is newest, names[2] is oldest.
            age_file(&path, Duration::from_secs(10 * index as u64));
        }
        fs::write(dir.join("not-an-id.request"), "x").unwrap();
        fs::create_dir(dir.join(format!("{}.request", "d".repeat(32)))).unwrap();
        let (path, id) = oldest_request(&dir).unwrap();
        assert_eq!(id, names[2]);
        assert!(path.ends_with(format!("{}.request", names[2])));
        let _ = fs::remove_dir_all(dir);
    }

    #[test]
    fn oldest_request_is_none_for_empty_or_missing_mailbox() {
        let dir = temp_mailbox();
        assert!(oldest_request(&dir).is_none());
        assert!(oldest_request(Path::new("/nonexistent/strata-mailbox")).is_none());
        let _ = fs::remove_dir_all(dir);
    }

    #[test]
    fn claim_reads_and_removes_the_request() {
        let dir = temp_mailbox();
        let id = "e".repeat(32);
        let path = dir.join(format!("{id}.request"));
        fs::write(&path, "{\"a\":1}").unwrap();
        let request = claim_request(&path, &id).unwrap();
        assert_eq!(request.content, "{\"a\":1}");
        assert!(request.error.is_none());
        assert!(fs::read_dir(&dir).unwrap().next().is_none());
        assert!(claim_request(&path, &id).is_none());
        let _ = fs::remove_dir_all(dir);
    }

    #[test]
    fn claim_reports_oversize_requests() {
        let dir = temp_mailbox();
        let id = "f".repeat(32);
        let path = dir.join(format!("{id}.request"));
        fs::write(&path, "x".repeat(MAX_REQUEST_BYTES as usize + 1)).unwrap();
        let request = claim_request(&path, &id).unwrap();
        assert!(request.content.is_empty());
        assert_eq!(request.error.as_deref(), Some("The Strata request is too large."));
        let _ = fs::remove_dir_all(dir);
    }

    #[test]
    fn claim_reports_invalid_utf8() {
        let dir = temp_mailbox();
        let id = "9".repeat(32);
        let path = dir.join(format!("{id}.request"));
        fs::write(&path, [0xff, 0xfe]).unwrap();
        let request = claim_request(&path, &id).unwrap();
        assert!(request.error.is_some());
        let _ = fs::remove_dir_all(dir);
    }

    #[test]
    fn valid_id_requires_32_hex_digits() {
        assert!(valid_id(&"0123456789abcdefABCDEF0123456789"));
        assert!(!valid_id("short"));
        assert!(!valid_id(&"g".repeat(32)));
        assert!(!valid_id(&format!("../{}", "a".repeat(29))));
    }
}
