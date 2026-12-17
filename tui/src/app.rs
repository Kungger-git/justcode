use std::cell::RefCell;
use std::collections::HashMap;
use std::io::Write;
use std::time::{Duration, Instant};

use ratatui::style::Style;
use ratatui::text::Line;
use ratatui_textarea::TextArea;

pub use crate::protocol::{ModelInfo, SessionInfo, SessionSummary};
use crate::theme::Theme;

mod commands;
mod composer;
mod keymap;
mod modals;
mod requests;
mod transcript;

pub use commands::{CommandItem, CustomCommandInfo, SLASH_COMMANDS};
pub use keymap::{BindingAction, Chord, KeyBindings};
pub use modals::{Modal, Picker, PickerItem, PickerKind, PickerOutcome};
pub use transcript::{
    CachedEntry, Entry, PasteChip, ReasoningEntry, TodoItem, TodoStatus, ToolCall, ToolCard,
    ToolRef,
};

pub const VERSION: &str = env!("CARGO_PKG_VERSION");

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
    Auto,
}

impl Mode {
    pub fn label(self) -> &'static str {
        match self {
            Mode::Plan => "PLAN",
            Mode::Build => "BUILD",
            Mode::Auto => "AUTO",
        }
    }

    pub fn next(self) -> Mode {
        match self {
            Mode::Plan => Mode::Build,
            Mode::Build => Mode::Auto,
            Mode::Auto => Mode::Plan,
        }
    }

    pub fn name(self) -> &'static str {
        match self {
            Mode::Plan => "plan",
            Mode::Build => "build",
            Mode::Auto => "auto",
        }
    }

    pub fn title(self) -> &'static str {
        match self {
            Mode::Plan => "Plan",
            Mode::Build => "Build",
            Mode::Auto => "Auto",
        }
    }

    pub fn description(self) -> &'static str {
        match self {
            Mode::Plan => "Read-only planning and investigation",
            Mode::Build => "Ask before edits and commands",
            Mode::Auto => "Auto-approve low-risk tool calls",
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
            "auto" | "autoapprove" | "auto-approve" => Some(Mode::Auto),
            _ => None,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum NoticeKind {
    Info,
    Success,
    Warn,
    Error,
}

#[derive(Debug, Clone, Default)]
pub struct Usage {
    pub input_tokens: u64,
    pub output_tokens: u64,
    pub estimated: u64,
    pub context_window: u64,
    pub messages: u64,
    pub cost: f64,
    pub cached_tokens: u64,
    pub cache_hit: Option<f64>,
}

#[derive(Debug, Clone)]
pub struct Permission {
    pub id: String,
    pub tool: String,
    pub summary: String,
    pub args: serde_json::Value,
    pub preview: Option<String>,
}

#[derive(Debug, Clone)]
pub struct AskQuestion {
    pub id: String,
    pub question: String,
    pub options: Vec<crate::protocol::QuestionOption>,
    pub multiple: bool,
    pub selected: usize,
    pub checked: Vec<bool>,
}

impl AskQuestion {
    pub fn answer(&self) -> Vec<String> {
        let pick = |index: usize| {
            let option = &self.options[index];
            option
                .value
                .clone()
                .filter(|value| !value.is_empty())
                .unwrap_or_else(|| option.label.clone())
        };
        if self.multiple {
            self.checked
                .iter()
                .enumerate()
                .filter(|(_, checked)| **checked)
                .map(|(index, _)| pick(index))
                .collect()
        } else {
            self.options
                .get(self.selected)
                .map(|_| vec![pick(self.selected)])
                .unwrap_or_default()
        }
    }
}

/// A simple yes/no confirmation that turns into a backend request.
#[derive(Debug, Clone)]
pub struct Confirm {
    pub prompt: String,
    pub command: String,
    pub args: serde_json::Value,
    pub kind: RequestKind,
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
    RewindList,
    Commands,
    Files,
    Skills,
    Agents,
    Worktrees,
    Jobs,
    Mcp,
    McpToggle,
    Btw,
    Context,
    Budget,
    Fallback,
    Critic,
    Goal,
    Rename,
    Delete,
    Export,
    Shell(usize),
    Custom,
    Plain,
}

#[derive(Debug, Clone)]
pub enum Action {
    None,
    Prompt(String),
    Queue(String),
    Steer(String),
    Cancel,
    ExternalEditor,
    OpenPager(String),
    SetMouse(bool),
    Permission {
        id: String,
        answer: String,
    },
    Question {
        id: String,
        answer: Vec<String>,
    },
    Command {
        id: String,
        name: String,
        args: serde_json::Value,
    },
    Quit,
}

/// State for an active Ctrl+F transcript search.
#[derive(Debug, Clone, Default)]
pub struct SearchState {
    pub query: String,
    pub matches: Vec<usize>,
    pub current: usize,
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
    pub bell: bool,
    pub git_branch: Option<String>,
    pub git_dirty: bool,
    pub connection: Connection,
    pub connection_note: Option<String>,
    pub session: SessionInfo,
    pub entries: Vec<Entry>,
    pub tools: HashMap<String, ToolRef>,
    pub(crate) assistant_open: bool,
    pub(crate) reasoning_open: bool,
    pub(crate) reasoning_started: Option<Instant>,
    pub(crate) reasoning_duration_ms: u64,
    pub pending_permission: Option<Permission>,
    pub pending_question: Option<AskQuestion>,
    pub composer: TextArea<'static>,
    pub history: Vec<String>,
    pub(crate) history_pos: Option<usize>,
    pub(crate) history_draft: String,
    pub pastes: Vec<PasteChip>,
    pub(crate) next_paste: u64,
    pub busy: bool,
    pub queued: Vec<String>,
    pub steering: Vec<String>,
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
    pub slash_index: usize,
    pub mention_index: usize,
    pub history_index: usize,
    pub pending_requests: HashMap<String, RequestKind>,
    pub(crate) next_request: u64,
    /// Lines scrolled up from the bottom. Zero means "following the tail".
    pub scroll: usize,
    pub max_scroll: usize,
    pub should_quit: bool,
    pub disconnected: bool,
    pub last_stderr: Option<String>,
    /// Pre-wrapped lines per transcript entry, rebuilt incrementally.
    pub entry_cache: Vec<CachedEntry>,
    pub total_height: usize,
    pub cache_width: u16,
    pub cache_dirty: bool,
    /// Bumped whenever the transcript is replaced, so inline mode can reset.
    pub transcript_generation: u64,
    /// Entries that need re-rendering (streaming text, finished tools).
    pub stream_dirty: Vec<usize>,
    /// Tool spinners changed; only running tool cards need re-rendering.
    pub spinner_dirty: bool,
    /// Lines that arrived while the user was scrolled up.
    pub new_lines: usize,
    /// Set when the UI needs another frame.
    pub needs_redraw: bool,
    pub(crate) slash_cache: RefCell<Option<(String, Vec<CommandItem>)>>,
    pub(crate) mention_cache: RefCell<Option<(String, Vec<String>)>>,
    /// Entry index of the tool card receiving keyboard commands.
    pub focused_tool: Option<usize>,
    pub todos: Vec<TodoItem>,
    pub search: Option<SearchState>,
    pub keybindings: KeyBindings,
    pub mouse_capture: bool,
    /// Render in the inline viewport with terminal scrollback.
    pub inline: bool,
    /// Tests and demos keep this off so they never touch the user's config.
    pub persist_theme: bool,
    pub focused: bool,
    pub(crate) last_esc: Option<Instant>,
    pub(crate) pending_scroll_entry: Option<usize>,
    pub started_at: Option<Instant>,
    pub first_token_at: Option<Instant>,
    pub(crate) turn_output_start: u64,
    pub(crate) turn_output_tokens: u64,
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
            bell: false,
            git_branch: None,
            git_dirty: false,
            connection: Connection::Checking,
            connection_note: None,
            session: SessionInfo::default(),
            entries: Vec::new(),
            tools: HashMap::new(),
            assistant_open: false,
            reasoning_open: false,
            reasoning_started: None,
            reasoning_duration_ms: 0,
            pending_permission: None,
            pending_question: None,
            composer,
            history: Vec::new(),
            history_pos: None,
            history_draft: String::new(),
            pastes: Vec::new(),
            next_paste: 0,
            busy: false,
            queued: Vec::new(),
            steering: Vec::new(),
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
            slash_index: 0,
            mention_index: 0,
            history_index: 0,
            pending_requests: HashMap::new(),
            next_request: 0,
            scroll: 0,
            max_scroll: 0,
            should_quit: false,
            disconnected: false,
            last_stderr: None,
            entry_cache: Vec::new(),
            total_height: 0,
            cache_width: 0,
            cache_dirty: true,
            transcript_generation: 0,
            stream_dirty: Vec::new(),
            spinner_dirty: false,
            new_lines: 0,
            needs_redraw: true,
            slash_cache: RefCell::new(None),
            mention_cache: RefCell::new(None),
            focused_tool: None,
            todos: Vec::new(),
            search: None,
            keybindings: KeyBindings::defaults(),
            mouse_capture: true,
            inline: false,
            persist_theme: false,
            focused: true,
            last_esc: None,
            pending_scroll_entry: None,
            started_at: None,
            first_token_at: None,
            turn_output_start: 0,
            turn_output_tokens: 0,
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
        if self.persist_theme {
            let _ = crate::theme::save(theme);
        }
    }

    pub fn invalidate(&mut self) {
        self.cache_dirty = true;
        self.stream_dirty.clear();
        self.spinner_dirty = false;
        self.needs_redraw = true;
    }

    pub(crate) fn push_entry(&mut self, entry: Entry) {
        self.entries.push(entry);
        self.invalidate();
    }

    pub fn scroll_up(&mut self, lines: usize) {
        self.scroll = (self.scroll + lines).min(self.max_scroll);
        if self.scroll > 0 {
            // Keep the "new lines" counter; it is only cleared at the bottom.
            self.needs_redraw = true;
        }
    }

    pub fn scroll_down(&mut self, lines: usize) {
        self.scroll = self.scroll.saturating_sub(lines);
        if self.scroll == 0 {
            self.new_lines = 0;
        }
        self.needs_redraw = true;
    }

    pub fn scroll_to_top(&mut self) {
        self.scroll = self.max_scroll;
        self.needs_redraw = true;
    }

    pub fn scroll_to_bottom(&mut self) {
        self.scroll = 0;
        self.new_lines = 0;
        self.needs_redraw = true;
    }

    pub fn scroll_to_entry(&mut self, index: usize) {
        self.pending_scroll_entry = Some(index);
        self.needs_redraw = true;
    }

    /// Mark one entry for re-rendering without rebuilding the whole transcript.
    pub(crate) fn touch_entry(&mut self, index: usize) {
        if self.cache_dirty {
            return;
        }
        if !self.stream_dirty.contains(&index) {
            self.stream_dirty.push(index);
        }
        self.needs_redraw = true;
    }

    pub fn notice(&mut self, kind: NoticeKind, text: impl Into<String>) {
        self.assistant_open = false;
        self.reasoning_open = false;
        self.finish_reasoning();
        self.push_entry(Entry::Notice {
            kind,
            text: text.into(),
        });
    }

    pub fn set_focused(&mut self, focused: bool) {
        self.focused = focused;
    }

    pub fn on_tick(&mut self) {
        if self.busy {
            self.spinner = self.spinner.wrapping_add(1);
            // Only running tool cards draw the spinner, so re-render just those.
            self.spinner_dirty = true;
            self.needs_redraw = true;
        }
    }

    pub fn on_backend_closed(&mut self, reason: String) {
        if self.disconnected {
            return;
        }
        self.disconnected = true;
        self.busy = false;
        self.connection = Connection::Offline;
        self.finish_reasoning();
        let detail = match self.last_stderr.take() {
            Some(line) if !line.trim().is_empty() => format!("Backend stopped: {reason}\n{line}"),
            _ => format!("Backend stopped: {reason}"),
        };
        self.notice(NoticeKind::Error, detail);
    }

    /// How long the current turn, or the most recently completed turn, took.
    pub fn elapsed(&self) -> Duration {
        self.started_at
            .map(|started| started.elapsed())
            .unwrap_or_default()
    }

    /// Output tokens per second for the current turn. Falls back to the
    /// session total when the backend has not sent per-turn usage yet.
    pub fn tokens_per_second(&self) -> f64 {
        let elapsed = self
            .first_token_at
            .map(|started| started.elapsed().as_secs_f64())
            .unwrap_or_else(|| self.elapsed().as_secs_f64());
        if elapsed < 0.25 {
            return 0.0;
        }
        let tokens = if self.turn_output_tokens > 0 {
            self.turn_output_tokens as f64
        } else {
            self.usage.output_tokens as f64
        };
        tokens / elapsed
    }

    /// The entry index of the tool card targeted by copy/expand/open.
    pub fn selected_tool(&self) -> Option<usize> {
        if let Some(index) = self.focused_tool
            && matches!(self.entries.get(index), Some(Entry::Tool(_)))
        {
            return Some(index);
        }
        self.entries
            .iter()
            .rposition(|entry| matches!(entry, Entry::Tool(_)))
    }

    pub fn select_relative_tool(&mut self, forward: bool) {
        let tools: Vec<usize> = self
            .entries
            .iter()
            .enumerate()
            .filter_map(|(index, entry)| matches!(entry, Entry::Tool(_)).then_some(index))
            .collect();
        if tools.is_empty() {
            return;
        }
        let next = match self
            .focused_tool
            .and_then(|focused| tools.iter().position(|index| *index == focused))
        {
            Some(position) => {
                if forward {
                    (position + 1) % tools.len()
                } else {
                    (position + tools.len() - 1) % tools.len()
                }
            }
            None => {
                if forward {
                    0
                } else {
                    tools.len() - 1
                }
            }
        };
        self.focused_tool = Some(tools[next]);
        self.scroll_to_entry(tools[next]);
        self.needs_redraw = true;
    }

    pub fn copy_selected_tool(&mut self) -> Action {
        let Some(index) = self.selected_tool() else {
            self.notice(NoticeKind::Warn, "There is no tool card to copy.");
            return Action::None;
        };
        let Some(Entry::Tool(card)) = self.entries.get(index) else {
            return Action::None;
        };
        let text = card.copy_text();
        match crate::clipboard::copy(&text, crate::clipboard::is_tmux()) {
            Ok(()) => {
                let lines = text.lines().count();
                self.notice(
                    NoticeKind::Success,
                    format!("Copied {} ({lines} lines) to the clipboard.", card.name),
                );
            }
            Err(error) => self.notice(NoticeKind::Error, format!("Could not copy: {error}")),
        }
        Action::None
    }

    pub fn pager_selected_tool(&mut self) -> Action {
        let Some(index) = self.selected_tool() else {
            self.notice(NoticeKind::Warn, "There is no tool card to open.");
            return Action::None;
        };
        let Some(Entry::Tool(card)) = self.entries.get(index) else {
            return Action::None;
        };
        Action::OpenPager(card.copy_text())
    }

    pub fn toggle_selected_tool(&mut self) {
        let Some(index) = self.selected_tool() else {
            return;
        };
        if let Some(Entry::Tool(card)) = self.entries.get_mut(index) {
            card.expanded = !card.expanded;
            self.touch_entry(index);
        }
    }

    /// Explain why a turn finished while the terminal was unfocused.
    pub(crate) fn notify_background(&self, body: &str) {
        if self.bell {
            self.ring_bell();
        }
        if !self.focused {
            notify("justcode", body);
        }
    }

    /// Ring the terminal bell without disturbing the alternate screen.
    pub(crate) fn ring_bell(&self) {
        let mut stdout = std::io::stdout();
        let _ = write!(stdout, "\x07");
        let _ = stdout.flush();
    }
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

#[cfg(test)]
mod tests;
