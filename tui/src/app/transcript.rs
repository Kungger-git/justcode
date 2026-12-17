use std::time::Instant;

use super::*;
use crate::protocol::HistoryMessage;

#[derive(Debug, Clone)]
pub struct ToolCall {
    pub id: String,
    pub summary: String,
    pub output: Option<String>,
    pub duration_ms: u64,
    pub is_error: bool,
    pub started: Option<Instant>,
}

impl ToolCall {
    fn new(id: String, summary: String) -> Self {
        Self {
            id,
            summary,
            output: None,
            duration_ms: 0,
            is_error: false,
            started: Some(Instant::now()),
        }
    }
}

#[derive(Debug, Clone)]
pub struct ToolCard {
    pub name: String,
    pub summary: String,
    pub output: Option<String>,
    pub duration_ms: u64,
    pub is_error: bool,
    pub expanded: bool,
    /// Parallel reads are collected into one card. Other tools have one call.
    pub calls: Vec<ToolCall>,
    pub started: Option<Instant>,
}

impl ToolCard {
    pub fn single(name: String, summary: String) -> Self {
        Self {
            name,
            summary: summary.clone(),
            output: None,
            duration_ms: 0,
            is_error: false,
            expanded: false,
            calls: Vec::new(),
            started: Some(Instant::now()),
        }
    }

    pub fn is_running(&self) -> bool {
        if self.calls.is_empty() {
            self.output.is_none()
        } else {
            self.calls.iter().any(|call| call.output.is_none())
        }
    }

    pub fn elapsed_ms(&self) -> u64 {
        self.started
            .map(|started| started.elapsed().as_millis() as u64)
            .unwrap_or(self.duration_ms)
    }

    pub fn title(&self) -> String {
        if self.calls.len() > 1 {
            format!("{} ×{}", self.name, self.calls.len())
        } else if !self.summary.is_empty() {
            format!("{}  {}", self.name, self.summary)
        } else {
            self.name.clone()
        }
    }

    pub fn output_lines(&self) -> usize {
        if self.calls.is_empty() {
            self.output.as_deref().map(count_lines).unwrap_or(0)
        } else {
            self.calls
                .iter()
                .map(|call| call.output.as_deref().map(count_lines).unwrap_or(0))
                .sum()
        }
    }

    pub fn copy_text(&self) -> String {
        if self.calls.is_empty() {
            let output = self.output.as_deref().unwrap_or("(no output)");
            if self.summary.is_empty() {
                format!("{}\n{output}", self.name)
            } else {
                format!("{} {}\n{output}", self.name, self.summary)
            }
        } else {
            let mut text = format!("{} ({} parallel calls)\n", self.name, self.calls.len());
            for call in &self.calls {
                text.push_str(&format!("\n$ {}\n", call.summary));
                text.push_str(call.output.as_deref().unwrap_or("(running)"));
                if !text.ends_with('\n') {
                    text.push('\n');
                }
            }
            text
        }
    }
}

#[derive(Debug, Clone)]
pub struct ReasoningEntry {
    pub text: String,
    pub duration_ms: Option<u64>,
}

#[derive(Debug, Clone)]
pub enum Entry {
    User(String),
    Assistant(String),
    Reasoning(ReasoningEntry),
    Tool(ToolCard),
    Notice { kind: NoticeKind, text: String },
}

#[derive(Debug, Clone)]
pub enum ToolRef {
    Card(usize),
    Group { entry: usize, call: usize },
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum TodoStatus {
    Pending,
    InProgress,
    Done,
}

#[derive(Debug, Clone)]
pub struct TodoItem {
    pub id: u32,
    pub text: String,
    pub status: TodoStatus,
}

#[derive(Debug, Clone)]
pub struct PasteChip {
    pub id: u64,
    pub text: String,
    pub lines: usize,
}

impl PasteChip {
    pub fn label(&self) -> String {
        format!("paste #{} · {} lines", self.id, self.lines)
    }

    pub fn marker(&self) -> String {
        format!("[pasted #{}: {} lines]", self.id, self.lines)
    }
}

/// Pre-wrapped lines for one transcript entry, rebuilt only when that entry
/// changes. `height` is the number of display lines after wrapping.
#[derive(Debug, Clone, Default)]
pub struct CachedEntry {
    pub lines: Vec<ratatui::text::Line<'static>>,
    pub height: usize,
}

fn count_lines(text: &str) -> usize {
    if text.is_empty() {
        0
    } else {
        text.lines().count().max(1)
    }
}

impl App {
    pub(crate) fn on_assistant_text(&mut self, text: &str) {
        let was_open = self.assistant_open;
        self.finish_reasoning();
        self.assistant_open = true;
        let last = self.entries.len().saturating_sub(1);
        if was_open && matches!(self.entries.last(), Some(Entry::Assistant(_))) {
            if let Some(Entry::Assistant(existing)) = self.entries.last_mut() {
                existing.push_str(text);
            }
            self.touch_entry(last);
        } else {
            self.push_entry(Entry::Assistant(text.to_string()));
        }
        if self.first_token_at.is_none() {
            self.first_token_at = Some(Instant::now());
        }
    }

    /// Replace the assistant text streamed for the current model response with
    /// its final formatted form. An empty string removes the entry entirely
    /// (for responses that only contained a tool call).
    pub(crate) fn on_assistant_replace(&mut self, text: &str) {
        let was_open = self.assistant_open;
        self.finish_reasoning();
        self.assistant_open = false;
        if was_open && matches!(self.entries.last(), Some(Entry::Assistant(_))) {
            let last = self.entries.len().saturating_sub(1);
            if text.trim().is_empty() {
                self.entries.pop();
                self.invalidate();
            } else if let Some(Entry::Assistant(existing)) = self.entries.last_mut() {
                *existing = text.to_string();
                self.touch_entry(last);
            }
            return;
        }
        if !text.trim().is_empty() {
            self.push_entry(Entry::Assistant(text.to_string()));
        }
    }

    pub(crate) fn on_reasoning_text(&mut self, text: &str) {
        let was_open = self.reasoning_open;
        self.assistant_open = false;
        self.reasoning_open = true;
        if self.reasoning_started.is_none() {
            self.reasoning_started = Some(Instant::now());
        }
        let last = self.entries.len().saturating_sub(1);
        if was_open && matches!(self.entries.last(), Some(Entry::Reasoning(_))) {
            if let Some(Entry::Reasoning(existing)) = self.entries.last_mut() {
                existing.text.push_str(text);
            }
            self.touch_entry(last);
        } else {
            self.push_entry(Entry::Reasoning(ReasoningEntry {
                text: text.to_string(),
                duration_ms: None,
            }));
        }
        if self.first_token_at.is_none() {
            self.first_token_at = Some(Instant::now());
        }
    }

    /// Close the open reasoning block and stamp its duration.
    pub(crate) fn finish_reasoning(&mut self) {
        if !self.reasoning_open {
            return;
        }
        let elapsed = self
            .reasoning_started
            .take()
            .map(|started| started.elapsed().as_millis() as u64)
            .unwrap_or(0);
        self.reasoning_duration_ms = elapsed;
        self.reasoning_open = false;
        let last = self.entries.len().saturating_sub(1);
        if let Some(Entry::Reasoning(entry)) = self.entries.last_mut()
            && entry.duration_ms.is_none()
        {
            entry.duration_ms = Some(elapsed);
        }
        self.touch_entry(last);
    }

    pub(crate) fn on_tool_start(&mut self, id: String, name: String, summary: String) {
        self.assistant_open = false;
        self.finish_reasoning();
        self.status = format!("running {name}…");
        if self.first_token_at.is_none() {
            self.first_token_at = Some(Instant::now());
        }

        if name == "read" {
            let entry = self.entries.len().saturating_sub(1);
            if let Some(Entry::Tool(card)) = self.entries.get_mut(entry)
                && card.name == "read"
                && card.is_running()
                && !card.expanded
            {
                let call = ToolCall::new(id.clone(), summary);
                card.calls.push(call);
                let call_index = card.calls.len() - 1;
                card.summary = format!("{} files", card.calls.len());
                // Re-point the earlier call too: it was registered as a
                // standalone card before this second read arrived.
                let call_ids: Vec<String> = card.calls.iter().map(|call| call.id.clone()).collect();
                for (index, call_id) in call_ids.into_iter().enumerate() {
                    self.tools
                        .insert(call_id, ToolRef::Group { entry, call: index });
                }
                self.tools.insert(
                    id,
                    ToolRef::Group {
                        entry,
                        call: call_index,
                    },
                );
                self.touch_entry(entry);
                return;
            }
        }

        let mut card = ToolCard::single(name.clone(), summary.clone());
        if name == "read" {
            card.calls.push(ToolCall::new(id.clone(), summary));
            card.summary = "1 file".to_string();
        }
        let entry = self.entries.len();
        self.tools.insert(id, ToolRef::Card(entry));
        self.push_entry(Entry::Tool(card));
    }

    pub(crate) fn on_tool_end(
        &mut self,
        id: String,
        name: String,
        output: String,
        duration_ms: u64,
        is_error: bool,
    ) {
        self.status = "thinking…".to_string();
        self.finish_reasoning();
        match self.tools.get(&id).cloned() {
            Some(ToolRef::Card(index)) => {
                if let Some(Entry::Tool(card)) = self.entries.get_mut(index) {
                    card.output = Some(output.clone());
                    card.duration_ms = duration_ms;
                    card.is_error = is_error;
                    card.started = None;
                    if card.name.is_empty() {
                        card.name = name.clone();
                    }
                    if let Some(call) = card.calls.iter_mut().find(|call| call.id == id) {
                        call.output = Some(output.clone());
                        call.duration_ms = duration_ms;
                        call.is_error = is_error;
                        call.started = None;
                    }
                }
                self.touch_entry(index);
            }
            Some(ToolRef::Group { entry, call }) => {
                if let Some(Entry::Tool(card)) = self.entries.get_mut(entry) {
                    if let Some(child) = card.calls.get_mut(call) {
                        child.output = Some(output.clone());
                        child.duration_ms = duration_ms;
                        child.is_error = is_error;
                        child.started = None;
                    }
                    card.duration_ms = card.calls.iter().map(|call| call.duration_ms).sum();
                    card.is_error = card.calls.iter().any(|call| call.is_error);
                    card.summary = format!("{} files", card.calls.len());
                    if !card.is_running() {
                        card.output = Some(card.copy_text());
                        card.started = None;
                    }
                }
                self.touch_entry(entry);
            }
            None => {
                let mut card = ToolCard::single(name.clone(), String::new());
                card.output = Some(output.clone());
                card.duration_ms = duration_ms;
                card.is_error = is_error;
                card.started = None;
                self.push_entry(Entry::Tool(card));
            }
        }
        if name == "todo" {
            self.update_todos(&output);
        }
    }

    /// Parse the todo tool's textual list into panel state.
    pub(crate) fn update_todos(&mut self, output: &str) {
        if output.contains("(todo list is empty)") || output.contains("(todo list cleared)") {
            self.todos.clear();
            self.needs_redraw = true;
            return;
        }
        let mut todos = Vec::new();
        for line in output.lines() {
            let line = line.trim();
            let Some((id, rest)) = line.split_once(". ") else {
                continue;
            };
            let Ok(id) = id.parse::<u32>() else {
                continue;
            };
            let (status, text) = if let Some(text) = rest.strip_prefix("[x] ") {
                (TodoStatus::Done, text)
            } else if let Some(text) = rest.strip_prefix("[>] ") {
                (TodoStatus::InProgress, text)
            } else if let Some(text) = rest.strip_prefix("[ ] ") {
                (TodoStatus::Pending, text)
            } else {
                continue;
            };
            let text = text.trim_end_matches(" (in progress)").to_string();
            todos.push(TodoItem { id, text, status });
        }
        if !todos.is_empty() {
            self.todos = todos;
            self.needs_redraw = true;
        }
    }

    pub(crate) fn load_history_messages(&mut self, messages: &[HistoryMessage]) {
        self.entries.clear();
        self.tools.clear();
        self.transcript_generation = self.transcript_generation.wrapping_add(1);
        self.assistant_open = false;
        self.reasoning_open = false;
        self.reasoning_started = None;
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
                    let display = message.display.as_deref().unwrap_or(content);
                    if !display.trim().is_empty() {
                        self.entries.push(Entry::Assistant(display.to_string()));
                        shown += 1;
                    }
                    for call in &message.tool_calls {
                        let mut card = ToolCard::single(call.name.clone(), call.summary.clone());
                        card.started = None;
                        self.tools
                            .insert(call.id.clone(), ToolRef::Card(self.entries.len()));
                        self.entries.push(Entry::Tool(card));
                    }
                }
                "tool" => {
                    let Some(id) = message.tool_call_id.as_deref() else {
                        continue;
                    };
                    let Some(ToolRef::Card(index)) = self.tools.get(id).cloned() else {
                        continue;
                    };
                    if let Some(Entry::Tool(card)) = self.entries.get_mut(index) {
                        card.output = Some(content.to_string());
                        card.is_error = content.starts_with("Error:");
                        card.started = None;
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

    /// All text in the transcript, used by Ctrl+F search.
    pub fn transcript_text(&self) -> String {
        let mut text = String::new();
        for entry in &self.entries {
            match entry {
                Entry::User(value) | Entry::Assistant(value) => {
                    text.push_str(value);
                    text.push('\n');
                }
                Entry::Reasoning(value) => {
                    text.push_str(&value.text);
                    text.push('\n');
                }
                Entry::Tool(card) => {
                    text.push_str(&card.copy_text());
                    text.push('\n');
                }
                Entry::Notice { text: value, .. } => {
                    text.push_str(value);
                    text.push('\n');
                }
            }
        }
        text
    }
}
