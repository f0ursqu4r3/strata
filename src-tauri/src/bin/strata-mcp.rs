use std::io::ErrorKind;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use rmcp::model::{
    CallToolRequestParams, CallToolResponse, CallToolResult, ContentBlock, Implementation,
    ListToolsResult, PaginatedRequestParams, ServerCapabilities, ServerConfig, Tool,
    ToolAnnotations,
};
use rmcp::service::RequestContext;
use rmcp::{ErrorData, RoleServer, ServerHandler, ServiceExt};
use serde_json::{json, Map, Value};
use tokio::fs;

const TIMEOUT: Duration = Duration::from_secs(15);
const MAX_REQUEST_BYTES: usize = 32 * 1024;
const MAX_RESPONSE_BYTES: u64 = 1024 * 1024;
const ACTOR_PATTERN: &str = "^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,63}$";
const DOCUMENT_ID_PATTERN: &str = "^doc_[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$";
const REQUEST_ID_PATTERN: &str = "^[A-Za-z0-9_.-]{1,64}$";
const HEARTBEAT_FILE: &str = "heartbeat";
const HEARTBEAT_MAX_AGE: Duration = Duration::from_secs(5);
const NOT_RUNNING: &str = "Start the Strata desktop app first.";
const NOT_PRIVATE: &str =
    "The Strata mailbox is open to other users. Restart Strata to fix its permissions.";

struct ToolSpec {
    name: &'static str,
    action: &'static str,
    description: &'static str,
    required: &'static [&'static str],
    optional: &'static [&'static str],
}

const TOOLS: &[ToolSpec] = &[
    ToolSpec {
        name: "list_tasks",
        action: "list",
        description: "Read a Strata document's tasks, parent IDs and valid status IDs.",
        required: &[],
        optional: &[],
    },
    ToolSpec {
        name: "add_task",
        action: "add",
        description: "Create a task. Pass a parent task ID to create a subtask.",
        required: &["actor", "text"],
        optional: &["parent", "requestId"],
    },
    ToolSpec {
        name: "set_status",
        action: "status",
        description: "Move a task to a Kanban column using a status ID from list_tasks.",
        required: &["actor", "task", "status"],
        optional: &["requestId"],
    },
    ToolSpec {
        name: "add_note",
        action: "note",
        description: "Append a result or blocker to a task with the agent's name.",
        required: &["actor", "task", "text"],
        optional: &["requestId"],
    },
];

impl ToolSpec {
    fn required_fields(&self) -> impl Iterator<Item = &'static str> + '_ {
        std::iter::once("documentId").chain(self.required.iter().copied())
    }

    fn field_schema(&self, field: &str) -> Value {
        let (description, constraints) = match field {
            "documentId" => (
                "The ID from Document Settings → Copy document ID in Strata.",
                json!({ "pattern": DOCUMENT_ID_PATTERN }),
            ),
            "actor" => (
                "The agent's name. Use a different name for each sub-agent. Use letters, digits, periods, underscores or dashes.",
                json!({ "pattern": ACTOR_PATTERN, "maxLength": 64 }),
            ),
            "parent" => (
                "The parent task ID from list_tasks or add_task.",
                json!({ "maxLength": 4096 }),
            ),
            "task" => (
                "The task ID from list_tasks or add_task.",
                json!({ "maxLength": 4096 }),
            ),
            "status" => (
                "The status ID from list_tasks.",
                json!({ "maxLength": 4096 }),
            ),
            "requestId" => (
                "Optional. Reuse the same value when you retry a call that timed out. Strata then applies the change once.",
                json!({ "pattern": REQUEST_ID_PATTERN, "maxLength": 64 }),
            ),
            _ if self.action == "add" => (
                "The task title, on one line.",
                json!({ "maxLength": 1000 }),
            ),
            _ => ("The progress note.", json!({ "maxLength": 4096 })),
        };
        let mut schema = json!({ "type": "string", "minLength": 1, "description": description });
        schema
            .as_object_mut()
            .unwrap()
            .extend(constraints.as_object().unwrap().clone());
        schema
    }

    fn definition(&self) -> Tool {
        let properties: Map<String, Value> = self
            .required_fields()
            .chain(self.optional.iter().copied())
            .map(|field| (field.into(), self.field_schema(field)))
            .collect();
        let schema = json!({
            "type": "object",
            "properties": properties,
            "required": self.required_fields().collect::<Vec<_>>(),
            "additionalProperties": false,
        });
        Tool::new(
            self.name,
            self.description,
            Arc::new(schema.as_object().unwrap().clone()),
        )
        .with_annotations(
            ToolAnnotations::new()
                .read_only(self.action == "list")
                .open_world(false),
        )
    }

    fn command(&self, arguments: Map<String, Value>) -> Result<Value, String> {
        let mut command = Map::from_iter([("action".into(), json!(self.action))]);
        for field in self.required_fields() {
            let value = arguments
                .get(field)
                .and_then(Value::as_str)
                .filter(|value| !value.trim().is_empty())
                .ok_or_else(|| format!("Supply {field} as a non-empty string."))?;
            command.insert(field.into(), json!(value));
        }
        for &field in self.optional {
            if let Some(value) = arguments.get(field) {
                let value = value
                    .as_str()
                    .filter(|value| !value.trim().is_empty())
                    .ok_or_else(|| format!("Supply {field} as a non-empty string."))?;
                command.insert(field.into(), json!(value));
            }
        }
        Ok(Value::Object(command))
    }
}

struct StrataServer {
    mailbox: PathBuf,
}

impl ServerHandler for StrataServer {
    fn get_info(&self) -> ServerConfig {
        ServerConfig::new(ServerCapabilities::builder().enable_tools().build())
            .with_server_info(Implementation::new("strata", env!("CARGO_PKG_VERSION")))
            .with_instructions(
                "Keep the Strata desktop app running. The document does not need to be open. Pass its document ID with each tool call. Use a distinct actor name for each sub-agent.",
            )
    }

    async fn list_tools(
        &self,
        _: Option<PaginatedRequestParams>,
        _: RequestContext<RoleServer>,
    ) -> Result<ListToolsResult, ErrorData> {
        let mut result = ListToolsResult::default();
        result.tools = TOOLS.iter().map(ToolSpec::definition).collect();
        Ok(result)
    }

    async fn call_tool(
        &self,
        request: CallToolRequestParams,
        _: RequestContext<RoleServer>,
    ) -> Result<CallToolResponse, ErrorData> {
        let tool = TOOLS
            .iter()
            .find(|tool| tool.name == request.name)
            .ok_or_else(|| ErrorData::invalid_params("Unknown Strata tool.", None))?;
        let result = match tool.command(request.arguments.unwrap_or_default()) {
            Ok(command) => send_command(&self.mailbox, command).await,
            Err(error) => Err(error),
        };
        let result = match result {
            Ok(mut value) => {
                if let Some(fields) = value.as_object_mut() {
                    fields.remove("document");
                }
                CallToolResult::structured(value)
            }
            Err(error) => CallToolResult::error(vec![ContentBlock::text(error)]),
        };
        Ok(result.into())
    }
}

struct RequestFiles {
    sending: PathBuf,
    request: PathBuf,
    response: PathBuf,
}

impl Drop for RequestFiles {
    fn drop(&mut self) {
        for path in [&self.sending, &self.request, &self.response] {
            let _ = std::fs::remove_file(path);
        }
    }
}

/// The app touches the heartbeat file every second. A missing or old file means it is not running.
fn heartbeat_is_fresh(modified: SystemTime, now: SystemTime) -> bool {
    now.duration_since(modified)
        .map_or(true, |age| age <= HEARTBEAT_MAX_AGE)
}

/// The mailbox must not be open to group or other users. The app sets mode 0700.
#[cfg(unix)]
fn is_private(metadata: &std::fs::Metadata) -> bool {
    use std::os::unix::fs::PermissionsExt;
    metadata.permissions().mode() & 0o077 == 0
}

#[cfg(not(unix))]
fn is_private(_: &std::fs::Metadata) -> bool {
    true
}

async fn check_mailbox(mailbox: &Path) -> Result<(), String> {
    let Ok(metadata) = fs::metadata(mailbox).await else {
        return Err(NOT_RUNNING.into());
    };
    if !metadata.is_dir() {
        return Err(NOT_RUNNING.into());
    }
    let fresh = fs::metadata(mailbox.join(HEARTBEAT_FILE))
        .await
        .and_then(|entry| entry.modified())
        .is_ok_and(|modified| heartbeat_is_fresh(modified, SystemTime::now()));
    if !fresh {
        return Err(NOT_RUNNING.into());
    }
    if !is_private(&metadata) {
        return Err(NOT_PRIVATE.into());
    }
    Ok(())
}

async fn send_command(mailbox: &Path, command: Value) -> Result<Value, String> {
    send_command_with(mailbox, command, TIMEOUT).await
}

async fn send_command_with(
    mailbox: &Path,
    command: Value,
    timeout: Duration,
) -> Result<Value, String> {
    check_mailbox(mailbox).await?;

    let id = uuid::Uuid::new_v4().simple().to_string();
    let files = RequestFiles {
        sending: mailbox.join(format!("{id}.sending")),
        request: mailbox.join(format!("{id}.request")),
        response: mailbox.join(format!("{id}.response")),
    };
    let deadline = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_err(|error| error.to_string())?
        + timeout;
    let input = json!({ "deadline": deadline.as_millis(), "command": command }).to_string();
    if input.len() > MAX_REQUEST_BYTES {
        return Err("The Strata request is too large.".into());
    }
    fs::write(&files.sending, input)
        .await
        .map_err(|error| error.to_string())?;
    fs::rename(&files.sending, &files.request)
        .await
        .map_err(|error| error.to_string())?;

    let response = tokio::time::timeout(timeout, async {
        loop {
            match fs::metadata(&files.response).await {
                Ok(entry) if entry.len() > MAX_RESPONSE_BYTES => {
                    return Err("The Strata response is too large.".into());
                }
                Ok(_) => {}
                Err(error) if error.kind() == ErrorKind::NotFound => {
                    tokio::time::sleep(Duration::from_millis(75)).await;
                    continue;
                }
                Err(error) => return Err(error.to_string()),
            }
            match fs::read(&files.response).await {
                Ok(response) => {
                    return serde_json::from_slice::<Value>(&response)
                        .map_err(|error| error.to_string())
                }
                Err(error) if error.kind() == ErrorKind::NotFound => {}
                Err(error) => return Err(error.to_string()),
            }
            tokio::time::sleep(Duration::from_millis(75)).await;
        }
    })
    .await
    .map_err(|_| {
        if command["action"] == "ping" {
            "Strata did not respond to the connection test.".to_string()
        } else {
            "Strata did not respond in time. Check the board before retrying a change.".to_string()
        }
    })??;

    if response["ok"] == true {
        return Ok(response["result"].clone());
    }
    Err(response["error"]
        .as_str()
        .unwrap_or("Strata rejected the command.")
        .to_string())
}

fn main() -> Result<(), Box<dyn std::error::Error>> {
    let mailbox = dirs::data_dir()
        .ok_or("Could not find the Strata application data directory.")?
        .join("dev.strata.app")
        .join("agent-bridge");
    tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()?
        .block_on(async {
            if std::env::args_os()
                .nth(1)
                .is_some_and(|arg| arg == "--test")
            {
                let result = send_command(&mailbox, json!({ "action": "ping" })).await?;
                if result["pong"] != true {
                    return Err("Strata returned an unexpected test response.".into());
                }
                return Ok(());
            }
            let server = StrataServer { mailbox }
                .serve(rmcp::transport::stdio())
                .await?;
            server.waiting().await?;
            Ok(())
        })
}

#[cfg(test)]
mod tests {
    use super::*;
    use rmcp::ServerHandler;
    use std::future::Future;

    fn block_on<F: Future>(future: F) -> F::Output {
        tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build()
            .unwrap()
            .block_on(future)
    }

    fn mailbox_with_heartbeat() -> PathBuf {
        let path = std::env::temp_dir().join(format!("strata-mcp-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&path).unwrap();
        make_private(&path);
        std::fs::write(path.join(HEARTBEAT_FILE), "").unwrap();
        path
    }

    fn make_private(path: &Path) {
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            std::fs::set_permissions(path, std::fs::Permissions::from_mode(0o700)).unwrap();
        }
        #[cfg(not(unix))]
        let _ = path;
    }

    fn leftovers(mailbox: &Path) -> Vec<String> {
        std::fs::read_dir(mailbox)
            .unwrap()
            .flatten()
            .map(|entry| entry.file_name().into_string().unwrap())
            .filter(|name| name != HEARTBEAT_FILE)
            .collect()
    }

    /// Stand in for the app: answer the first request with `reply(request_json)`.
    fn fake_app(mailbox: &Path, reply: fn(Value) -> String) -> std::thread::JoinHandle<()> {
        let mailbox = mailbox.to_path_buf();
        std::thread::spawn(move || {
            for _ in 0..200 {
                for entry in std::fs::read_dir(&mailbox).unwrap().flatten() {
                    let path = entry.path();
                    if path.extension().is_some_and(|ext| ext == "request") {
                        let request: Value =
                            serde_json::from_slice(&std::fs::read(&path).unwrap()).unwrap();
                        let temporary = path.with_extension("answering");
                        std::fs::write(&temporary, reply(request)).unwrap();
                        std::fs::rename(temporary, path.with_extension("response")).unwrap();
                        return;
                    }
                }
                std::thread::sleep(Duration::from_millis(10));
            }
        })
    }

    fn args(pairs: &[(&str, &str)]) -> Map<String, Value> {
        pairs.iter().map(|(k, v)| (k.to_string(), json!(v))).collect()
    }

    fn tool(name: &str) -> &'static ToolSpec {
        TOOLS.iter().find(|tool| tool.name == name).unwrap()
    }

    #[test]
    fn instructions_have_no_stray_whitespace_or_plus() {
        let server = StrataServer { mailbox: PathBuf::new() };
        let info = server.get_info();
        let text = info.instructions.expect("instructions");
        assert!(!text.contains("  "), "{text}");
        assert!(!text.contains('+'), "{text}");
    }

    #[test]
    fn command_requires_document_id_and_fields() {
        let spec = tool("add_task");
        let error = spec.command(args(&[("actor", "a"), ("text", "t")])).unwrap_err();
        assert!(error.contains("documentId"), "{error}");
        let error = spec
            .command(args(&[("documentId", "d"), ("actor", "  "), ("text", "t")]))
            .unwrap_err();
        assert!(error.contains("actor"), "{error}");
    }

    #[test]
    fn command_rejects_non_string_values() {
        let mut arguments = args(&[("documentId", "d"), ("actor", "a")]);
        arguments.insert("text".into(), json!(5));
        assert!(tool("add_task").command(arguments).is_err());
    }

    #[test]
    fn command_includes_action_and_optional_fields() {
        let command = tool("add_task")
            .command(args(&[
                ("documentId", "d"),
                ("actor", "a"),
                ("text", "t"),
                ("parent", "p"),
            ]))
            .unwrap();
        assert_eq!(
            command,
            json!({"action":"add","documentId":"d","actor":"a","text":"t","parent":"p"})
        );
        let list = tool("list_tasks").command(args(&[("documentId", "d")])).unwrap();
        assert_eq!(list, json!({"action":"list","documentId":"d"}));
    }

    #[test]
    fn definitions_require_document_id_and_forbid_extra_fields() {
        for spec in TOOLS {
            let definition = spec.definition();
            let schema = &definition.input_schema;
            assert_eq!(schema["additionalProperties"], json!(false), "{}", spec.name);
            let required = schema["required"].as_array().unwrap();
            assert!(required.contains(&json!("documentId")), "{}", spec.name);
            for field in required {
                assert!(schema["properties"][field.as_str().unwrap()].is_object());
            }
        }
    }

    #[test]
    fn optional_fields_must_be_non_empty_strings() {
        let mut arguments = args(&[("documentId", "d"), ("actor", "a"), ("text", "t")]);
        arguments.insert("parent".into(), json!(7));
        let error = tool("add_task").command(arguments).unwrap_err();
        assert!(error.contains("parent"), "{error}");
        let mut arguments = args(&[("documentId", "d"), ("actor", "a"), ("text", "t")]);
        arguments.insert("requestId".into(), json!(" "));
        assert!(tool("add_task").command(arguments).is_err());
    }

    #[test]
    fn mutating_tools_accept_a_request_id_and_list_does_not() {
        for name in ["add_task", "set_status", "add_note"] {
            assert!(tool(name).optional.contains(&"requestId"), "{name}");
        }
        assert!(tool("list_tasks").optional.is_empty());
        let command = tool("add_note")
            .command(args(&[
                ("documentId", "d"),
                ("actor", "a"),
                ("task", "t"),
                ("text", "n"),
                ("requestId", "retry-1"),
            ]))
            .unwrap();
        assert_eq!(command["requestId"], "retry-1");
    }

    #[test]
    fn schema_constrains_ids_and_lengths() {
        let schema = tool("add_task").definition().input_schema;
        let property = |name: &str| schema["properties"][name].clone();
        assert_eq!(property("actor")["pattern"], ACTOR_PATTERN);
        assert_eq!(property("documentId")["pattern"], DOCUMENT_ID_PATTERN);
        assert_eq!(property("requestId")["pattern"], REQUEST_ID_PATTERN);
        assert_eq!(property("text")["maxLength"], 1000);
        assert_eq!(
            tool("add_note").definition().input_schema["properties"]["text"]["maxLength"],
            4096
        );
        assert_eq!(property("text")["minLength"], 1);
    }

    #[test]
    fn heartbeat_freshness() {
        let now = SystemTime::now();
        assert!(heartbeat_is_fresh(now, now));
        assert!(heartbeat_is_fresh(now - Duration::from_secs(4), now));
        assert!(!heartbeat_is_fresh(now - Duration::from_secs(6), now));
        assert!(heartbeat_is_fresh(now + Duration::from_secs(2), now));
    }

    #[test]
    fn fails_fast_when_mailbox_is_missing() {
        let missing = std::env::temp_dir().join(format!("strata-mcp-{}", uuid::Uuid::new_v4()));
        let error = block_on(send_command(&missing, json!({"action":"list"}))).unwrap_err();
        assert_eq!(error, NOT_RUNNING);
    }

    #[test]
    fn fails_fast_when_heartbeat_is_missing_or_stale() {
        let mailbox = mailbox_with_heartbeat();
        let heartbeat = mailbox.join(HEARTBEAT_FILE);
        let started = std::time::Instant::now();
        let file = std::fs::File::options().write(true).open(&heartbeat).unwrap();
        file.set_modified(SystemTime::now() - Duration::from_secs(60)).unwrap();
        let error = block_on(send_command(&mailbox, json!({"action":"list"}))).unwrap_err();
        assert_eq!(error, NOT_RUNNING);
        std::fs::remove_file(&heartbeat).unwrap();
        let error = block_on(send_command(&mailbox, json!({"action":"list"}))).unwrap_err();
        assert_eq!(error, NOT_RUNNING);
        assert!(started.elapsed() < Duration::from_secs(2));
        assert!(leftovers(&mailbox).is_empty());
        let _ = std::fs::remove_dir_all(mailbox);
    }

    #[test]
    fn returns_result_and_cleans_up() {
        let mailbox = mailbox_with_heartbeat();
        let app = fake_app(&mailbox, |request| {
            assert_eq!(request["command"]["action"], "list");
            assert!(request["deadline"].as_u64().is_some());
            json!({"ok": true, "result": {"tasks": []}}).to_string()
        });
        let result = block_on(send_command(&mailbox, json!({"action":"list"}))).unwrap();
        app.join().unwrap();
        assert_eq!(result, json!({"tasks": []}));
        assert!(leftovers(&mailbox).is_empty());
        let _ = std::fs::remove_dir_all(mailbox);
    }

    #[cfg(unix)]
    #[test]
    fn refuses_a_mailbox_that_other_users_can_open() {
        use std::os::unix::fs::PermissionsExt;
        let mailbox = mailbox_with_heartbeat();
        std::fs::set_permissions(&mailbox, std::fs::Permissions::from_mode(0o755)).unwrap();
        let error = block_on(send_command(&mailbox, json!({"action":"list"}))).unwrap_err();
        assert_eq!(error, NOT_PRIVATE);
        assert!(leftovers(&mailbox).is_empty());
        let _ = std::fs::remove_dir_all(mailbox);
    }

    #[test]
    fn rejects_oversize_response() {
        let mailbox = mailbox_with_heartbeat();
        let app = fake_app(&mailbox, |_| {
            json!({"ok": true, "result": {"x": "y".repeat(MAX_RESPONSE_BYTES as usize)}}).to_string()
        });
        let error = block_on(send_command(&mailbox, json!({"action":"list"}))).unwrap_err();
        app.join().unwrap();
        assert!(error.contains("too large"), "{error}");
        assert!(leftovers(&mailbox).is_empty());
        let _ = std::fs::remove_dir_all(mailbox);
    }

    #[test]
    fn returns_app_rejection_message() {
        let mailbox = mailbox_with_heartbeat();
        let app = fake_app(&mailbox, |_| json!({"ok": false, "error": "No such task."}).to_string());
        let error = block_on(send_command(&mailbox, json!({"action":"list"}))).unwrap_err();
        app.join().unwrap();
        assert_eq!(error, "No such task.");
        let _ = std::fs::remove_dir_all(mailbox);
    }

    #[test]
    fn rejects_malformed_response() {
        let mailbox = mailbox_with_heartbeat();
        let app = fake_app(&mailbox, |_| "not json".into());
        assert!(block_on(send_command(&mailbox, json!({"action":"list"}))).is_err());
        app.join().unwrap();
        assert!(leftovers(&mailbox).is_empty());
        let _ = std::fs::remove_dir_all(mailbox);
    }

    #[test]
    fn times_out_and_removes_request() {
        let mailbox = mailbox_with_heartbeat();
        let error = block_on(send_command_with(
            &mailbox,
            json!({"action":"add"}),
            Duration::from_millis(300),
        ))
        .unwrap_err();
        assert!(error.contains("did not respond in time"), "{error}");
        assert!(leftovers(&mailbox).is_empty());
        let _ = std::fs::remove_dir_all(mailbox);
    }

    #[test]
    fn rejects_oversize_request_without_writing() {
        let mailbox = mailbox_with_heartbeat();
        let command = json!({"action":"note","text":"x".repeat(MAX_REQUEST_BYTES)});
        let error = block_on(send_command(&mailbox, command)).unwrap_err();
        assert!(error.contains("too large"), "{error}");
        assert!(leftovers(&mailbox).is_empty());
        let _ = std::fs::remove_dir_all(mailbox);
    }

    #[test]
    fn dropping_the_call_removes_the_request() {
        let mailbox = mailbox_with_heartbeat();
        let cancelled = block_on(async {
            tokio::time::timeout(
                Duration::from_millis(200),
                send_command(&mailbox, json!({"action":"list"})),
            )
            .await
            .is_err()
        });
        assert!(cancelled);
        assert!(leftovers(&mailbox).is_empty());
        let _ = std::fs::remove_dir_all(mailbox);
    }
}
