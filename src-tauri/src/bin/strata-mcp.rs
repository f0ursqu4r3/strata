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
        description: "Read the open Strata document's tasks, parent IDs and valid status IDs.",
        required: &[],
        optional: &[],
    },
    ToolSpec {
        name: "add_task",
        action: "add",
        description: "Create a task. Pass a parent task ID to create a subtask.",
        required: &["actor", "text"],
        optional: &["parent"],
    },
    ToolSpec {
        name: "set_status",
        action: "status",
        description: "Move a task to a Kanban column using a status ID from list_tasks.",
        required: &["actor", "task", "status"],
        optional: &[],
    },
    ToolSpec {
        name: "add_note",
        action: "note",
        description: "Append a result or blocker to a task with the agent's name.",
        required: &["actor", "task", "text"],
        optional: &[],
    },
];

impl ToolSpec {
    fn required_fields(&self) -> impl Iterator<Item = &'static str> + '_ {
        std::iter::once("documentId").chain(self.required.iter().copied())
    }

    fn definition(&self) -> Tool {
        let properties: Map<String, Value> = self
            .required_fields()
            .chain(self.optional.iter().copied())
            .map(|field| {
                let description = match field {
                    "documentId" => "The ID from Document Settings → Copy document ID in Strata.",
                    "actor" => "The agent's name. Use a different name for each sub-agent.",
                    "parent" => "The parent task ID from list_tasks or add_task.",
                    "task" => "The task ID from list_tasks or add_task.",
                    "status" => "The status ID from list_tasks.",
                    _ if self.action == "add" => "The task title, on one line.",
                    _ => "The progress note.",
                };
                (
                    field.into(),
                    json!({ "type": "string", "description": description }),
                )
            })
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
                command.insert(field.into(), value.clone());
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
                "Keep the target document open in Strata's main window. Pass its document ID +                 with each tool call. Use a distinct actor name for each sub-agent.",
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

async fn send_command(mailbox: &Path, command: Value) -> Result<Value, String> {
    if !fs::metadata(mailbox)
        .await
        .is_ok_and(|entry| entry.is_dir())
    {
        return Err("Start the Strata desktop app first.".into());
    }

    let id = uuid::Uuid::new_v4().simple().to_string();
    let files = RequestFiles {
        sending: mailbox.join(format!("{id}.sending")),
        request: mailbox.join(format!("{id}.request")),
        response: mailbox.join(format!("{id}.response")),
    };
    let deadline = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_err(|error| error.to_string())?
        + TIMEOUT;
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

    let response = tokio::time::timeout(TIMEOUT, async {
        loop {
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
