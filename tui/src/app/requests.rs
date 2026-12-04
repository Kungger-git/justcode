use std::time::Instant;

use serde_json::{Value, json};

use super::*;
use crate::protocol::Event;

impl App {
    pub fn bootstrap(&mut self) -> Action {
        self.new_request(RequestKind::Commands, "commands.list", json!({}))
    }

    pub fn open_models(&mut self) -> Action {
        self.models_loading = true;
        self.modal = None;
        self.new_request(RequestKind::Models, "models.list", json!({}))
    }

    pub fn open_sessions(&mut self) -> Action {
        self.sessions_loading = true;
        self.modal = None;
        self.new_request(RequestKind::Sessions, "sessions.list", json!({}))
    }

    pub fn open_rewind(&mut self) -> Action {
        if self.busy {
            self.notice(
                NoticeKind::Warn,
                "Wait for the current request to finish before rewinding.",
            );
            return Action::None;
        }
        self.status = "loading checkpoints…".to_string();
        self.new_request(
            RequestKind::RewindList,
            "checkpoints.list",
            json!({ "limit": 50 }),
        )
    }

    pub(crate) fn new_request(&mut self, kind: RequestKind, name: &str, args: Value) -> Action {
        self.next_request += 1;
        let id = format!("req_{}", self.next_request);
        self.pending_requests.insert(id.clone(), kind);
        Action::Command {
            id,
            name: name.to_string(),
            args,
        }
    }

    pub fn on_event(&mut self, event: Event) {
        match event {
            Event::Ready {
                version: _,
                cwd,
                endpoint,
                model,
                api_key,
                session,
                plan,
                yolo,
                reasoning,
                reasoning_effort,
                git_branch,
                git_dirty,
                ..
            } => {
                self.cwd = cwd;
                self.endpoint = endpoint;
                self.model = model;
                self.api_key = api_key;
                self.mode = if plan { Mode::Plan } else { Mode::Build };
                self.yolo = yolo;
                self.reasoning = reasoning;
                self.reasoning_effort = reasoning_effort;
                self.git_branch = git_branch;
                self.git_dirty = git_dirty;
                if !session.id.is_empty() {
                    self.session = session;
                }
                self.invalidate();
            }
            Event::Text { text } => self.on_assistant_text(&text),
            Event::Reasoning { text } => self.on_reasoning_text(&text),
            Event::ToolStart {
                id,
                name,
                summary,
                args: _,
            } => self.on_tool_start(id, name, summary),
            Event::ToolEnd {
                id,
                name,
                output,
                duration_ms,
                is_error,
            } => self.on_tool_end(id, name, output, duration_ms, is_error),
            Event::PermissionRequest {
                id,
                tool,
                summary,
                args,
                preview,
            } => {
                let permission = Permission {
                    id,
                    tool,
                    summary,
                    args,
                    preview,
                };
                self.pending_permission = Some(permission.clone());
                self.modal = Some(Modal::Permission(permission));
                self.status = "waiting for approval…".to_string();
                self.notify_background("Approval needed");
            }
            Event::Usage {
                input_tokens,
                output_tokens,
                estimated,
                context_window,
                messages,
                cost,
                cached_tokens,
                cache_hit,
            } => {
                self.usage = Usage {
                    input_tokens,
                    output_tokens,
                    estimated,
                    context_window,
                    messages,
                    cost,
                    cached_tokens,
                    cache_hit,
                };
                self.turn_output_tokens = output_tokens.saturating_sub(self.turn_output_start);
            }
            Event::TurnUsage {
                index,
                input_tokens,
                output_tokens,
                cost,
                ..
            } => {
                self.notice(
                    NoticeKind::Info,
                    format_turn_usage(index, input_tokens, output_tokens, cost),
                );
            }
            Event::Status { text } => {
                self.status = text;
            }
            Event::Notice { text } => {
                self.notice(NoticeKind::Info, text);
            }
            Event::Error { message } => {
                self.notice(NoticeKind::Error, message);
            }
            Event::TurnStart => {
                self.busy = true;
                self.status = "thinking…".to_string();
                self.assistant_open = false;
                self.reasoning_open = false;
                self.started_at = Some(Instant::now());
                self.first_token_at = None;
                self.turn_output_start = self.usage.output_tokens;
                self.turn_output_tokens = 0;
                self.scroll = 0;
                self.needs_redraw = true;
            }
            Event::TurnEnd { cancelled, failed } => {
                self.busy = false;
                self.finish_reasoning();
                self.steering.clear();
                self.assistant_open = false;
                self.reasoning_open = false;
                self.status.clear();
                if cancelled {
                    self.notice(NoticeKind::Warn, "Cancelled.");
                }
                let body = if failed {
                    "Request failed"
                } else if cancelled {
                    "Request cancelled"
                } else {
                    "Turn complete"
                };
                self.notify_background(body);
                self.scroll = 0;
                self.needs_redraw = true;
            }
            Event::Queue { queued, steering } => {
                self.queued = queued;
                self.steering = steering;
                self.needs_redraw = true;
            }
            Event::State {
                session,
                model,
                endpoint,
                api_key,
                plan,
                yolo,
                reasoning,
                reasoning_effort,
                git_branch,
                git_dirty,
            } => {
                self.session = session;
                self.model = model;
                self.endpoint = endpoint;
                self.api_key = api_key;
                self.mode = if plan { Mode::Plan } else { Mode::Build };
                self.yolo = yolo;
                self.reasoning = reasoning;
                self.reasoning_effort = reasoning_effort;
                self.git_branch = git_branch;
                self.git_dirty = git_dirty;
                self.invalidate();
            }
            Event::Connection {
                state,
                message,
                models: _,
            } => {
                self.connection = match state.as_str() {
                    "online" => Connection::Online,
                    "offline" => Connection::Offline,
                    "checking" => Connection::Checking,
                    _ => Connection::Unknown,
                };
                self.connection_note = message;
            }
            Event::Model { model } => {
                self.model = model;
            }
            Event::Session(session) => {
                self.session = session;
                self.clear_transcript();
                self.modal = None;
            }
            Event::History { messages } => {
                self.load_history_messages(&messages);
            }
            Event::Response {
                id,
                ok,
                value,
                error,
            } => {
                if let Some(kind) = self.pending_requests.remove(&id) {
                    self.handle_response(kind, ok, value, error);
                } else if !ok {
                    self.notice(
                        NoticeKind::Error,
                        error.unwrap_or_else(|| "Command failed.".to_string()),
                    );
                }
            }
            Event::Fatal { message } => {
                self.notice(NoticeKind::Error, message);
                self.busy = false;
                self.disconnected = true;
            }
            Event::Pong => {}
        }
    }

    fn handle_response(
        &mut self,
        kind: RequestKind,
        ok: bool,
        value: Option<Value>,
        error: Option<String>,
    ) {
        match kind {
            RequestKind::Models => {
                self.models_loading = false;
                if ok {
                    self.models = parse_models(value);
                    if self.models.is_empty() {
                        self.notice(
                            NoticeKind::Warn,
                            "The endpoint did not advertise any models.",
                        );
                    } else {
                        self.show_models_picker();
                    }
                } else {
                    self.notice(
                        NoticeKind::Error,
                        format!("Could not list models: {}", error.unwrap_or_default()),
                    );
                }
            }
            RequestKind::Sessions => {
                self.sessions_loading = false;
                if ok {
                    self.sessions = parse_sessions(value);
                    if self.sessions.is_empty() {
                        self.notice(NoticeKind::Info, "No saved sessions yet.");
                    } else {
                        self.show_sessions_picker();
                    }
                } else {
                    self.notice(
                        NoticeKind::Error,
                        format!("Could not list sessions: {}", error.unwrap_or_default()),
                    );
                }
            }
            RequestKind::RewindList => {
                self.status.clear();
                if ok {
                    let items = parse_rewind_items(value);
                    if items.is_empty() {
                        self.notice(NoticeKind::Info, "No checkpoints to rewind to yet.");
                    } else {
                        self.show_rewind_picker(items);
                    }
                } else {
                    self.notice(
                        NoticeKind::Error,
                        format!("Could not list checkpoints: {}", error.unwrap_or_default()),
                    );
                }
            }
            RequestKind::Tools => {
                if ok {
                    self.notice(NoticeKind::Info, format_tools(value));
                } else {
                    self.notice(
                        NoticeKind::Error,
                        format!("Could not list tools: {}", error.unwrap_or_default()),
                    );
                }
            }
            RequestKind::Cost => {
                if ok {
                    self.notice(NoticeKind::Info, format_cost(value.as_ref()));
                } else {
                    self.notice(
                        NoticeKind::Error,
                        format!("Could not read usage: {}", error.unwrap_or_default()),
                    );
                }
            }
            RequestKind::Audit => {
                if ok {
                    self.notice(NoticeKind::Info, format_audit(value.as_ref()));
                } else {
                    self.notice(
                        NoticeKind::Error,
                        format!("Could not read audit log: {}", error.unwrap_or_default()),
                    );
                }
            }
            RequestKind::Checkpoints => {
                if ok {
                    self.notice(NoticeKind::Info, format_checkpoints(value.as_ref()));
                } else {
                    self.notice(
                        NoticeKind::Error,
                        format!("Could not list checkpoints: {}", error.unwrap_or_default()),
                    );
                }
            }
            RequestKind::Checkpoint => {
                if ok {
                    self.notice(NoticeKind::Info, format_checkpoint_created(value.as_ref()));
                } else {
                    self.notice(
                        NoticeKind::Error,
                        format!("Could not create checkpoint: {}", error.unwrap_or_default()),
                    );
                }
            }
            RequestKind::Rewind => {
                if ok {
                    self.notice(NoticeKind::Info, format_rewind(value.as_ref()));
                } else {
                    self.notice(
                        NoticeKind::Error,
                        format!("Could not rewind: {}", error.unwrap_or_default()),
                    );
                }
            }
            RequestKind::Commands => {
                if ok {
                    self.commands = value
                        .and_then(|value| serde_json::from_value(value).ok())
                        .unwrap_or_default();
                    *self.slash_cache.borrow_mut() = None;
                }
            }
            RequestKind::Files => {
                self.files_loading = false;
                self.files_loaded = ok;
                if ok {
                    self.files = value
                        .and_then(|value| value.as_array().cloned())
                        .map(|items| {
                            items
                                .into_iter()
                                .filter_map(|item| item.as_str().map(str::to_string))
                                .collect()
                        })
                        .unwrap_or_default();
                    *self.mention_cache.borrow_mut() = None;
                }
            }
            RequestKind::Skills => {
                if ok {
                    self.notice(NoticeKind::Info, format_skills(value.as_ref()));
                } else {
                    self.notice(
                        NoticeKind::Error,
                        format!("Could not list skills: {}", error.unwrap_or_default()),
                    );
                }
            }
            RequestKind::Jobs => {
                if ok {
                    self.notice(NoticeKind::Info, format_jobs(value.as_ref()));
                } else {
                    self.notice(
                        NoticeKind::Error,
                        format!(
                            "Could not list background jobs: {}",
                            error.unwrap_or_default()
                        ),
                    );
                }
            }
            RequestKind::Mcp => {
                if ok {
                    self.notice(NoticeKind::Info, format_mcp(value.as_ref()));
                } else {
                    self.notice(
                        NoticeKind::Error,
                        format!("Could not list MCP servers: {}", error.unwrap_or_default()),
                    );
                }
            }
            RequestKind::Shell(index) => {
                self.busy = false;
                self.status.clear();
                self.scroll = 0;
                let (output, duration_ms, is_error) = if ok {
                    let value = value.unwrap_or(Value::Null);
                    let output = value
                        .get("output")
                        .and_then(Value::as_str)
                        .unwrap_or("(no output)")
                        .to_string();
                    let duration = value
                        .get("duration_ms")
                        .and_then(Value::as_u64)
                        .unwrap_or(0);
                    (output, duration, false)
                } else {
                    (
                        error.unwrap_or_else(|| "Shell command failed.".to_string()),
                        0,
                        true,
                    )
                };
                let found = if let Some(Entry::Tool(card)) = self.entries.get_mut(index) {
                    card.output = Some(output);
                    card.duration_ms = duration_ms;
                    card.is_error = is_error;
                    card.started = None;
                    true
                } else {
                    false
                };
                if found {
                    self.touch_entry(index);
                } else {
                    self.invalidate();
                }
            }
            RequestKind::Custom => {
                if !ok {
                    self.busy = false;
                    self.status.clear();
                    self.notice(
                        NoticeKind::Error,
                        error.unwrap_or_else(|| "Command failed.".to_string()),
                    );
                }
            }
            RequestKind::Plain => {
                if !ok {
                    self.notice(
                        NoticeKind::Error,
                        error.unwrap_or_else(|| "Command failed.".to_string()),
                    );
                }
            }
        }
    }

    /// Re-read the transcript for Ctrl+F matches.
    pub(crate) fn refresh_search_matches(&mut self) {
        let Some(search) = self.search.as_mut() else {
            return;
        };
        let query = search.query.to_ascii_lowercase();
        if query.is_empty() {
            search.matches.clear();
            search.current = 0;
        } else {
            search.matches = self
                .entries
                .iter()
                .enumerate()
                .filter(|(_, entry)| entry_matches(entry, &query))
                .map(|(index, _)| index)
                .collect();
            if search.matches.is_empty() {
                search.current = 0;
            } else {
                search.current = search.current.min(search.matches.len() - 1);
            }
        }
        self.invalidate();
    }

    pub(crate) fn search_next(&mut self, forward: bool) {
        let Some(search) = self.search.as_mut() else {
            return;
        };
        let len = search.matches.len();
        if len == 0 {
            return;
        }
        search.current = if forward {
            (search.current + 1) % len
        } else {
            (search.current + len - 1) % len
        };
        let entry = search.matches[search.current];
        self.scroll_to_entry(entry);
    }
}

fn entry_matches(entry: &Entry, query: &str) -> bool {
    match entry {
        Entry::User(text) | Entry::Assistant(text) => text.to_ascii_lowercase().contains(query),
        Entry::Reasoning(reasoning) => reasoning.text.to_ascii_lowercase().contains(query),
        Entry::Tool(card) => card.copy_text().to_ascii_lowercase().contains(query),
        Entry::Notice { text, .. } => text.to_ascii_lowercase().contains(query),
    }
}

fn format_turn_usage(
    index: u64,
    input_tokens: u64,
    output_tokens: u64,
    cost: Option<f64>,
) -> String {
    let cost = match cost {
        Some(cost) => format!("${cost:.4}"),
        None => "cost unknown".to_string(),
    };
    format!("Turn {index}: {input_tokens} in / {output_tokens} out · {cost}")
}

fn format_cost(value: Option<&Value>) -> String {
    let Some(value) = value else {
        return "No usage reported.".to_string();
    };
    let get = |key: &str| value.get(key).and_then(Value::as_u64).unwrap_or(0);
    let messages = value
        .get("session")
        .and_then(|session| session.get("messages"))
        .and_then(Value::as_u64)
        .unwrap_or(0);
    let cost = value.get("cost").and_then(Value::as_f64).unwrap_or(0.0);
    let cost_known = value
        .get("cost_known")
        .and_then(Value::as_bool)
        .unwrap_or(cost > 0.0);
    let cost_text = if cost_known {
        format!("${cost:.4}")
    } else {
        "unknown (no pricing configured or advertised)".to_string()
    };
    let mut text = format!(
        "tokens: {} in / {} out\nestimated context: {} / {}\nmessages: {}\nestimated cost: {}",
        get("input_tokens"),
        get("output_tokens"),
        get("estimated_tokens"),
        get("context_window"),
        messages,
        cost_text
    );
    let turns = value
        .get("turns")
        .and_then(Value::as_array)
        .cloned()
        .unwrap_or_default();
    if !turns.is_empty() {
        text.push_str("\nRecent turns:");
        for turn in turns.iter().take(10) {
            let index = turn.get("index").and_then(Value::as_u64).unwrap_or(0);
            let input = turn
                .get("input_tokens")
                .and_then(Value::as_u64)
                .unwrap_or(0);
            let output = turn
                .get("output_tokens")
                .and_then(Value::as_u64)
                .unwrap_or(0);
            let turn_cost = match turn.get("cost").and_then(Value::as_f64) {
                Some(cost) => format!("${cost:.4}"),
                None => "unknown".to_string(),
            };
            text.push_str(&format!(
                "\n  {index:>3}  {input} in / {output} out  {turn_cost}"
            ));
        }
    }
    text
}

fn format_audit(value: Option<&Value>) -> String {
    let Some(value) = value else {
        return "No audit entries.".to_string();
    };
    let path = value.get("path").and_then(Value::as_str).unwrap_or("");
    let lines = value
        .get("lines")
        .and_then(Value::as_array)
        .cloned()
        .unwrap_or_default();
    if lines.is_empty() {
        return if path.is_empty() {
            "No audit entries yet.".to_string()
        } else {
            format!("No audit entries yet.\n{path}")
        };
    }
    let mut text = String::from("Recent audit entries (newest first):\n");
    for line in lines.iter().filter_map(Value::as_str).rev().take(30) {
        text.push_str("  ");
        text.push_str(line);
        text.push('\n');
    }
    if !path.is_empty() {
        text.push_str(&format!("\n{path}"));
    }
    text.trim_end().to_string()
}

fn format_checkpoints(value: Option<&Value>) -> String {
    let Some(value) = value else {
        return "No checkpoints.".to_string();
    };
    let lines = value
        .get("lines")
        .and_then(Value::as_array)
        .cloned()
        .unwrap_or_default();
    if lines.is_empty() {
        return "No checkpoints yet. They are created automatically each turn.".to_string();
    }
    let mut text = String::from("Checkpoints (newest first):\n");
    for line in lines.iter().filter_map(Value::as_str).take(30) {
        text.push_str("  ");
        text.push_str(line);
        text.push('\n');
    }
    text.push_str("\nPress Esc twice to open the rewind picker.");
    text
}

fn format_checkpoint_created(value: Option<&Value>) -> String {
    let Some(value) = value else {
        return "Checkpoint created.".to_string();
    };
    value
        .get("line")
        .and_then(Value::as_str)
        .map(str::to_string)
        .unwrap_or_else(|| "Checkpoint created.".to_string())
}

fn format_rewind(value: Option<&Value>) -> String {
    let Some(value) = value else {
        return "Rewound.".to_string();
    };
    let mut text = value
        .get("line")
        .and_then(Value::as_str)
        .unwrap_or("Rewound.")
        .to_string();
    if let Some(warnings) = value.get("warnings").and_then(Value::as_array) {
        for warning in warnings.iter().filter_map(Value::as_str) {
            text.push('\n');
            text.push_str(warning);
        }
    }
    text
}

fn format_tools(value: Option<Value>) -> String {
    let Some(Value::Array(items)) = value else {
        return "No tools reported.".to_string();
    };
    let mut lines = vec![format!("{} tools available:", items.len())];
    for item in items {
        let name = item
            .get("name")
            .and_then(Value::as_str)
            .unwrap_or("?")
            .to_string();
        let mode = item
            .get("mode")
            .and_then(Value::as_str)
            .unwrap_or("unknown");
        let read_only = item
            .get("readOnly")
            .or_else(|| item.get("read_only"))
            .and_then(Value::as_bool)
            .unwrap_or(false);
        let description = item
            .get("description")
            .and_then(Value::as_str)
            .unwrap_or_default();
        let kind = if read_only { "read" } else { "write" };
        lines.push(format!("  {name:<10} {mode:<8} {kind:<5} {description}"));
    }
    lines.join("\n")
}

fn format_skills(value: Option<&Value>) -> String {
    let Some(Value::Array(items)) = value else {
        return "No skills installed.".to_string();
    };
    if items.is_empty() {
        return "No skills installed. Add SKILL.md files under ~/.config/justcode/skills/ or ./.justcode/skills/.".to_string();
    }
    let mut lines = vec![format!("{} skills installed:", items.len())];
    for item in items {
        let name = item.get("name").and_then(Value::as_str).unwrap_or("?");
        let description = item
            .get("description")
            .and_then(Value::as_str)
            .unwrap_or_default();
        let source = item.get("source").and_then(Value::as_str).unwrap_or("");
        lines.push(format!("  {name:<24} {description}"));
        if !source.is_empty() {
            lines.push(format!("  {:<24} {source}", ""));
        }
    }
    lines.join("\n")
}

fn format_jobs(value: Option<&Value>) -> String {
    let Some(Value::Array(items)) = value else {
        return "No background jobs.".to_string();
    };
    if items.is_empty() {
        return "No background jobs running.".to_string();
    }
    let mut lines = vec![format!("{} background jobs:", items.len())];
    for item in items {
        if let Some(line) = item.get("line").and_then(Value::as_str) {
            lines.push(format!("  {line}"));
            continue;
        }
        let id = item.get("id").and_then(Value::as_str).unwrap_or("?");
        let status = item.get("status").and_then(Value::as_str).unwrap_or("?");
        let command = item.get("command").and_then(Value::as_str).unwrap_or("");
        lines.push(format!("  {id}  {status}  {command}"));
    }
    lines.join("\n")
}

fn format_mcp(value: Option<&Value>) -> String {
    let Some(Value::Array(items)) = value else {
        return "No MCP servers configured.".to_string();
    };
    if items.is_empty() {
        return "No MCP servers configured.".to_string();
    }
    let mut lines = vec![format!("{} MCP servers:", items.len())];
    for item in items {
        let name = item.get("name").and_then(Value::as_str).unwrap_or("?");
        let connected = item
            .get("connected")
            .and_then(Value::as_bool)
            .unwrap_or(false);
        if !connected {
            let error = item
                .get("error")
                .and_then(Value::as_str)
                .unwrap_or("failed");
            lines.push(format!("  {name}: disconnected ({error})"));
            continue;
        }
        let tools = item
            .get("tools")
            .and_then(Value::as_array)
            .cloned()
            .unwrap_or_default();
        lines.push(format!("  {name}: {} tools", tools.len()));
        for tool in tools {
            let tool_name = tool.get("name").and_then(Value::as_str).unwrap_or("?");
            let description = tool
                .get("description")
                .and_then(Value::as_str)
                .unwrap_or_default();
            lines.push(format!("    {tool_name}  {description}"));
        }
    }
    lines.join("\n")
}

fn parse_models(value: Option<Value>) -> Vec<crate::protocol::ModelInfo> {
    let Some(value) = value else {
        return Vec::new();
    };
    serde_json::from_value(value).unwrap_or_default()
}

fn parse_sessions(value: Option<Value>) -> Vec<crate::protocol::SessionSummary> {
    let Some(value) = value else {
        return Vec::new();
    };
    serde_json::from_value(value).unwrap_or_default()
}

fn parse_rewind_items(value: Option<Value>) -> Vec<PickerItem> {
    let Some(value) = value else {
        return Vec::new();
    };
    let lines: Vec<String> = value
        .get("lines")
        .and_then(Value::as_array)
        .map(|lines| {
            lines
                .iter()
                .filter_map(Value::as_str)
                .map(str::to_string)
                .collect()
        })
        .unwrap_or_default();
    let checkpoints = value
        .get("checkpoints")
        .and_then(Value::as_array)
        .cloned()
        .unwrap_or_default();
    if checkpoints.is_empty() {
        return lines
            .into_iter()
            .filter_map(|line| {
                let id = line.split_whitespace().next()?.trim_start_matches('#');
                let id = id.parse::<u64>().ok()?.to_string();
                Some(PickerItem::new(id, line).extra("Esc Esc"))
            })
            .collect();
    }
    checkpoints
        .iter()
        .enumerate()
        .filter_map(|(index, checkpoint)| {
            let id = checkpoint.get("id").and_then(Value::as_u64)?;
            let label = checkpoint
                .get("label")
                .and_then(Value::as_str)
                .unwrap_or("");
            let kind = checkpoint
                .get("kind")
                .and_then(Value::as_str)
                .unwrap_or("auto");
            let created = checkpoint
                .get("created_at")
                .and_then(Value::as_u64)
                .and_then(|value| chrono::DateTime::from_timestamp_millis(value as i64))
                .map(|time| time.format("%b %d %H:%M").to_string())
                .unwrap_or_default();
            let line = lines.get(index).cloned().unwrap_or_else(|| {
                if label.is_empty() {
                    format!("#{id}  {kind}  {created}")
                } else {
                    format!("#{id}  {label}  {created}")
                }
            });
            Some(
                PickerItem::new(id.to_string(), line)
                    .description(if label.is_empty() {
                        kind.to_string()
                    } else {
                        label.to_string()
                    })
                    .meta(created),
            )
        })
        .collect()
}
