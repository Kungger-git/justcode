use std::collections::HashMap;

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
    ("/plan", "Toggle plan mode (no writes, no commands)"),
    ("/yolo", "Toggle auto-approving every tool call"),
    ("/reasoning", "Show or hide model reasoning"),
    ("/cost", "Show token totals and context usage"),
    ("/tools", "Show available tools and their permissions"),
    ("/connection", "Re-check the model endpoint"),
    ("/init", "Generate a JUSTCODE.md for this repository"),
    ("/theme", "Cycle through colour themes"),
    ("/quit", "Exit justcode"),
];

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
    Plain,
}

#[derive(Debug, Clone)]
pub enum Modal {
    Permission(Permission),
    Models,
    Sessions,
    Help,
    Palette,
}

#[derive(Debug, Clone)]
pub enum Action {
    None,
    Prompt(String),
    Cancel,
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
    pub plan: bool,
    pub yolo: bool,
    pub reasoning: bool,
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
    pub models_loading: bool,
    pub sessions_loading: bool,
    pub model_index: usize,
    pub session_index: usize,
    pub palette_index: usize,
    pub slash_index: usize,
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
            plan: false,
            yolo: false,
            reasoning: false,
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
            models_loading: false,
            sessions_loading: false,
            model_index: 0,
            session_index: 0,
            palette_index: 0,
            slash_index: 0,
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
        composer.set_placeholder_text("Ask anything, or type / for commands");
        composer.set_placeholder_style(Style::default().fg(theme.dim));
        composer.set_cursor_style(Style::default().fg(theme.bg).bg(theme.accent));
        composer.set_style(Style::default().fg(theme.fg));
        composer
    }

    pub fn set_theme(&mut self, theme: Theme) {
        self.theme = theme;
        self.composer = Self::make_composer(theme);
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

    pub fn slash_matches(&self) -> Vec<&'static (&'static str, &'static str)> {
        let text = self.composer_text();
        if !text.starts_with('/') || text.contains(char::is_whitespace) {
            return Vec::new();
        }
        let query = text.to_ascii_lowercase();
        SLASH_COMMANDS
            .iter()
            .filter(|(name, _)| name.starts_with(query.as_str()))
            .collect()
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
                ..
            } => {
                self.cwd = cwd;
                self.endpoint = endpoint;
                self.model = model;
                self.api_key = api_key;
                self.plan = plan;
                self.yolo = yolo;
                self.reasoning = reasoning;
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
                if !self.reasoning {
                    return;
                }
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
            }
            Event::Usage {
                input_tokens,
                output_tokens,
                estimated,
                context_window,
                messages,
            } => {
                self.usage = Usage {
                    input_tokens,
                    output_tokens,
                    estimated,
                    context_window,
                    messages,
                };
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
            Event::TurnEnd { cancelled, .. } => {
                self.busy = false;
                self.assistant_open = false;
                self.reasoning_open = false;
                self.status.clear();
                if cancelled {
                    self.notice(NoticeKind::Warn, "Cancelled.");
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
            } => {
                self.session = session;
                self.model = model;
                self.endpoint = endpoint;
                self.api_key = api_key;
                self.plan = plan;
                self.yolo = yolo;
                self.reasoning = reasoning;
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
        for message in messages {
            let Some(content) = message.content.as_deref() else {
                continue;
            };
            if content.trim().is_empty() {
                continue;
            }
            match message.role.as_str() {
                "user" => {
                    self.entries.push(Entry::User(content.to_string()));
                    shown += 1;
                }
                "assistant" => {
                    self.entries.push(Entry::Assistant(content.to_string()));
                    shown += 1;
                }
                _ => {}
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
                    self.next_request += 1;
                    let id = format!("req_{}", self.next_request);
                    Action::Command {
                        id,
                        name: "model.set".to_string(),
                        args: json!({ "model": argument }),
                    }
                }
            }
            "/sessions" | "/resume" => self.open_sessions(),
            "/plan" => {
                let enabled = !self.plan;
                self.plan = enabled;
                self.next_request += 1;
                let id = format!("req_{}", self.next_request);
                Action::Command {
                    id,
                    name: "plan.set".to_string(),
                    args: json!({ "enabled": enabled }),
                }
            }
            "/yolo" => {
                let enabled = !self.yolo;
                self.yolo = enabled;
                self.next_request += 1;
                let id = format!("req_{}", self.next_request);
                Action::Command {
                    id,
                    name: "yolo.set".to_string(),
                    args: json!({ "enabled": enabled }),
                }
            }
            "/reasoning" => {
                let enabled = !self.reasoning;
                self.reasoning = enabled;
                self.next_request += 1;
                let id = format!("req_{}", self.next_request);
                Action::Command {
                    id,
                    name: "reasoning.set".to_string(),
                    args: json!({ "enabled": enabled }),
                }
            }
            "/cost" => self.new_request(RequestKind::Cost, "cost.get", json!({})),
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
                self.notice(NoticeKind::Warn, format!("Unknown command: {other}"));
                Action::None
            }
        }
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
                KeyCode::Char('p') => {
                    let enabled = !self.plan;
                    self.plan = enabled;
                    self.next_request += 1;
                    let id = format!("req_{}", self.next_request);
                    return Action::Command {
                        id,
                        name: "plan.set".to_string(),
                        args: json!({ "enabled": enabled }),
                    };
                }
                KeyCode::Char('r') => {
                    let enabled = !self.reasoning;
                    self.reasoning = enabled;
                    self.next_request += 1;
                    let id = format!("req_{}", self.next_request);
                    return Action::Command {
                        id,
                        name: "reasoning.set".to_string(),
                        args: json!({ "enabled": enabled }),
                    };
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

        match key.code {
            KeyCode::Enter if alt => {
                self.composer.insert_newline();
                Action::None
            }
            KeyCode::Enter => {
                let typed = self.composer_text().trim().to_string();
                let exact = SLASH_COMMANDS.iter().any(|(name, _)| *name == typed);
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
                if self.slash_matches().is_empty() && self.composer_is_empty() {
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
                if self.slash_matches().is_empty() && self.history_pos.is_some() {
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
                if !self.slash_matches().is_empty() {
                    self.complete_slash();
                } else {
                    self.composer.input(key);
                }
                Action::None
            }
            _ => {
                self.composer.input(key);
                Action::None
            }
        }
    }

    fn handle_modal_key(&mut self, key: KeyEvent) -> Action {
        let modal = self.modal.clone();
        match modal {
            Some(Modal::Permission(permission)) => {
                let answer = match key.code {
                    KeyCode::Char('y') | KeyCode::Char('o') | KeyCode::Enter => Some("once"),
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
                    self.next_request += 1;
                    let request = format!("req_{}", self.next_request);
                    Action::Command {
                        id: request,
                        name: "model.set".to_string(),
                        args: json!({ "model": id }),
                    }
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
                    self.next_request += 1;
                    let request = format!("req_{}", self.next_request);
                    Action::Command {
                        id: request,
                        name: "session.load".to_string(),
                        args: json!({ "id": id }),
                    }
                }
                _ => Action::None,
            },
            Some(Modal::Palette) => match key.code {
                KeyCode::Esc => {
                    self.modal = None;
                    Action::None
                }
                KeyCode::Up => {
                    let len = SLASH_COMMANDS.len();
                    self.palette_index = (self.palette_index + len - 1) % len;
                    Action::None
                }
                KeyCode::Down => {
                    self.palette_index = (self.palette_index + 1) % SLASH_COMMANDS.len();
                    Action::None
                }
                KeyCode::Enter => {
                    let (name, _) = SLASH_COMMANDS[self.palette_index % SLASH_COMMANDS.len()];
                    self.modal = None;
                    self.run_slash(name)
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
        let (name, _) = matches[index];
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

    fn set_composer_text(&mut self, text: &str) {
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
    format!(
        "tokens: {} in / {} out\nestimated context: {} / {}\nmessages: {}",
        get("input_tokens"),
        get("output_tokens"),
        get("estimated_tokens"),
        get("context_window"),
        messages
    )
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
        App::new(Theme::JUSTCODE)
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
        assert!(matches.iter().any(|(name, _)| *name == "/model"));
        assert!(matches.iter().any(|(name, _)| *name == "/models"));
        assert!(!matches.iter().any(|(name, _)| *name == "/help"));

        let action = app.handle_key(key(KeyCode::Enter));
        assert!(matches!(action, Action::None));
        assert_eq!(app.composer_text(), "/model ");
    }

    #[test]
    fn exactly_typed_slash_command_runs_immediately() {
        let mut app = app();
        app.composer.insert_str("/theme");
        app.handle_key(key(KeyCode::Enter));
        assert_eq!(app.theme.name, "midnight");
        assert!(app.composer_is_empty());
    }
}
