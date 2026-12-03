use std::fs;
use std::io::Read;
use std::path::PathBuf;

use serde::Serialize;
use tauri::{AppHandle, Manager, WebviewWindow};

const MAX_REQUEST_BYTES: u64 = 32 * 1024;

#[derive(Serialize)]
pub(crate) struct Request {
    id: String,
    content: String,
}

fn mailbox(app: &AppHandle, window: &WebviewWindow) -> Result<PathBuf, String> {
    if window.label() != "main" {
        return Err("The agent bridge runs in the main window.".into());
    }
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
    Ok(path)
}

fn valid_id(id: &str) -> bool {
    id.len() == 32 && id.bytes().all(|byte| byte.is_ascii_hexdigit())
}

#[tauri::command]
pub(crate) fn take_agent_request(
    app: AppHandle,
    window: WebviewWindow,
) -> Result<Option<Request>, String> {
    let path = mailbox(&app, &window)?;
    for entry in fs::read_dir(path)
        .map_err(|error| error.to_string())?
        .flatten()
    {
        let input = entry.path();
        if input.extension().and_then(|ext| ext.to_str()) != Some("request")
            || !entry.file_type().is_ok_and(|kind| kind.is_file())
        {
            continue;
        }
        let Some(id) = input
            .file_stem()
            .and_then(|stem| stem.to_str())
            .filter(|id| valid_id(id))
        else {
            continue;
        };
        let claimed = input.with_extension("working");
        if fs::rename(&input, &claimed).is_err() {
            continue;
        }
        let mut content = String::new();
        let read = fs::File::open(&claimed).and_then(|file| {
            file.take(MAX_REQUEST_BYTES + 1)
                .read_to_string(&mut content)
        });
        let _ = fs::remove_file(&claimed);
        if read.is_err() || content.len() as u64 > MAX_REQUEST_BYTES {
            content.clear();
        }
        return Ok(Some(Request {
            id: id.into(),
            content,
        }));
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
    fs::write(&temporary, response.to_string()).map_err(|error| error.to_string())?;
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
