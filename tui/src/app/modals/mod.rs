use ratatui::crossterm::event::{KeyCode, KeyEvent, KeyModifiers};
use serde_json::json;

use super::*;

mod picker;

pub use picker::{Picker, PickerItem, PickerKind, PickerOutcome};

#[derive(Debug, Clone)]
pub enum Modal {
    Permission(Permission),
    Question(AskQuestion),
    Confirm(Confirm),
    Picker(Picker),
    Help,
    History,
}

impl App {
    pub fn show_models_picker(&mut self) {
        let items = self
            .models
            .iter()
            .map(|model| {
                let mut item = PickerItem::new(model.id.clone(), model.id.clone())
                    .current(model.id == self.model);
                if let Some(name) = &model.name {
                    item = item.description(name.clone());
                }
                let mut meta = Vec::new();
                if model.source.as_deref() == Some("local") {
                    meta.push("local".to_string());
                }
                if let Some(context) = model.context {
                    meta.push(format!("ctx {}", short_tokens(context)));
                }
                if !meta.is_empty() {
                    item = item.meta(meta.join("  ·  "));
                }
                item
            })
            .collect();
        self.modal = Some(Modal::Picker(Picker::new(
            PickerKind::Models,
            "models",
            items,
        )));
    }

    pub fn show_sessions_picker(&mut self) {
        let items = self
            .sessions
            .iter()
            .map(|session| {
                let title = if session.title.trim().is_empty() {
                    "(untitled)"
                } else {
                    session.title.as_str()
                };
                let when = chrono::DateTime::from_timestamp_millis(session.updated_at as i64)
                    .map(|time| time.format("%b %d %H:%M").to_string())
                    .unwrap_or_default();
                PickerItem::new(session.id.clone(), title)
                    .description(session.cwd.clone())
                    .meta(format!("{}  ·  {}", when, session.model))
                    .current(session.id == self.session.id)
                    .extra("Ctrl+F fork")
            })
            .collect();
        self.modal = Some(Modal::Picker(Picker::new(
            PickerKind::Sessions,
            "sessions",
            items,
        )));
    }

    pub fn show_rewind_picker(&mut self, items: Vec<PickerItem>) {
        self.modal = Some(Modal::Picker(Picker::new(
            PickerKind::Rewind,
            "rewind",
            items,
        )));
    }

    pub fn show_effort_picker(&mut self) {
        let current = self.reasoning_effort.as_deref().unwrap_or("default");
        let choices = [
            ("default", "Model default", "Use the model's default effort"),
            (
                "none",
                "None",
                "Disable reasoning when the model supports it",
            ),
            ("minimal", "Minimal", "Fastest reasoning"),
            ("low", "Low", "Light reasoning"),
            ("medium", "Medium", "Balanced reasoning"),
            ("high", "High", "Deeper reasoning"),
            ("max", "Max", "Most thorough reasoning"),
        ];
        let items = choices
            .into_iter()
            .map(|(id, label, description)| {
                PickerItem::new(id, label)
                    .description(description)
                    .current(id == current)
            })
            .collect();
        self.modal = Some(Modal::Picker(Picker::new(
            PickerKind::Effort,
            "reasoning effort",
            items,
        )));
    }

    pub fn show_theme_picker(&mut self) {
        let items = Theme::ALL
            .into_iter()
            .map(|theme| {
                PickerItem::new(theme.name, theme.name)
                    .description(theme.description())
                    .current(theme.name == self.theme.name)
            })
            .collect();
        self.modal = Some(Modal::Picker(Picker::new(
            PickerKind::Theme,
            "theme",
            items,
        )));
    }

    pub fn show_mode_picker(&mut self) {
        let items = [Mode::Plan, Mode::Build, Mode::Auto]
            .into_iter()
            .map(|mode| {
                PickerItem::new(mode.name(), mode.title())
                    .description(mode.description())
                    .current(mode == self.mode)
            })
            .collect();
        self.modal = Some(Modal::Picker(Picker::new(PickerKind::Mode, "mode", items)));
    }

    pub(crate) fn handle_modal_key(&mut self, key: KeyEvent) -> Action {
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
            Some(Modal::Question(mut question)) => {
                let count = question.options.len();
                let mut answer: Option<Vec<String>> = None;
                match key.code {
                    KeyCode::Esc => answer = Some(Vec::new()),
                    KeyCode::Up => {
                        if count > 0 {
                            question.selected = (question.selected + count - 1) % count;
                        }
                    }
                    KeyCode::Down => {
                        if count > 0 {
                            question.selected = (question.selected + 1) % count;
                        }
                    }
                    KeyCode::Char(' ') if question.multiple => {
                        if let Some(checked) = question.checked.get_mut(question.selected) {
                            *checked = !*checked;
                        }
                    }
                    KeyCode::Char(character) if character.is_ascii_digit() => {
                        let index = character.to_digit(10).unwrap_or(0) as usize;
                        if index > 0 && index <= count {
                            question.selected = index - 1;
                            if question.multiple {
                                if let Some(checked) = question.checked.get_mut(index - 1) {
                                    *checked = !*checked;
                                }
                            } else {
                                answer = Some(question.answer());
                            }
                        }
                    }
                    KeyCode::Enter => answer = Some(question.answer()),
                    _ => {}
                }
                if let Some(answer) = answer {
                    self.pending_question = None;
                    self.modal = None;
                    if self.busy {
                        self.status = "thinking…".to_string();
                    } else {
                        self.status.clear();
                    }
                    return Action::Question {
                        id: question.id,
                        answer,
                    };
                }
                self.modal = Some(Modal::Question(question));
                Action::None
            }
            Some(Modal::Confirm(confirm)) => {
                let confirmed = matches!(
                    key.code,
                    KeyCode::Char('y') | KeyCode::Char('Y') | KeyCode::Enter
                );
                let cancelled = matches!(
                    key.code,
                    KeyCode::Char('n') | KeyCode::Char('N') | KeyCode::Esc
                );
                if confirmed {
                    self.modal = None;
                    self.new_request(confirm.kind, &confirm.command, confirm.args)
                } else if cancelled {
                    self.modal = None;
                    Action::None
                } else {
                    Action::None
                }
            }
            Some(Modal::Picker(mut picker)) => {
                let ctrl = key.modifiers.contains(KeyModifiers::CONTROL);
                match key.code {
                    KeyCode::Esc => {
                        self.modal = None;
                        Action::None
                    }
                    KeyCode::Up => {
                        picker.move_by(-1);
                        self.modal = Some(Modal::Picker(picker));
                        Action::None
                    }
                    KeyCode::Down => {
                        picker.move_by(1);
                        self.modal = Some(Modal::Picker(picker));
                        Action::None
                    }
                    KeyCode::Char('p') if ctrl => {
                        picker.move_by(-1);
                        self.modal = Some(Modal::Picker(picker));
                        Action::None
                    }
                    KeyCode::Char('n') if ctrl => {
                        picker.move_by(1);
                        self.modal = Some(Modal::Picker(picker));
                        Action::None
                    }
                    KeyCode::Backspace => {
                        picker.backspace();
                        picker.clamp();
                        self.modal = Some(Modal::Picker(picker));
                        Action::None
                    }
                    KeyCode::Char('f') if ctrl && picker.kind == PickerKind::Sessions => {
                        let Some(item) = picker.selected_item().cloned() else {
                            return Action::None;
                        };
                        self.modal = None;
                        self.clear_transcript();
                        self.new_request(
                            RequestKind::Plain,
                            "session.fork",
                            json!({ "id": item.id }),
                        )
                    }
                    KeyCode::Enter => {
                        let Some(item) = picker.selected_item().cloned() else {
                            return Action::None;
                        };
                        self.activate_picker(picker.kind, item)
                    }
                    KeyCode::Char(character)
                        if !ctrl && !key.modifiers.contains(KeyModifiers::ALT) =>
                    {
                        picker.push(character);
                        picker.clamp();
                        self.modal = Some(Modal::Picker(picker));
                        Action::None
                    }
                    _ => {
                        self.modal = Some(Modal::Picker(picker));
                        Action::None
                    }
                }
            }
            Some(Modal::History) => match key.code {
                KeyCode::Esc => {
                    self.modal = None;
                    Action::None
                }
                KeyCode::Backspace => {
                    if let Some(Modal::History) = self.modal {
                        self.history_query_pop();
                    }
                    Action::None
                }
                KeyCode::Char(c) if !key.modifiers.contains(KeyModifiers::CONTROL) => {
                    self.history_query_push(c);
                    Action::None
                }
                KeyCode::Up => {
                    self.history_move(-1);
                    Action::None
                }
                KeyCode::Down => {
                    self.history_move(1);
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

    fn activate_picker(&mut self, kind: PickerKind, item: PickerItem) -> Action {
        self.modal = None;
        match kind {
            PickerKind::Models => {
                self.new_request(RequestKind::Plain, "model.set", json!({ "model": item.id }))
            }
            PickerKind::Sessions => {
                self.clear_transcript();
                self.new_request(RequestKind::Plain, "session.load", json!({ "id": item.id }))
            }
            PickerKind::Palette => self.run_slash(&item.id),
            PickerKind::Rewind => match item.id.parse::<u64>() {
                Ok(id) => self.new_request(
                    RequestKind::Rewind,
                    "checkpoint.rewind",
                    json!({ "id": id }),
                ),
                Err(_) => Action::None,
            },
            PickerKind::Effort => self.apply_effort(&item.id),
            PickerKind::Theme => self.apply_theme(&item.id),
            PickerKind::Mode => self.set_mode(&item.id),
        }
    }

    pub(crate) fn clear_transcript(&mut self) {
        self.entries.clear();
        self.tools.clear();
        self.focused_tool = None;
        self.scroll = 0;
        self.transcript_generation = self.transcript_generation.wrapping_add(1);
        self.invalidate();
    }

    // The history modal keeps its own tiny query buffer; this avoids touching
    // the composer's textarea (and therefore its undo history).
    fn history_query_push(&mut self, character: char) {
        if let Some(Modal::History) = self.modal {
            self.history_draft.push(character);
            self.history_index = 0;
        }
    }

    fn history_query_pop(&mut self) {
        if let Some(Modal::History) = self.modal {
            self.history_draft.pop();
            self.history_index = 0;
        }
    }

    fn history_move(&mut self, delta: isize) {
        let len = self.history_matches().len();
        if len == 0 {
            self.history_index = 0;
            return;
        }
        self.history_index =
            (self.history_index as isize + delta).rem_euclid(len as isize) as usize;
    }

    pub fn history_query(&self) -> &str {
        &self.history_draft
    }

    pub fn history_matches(&self) -> Vec<usize> {
        let query = self.history_draft.to_ascii_lowercase();
        self.history
            .iter()
            .enumerate()
            .rev()
            .filter(|(_, entry)| entry.to_ascii_lowercase().contains(&query))
            .map(|(index, _)| index)
            .collect()
    }
}

fn short_tokens(count: u64) -> String {
    if count >= 1_000_000 {
        format!("{:.1}M", count as f64 / 1_000_000.0)
    } else if count >= 1_000 {
        format!("{:.1}k", count as f64 / 1_000.0)
    } else {
        count.to_string()
    }
}
