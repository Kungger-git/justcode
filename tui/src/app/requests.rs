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
                mode,
                yolo,
                reasoning,
                reasoning_effort,
                bell,
                git_branch,
                git_dirty,
                ..
            } => {
                self.cwd = cwd;
                self.endpoint = endpoint;
                self.model = model;
                self.api_key = api_key;
                self.mode = mode
                    .as_deref()
                    .and_then(Mode::from_name)
                    .unwrap_or(if plan { Mode::Plan } else { Mode::Build });
                self.yolo = yolo;
                self.reasoning = reasoning;
                self.reasoning_effort = reasoning_effort;
                self.bell = bell;
                self.git_branch = git_branch;
                self.git_dirty = git_dirty;
                if !session.id.is_empty() {
                    self.session = session;
                }
                self.invalidate();
            }
            Event::Text { text } => self.on_assistant_text(&text),
            Event::TextReplace { text } => self.on_assistant_replace(&text),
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
            Event::Question {
                id,
                question,
                options,
                multiple,
            } => {
                let checked = vec![false; options.len()];
                let ask = AskQuestion {
                    id,
                    question,
                    options,
                    multiple,
                    selected: 0,
                    checked,
                };
                self.pending_question = Some(ask.clone());
                self.modal = Some(Modal::Question(ask));
                self.status = "waiting for an answer…".to_string();
                self.notify_background("Question needs an answer");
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
                mode,
                yolo,
                reasoning,
                reasoning_effort,
                bell,
                git_branch,
                git_dirty,
            } => {
                self.session = session;
                self.model = model;
                self.endpoint = endpoint;
                self.api_key = api_key;
                self.mode = mode
                    .as_deref()
                    .and_then(Mode::from_name)
                    .unwrap_or(if plan { Mode::Plan } else { Mode::Build });
                self.yolo = yolo;
                self.reasoning = reasoning;
                self.reasoning_effort = reasoning_effort;
                self.bell = bell;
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
            RequestKind::Context => {
                if ok {
                    self.notice(NoticeKind::Info, format_context(value.as_ref()));
                } else {
                    self.notice(
                        NoticeKind::Error,
                        format!(
                            "Could not read the context breakdown: {}",
                            error.unwrap_or_default()
                        ),
                    );
                }
            }
            RequestKind::Budget => {
                if ok {
                    self.notice(NoticeKind::Info, format_budget(value.as_ref()));
                } else {
                    self.notice(
                        NoticeKind::Error,
                        format!("Budget command failed: {}", error.unwrap_or_default()),
                    );
                }
            }
            RequestKind::Fallback => {
                if ok {
                    self.notice(NoticeKind::Info, format_fallback(value.as_ref()));
                } else {
                    self.notice(
                        NoticeKind::Error,
                        format!("Fallback command failed: {}", error.unwrap_or_default()),
                    );
                }
            }
            RequestKind::Critic => {
                if ok {
                    self.notice(NoticeKind::Info, format_critic(value.as_ref()));
                } else {
                    self.notice(
                        NoticeKind::Error,
                        format!("Critic command failed: {}", error.unwrap_or_default()),
                    );
                }
            }
            RequestKind::Goal => {
                if ok {
                    self.notice(NoticeKind::Info, format_goal(value.as_ref()));
                } else {
                    self.notice(
                        NoticeKind::Error,
                        format!("Goal command failed: {}", error.unwrap_or_default()),
                    );
                }
            }
            RequestKind::Btw => {
                self.status.clear();
                if ok {
                    let answer = value
                        .as_ref()
                        .and_then(|value| value.get("answer"))
                        .and_then(Value::as_str)
                        .unwrap_or("(no answer)");
                    self.notice(
                        NoticeKind::Info,
                        format!("Side answer (not saved):\n{answer}"),
                    );
                } else {
                    self.notice(
                        NoticeKind::Error,
                        format!("Side question failed: {}", error.unwrap_or_default()),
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
            RequestKind::Agents => {
                if ok {
                    self.notice(NoticeKind::Info, format_agents(value.as_ref()));
                } else {
                    self.notice(
                        NoticeKind::Error,
                        format!("Could not list agents: {}", error.unwrap_or_default()),
                    );
                }
            }
            RequestKind::Worktrees => {
                if ok {
                    self.notice(NoticeKind::Info, format_worktrees(value.as_ref()));
                } else {
                    self.notice(
                        NoticeKind::Error,
                        format!("Could not list worktrees: {}", error.unwrap_or_default()),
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
            RequestKind::McpToggle => {
                if ok {
                    let server = value
                        .as_ref()
                        .and_then(|value| value.get("server"))
                        .and_then(Value::as_str)
                        .unwrap_or("?");
                    let tool = value
                        .as_ref()
                        .and_then(|value| value.get("tool"))
                        .and_then(Value::as_str)
                        .unwrap_or("?");
                    let enabled = value
                        .as_ref()
                        .and_then(|value| value.get("enabled"))
                        .and_then(Value::as_bool)
                        .unwrap_or(false);
                    self.notice(
                        NoticeKind::Info,
                        format!(
                            "MCP tool {tool} on {server} {}.",
                            if enabled { "enabled" } else { "disabled" }
                        ),
                    );
                } else {
                    self.notice(
                        NoticeKind::Error,
                        format!(
                            "Could not change the MCP tool: {}",
                            error.unwrap_or_default()
                        ),
                    );
                }
            }
            RequestKind::Rename => {
                if ok {
                    let title = value
                        .as_ref()
                        .and_then(|value| value.get("title"))
                        .and_then(Value::as_str)
                        .unwrap_or("(untitled)");
                    self.session.title = title.to_string();
                    self.notice(
                        NoticeKind::Success,
                        format!("Renamed session to \"{title}\"."),
                    );
                } else {
                    self.notice(
                        NoticeKind::Error,
                        format!(
                            "Could not rename the session: {}",
                            error.unwrap_or_default()
                        ),
                    );
                }
            }
            RequestKind::Delete => {
                if ok {
                    self.notice(NoticeKind::Success, "Session deleted.");
                } else {
                    self.notice(
                        NoticeKind::Error,
                        format!(
                            "Could not delete the session: {}",
                            error.unwrap_or_default()
                        ),
                    );
                }
            }
            RequestKind::Export => {
                if ok {
                    let path = value
                        .as_ref()
                        .and_then(|value| value.get("path"))
                        .and_then(Value::as_str)
                        .unwrap_or("(unknown path)");
                    self.notice(NoticeKind::Success, format!("Exported session to {path}."));
                } else {
                    self.notice(
                        NoticeKind::Error,
                        format!(
                            "Could not export the session: {}",
                            error.unwrap_or_default()
                        ),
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
    if let Some(budget) = value.get("budget") {
        let spent = budget
            .get("spent_usd")
            .and_then(Value::as_f64)
            .unwrap_or(0.0);
        let reserved = budget
            .get("reserved_usd")
            .and_then(Value::as_f64)
            .unwrap_or(0.0);
        let cap = match budget.get("session_cap_usd") {
            Some(Value::Number(number)) => number
                .as_f64()
                .map(|value| format!(" / ${value:.4} cap"))
                .unwrap_or_default(),
            _ => String::new(),
        };
        text.push_str(&format!(
            "\nbudget: ${spent:.4} session{cap} · ${reserved:.4} reserved"
        ));
    }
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

fn format_context(value: Option<&Value>) -> String {
    let Some(value) = value else {
        return "No context information.".to_string();
    };
    let get = |key: &str| value.get(key).and_then(Value::as_u64).unwrap_or(0);
    let window = get("context_window");
    let total = get("total");
    let percent = if window > 0 {
        (total as f64 / window as f64) * 100.0
    } else {
        0.0
    };
    let role = |name: &str| {
        value
            .get("by_role")
            .and_then(|roles| roles.get(name))
            .and_then(Value::as_u64)
            .unwrap_or(0)
    };
    let mut text = format!(
        "context: {total} / {window} tokens ({percent:.1}%)\n  system prompt: {}\n  messages: {}\n  tool schemas: {}\n  reported prompt: {}\n  compact threshold: {}\n  remaining: {}",
        get("system"),
        get("messages"),
        get("tools"),
        get("reported"),
        get("threshold"),
        get("remaining"),
    );
    text.push_str(&format!(
        "\n  by role: user {}, assistant {}, tool {}",
        role("user"),
        role("assistant"),
        role("tool")
    ));
    text
}

fn money(value: Option<&Value>) -> String {
    match value.and_then(Value::as_f64) {
        Some(amount) => format!("${amount:.4}"),
        None => "none".to_string(),
    }
}

fn cap(value: Option<&Value>, key: &str) -> String {
    match value.and_then(|value| value.get(key)) {
        Some(Value::Number(_)) => money(value.and_then(|value| value.get(key))),
        _ => "none".to_string(),
    }
}

fn format_budget(value: Option<&Value>) -> String {
    let Some(value) = value else {
        return "No budget information.".to_string();
    };
    let field = |key: &str| money(value.get(key));
    format!(
        "session: {} spent / {} cap\n  turn:    {} spent / {} cap\n  daily:   {} spent / {} cap\n  reserved: {}\nSet a cap with /budget session 5, /budget turn 0.50, or /budget daily 20. Use off to clear.",
        field("spent_usd"),
        cap(Some(value), "session_cap_usd"),
        field("turn_spent_usd"),
        cap(Some(value), "turn_cap_usd"),
        field("daily_spent_usd"),
        cap(Some(value), "daily_cap_usd"),
        field("reserved_usd"),
    )
}

fn format_fallback(value: Option<&Value>) -> String {
    let Some(value) = value else {
        return "No fallback information.".to_string();
    };
    let model = value
        .get("model")
        .and_then(Value::as_str)
        .unwrap_or("unknown");
    let chain: Vec<&str> = value
        .get("chain")
        .and_then(Value::as_array)
        .map(|entries| entries.iter().filter_map(Value::as_str).collect())
        .unwrap_or_default();
    if chain.is_empty() {
        format!(
            "{model} (fallback disabled)\nSet with /fallback <model> [model...] or disable with /fallback off."
        )
    } else {
        format!(
            "{model} → {}\nSet with /fallback <model> [model...] or disable with /fallback off.",
            chain.join(" → ")
        )
    }
}

fn format_critic(value: Option<&Value>) -> String {
    let Some(value) = value else {
        return "No critic information.".to_string();
    };
    let enabled = value
        .get("enabled")
        .and_then(Value::as_bool)
        .unwrap_or(false);
    let model = value.get("model").and_then(Value::as_str);
    let checkpoints: Vec<&str> = value
        .get("on")
        .and_then(Value::as_array)
        .map(|entries| entries.iter().filter_map(Value::as_str).collect())
        .unwrap_or_default();
    match (enabled, model) {
        (true, Some(model)) => format!(
            "{model}  checkpoints: {}\nUse a model from a different family. Set with /critic <model> or /critic off.",
            checkpoints.join(", ")
        ),
        _ => "disabled\nUse a model from a different family. Set with /critic <model> or /critic off."
            .to_string(),
    }
}

fn format_goal(value: Option<&Value>) -> String {
    let Some(value) = value else {
        return "No goal yet. Start one with /goal <objective>.\nSet a judge model first with /goal model <id>."
            .to_string();
    };
    if value.is_null() {
        return "No goal yet. Start one with /goal <objective>.\nSet a judge model first with /goal model <id>."
            .to_string();
    }
    if value.get("status").is_none() {
        let judge = value
            .get("judgeModel")
            .and_then(Value::as_str)
            .unwrap_or("none");
        return format!("Goal judge set to {judge}.");
    }
    let text = |key: &str| value.get(key).and_then(Value::as_str).unwrap_or("");
    let number = |key: &str| value.get(key).and_then(Value::as_f64).unwrap_or(0.0);
    let integer = |key: &str| value.get(key).and_then(Value::as_u64).unwrap_or(0);
    let mut result = format!(
        "{}  iteration {}/{}  best {:.2}\n  {}\n",
        text("status"),
        integer("iteration"),
        integer("maxIterations"),
        number("bestScore"),
        text("objective")
    );
    if let Some(judge) = value.get("lastJudge") {
        let score = judge.get("score").and_then(Value::as_f64).unwrap_or(0.0);
        let blocker = judge
            .get("blockers")
            .and_then(Value::as_array)
            .and_then(|blockers| blockers.first())
            .and_then(Value::as_str)
            .unwrap_or("");
        result.push_str(&format!("  last judge: {score:.2}"));
        if !blocker.is_empty() {
            result.push_str(&format!(" · {blocker}"));
        }
        result.push('\n');
    }
    if !text("error").is_empty() {
        result.push_str(&format!("  {}\n", text("error")));
    }
    result.trim_end().to_string()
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

fn format_worktrees(value: Option<&Value>) -> String {
    let Some(Value::Array(items)) = value else {
        return "No worktrees (or not a git repository).".to_string();
    };
    if items.is_empty() {
        return "No worktrees (or not a git repository).".to_string();
    }
    let mut lines = vec![format!("{} worktrees:", items.len())];
    for item in items {
        let name = item.get("name").and_then(Value::as_str).unwrap_or("?");
        let path = item.get("path").and_then(Value::as_str).unwrap_or("");
        let branch = item.get("branch").and_then(Value::as_str).unwrap_or("");
        let marker = if item
            .get("current")
            .and_then(Value::as_bool)
            .unwrap_or(false)
        {
            ">"
        } else if item.get("main").and_then(Value::as_bool).unwrap_or(false) {
            "*"
        } else {
            " "
        };
        lines.push(format!("  {marker} {name:<18} {branch:<22} {path}"));
    }
    lines.join("\n")
}

fn format_agents(value: Option<&Value>) -> String {
    let Some(Value::Array(items)) = value else {
        return "No custom agents configured.".to_string();
    };
    if items.is_empty() {
        return "No custom agents configured. Add Markdown files under ~/.config/justcode/agents/ or ./.justcode/agents/.".to_string();
    }
    let mut lines = vec![format!("{} custom agents:", items.len())];
    for item in items {
        let name = item.get("name").and_then(Value::as_str).unwrap_or("?");
        let description = item
            .get("description")
            .and_then(Value::as_str)
            .unwrap_or_default();
        let model = item
            .get("model")
            .and_then(Value::as_str)
            .unwrap_or("default model");
        let concurrency = item.get("concurrency").and_then(Value::as_u64).unwrap_or(1);
        lines.push(format!("  {name:<20} {description}"));
        lines.push(format!("  {:<20} {model} · max {concurrency}", ""));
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
            let enabled = tool.get("enabled").and_then(Value::as_bool).unwrap_or(true);
            let marker = if enabled { "" } else { " [disabled]" };
            lines.push(format!("    {tool_name}{marker}  {description}"));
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
