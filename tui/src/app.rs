use std::collections::HashMap;
use std::io::Write;

use ratatui::crossterm::event::{KeyCode, KeyEvent, KeyEventKind, KeyModifiers};
use ratatui::style::Style;
use ratatui::text::Line;
use ratatui_textarea::TextArea;
use serde::Deserialize;
use serde_json::{Value, json};

use crate::protocol::{Event, HistoryMessage, SessionInfo};
use crate::theme::Theme;

pub const VERSION: &str = env!("CARGO_PKG_VERSION");

pub const SLASH_COMMANDS: &[(&str, &str)] = &[
    ("/help", "Show keyboard shortcuts and commands"),
    ("/clear", "Start a fresh conversation"),
    ("/compact", "Summarize the conversation to save context"),
    ("/model", "Switch the active model"),
    ("/models", "List models advertised by the endpoint"),
    ("/sessions", "Browse and resume saved sessions"),
    ("/plan", "Toggle Plan / Build mode (Plan is read-only)"),
    ("/mode", "Switch between plan and build mode"),
    ("/commands", "List custom Markdown commands"),
    ("/yolo", "Toggle auto-approving every tool call"),
    ("/reasoning", "Show or hide model reasoning"),
    (
        "/think",
        "Set reasoning effort (off, low, medium, high, max)",
    ),
    ("/cost", "Show token totals and context usage"),
    ("/audit", "Show the audit log for this session"),
    ("/checkpoints", "List checkpoints for this session"),
    ("/checkpoint", "Create a manual checkpoint"),
    ("/rewind", "Restore a checkpoint by id (rewind <id>)"),
    ("/tools", "Show available tools and their permissions"),
    ("/connection", "Re-check the model endpoint"),
    ("/init", "Generate a JUSTCODE.md for this repository"),
    ("/theme", "Cycle through colour themes"),
    ("/quit", "Exit justcode"),
];

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CommandItem {
    pub name: String,
    pub description: String,
}

#[derive(Debug, Clone, Deserialize)]
pub struct CustomCommandInfo {
    pub name: String,
    #[serde(default)]
    pub description: String,
    #[serde(default)]
    pub source: String,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Connection {
    Checking,
    Online,
    Offline,
    Unknown,
}

impl Connection {
    pub fn label(self) -> &'static str {
        match self {
            Connection::Checking => "connecting",
            Connection::Online => "online",
            Connection::Offline => "offline",
            Connection::Unknown => "unknown",
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Mode {
    Plan,
    Build,
}

impl Mode {
    pub fn label(self) -> &'static str {
        match self {
            Mode::Plan => "PLAN",
            Mode::Build => "BUILD",
        }
    }

    pub fn next(self) -> Mode {
        match self {
            Mode::Plan => Mode::Build,
            Mode::Build => Mode::Plan,
        }
    }

    pub fn from_name(name: &str) -> Option<Mode> {
        match name
            .trim()
            .to_ascii_lowercase()
            .replace(['_', ' '], "-")
            .as_str()
        {
            "plan" => Some(Mode::Plan),
            "build" | "default" | "normal" | "ask" => Some(Mode::Build),
            _ => None,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
#[allow(dead_code)]
pub enum NoticeKind {
    Info,
    Success,
    Warn,
    Error,
}

#[derive(Debug, Clone)]
pub struct ToolCard {
    pub name: String,
    pub summary: String,
    pub output: Option<String>,
    pub duration_ms: u64,
    pub is_error: bool,
    pub expanded: bool,
}

#[derive(Debug, Clone)]
pub enum Entry {
    User(String),
    Assistant(String),
    Reasoning(String),
    Tool(ToolCard),
    Notice { kind: NoticeKind, text: String },
}

#[derive(Debug, Clone, Default)]
pub struct Usage {
    pub input_tokens: u64,
    pub output_tokens: u64,
    pub estimated: u64,
    pub context_window: u64,
    pub messages: u64,
    pub cost: f64,
}

#[derive(Debug, Clone, Deserialize)]
pub struct ModelInfo {
    pub id: String,
    #[serde(default)]
    pub name: Option<String>,
    #[serde(default)]
    pub context: Option<u64>,
}

#[derive(Debug, Clone, Deserialize)]
pub struct SessionSummary {
    pub id: String,
    #[serde(default)]
    pub title: String,
    #[serde(default)]
    pub cwd: String,
    #[serde(default)]
    pub updated_at: u64,
    #[serde(default)]
    pub model: String,
}

#[derive(Debug, Clone)]
pub struct Permission {
    pub id: String,
    pub tool: String,
    pub summary: String,
    pub args: Value,
    pub preview: Option<String>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum RequestKind {
    Models,
    Sessions,
    Tools,
    Cost,
    Audit,
    Checkpoints,
    Checkpoint,
    Rewind,
    Commands,
    Files,
    Shell(usize),
    Custom,
    Plain,
}

#[derive(Debug, Clone)]
pub enum Modal {
    Permission(Permission),
    Models,
    Sessions,
    Help,
    Palette,
    History,
}

#[derive(Debug, Clone)]
pub enum Action {
    None,
    Prompt(String),
    Cancel,
    ExternalEditor,
    Permission {
        id: String,
        answer: String,
    },
    Command {
        id: String,
        name: String,
        args: Value,
    },
    Quit,
}

pub struct App {
    pub theme: Theme,
    pub cwd: String,
    pub endpoint: String,
    pub model: String,
    pub api_key: bool,
    pub mode: Mode,
    pub yolo: bool,
    pub reasoning: bool,
    pub reasoning_effort: Option<String>,
    pub git_branch: Option<String>,
    pub git_dirty: bool,
    pub connection: Connection,
    pub connection_note: Option<String>,
    pub session: SessionInfo,
    pub entries: Vec<Entry>,
    pub tools: HashMap<String, usize>,
    assistant_open: bool,
    reasoning_open: bool,
    pub pending_permission: Option<Permission>,
    pub composer: TextArea<'static>,
    pub history: Vec<String>,
    history_pos: Option<usize>,
    history_draft: String,
    pub busy: bool,
    pub spinner: usize,
    pub status: String,
    pub usage: Usage,
    pub modal: Option<Modal>,
    pub models: Vec<ModelInfo>,
    pub sessions: Vec<SessionSummary>,
    pub commands: Vec<CustomCommandInfo>,
    pub files: Vec<String>,
    pub files_loading: bool,
    pub files_loaded: bool,
    pub models_loading: bool,
    pub sessions_loading: bool,
    pub model_index: usize,
    pub session_index: usize,
    pub palette_index: usize,
    pub slash_index: usize,
    pub mention_index: usize,
    pub history_query: String,
    pub history_index: usize,
    pub focused: bool,
    pending_requests: HashMap<String, RequestKind>,
    next_request: u64,
    pub scroll: u16,
    pub max_scroll: u16,
    pub should_quit: bool,
    pub disconnected: bool,
    pub last_stderr: Option<String>,
    pub cache: Vec<Line<'static>>,
    pub cache_width: u16,
    pub cache_dirty: bool,
}

impl App {
    pub fn new(theme: Theme) -> Self {
        let composer = Self::make_composer(theme);
        Self {
            theme,
            cwd: String::new(),
            endpoint: String::new(),
            model: String::new(),
            api_key: false,
            mode: Mode::Plan,
            yolo: false,
            reasoning: false,
            reasoning_effort: None,
            git_branch: None,
            git_dirty: false,
            connection: Connection::Checking,
            connection_note: None,
            session: SessionInfo::default(),
            entries: Vec::new(),
            tools: HashMap::new(),
            assistant_open: false,
            reasoning_open: false,
            pending_permission: None,
            composer,
            history: Vec::new(),
            history_pos: None,
            history_draft: String::new(),
            busy: false,
            spinner: 0,
            status: String::new(),
            usage: Usage::default(),
            modal: None,
            models: Vec::new(),
            sessions: Vec::new(),
            commands: Vec::new(),
            files: Vec::new(),
            files_loading: false,
            files_loaded: false,
            models_loading: false,
            sessions_loading: false,
            model_index: 0,
            session_index: 0,
            palette_index: 0,
            slash_index: 0,
            mention_index: 0,
            history_query: String::new(),
            history_index: 0,
            focused: true,
            pending_requests: HashMap::new(),
            next_request: 0,
            scroll: 0,
            max_scroll: 0,
            should_quit: false,
            disconnected: false,
            last_stderr: None,
            cache: Vec::new(),
            cache_width: 0,
            cache_dirty: true,
        }
    }

    fn make_composer(theme: Theme) -> TextArea<'static> {
        let mut composer = TextArea::default();
        composer.set_block(
            ratatui::widgets::Block::bordered()
                .border_type(ratatui::widgets::BorderType::Rounded)
                .border_style(Style::default().fg(theme.border))
                .title(Line::from(vec![ratatui::text::Span::styled(
                    " message ",
                    Style::default().fg(theme.dim),
                )])),
        );
        composer.set_placeholder_text("Ask anything · / commands · @ files · ! shell");
        composer.set_placeholder_style(Style::default().fg(theme.dim));
        composer.set_cursor_style(Style::default().fg(theme.bg).bg(theme.accent));
        composer.set_style(Style::default().fg(theme.fg));
        composer
    }

    pub fn set_theme(&mut self, theme: Theme) {
        let text = self.composer_text();
        self.theme = theme;
        self.composer = Self::make_composer(theme);
        self.set_composer_text(&text);
        self.invalidate();
    }

    pub fn invalidate(&mut self) {
        self.cache_dirty = true;
    }

    fn push_entry(&mut self, entry: Entry) {
        self.entries.push(entry);
        self.invalidate();
    }

    pub fn notice(&mut self, kind: NoticeKind, text: impl Into<String>) {
        self.assistant_open = false;
        self.reasoning_open = false;
        self.push_entry(Entry::Notice {
            kind,
            text: text.into(),
        });
    }

    pub fn composer_text(&self) -> String {
        self.composer.lines().join("\n")
    }

    pub fn composer_is_empty(&self) -> bool {
        self.composer_text().trim().is_empty()
    }

    pub fn all_commands(&self) -> Vec<CommandItem> {
        let mut items: Vec<CommandItem> = SLASH_COMMANDS
            .iter()
            .map(|(name, description)| CommandItem {
                name: (*name).to_string(),
                description: (*description).to_string(),
            })
            .collect();
        for command in &self.commands {
            items.push(CommandItem {
                name: format!("/{}", command.name),
                description: if command.description.trim().is_empty() {
                    format!("custom command ({})", command.source)
                } else {
                    command.description.clone()
                },
            });
        }
        items
    }

    pub fn slash_matches(&self) -> Vec<CommandItem> {
        let text = self.composer_text();
        if !text.starts_with('/') || text.contains(char::is_whitespace) {
            return Vec::new();
        }
        let query = text.to_ascii_lowercase();
        self.all_commands()
            .into_iter()
            .filter(|item| item.name.starts_with(query.as_str()))
            .collect()
    }

    /// The `@file` token currently being typed, if any.
    pub fn mention_query(&self) -> Option<String> {
        let text = self.composer_text();
        let last = text.split(char::is_whitespace).next_back().unwrap_or("");
        last.strip_prefix('@').map(|query| query.to_string())
    }

    pub fn mention_matches(&self) -> Vec<String> {
        let Some(query) = self.mention_query() else {
            return Vec::new();
        };
        if self.files.is_empty() {
            return Vec::new();
        }
        let query = query.to_ascii_lowercase();
        let mut scored: Vec<(i32, &str)> = self
            .files
            .iter()
            .filter_map(|file| {
                fuzzy_score(&file.to_ascii_lowercase(), &query).map(|score| (score, file.as_str()))
            })
            .collect();
        scored.sort_by(|a, b| b.0.cmp(&a.0).then_with(|| a.1.cmp(b.1)));
        scored
            .into_iter()
            .take(10)
            .map(|(_, file)| file.to_string())
            .collect()
    }

    fn complete_mention(&mut self) {
        let matches = self.mention_matches();
        if matches.is_empty() {
            return;
        }
        let index = self.mention_index.min(matches.len() - 1);
        let path = matches[index].clone();
        let text = self.composer_text();
        let start = text
            .rfind(char::is_whitespace)
            .map(|index| index + 1)
            .unwrap_or(0);
        let prefix = &text[..start];
        self.set_composer_text(&format!("{prefix}@{path} "));
        self.mention_index = 0;
    }

    pub fn history_matches(&self) -> Vec<usize> {
        let query = self.history_query.to_ascii_lowercase();
        self.history
            .iter()
            .enumerate()
            .rev()
            .filter(|(_, entry)| entry.to_ascii_lowercase().contains(&query))
            .map(|(index, _)| index)
            .collect()
    }

    pub fn set_focused(&mut self, focused: bool) {
        self.focused = focused;
    }

    pub fn bootstrap(&mut self) -> Action {
        self.new_request(RequestKind::Commands, "commands.list", json!({}))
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
            Event::Text { text } => {
                let was_open = self.assistant_open;
                self.assistant_open = true;
                self.reasoning_open = false;
                match self.entries.last_mut() {
                    Some(Entry::Assistant(existing)) if was_open => {
                        existing.push_str(&text);
                    }
                    _ => self.push_entry(Entry::Assistant(text)),
                }
                self.invalidate();
            }
            Event::Reasoning { text } => {
                // Always keep reasoning; visibility is applied when rendering.
                let was_open = self.reasoning_open;
                self.reasoning_open = true;
                self.assistant_open = false;
                match self.entries.last_mut() {
                    Some(Entry::Reasoning(existing)) if was_open => existing.push_str(&text),
                    _ => self.push_entry(Entry::Reasoning(text)),
                }
                self.invalidate();
            }
            Event::ToolStart {
                id,
                name,
                summary,
                args: _,
            } => {
                self.assistant_open = false;
                self.reasoning_open = false;
                self.status = format!("running {name}…");
                let card = ToolCard {
                    name,
                    summary,
                    output: None,
                    duration_ms: 0,
                    is_error: false,
                    expanded: false,
                };
                self.tools.insert(id, self.entries.len());
                self.push_entry(Entry::Tool(card));
            }
            Event::ToolEnd {
                id,
                name,
                output,
                duration_ms,
                is_error,
            } => {
                self.status = "thinking…".to_string();
                if let Some(index) = self.tools.get(&id).copied() {
                    if let Some(Entry::Tool(card)) = self.entries.get_mut(index) {
                        card.output = Some(output);
                        card.duration_ms = duration_ms;
                        card.is_error = is_error;
                        if card.name.is_empty() {
                            card.name = name;
                        }
                    }
                } else {
                    let card = ToolCard {
                        name,
                        summary: String::new(),
                        output: Some(output),
                        duration_ms,
                        is_error,
                        expanded: false,
                    };
                    self.push_entry(Entry::Tool(card));
                }
                self.invalidate();
            }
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
                if !self.focused {
                    notify("justcode", "Approval needed");
                }
            }
            Event::Usage {
                input_tokens,
                output_tokens,
                estimated,
                context_window,
                messages,
                cost,
            } => {
                self.usage = Usage {
                    input_tokens,
                    output_tokens,
                    estimated,
                    context_window,
                    messages,
                    cost,
                };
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
                self.scroll = 0;
            }
            Event::TurnEnd { cancelled, failed } => {
                self.busy = false;
                self.assistant_open = false;
                self.reasoning_open = false;
                self.status.clear();
                if cancelled {
                    self.notice(NoticeKind::Warn, "Cancelled.");
                }
                if !self.focused {
                    let body = if failed {
                        "Request failed"
                    } else if cancelled {
                        "Request cancelled"
                    } else {
                        "Turn complete"
                    };
                    notify("justcode", body);
                }
                self.scroll = 0;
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
                self.entries.clear();
                self.tools.clear();
                self.scroll = 0;
                self.invalidate();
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
                                    self.modal = Some(Modal::Models);
                                    self.model_index = self
                                        .models
                                        .iter()
                                        .position(|model| model.id == self.model)
                                        .unwrap_or(0);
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
                                    self.modal = Some(Modal::Sessions);
                                    self.session_index = 0;
                                }
                            } else {
                                self.notice(
                                    NoticeKind::Error,
                                    format!(
                                        "Could not list sessions: {}",
                                        error.unwrap_or_default()
                                    ),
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
                                    format!(
                                        "Could not read audit log: {}",
                                        error.unwrap_or_default()
                                    ),
                                );
                            }
                        }
                        RequestKind::Checkpoints => {
                            if ok {
                                self.notice(NoticeKind::Info, format_checkpoints(value.as_ref()));
                            } else {
                                self.notice(
                                    NoticeKind::Error,
                                    format!(
                                        "Could not list checkpoints: {}",
                                        error.unwrap_or_default()
                                    ),
                                );
                            }
                        }
                        RequestKind::Checkpoint => {
                            if ok {
                                self.notice(
                                    NoticeKind::Info,
                                    format_checkpoint_created(value.as_ref()),
                                );
                            } else {
                                self.notice(
                                    NoticeKind::Error,
                                    format!(
                                        "Could not create checkpoint: {}",
                                        error.unwrap_or_default()
                                    ),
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
                            if let Some(Entry::Tool(card)) = self.entries.get_mut(index) {
                                card.output = Some(output);
                                card.duration_ms = duration_ms;
                                card.is_error = is_error;
                            }
                            self.invalidate();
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

    fn load_history_messages(&mut self, messages: &[HistoryMessage]) {
        self.entries.clear();
        self.tools.clear();
        self.assistant_open = false;
        self.reasoning_open = false;
        let mut shown = 0usize;
        let mut prompts = Vec::new();
        for message in messages {
            let content = message.content.as_deref().unwrap_or("");
            match message.role.as_str() {
                "user" => {
                    if content.trim().is_empty() {
                        continue;
                    }
                    self.entries.push(Entry::User(content.to_string()));
                    prompts.push(content.to_string());
                    shown += 1;
                }
                "assistant" => {
                    if !content.trim().is_empty() {
                        self.entries.push(Entry::Assistant(content.to_string()));
                        shown += 1;
                    }
                    for call in &message.tool_calls {
                        let card = ToolCard {
                            name: call.name.clone(),
                            summary: call.summary.clone(),
                            output: None,
                            duration_ms: 0,
                            is_error: false,
                            expanded: false,
                        };
                        self.tools.insert(call.id.clone(), self.entries.len());
                        self.entries.push(Entry::Tool(card));
                    }
                }
                "tool" => {
                    let Some(id) = message.tool_call_id.as_deref() else {
                        continue;
                    };
                    let Some(index) = self.tools.get(id).copied() else {
                        continue;
                    };
                    if let Some(Entry::Tool(card)) = self.entries.get_mut(index) {
                        card.output = Some(content.to_string());
                        card.is_error = content.starts_with("Error:");
                    }
                }
                _ => {}
            }
        }
        if !prompts.is_empty() {
            self.history = prompts;
            if self.history.len() > 200 {
                let excess = self.history.len() - 200;
                self.history.drain(0..excess);
            }
        }
        if shown > 0 {
            self.entries.insert(
                0,
                Entry::Notice {
                    kind: NoticeKind::Info,
                    text: format!("Resumed {shown} earlier messages."),
                },
            );
        }
        self.scroll = 0;
        self.invalidate();
    }

    pub fn on_tick(&mut self) {
        if self.busy {
            self.spinner = self.spinner.wrapping_add(1);
            // The transcript is cached; invalidate so the tool-card spinner moves.
            self.invalidate();
        }
    }

    pub fn on_backend_closed(&mut self, reason: String) {
        if self.disconnected {
            return;
        }
        self.disconnected = true;
        self.busy = false;
        self.connection = Connection::Offline;
        let detail = match self.last_stderr.take() {
            Some(line) if !line.trim().is_empty() => format!("Backend stopped: {reason}\n{line}"),
            _ => format!("Backend stopped: {reason}"),
        };
        self.notice(NoticeKind::Error, detail);
    }

    fn new_request(&mut self, kind: RequestKind, name: &str, args: Value) -> Action {
        self.next_request += 1;
        let id = format!("req_{}", self.next_request);
        self.pending_requests.insert(id.clone(), kind);
        Action::Command {
            id,
            name: name.to_string(),
            args,
        }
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

    fn submit(&mut self) -> Action {
        let text = self.composer_text().trim().to_string();
        if text.is_empty() {
            return Action::None;
        }
        if text.starts_with('/') {
            return self.run_slash(&text);
        }
        if let Some(command) = text.strip_prefix('!') {
            let command = command.trim().to_string();
            if command.is_empty() {
                self.notice(NoticeKind::Warn, "Usage: ! <shell command>");
                return Action::None;
            }
            if self.busy {
                self.notice(
                    NoticeKind::Warn,
                    "A request is already running. Press Esc to cancel.",
                );
                return Action::None;
            }
            if self.mode == Mode::Plan {
                self.notice(
                    NoticeKind::Warn,
                    "Plan mode is read-only. Switch modes to run shell commands.",
                );
                return Action::None;
            }
            self.history.push(text.clone());
            if self.history.len() > 200 {
                self.history.remove(0);
            }
            self.history_pos = None;
            self.history_draft.clear();
            self.composer.clear();
            self.push_entry(Entry::User(text.clone()));
            self.status = "running shell…".to_string();
            self.busy = true;
            self.scroll = 0;
            let index = self.entries.len();
            self.push_entry(Entry::Tool(ToolCard {
                name: "bash".to_string(),
                summary: command.chars().take(100).collect(),
                output: None,
                duration_ms: 0,
                is_error: false,
                expanded: false,
            }));
            return self.new_request(
                RequestKind::Shell(index),
                "shell.run",
                json!({ "command": command }),
            );
        }
        if self.busy {
            self.notice(
                NoticeKind::Warn,
                "A request is already running. Press Esc to cancel.",
            );
            return Action::None;
        }
        self.history.push(text.clone());
        if self.history.len() > 200 {
            self.history.remove(0);
        }
        self.history_pos = None;
        self.history_draft.clear();
        self.composer.clear();
        self.push_entry(Entry::User(text.clone()));
        self.busy = true;
        self.status = "thinking…".to_string();
        self.scroll = 0;
        Action::Prompt(text)
    }

    fn run_slash(&mut self, text: &str) -> Action {
        let mut parts = text.splitn(2, char::is_whitespace);
        let command = parts.next().unwrap_or_default();
        let argument = parts.next().unwrap_or_default().trim().to_string();
        self.composer.clear();

        match command {
            "/help" => {
                self.modal = Some(Modal::Help);
                Action::None
            }
            "/clear" => self.new_request(RequestKind::Plain, "session.clear", json!({})),
            "/compact" => {
                if self.busy {
                    self.notice(NoticeKind::Warn, "Wait for the current request to finish.");
                    return Action::None;
                }
                self.new_request(RequestKind::Plain, "session.compact", json!({}))
            }
            "/model" | "/models" => {
                if argument.is_empty() {
                    self.open_models()
                } else {
                    self.new_request(
                        RequestKind::Plain,
                        "model.set",
                        json!({ "model": argument }),
                    )
                }
            }
            "/sessions" | "/resume" => self.open_sessions(),
            "/plan" => return self.set_mode(self.next_mode()),
            "/mode" => {
                let mode = if argument.is_empty() {
                    self.next_mode().to_string()
                } else {
                    argument.to_ascii_lowercase().replace('_', "-")
                };
                self.set_mode(&mode)
            }
            "/commands" => {
                if self.commands.is_empty() {
                    self.notice(
                        NoticeKind::Info,
                        "No custom commands. Add Markdown files under ~/.config/justcode/commands/ or ./.justcode/commands/.",
                    );
                } else {
                    let mut text = String::from("Custom commands:\n");
                    for command in &self.commands {
                        text.push_str(&format!(
                            "  /{:<20} {}\n",
                            command.name, command.description
                        ));
                    }
                    self.notice(NoticeKind::Info, text.trim_end().to_string());
                }
                Action::None
            }
            "/yolo" => {
                let enabled = !self.yolo;
                self.yolo = enabled;
                self.new_request(
                    RequestKind::Plain,
                    "yolo.set",
                    json!({ "enabled": enabled }),
                )
            }
            "/reasoning" => {
                let enabled = !self.reasoning;
                self.reasoning = enabled;
                self.new_request(
                    RequestKind::Plain,
                    "reasoning.set",
                    json!({ "enabled": enabled }),
                )
            }
            "/think" | "/effort" => {
                let level = argument.trim().to_ascii_lowercase();
                if level.is_empty() {
                    let current = self.reasoning_effort.as_deref().unwrap_or("model default");
                    self.notice(NoticeKind::Info, format!("Reasoning effort: {current}."));
                    self.notice(
                        NoticeKind::Info,
                        "Set with /think none|minimal|low|medium|high|max (or off).",
                    );
                    return Action::None;
                }
                let effort = if level == "off" {
                    "none".to_string()
                } else {
                    level
                };
                let clear = effort == "auto" || effort == "default";
                let valid = ["none", "minimal", "low", "medium", "high", "max"];
                if !clear && !valid.contains(&effort.as_str()) {
                    self.notice(
                        NoticeKind::Warn,
                        format!(
                            "Unknown effort \"{effort}\". Use none, minimal, low, medium, high, max, or off."
                        ),
                    );
                    return Action::None;
                }
                self.reasoning_effort = if clear { None } else { Some(effort.clone()) };
                self.new_request(
                    RequestKind::Plain,
                    "reasoning.effort",
                    if clear {
                        json!({ "effort": null })
                    } else {
                        json!({ "effort": effort })
                    },
                )
            }
            "/cost" => self.new_request(RequestKind::Cost, "cost.get", json!({})),
            "/audit" => self.new_request(RequestKind::Audit, "audit.list", json!({ "limit": 50 })),
            "/checkpoints" => self.new_request(
                RequestKind::Checkpoints,
                "checkpoints.list",
                json!({ "limit": 50 }),
            ),
            "/checkpoint" => self.new_request(
                RequestKind::Checkpoint,
                "checkpoint.create",
                json!({ "label": argument }),
            ),
            "/rewind" => {
                let id = argument.trim().parse::<u64>();
                match id {
                    Ok(id) => self.new_request(
                        RequestKind::Rewind,
                        "checkpoint.rewind",
                        json!({ "id": id }),
                    ),
                    Err(_) => {
                        self.notice(
                            NoticeKind::Warn,
                            "Usage: /rewind <checkpoint-id>  (see /checkpoints)",
                        );
                        Action::None
                    }
                }
            }
            "/tools" => {
                self.notice(NoticeKind::Info, "Loading tool permissions…");
                self.new_request(RequestKind::Tools, "tools.list", json!({}))
            }
            "/connection" => {
                self.connection = Connection::Checking;
                self.new_request(RequestKind::Plain, "connection.check", json!({}))
            }
            "/init" => {
                if self.busy {
                    self.notice(NoticeKind::Warn, "Wait for the current request to finish.");
                    return Action::None;
                }
                self.new_request(RequestKind::Plain, "init", json!({}))
            }
            "/theme" => {
                self.set_theme(self.theme.next());
                self.notice(NoticeKind::Info, format!("Theme: {}.", self.theme.name));
                Action::None
            }
            "/quit" | "/exit" => {
                self.should_quit = true;
                Action::Quit
            }
            other => {
                let name = other.trim_start_matches('/');
                if let Some(custom) = self
                    .commands
                    .iter()
                    .find(|custom| custom.name == name)
                    .cloned()
                {
                    if self.busy {
                        self.notice(NoticeKind::Warn, "Wait for the current request to finish.");
                        return Action::None;
                    }
                    self.history.push(text.to_string());
                    if self.history.len() > 200 {
                        self.history.remove(0);
                    }
                    self.history_pos = None;
                    self.history_draft.clear();
                    self.push_entry(Entry::User(text.to_string()));
                    self.busy = true;
                    self.status = "thinking…".to_string();
                    self.scroll = 0;
                    return self.new_request(
                        RequestKind::Custom,
                        "custom.run",
                        json!({ "name": custom.name, "arguments": argument }),
                    );
                }
                self.notice(NoticeKind::Warn, format!("Unknown command: {other}"));
                Action::None
            }
        }
    }

    fn next_mode(&self) -> &'static str {
        match self.mode.next() {
            Mode::Plan => "plan",
            Mode::Build => "build",
        }
    }

    fn set_mode(&mut self, mode: &str) -> Action {
        let Some(mode) = Mode::from_name(mode) else {
            self.notice(
                NoticeKind::Warn,
                format!("Unknown mode \"{mode}\". Use plan or build."),
            );
            return Action::None;
        };
        self.mode = mode;
        let canonical = match mode {
            Mode::Plan => "plan",
            Mode::Build => "build",
        };
        self.new_request(RequestKind::Plain, "mode.set", json!({ "mode": canonical }))
    }

    /** Insert a bracketed-paste block without submitting it. */
    pub fn handle_paste(&mut self, text: &str) -> Action {
        if self.modal.is_some() {
            return Action::None;
        }
        let normalized = text.replace("\r\n", "\n").replace('\r', "\n");
        self.composer.insert_str(normalized);
        Action::None
    }

    pub fn handle_key(&mut self, key: KeyEvent) -> Action {
        if key.kind != KeyEventKind::Press {
            return Action::None;
        }
        let ctrl = key.modifiers.contains(KeyModifiers::CONTROL);
        let alt = key.modifiers.contains(KeyModifiers::ALT);

        // Global quit.
        if ctrl && matches!(key.code, KeyCode::Char('q')) {
            self.should_quit = true;
            return Action::Quit;
        }

        // Modal handling comes first.
        if self.modal.is_some() {
            return self.handle_modal_key(key);
        }

        // Permission prompts are also modal, but double-check.
        if let Some(permission) = self.pending_permission.clone() {
            self.modal = Some(Modal::Permission(permission));
            return Action::None;
        }

        if ctrl {
            match key.code {
                KeyCode::Char('c') => {
                    if self.busy {
                        self.pending_permission = None;
                        if matches!(self.modal, Some(Modal::Permission(_))) {
                            self.modal = None;
                        }
                        return Action::Cancel;
                    }
                    if !self.composer_is_empty() {
                        self.composer.clear();
                    } else {
                        self.should_quit = true;
                        return Action::Quit;
                    }
                    return Action::None;
                }
                KeyCode::Char('k') => {
                    self.modal = Some(Modal::Palette);
                    self.palette_index = 0;
                    return Action::None;
                }
                KeyCode::Char('o') => return self.open_models(),
                KeyCode::Char('s') => return self.open_sessions(),
                KeyCode::Char('p') => return self.set_mode(self.next_mode()),
                KeyCode::Char('r') => {
                    self.modal = Some(Modal::History);
                    self.history_query.clear();
                    self.history_index = 0;
                    return Action::None;
                }
                KeyCode::Char('y') => {
                    let enabled = !self.reasoning;
                    self.reasoning = enabled;
                    return self.new_request(
                        RequestKind::Plain,
                        "reasoning.set",
                        json!({ "enabled": enabled }),
                    );
                }
                KeyCode::Char('g') => {
                    return Action::ExternalEditor;
                }
                KeyCode::Char('t') => {
                    self.set_theme(self.theme.next());
                    return Action::None;
                }
                KeyCode::Char('l') => {
                    self.entries.clear();
                    self.tools.clear();
                    self.invalidate();
                    return Action::None;
                }
                KeyCode::Char('e') => {
                    self.toggle_tool_expansion();
                    return Action::None;
                }
                KeyCode::Char('j') => {
                    self.composer.insert_newline();
                    return Action::None;
                }
                KeyCode::Home => {
                    self.scroll = u16::MAX;
                    return Action::None;
                }
                KeyCode::End => {
                    self.scroll = 0;
                    return Action::None;
                }
                _ => {}
            }
        }

        let mention_active = self.mention_query().is_some() && !self.mention_matches().is_empty();

        match key.code {
            KeyCode::BackTab => self.set_mode(self.next_mode()),
            KeyCode::Enter if alt => {
                self.composer.insert_newline();
                Action::None
            }
            KeyCode::Enter => {
                if mention_active {
                    self.complete_mention();
                    return Action::None;
                }
                let typed = self.composer_text().trim().to_string();
                let exact = self.all_commands().iter().any(|item| item.name == typed);
                if !exact && !self.slash_matches().is_empty() {
                    self.complete_slash();
                    return Action::None;
                }
                self.submit()
            }
            KeyCode::Esc => {
                if self.busy {
                    self.pending_permission = None;
                    if matches!(self.modal, Some(Modal::Permission(_))) {
                        self.modal = None;
                    }
                    Action::Cancel
                } else if !self.composer_is_empty() {
                    self.composer.clear();
                    Action::None
                } else {
                    Action::None
                }
            }
            KeyCode::PageUp => {
                self.scroll = self.scroll.saturating_add(10);
                Action::None
            }
            KeyCode::PageDown => {
                self.scroll = self.scroll.saturating_sub(10);
                Action::None
            }
            KeyCode::Up => {
                if mention_active {
                    let len = self.mention_matches().len();
                    if len > 0 {
                        self.mention_index = (self.mention_index + len - 1) % len;
                    }
                } else if self.slash_matches().is_empty() && self.composer_is_empty() {
                    self.history_previous();
                } else if !self.slash_matches().is_empty() {
                    let len = self.slash_matches().len();
                    self.slash_index = (self.slash_index + len - 1) % len;
                } else {
                    self.composer.input(key);
                }
                Action::None
            }
            KeyCode::Down => {
                if mention_active {
                    let len = self.mention_matches().len();
                    if len > 0 {
                        self.mention_index = (self.mention_index + 1) % len;
                    }
                } else if self.slash_matches().is_empty() && self.history_pos.is_some() {
                    self.history_next();
                } else if !self.slash_matches().is_empty() {
                    let len = self.slash_matches().len();
                    self.slash_index = (self.slash_index + 1) % len;
                } else {
                    self.composer.input(key);
                }
                Action::None
            }
            KeyCode::Tab => {
                if mention_active {
                    self.complete_mention();
                } else if !self.slash_matches().is_empty() {
                    self.complete_slash();
                } else {
                    self.composer.input(key);
                }
                Action::None
            }
            _ => {
                let typed_at = matches!(key.code, KeyCode::Char('@'));
                self.composer.input(key);
                if typed_at && !self.files_loaded && !self.files_loading {
                    self.files_loading = true;
                    return self.new_request(RequestKind::Files, "files.list", json!({}));
                }
                Action::None
            }
        }
    }

    fn handle_modal_key(&mut self, key: KeyEvent) -> Action {
        let modal = self.modal.clone();
        match modal {
            Some(Modal::Permission(permission)) => {
                let answer = match key.code {
                    KeyCode::Char('y') | KeyCode::Char('o') => Some("once"),
                    KeyCode::Char('a') | KeyCode::Char('s') => Some("session"),
                    KeyCode::Char('n') | KeyCode::Char('d') | KeyCode::Esc => Some("deny"),
                    _ => None,
                };
                if let Some(answer) = answer {
                    self.pending_permission = None;
                    self.modal = None;
                    if self.busy {
                        self.status = "thinking…".to_string();
                    } else {
                        self.status.clear();
                    }
                    if answer == "deny" {
                        self.notice(
                            NoticeKind::Warn,
                            format!("Denied {} — {}", permission.tool, permission.summary),
                        );
                    }
                    return Action::Permission {
                        id: permission.id,
                        answer: answer.to_string(),
                    };
                }
                Action::None
            }
            Some(Modal::Models) => match key.code {
                KeyCode::Esc => {
                    self.modal = None;
                    Action::None
                }
                KeyCode::Up | KeyCode::Char('k') => {
                    let len = self.models.len();
                    if len > 0 {
                        self.model_index = (self.model_index + len - 1) % len;
                    }
                    Action::None
                }
                KeyCode::Down | KeyCode::Char('j') => {
                    let len = self.models.len();
                    if len > 0 {
                        self.model_index = (self.model_index + 1) % len;
                    }
                    Action::None
                }
                KeyCode::Enter => {
                    let Some(model) = self.models.get(self.model_index) else {
                        return Action::None;
                    };
                    let id = model.id.clone();
                    self.modal = None;
                    self.new_request(RequestKind::Plain, "model.set", json!({ "model": id }))
                }
                _ => Action::None,
            },
            Some(Modal::Sessions) => match key.code {
                KeyCode::Esc => {
                    self.modal = None;
                    Action::None
                }
                KeyCode::Up | KeyCode::Char('k') => {
                    let len = self.sessions.len();
                    if len > 0 {
                        self.session_index = (self.session_index + len - 1) % len;
                    }
                    Action::None
                }
                KeyCode::Down | KeyCode::Char('j') => {
                    let len = self.sessions.len();
                    if len > 0 {
                        self.session_index = (self.session_index + 1) % len;
                    }
                    Action::None
                }
                KeyCode::Enter => {
                    let Some(session) = self.sessions.get(self.session_index) else {
                        return Action::None;
                    };
                    let id = session.id.clone();
                    self.modal = None;
                    self.entries.clear();
                    self.tools.clear();
                    self.invalidate();
                    self.new_request(RequestKind::Plain, "session.load", json!({ "id": id }))
                }
                _ => Action::None,
            },
            Some(Modal::Palette) => match key.code {
                KeyCode::Esc => {
                    self.modal = None;
                    Action::None
                }
                KeyCode::Up => {
                    let len = self.all_commands().len().max(1);
                    self.palette_index = (self.palette_index + len - 1) % len;
                    Action::None
                }
                KeyCode::Down => {
                    let len = self.all_commands().len().max(1);
                    self.palette_index = (self.palette_index + 1) % len;
                    Action::None
                }
                KeyCode::Enter => {
                    let items = self.all_commands();
                    let Some(item) = items.get(self.palette_index % items.len().max(1)) else {
                        return Action::None;
                    };
                    let name = item.name.clone();
                    self.modal = None;
                    self.run_slash(&name)
                }
                _ => Action::None,
            },
            Some(Modal::History) => match key.code {
                KeyCode::Esc => {
                    self.modal = None;
                    Action::None
                }
                KeyCode::Backspace => {
                    self.history_query.pop();
                    self.history_index = 0;
                    Action::None
                }
                KeyCode::Char(c) if !key.modifiers.contains(KeyModifiers::CONTROL) => {
                    self.history_query.push(c);
                    self.history_index = 0;
                    Action::None
                }
                KeyCode::Up => {
                    let len = self.history_matches().len();
                    if len > 0 {
                        self.history_index = (self.history_index + len - 1) % len;
                    }
                    Action::None
                }
                KeyCode::Down => {
                    let len = self.history_matches().len();
                    if len > 0 {
                        self.history_index = (self.history_index + 1) % len;
                    }
                    Action::None
                }
                KeyCode::Enter => {
                    let matches = self.history_matches();
                    if let Some(index) = matches.get(self.history_index)
                        && let Some(text) = self.history.get(*index).cloned()
                    {
                        self.set_composer_text(&text);
                    }
                    self.modal = None;
                    Action::None
                }
                _ => Action::None,
            },
            Some(Modal::Help) => {
                if matches!(key.code, KeyCode::Esc | KeyCode::Enter | KeyCode::Char('q')) {
                    self.modal = None;
                }
                Action::None
            }
            None => Action::None,
        }
    }

    fn complete_slash(&mut self) {
        let matches = self.slash_matches();
        if matches.is_empty() {
            return;
        }
        let index = self.slash_index.min(matches.len() - 1);
        let name = matches[index].name.clone();
        self.composer.clear();
        self.composer.insert_str(format!("{name} "));
        self.slash_index = 0;
    }

    fn history_previous(&mut self) {
        if self.history.is_empty() {
            return;
        }
        let position = match self.history_pos {
            Some(position) => position.saturating_sub(1),
            None => {
                self.history_draft = self.composer_text();
                self.history.len() - 1
            }
        };
        self.history_pos = Some(position);
        self.load_history(position);
    }

    fn history_next(&mut self) {
        let Some(position) = self.history_pos else {
            return;
        };
        if position + 1 >= self.history.len() {
            self.history_pos = None;
            let draft = self.history_draft.clone();
            self.set_composer_text(&draft);
        } else {
            self.history_pos = Some(position + 1);
            self.load_history(position + 1);
        }
    }

    fn load_history(&mut self, position: usize) {
        if let Some(text) = self.history.get(position).cloned() {
            self.set_composer_text(&text);
        }
    }

    pub fn set_composer_text(&mut self, text: &str) {
        self.composer.clear();
        let mut parts = text.split('\n').peekable();
        while let Some(part) = parts.next() {
            self.composer.insert_str(part);
            if parts.peek().is_some() {
                self.composer.insert_newline();
            }
        }
    }

    fn toggle_tool_expansion(&mut self) {
        for entry in self.entries.iter_mut().rev() {
            if let Entry::Tool(card) = entry {
                card.expanded = !card.expanded;
                self.invalidate();
                return;
            }
        }
    }
}

fn fuzzy_score(candidate: &str, query: &str) -> Option<i32> {
    if query.is_empty() {
        return Some(0);
    }
    let mut index = 0usize;
    let mut score = 0i32;
    let mut streak = 0i32;
    let mut previous: Option<usize> = None;
    for needle in query.chars() {
        let found = candidate[index..].find(needle)? + index;
        streak = if previous == Some(found.saturating_sub(1)) {
            streak + 1
        } else {
            0
        };
        score += 1 + streak * 2;
        if found == 0 || candidate.as_bytes().get(found - 1) == Some(&b'/') {
            score += 4;
        }
        previous = Some(found);
        index = found + needle.len_utf8();
    }
    Some(score - (candidate.len() / 20) as i32)
}

fn osc_notification(title: &str, body: &str) -> String {
    format!("\x1b]9;{title}: {body}\x07")
}

/// Notify the desktop when a turn finishes while the terminal is unfocused.
fn notify(title: &str, body: &str) {
    #[cfg(windows)]
    {
        // Windows terminals have no notify-send. OSC 9 works in Windows Terminal
        // and most modern consoles without touching the alternate screen.
        let mut stdout = std::io::stdout();
        let _ = write!(stdout, "{}", osc_notification(title, body));
        let _ = stdout.flush();
        return;
    }

    #[cfg(not(windows))]
    {
        if let Ok(mut child) = std::process::Command::new("notify-send")
            .arg(title)
            .arg(body)
            .spawn()
        {
            std::thread::spawn(move || {
                let _ = child.wait();
            });
            return;
        }
        let mut stdout = std::io::stdout();
        let _ = write!(stdout, "{}", osc_notification(title, body));
        let _ = stdout.flush();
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
    text.push_str("\nRewind with /rewind <id>.");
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
            text.push_str("\n");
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

fn parse_models(value: Option<Value>) -> Vec<ModelInfo> {
    let Some(value) = value else {
        return Vec::new();
    };
    serde_json::from_value(value).unwrap_or_default()
}

fn parse_sessions(value: Option<Value>) -> Vec<SessionSummary> {
    let Some(value) = value else {
        return Vec::new();
    };
    serde_json::from_value(value).unwrap_or_default()
}

#[cfg(test)]
mod tests {
    use super::*;
    use ratatui::crossterm::event::{KeyCode, KeyEvent, KeyModifiers};

    fn app() -> App {
        App::new(Theme::MONO)
    }

    fn key(code: KeyCode) -> KeyEvent {
        KeyEvent::new(code, KeyModifiers::NONE)
    }

    #[test]
    fn streams_assistant_text_into_one_entry() {
        let mut app = app();
        app.on_event(Event::TurnStart);
        app.on_event(Event::Text {
            text: "Hel".to_string(),
        });
        app.on_event(Event::Text {
            text: "lo".to_string(),
        });
        assert!(app.busy);
        assert_eq!(app.entries.len(), 1);
        match &app.entries[0] {
            Entry::Assistant(text) => assert_eq!(text, "Hello"),
            other => panic!("expected assistant text, got {other:?}"),
        }
    }

    #[test]
    fn a_tool_card_is_updated_when_the_tool_finishes() {
        let mut app = app();
        app.on_event(Event::ToolStart {
            id: "tool_1".to_string(),
            name: "bash".to_string(),
            summary: "echo hi".to_string(),
            args: json!({}),
        });
        app.on_event(Event::ToolEnd {
            id: "tool_1".to_string(),
            name: "bash".to_string(),
            output: "hi\n".to_string(),
            duration_ms: 12,
            is_error: false,
        });
        match &app.entries[0] {
            Entry::Tool(card) => {
                assert_eq!(card.name, "bash");
                assert_eq!(card.output.as_deref(), Some("hi\n"));
                assert_eq!(card.duration_ms, 12);
                assert!(!card.is_error);
            }
            other => panic!("expected a tool card, got {other:?}"),
        }
    }

    #[test]
    fn denying_a_permission_adds_a_notice_and_returns_the_answer() {
        let mut app = app();
        app.on_event(Event::PermissionRequest {
            id: "perm_1".to_string(),
            tool: "write".to_string(),
            summary: "notes.txt".to_string(),
            args: json!({ "path": "notes.txt" }),
            preview: None,
        });
        assert!(matches!(app.modal, Some(Modal::Permission(_))));

        let action = app.handle_key(key(KeyCode::Esc));
        match action {
            Action::Permission { id, answer } => {
                assert_eq!(id, "perm_1");
                assert_eq!(answer, "deny");
            }
            other => panic!("expected a permission action, got {other:?}"),
        }
        assert!(app.pending_permission.is_none());
        assert!(app.modal.is_none());
        assert!(app.entries.iter().any(|entry| matches!(
            entry,
            Entry::Notice {
                kind: NoticeKind::Warn,
                ..
            }
        )));
    }

    #[test]
    fn models_response_populates_the_picker() {
        let mut app = app();
        let action = app.open_models();
        let Action::Command { id, name, .. } = action else {
            panic!("expected a command action");
        };
        assert_eq!(name, "models.list");
        assert!(app.models_loading);

        app.on_event(Event::Response {
            id,
            ok: true,
            value: Some(json!([
                { "id": "one", "name": "One", "context": 32000 },
                { "id": "two" }
            ])),
            error: None,
        });
        assert!(!app.models_loading);
        assert_eq!(app.models.len(), 2);
        assert!(matches!(app.modal, Some(Modal::Models)));
    }

    #[test]
    fn slash_popup_filters_as_you_type() {
        let mut app = app();
        app.composer.insert_str("/mo");
        let matches = app.slash_matches();
        assert!(matches.iter().any(|item| item.name == "/model"));
        assert!(matches.iter().any(|item| item.name == "/models"));
        assert!(!matches.iter().any(|item| item.name == "/help"));

        let action = app.handle_key(key(KeyCode::Enter));
        assert!(matches!(action, Action::None));
        assert_eq!(app.composer_text(), "/model ");
    }

    #[test]
    fn exactly_typed_slash_command_runs_immediately() {
        let mut app = app();
        app.composer.insert_str("/theme");
        app.handle_key(key(KeyCode::Enter));
        assert_eq!(app.theme.name, "justcode");
        assert!(app.composer_is_empty());
    }

    #[test]
    fn think_command_sets_effort_and_emits_a_command() {
        let mut app = app();
        app.composer.insert_str("/think high");
        let action = app.handle_key(key(KeyCode::Enter));
        match action {
            Action::Command { name, args, .. } => {
                assert_eq!(name, "reasoning.effort");
                assert_eq!(args["effort"], "high");
            }
            other => panic!("expected a reasoning command, got {other:?}"),
        }
        assert_eq!(app.reasoning_effort.as_deref(), Some("high"));
    }

    #[test]
    fn think_off_maps_to_none() {
        let mut app = app();
        app.composer.insert_str("/think off");
        let action = app.handle_key(key(KeyCode::Enter));
        let Action::Command { args, .. } = action else {
            panic!("expected a reasoning command");
        };
        assert_eq!(args["effort"], "none");
        assert_eq!(app.reasoning_effort.as_deref(), Some("none"));
    }

    #[test]
    fn default_mode_is_plan() {
        let app = app();
        assert_eq!(app.mode, Mode::Plan);
    }

    #[test]
    fn shift_tab_toggles_plan_and_build() {
        let mut app = app();
        let action = app.handle_key(KeyEvent::new(KeyCode::BackTab, KeyModifiers::SHIFT));
        let Action::Command { name, args, .. } = action else {
            panic!("expected a mode command");
        };
        assert_eq!(name, "mode.set");
        assert_eq!(args["mode"], "build");
        assert_eq!(app.mode, Mode::Build);

        let action = app.handle_key(KeyEvent::new(KeyCode::BackTab, KeyModifiers::SHIFT));
        let Action::Command { args, .. } = action else {
            panic!("expected a mode command");
        };
        assert_eq!(args["mode"], "plan");
        assert_eq!(app.mode, Mode::Plan);
    }

    #[test]
    fn mode_command_rejects_accept_edits() {
        let mut app = app();
        app.set_composer_text("/mode accept-edits");
        let action = app.handle_key(key(KeyCode::Enter));
        assert!(matches!(action, Action::None));
        assert_eq!(app.mode, Mode::Plan);
    }

    #[test]
    fn custom_commands_appear_in_the_palette_and_run() {
        let mut app = app();
        app.commands.push(CustomCommandInfo {
            name: "team/review".to_string(),
            description: "Review the change".to_string(),
            source: "project".to_string(),
        });
        app.composer.insert_str("/team");
        let matches = app.slash_matches();
        assert!(matches.iter().any(|item| item.name == "/team/review"));

        app.set_composer_text("/team/review src/auth.ts");
        let action = app.handle_key(key(KeyCode::Enter));
        match action {
            Action::Command { name, args, .. } => {
                assert_eq!(name, "custom.run");
                assert_eq!(args["name"], "team/review");
                assert_eq!(args["arguments"], "src/auth.ts");
            }
            other => panic!("expected a custom command action, got {other:?}"),
        }
        assert!(app.busy);
    }

    #[test]
    fn mention_completion_replaces_the_partial_token() {
        let mut app = app();
        app.files = vec!["src/auth.ts".to_string(), "src/provider.ts".to_string()];
        app.set_composer_text("check @aut");
        assert_eq!(app.mention_matches(), vec!["src/auth.ts".to_string()]);
        app.handle_key(key(KeyCode::Tab));
        assert_eq!(app.composer_text(), "check @src/auth.ts ");
    }

    #[test]
    fn history_search_filters_and_inserts_a_prompt() {
        let mut app = app();
        app.history = vec![
            "fix the parser".to_string(),
            "write the docs".to_string(),
            "fix the tests".to_string(),
        ];
        app.handle_key(KeyEvent::new(KeyCode::Char('r'), KeyModifiers::CONTROL));
        assert!(matches!(app.modal, Some(Modal::History)));
        for c in "fix".chars() {
            app.handle_key(key(KeyCode::Char(c)));
        }
        app.handle_key(key(KeyCode::Enter));
        assert!(app.modal.is_none());
        assert_eq!(app.composer_text(), "fix the tests");
    }

    #[test]
    fn resumed_history_replays_tool_cards_and_results() {
        let mut app = app();
        app.on_event(Event::History {
            messages: vec![
                HistoryMessage {
                    role: "user".to_string(),
                    content: Some("read the file".to_string()),
                    tool_call_id: None,
                    tool_calls: Vec::new(),
                },
                HistoryMessage {
                    role: "assistant".to_string(),
                    content: None,
                    tool_call_id: None,
                    tool_calls: vec![crate::protocol::HistoryToolCall {
                        id: "call_1".to_string(),
                        name: "read".to_string(),
                        summary: "src/main.ts".to_string(),
                    }],
                },
                HistoryMessage {
                    role: "tool".to_string(),
                    content: Some("Error: missing file".to_string()),
                    tool_call_id: Some("call_1".to_string()),
                    tool_calls: Vec::new(),
                },
            ],
        });

        let cards: Vec<&ToolCard> = app
            .entries
            .iter()
            .filter_map(|entry| match entry {
                Entry::Tool(card) => Some(card),
                _ => None,
            })
            .collect();
        assert_eq!(cards.len(), 1);
        assert_eq!(cards[0].name, "read");
        assert_eq!(cards[0].summary, "src/main.ts");
        assert_eq!(cards[0].output.as_deref(), Some("Error: missing file"));
        assert!(cards[0].is_error);
    }

    #[test]
    fn resumed_session_prompts_are_searchable() {
        let mut app = app();
        app.on_event(Event::History {
            messages: vec![
                HistoryMessage {
                    role: "user".to_string(),
                    content: Some("fix the parser regression".to_string()),
                    tool_call_id: None,
                    tool_calls: Vec::new(),
                },
                HistoryMessage {
                    role: "assistant".to_string(),
                    content: Some("Done.".to_string()),
                    tool_call_id: None,
                    tool_calls: Vec::new(),
                },
                HistoryMessage {
                    role: "user".to_string(),
                    content: Some("write the docs".to_string()),
                    tool_call_id: None,
                    tool_calls: Vec::new(),
                },
            ],
        });
        app.handle_key(KeyEvent::new(KeyCode::Char('r'), KeyModifiers::CONTROL));
        for c in "parser".chars() {
            app.handle_key(key(KeyCode::Char(c)));
        }
        app.handle_key(key(KeyCode::Enter));
        assert_eq!(app.composer_text(), "fix the parser regression");
    }

    #[test]
    fn bang_runs_a_shell_command_and_creates_a_tool_card() {
        let mut app = app();
        app.mode = Mode::Build;
        app.set_composer_text("! echo hi");
        let action = app.handle_key(key(KeyCode::Enter));
        match action {
            Action::Command { name, args, .. } => {
                assert_eq!(name, "shell.run");
                assert_eq!(args["command"], "echo hi");
            }
            other => panic!("expected a shell command action, got {other:?}"),
        }
        assert!(app.busy);
        assert!(matches!(
            app.entries.last(),
            Some(Entry::Tool(card)) if card.name == "bash"
        ));
    }

    #[test]
    fn plan_mode_blocks_bang_shell_commands() {
        let mut app = app();
        app.mode = Mode::Plan;
        app.set_composer_text("! rm -rf build");
        let action = app.handle_key(key(KeyCode::Enter));
        assert!(matches!(action, Action::None));
        assert!(!app.busy);
        assert!(app.entries.iter().any(|entry| matches!(
            entry,
            Entry::Notice {
                kind: NoticeKind::Warn,
                ..
            }
        )));
    }

    #[test]
    fn ctrl_g_requests_the_external_editor() {
        let mut app = app();
        let action = app.handle_key(KeyEvent::new(KeyCode::Char('g'), KeyModifiers::CONTROL));
        assert!(matches!(action, Action::ExternalEditor));
    }

    #[test]
    fn typing_at_lazily_loads_the_file_list() {
        let mut app = app();
        let action = app.handle_key(key(KeyCode::Char('@')));
        match action {
            Action::Command { name, .. } => assert_eq!(name, "files.list"),
            other => panic!("expected a files request, got {other:?}"),
        }
        assert!(app.files_loading);
    }

    #[test]
    fn cycling_the_theme_keeps_the_composer_text() {
        let mut app = app();
        app.set_composer_text("keep this\nand this");
        app.handle_key(KeyEvent::new(KeyCode::Char('t'), KeyModifiers::CONTROL));
        assert_eq!(app.composer_text(), "keep this\nand this");
        assert_eq!(app.theme.name, "justcode");
    }

    #[test]
    fn permission_enter_does_not_approve() {
        let mut app = app();
        app.on_event(Event::PermissionRequest {
            id: "perm_1".to_string(),
            tool: "write".to_string(),
            summary: "notes.txt".to_string(),
            args: json!({ "path": "notes.txt" }),
            preview: None,
        });
        let action = app.handle_key(key(KeyCode::Enter));
        assert!(matches!(action, Action::None));
        assert!(app.pending_permission.is_some());
        assert!(matches!(app.modal, Some(Modal::Permission(_))));
    }

    #[test]
    fn bracketed_paste_adds_multiline_text_without_submitting() {
        let mut app = app();
        let action = app.handle_paste("first line\nsecond line");
        assert!(matches!(action, Action::None));
        assert_eq!(app.composer_text(), "first line\nsecond line");
        assert!(!app.busy);
    }

    #[test]
    fn key_release_events_are_ignored() {
        let mut app = app();
        let mut event = KeyEvent::new(KeyCode::Char('x'), KeyModifiers::NONE);
        event.kind = KeyEventKind::Release;
        let action = app.handle_key(event);
        assert!(matches!(action, Action::None));
        assert!(app.composer_is_empty());
    }

    #[test]
    fn spinner_ticks_refresh_the_cached_transcript() {
        let mut app = app();
        app.busy = true;
        app.cache_dirty = false;
        app.on_tick();
        assert_eq!(app.spinner, 1);
        assert!(app.cache_dirty);
    }

    #[test]
    fn hidden_reasoning_is_kept_for_when_it_is_enabled() {
        let mut app = app();
        app.reasoning = false;
        app.on_event(Event::Reasoning {
            text: "hidden thought".to_string(),
        });
        assert!(
            app.entries
                .iter()
                .any(|entry| matches!(entry, Entry::Reasoning(text) if text == "hidden thought"))
        );

        app.reasoning = true;
        app.invalidate();
        let lines = crate::ui::build_transcript_for_test(&app, 80);
        let rendered = lines
            .iter()
            .map(|line| line.to_string())
            .collect::<Vec<_>>()
            .join("\n");
        assert!(rendered.contains("hidden thought"));
    }

    #[test]
    fn command_requests_are_registered_for_their_responses() {
        let mut app = app();
        app.mode = Mode::Plan;
        let action = app.handle_key(KeyEvent::new(KeyCode::BackTab, KeyModifiers::SHIFT));
        let Action::Command { id, .. } = action else {
            panic!("expected a command action");
        };
        assert!(app.pending_requests.contains_key(&id));

        app.on_event(Event::Response {
            id,
            ok: false,
            value: None,
            error: Some("nope".to_string()),
        });
        assert!(app.pending_requests.is_empty());
    }

    #[test]
    fn notifications_use_the_osc_9_escape() {
        assert_eq!(
            osc_notification("justcode", "turn finished"),
            "\u{1b}]9;justcode: turn finished\u{7}"
        );
    }
}
