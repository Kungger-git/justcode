use std::collections::HashMap;
use std::path::PathBuf;
use std::time::{Duration, Instant};

use ratatui::crossterm::event::{KeyCode, KeyEvent, KeyEventKind, KeyModifiers};
use serde_json::{Value, json};

use super::*;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum BindingAction {
    Quit,
    Palette,
    Models,
    Sessions,
    Search,
    History,
    Help,
    ToggleReasoning,
    CycleTheme,
    ExternalEditor,
    ToggleMouse,
    ExpandTool,
    CopyTool,
    OpenPager,
    NextTool,
    PrevTool,
    ScrollTop,
    ScrollBottom,
}

impl BindingAction {
    fn name(self) -> &'static str {
        match self {
            BindingAction::Quit => "quit",
            BindingAction::Palette => "palette",
            BindingAction::Models => "models",
            BindingAction::Sessions => "sessions",
            BindingAction::Search => "search",
            BindingAction::History => "history",
            BindingAction::Help => "help",
            BindingAction::ToggleReasoning => "toggle_reasoning",
            BindingAction::CycleTheme => "cycle_theme",
            BindingAction::ExternalEditor => "external_editor",
            BindingAction::ToggleMouse => "toggle_mouse",
            BindingAction::ExpandTool => "expand_tool",
            BindingAction::CopyTool => "copy_tool",
            BindingAction::OpenPager => "open_pager",
            BindingAction::NextTool => "next_tool",
            BindingAction::PrevTool => "prev_tool",
            BindingAction::ScrollTop => "scroll_top",
            BindingAction::ScrollBottom => "scroll_bottom",
        }
    }

    fn from_name(name: &str) -> Option<Self> {
        const ACTIONS: [BindingAction; 18] = [
            BindingAction::Quit,
            BindingAction::Palette,
            BindingAction::Models,
            BindingAction::Sessions,
            BindingAction::Search,
            BindingAction::History,
            BindingAction::Help,
            BindingAction::ToggleReasoning,
            BindingAction::CycleTheme,
            BindingAction::ExternalEditor,
            BindingAction::ToggleMouse,
            BindingAction::ExpandTool,
            BindingAction::CopyTool,
            BindingAction::OpenPager,
            BindingAction::NextTool,
            BindingAction::PrevTool,
            BindingAction::ScrollTop,
            BindingAction::ScrollBottom,
        ];
        ACTIONS
            .into_iter()
            .find(|action| action.name() == name.trim().to_ascii_lowercase())
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Chord {
    pub ctrl: bool,
    pub alt: bool,
    pub shift: bool,
    pub key: String,
}

impl Chord {
    pub fn parse(value: &str) -> Option<Self> {
        let mut ctrl = false;
        let mut alt = false;
        let mut shift = false;
        let mut key = String::new();
        for part in value.trim().split('+') {
            match part.trim().to_ascii_lowercase().as_str() {
                "" => continue,
                "ctrl" | "control" => ctrl = true,
                "alt" | "meta" | "option" => alt = true,
                "shift" => shift = true,
                other => {
                    key = match other {
                        "escape" => "esc".to_string(),
                        "return" => "enter".to_string(),
                        "space" => " ".to_string(),
                        "pgup" => "pageup".to_string(),
                        "pgdn" => "pagedown".to_string(),
                        "del" => "delete".to_string(),
                        other => other.to_string(),
                    };
                }
            }
        }
        if key.is_empty() {
            return None;
        }
        Some(Self {
            ctrl,
            alt,
            shift,
            key,
        })
    }

    pub fn matches(&self, event: &KeyEvent) -> bool {
        let (key, shift) = normalize_key(event);
        self.ctrl == event.modifiers.contains(KeyModifiers::CONTROL)
            && self.alt == event.modifiers.contains(KeyModifiers::ALT)
            && self.shift == shift
            && self.key == key
    }
}

fn normalize_key(event: &KeyEvent) -> (String, bool) {
    match event.code {
        KeyCode::Char(character) => {
            let shift = event.modifiers.contains(KeyModifiers::SHIFT)
                || character.is_uppercase()
                || "!@#$%^&*()_+{}|:\"<>?~".contains(character);
            (character.to_lowercase().to_string(), shift)
        }
        KeyCode::Enter => (
            "enter".to_string(),
            event.modifiers.contains(KeyModifiers::SHIFT),
        ),
        KeyCode::Esc => ("esc".to_string(), false),
        KeyCode::Tab => (
            "tab".to_string(),
            event.modifiers.contains(KeyModifiers::SHIFT),
        ),
        KeyCode::BackTab => ("backtab".to_string(), true),
        KeyCode::Backspace => ("backspace".to_string(), false),
        KeyCode::Delete => ("delete".to_string(), false),
        KeyCode::Insert => ("insert".to_string(), false),
        KeyCode::Up => ("up".to_string(), false),
        KeyCode::Down => ("down".to_string(), false),
        KeyCode::Left => ("left".to_string(), false),
        KeyCode::Right => ("right".to_string(), false),
        KeyCode::Home => ("home".to_string(), false),
        KeyCode::End => ("end".to_string(), false),
        KeyCode::PageUp => ("pageup".to_string(), false),
        KeyCode::PageDown => ("pagedown".to_string(), false),
        KeyCode::F(number) => (format!("f{number}"), false),
        other => (format!("{other:?}").to_ascii_lowercase(), false),
    }
}

#[derive(Debug, Clone)]
pub struct KeyBindings {
    bindings: HashMap<BindingAction, Vec<Chord>>,
}

impl Default for KeyBindings {
    fn default() -> Self {
        Self::defaults()
    }
}

impl KeyBindings {
    /// The defaults deliberately avoid Ctrl+A/E/K/U/W/Y and friends so the
    /// composer's textarea keeps its full emacs keymap. Function keys and Alt
    /// chords are unambiguous in almost every terminal.
    pub fn defaults() -> Self {
        let mut bindings = HashMap::new();
        let mut insert = |action: BindingAction, chords: &[&str]| {
            let parsed: Vec<Chord> = chords
                .iter()
                .filter_map(|value| Chord::parse(value))
                .collect();
            bindings.insert(action, parsed);
        };
        insert(BindingAction::Quit, &["ctrl+q"]);
        insert(BindingAction::Palette, &["ctrl+shift+p", "f2"]);
        insert(BindingAction::Models, &["ctrl+shift+o", "f3"]);
        insert(BindingAction::Sessions, &["ctrl+shift+s", "f4"]);
        insert(BindingAction::Search, &["ctrl+f", "f5"]);
        insert(BindingAction::History, &["alt+r"]);
        insert(BindingAction::Help, &["f1"]);
        insert(BindingAction::ToggleReasoning, &["alt+y"]);
        insert(BindingAction::CycleTheme, &["alt+t"]);
        insert(BindingAction::ExternalEditor, &["alt+g"]);
        insert(BindingAction::ToggleMouse, &["alt+m"]);
        insert(BindingAction::ExpandTool, &["alt+e"]);
        insert(BindingAction::CopyTool, &["alt+c"]);
        insert(BindingAction::OpenPager, &["alt+o"]);
        insert(BindingAction::NextTool, &["alt+down", "alt+j"]);
        insert(BindingAction::PrevTool, &["alt+up", "alt+k"]);
        insert(BindingAction::ScrollTop, &["alt+home"]);
        insert(BindingAction::ScrollBottom, &["alt+end"]);
        Self { bindings }
    }

    /// Load `~/.config/justcode/keybindings.json` and then a project-local
    /// `.justcode/keybindings.json`, which overrides the global file.
    pub fn load(cwd: &std::path::Path) -> Self {
        let mut bindings = Self::defaults();
        if let Some(dir) = crate::theme::config_dir() {
            bindings.merge_file(dir.join("keybindings.json"));
        }
        bindings.merge_file(cwd.join(".justcode").join("keybindings.json"));
        bindings
    }

    pub fn load_or_create(cwd: &std::path::Path) -> Self {
        if let Some(dir) = crate::theme::config_dir() {
            let path = dir.join("keybindings.json");
            if !path.exists() {
                let _ = std::fs::create_dir_all(&dir);
                let _ = std::fs::write(&path, format!("{}\n", Self::defaults().to_json()));
            }
        }
        Self::load(cwd)
    }

    pub fn to_json(&self) -> String {
        let mut object = serde_json::Map::new();
        for (action, chords) in &self.bindings {
            let values: Vec<Value> = chords
                .iter()
                .map(|chord| Value::String(chord_string(chord)))
                .collect();
            object.insert(action.name().to_string(), Value::Array(values));
        }
        serde_json::to_string_pretty(&Value::Object(object)).unwrap_or_else(|_| "{}".to_string())
    }

    fn merge_file(&mut self, path: PathBuf) {
        let Ok(raw) = std::fs::read_to_string(&path) else {
            return;
        };
        let Ok(value) = serde_json::from_str::<Value>(&raw) else {
            return;
        };
        let Some(object) = value.as_object() else {
            return;
        };
        for (name, value) in object {
            let Some(action) = BindingAction::from_name(name) else {
                continue;
            };
            let values: Vec<&str> = match value {
                Value::String(single) => vec![single.as_str()],
                Value::Array(items) => items.iter().filter_map(Value::as_str).collect(),
                _ => continue,
            };
            let chords: Vec<Chord> = values.into_iter().filter_map(Chord::parse).collect();
            if !chords.is_empty() {
                self.bindings.insert(action, chords);
            }
        }
    }

    pub fn action_for(&self, key: &KeyEvent) -> Option<BindingAction> {
        self.bindings.iter().find_map(|(action, chords)| {
            chords
                .iter()
                .any(|chord| chord.matches(key))
                .then_some(*action)
        })
    }

    pub fn chords(&self, action: BindingAction) -> Vec<String> {
        self.bindings
            .get(&action)
            .map(|chords| chords.iter().map(chord_string).collect())
            .unwrap_or_default()
    }
}

fn chord_string(chord: &Chord) -> String {
    let mut parts = Vec::new();
    if chord.ctrl {
        parts.push("ctrl".to_string());
    }
    if chord.alt {
        parts.push("alt".to_string());
    }
    if chord.shift {
        parts.push("shift".to_string());
    }
    parts.push(chord.key.clone());
    parts.join("+")
}

impl App {
    pub fn handle_key(&mut self, key: KeyEvent) -> Action {
        if key.kind != KeyEventKind::Press {
            return Action::None;
        }

        if self.search.is_some() {
            return self.handle_search_key(key);
        }

        if self.modal.is_some() {
            return self.handle_modal_key(key);
        }

        if let Some(permission) = self.pending_permission.clone() {
            self.modal = Some(Modal::Permission(permission));
            return Action::None;
        }

        if !matches!(key.code, KeyCode::Esc) {
            self.last_esc = None;
        }

        if let Some(action) = self.keybindings.action_for(&key) {
            return self.run_binding(action);
        }

        let ctrl = key.modifiers.contains(KeyModifiers::CONTROL);
        let alt = key.modifiers.contains(KeyModifiers::ALT);
        let shift = key.modifiers.contains(KeyModifiers::SHIFT);

        if ctrl && matches!(key.code, KeyCode::Char('c')) {
            if self.busy {
                return Action::Cancel;
            }
            if !self.composer_is_empty() {
                self.clear_composer();
            } else {
                self.should_quit = true;
                return Action::Quit;
            }
            return Action::None;
        }

        // Shift+Enter needs keyboard enhancement flags to be distinguishable
        // from plain Enter; main.rs enables them when the terminal supports it.
        if matches!(key.code, KeyCode::Enter) && shift {
            self.composer.insert_newline();
            return Action::None;
        }

        let mention_active = self.mention_query().is_some() && !self.mention_matches().is_empty();

        match key.code {
            KeyCode::BackTab => self.set_mode(self.next_mode()),
            KeyCode::Enter if alt => {
                if self.busy {
                    self.submit(true)
                } else {
                    self.composer.insert_newline();
                    Action::None
                }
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
                self.submit(false)
            }
            KeyCode::Esc => self.handle_escape(),
            KeyCode::PageUp => {
                self.scroll_up(10);
                Action::None
            }
            KeyCode::PageDown => {
                self.scroll_down(10);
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
                let typed_slash =
                    matches!(key.code, KeyCode::Char('/')) && self.composer_is_empty();
                self.composer.input(key);
                if typed_at && !self.files_loaded && !self.files_loading {
                    self.files_loading = true;
                    return self.new_request(RequestKind::Files, "files.list", json!({}));
                }
                if typed_slash {
                    self.slash_index = 0;
                }
                Action::None
            }
        }
    }

    fn handle_escape(&mut self) -> Action {
        if self.busy {
            self.pending_permission = None;
            if matches!(self.modal, Some(Modal::Permission(_))) {
                self.modal = None;
            }
            return Action::Cancel;
        }
        if !self.composer_is_empty() {
            self.clear_composer();
            self.last_esc = None;
            return Action::None;
        }
        let now = Instant::now();
        if self
            .last_esc
            .is_some_and(|last| now.duration_since(last) < Duration::from_millis(650))
        {
            self.last_esc = None;
            self.status.clear();
            return self.open_rewind();
        }
        self.last_esc = Some(now);
        self.status = "Press Esc again to open the rewind picker.".to_string();
        self.needs_redraw = true;
        Action::None
    }

    fn run_binding(&mut self, action: BindingAction) -> Action {
        match action {
            BindingAction::Quit => {
                self.should_quit = true;
                Action::Quit
            }
            BindingAction::Palette => {
                let items = self
                    .all_commands()
                    .into_iter()
                    .map(|command| {
                        PickerItem::new(command.name.clone(), command.name)
                            .description(command.description)
                    })
                    .collect();
                self.modal = Some(Modal::Picker(Picker::new(
                    PickerKind::Palette,
                    "commands",
                    items,
                )));
                Action::None
            }
            BindingAction::Models => self.open_models(),
            BindingAction::Sessions => self.open_sessions(),
            BindingAction::Search => {
                self.search = Some(SearchState::default());
                self.status = "search: type to find · Enter next · Esc close".to_string();
                self.needs_redraw = true;
                Action::None
            }
            BindingAction::History => {
                self.modal = Some(Modal::History);
                self.history_draft.clear();
                self.history_index = 0;
                Action::None
            }
            BindingAction::Help => {
                self.modal = Some(Modal::Help);
                Action::None
            }
            BindingAction::ToggleReasoning => {
                let enabled = !self.reasoning;
                self.reasoning = enabled;
                self.new_request(
                    RequestKind::Plain,
                    "reasoning.set",
                    json!({ "enabled": enabled }),
                )
            }
            BindingAction::CycleTheme => {
                let theme = self.theme.next();
                self.set_theme(theme);
                self.notice(NoticeKind::Info, format!("Theme: {}.", self.theme.name));
                Action::None
            }
            BindingAction::ExternalEditor => Action::ExternalEditor,
            BindingAction::ToggleMouse => {
                self.mouse_capture = !self.mouse_capture;
                let enabled = self.mouse_capture;
                self.notice(
                    NoticeKind::Info,
                    format!("Mouse capture {}.", if enabled { "on" } else { "off" }),
                );
                Action::SetMouse(enabled)
            }
            BindingAction::ExpandTool => {
                self.toggle_selected_tool();
                Action::None
            }
            BindingAction::CopyTool => self.copy_selected_tool(),
            BindingAction::OpenPager => self.pager_selected_tool(),
            BindingAction::NextTool => {
                self.select_relative_tool(true);
                Action::None
            }
            BindingAction::PrevTool => {
                self.select_relative_tool(false);
                Action::None
            }
            BindingAction::ScrollTop => {
                self.scroll_to_top();
                Action::None
            }
            BindingAction::ScrollBottom => {
                self.scroll_to_bottom();
                Action::None
            }
        }
    }

    fn handle_search_key(&mut self, key: KeyEvent) -> Action {
        let ctrl = key.modifiers.contains(KeyModifiers::CONTROL);
        match key.code {
            KeyCode::Esc => {
                self.search = None;
                self.status.clear();
                self.invalidate();
                Action::None
            }
            KeyCode::Enter => {
                let shift = key.modifiers.contains(KeyModifiers::SHIFT);
                self.search_next(!shift);
                Action::None
            }
            KeyCode::Down => {
                self.search_next(true);
                Action::None
            }
            KeyCode::Up => {
                self.search_next(false);
                Action::None
            }
            KeyCode::Backspace => {
                if let Some(search) = self.search.as_mut() {
                    search.query.pop();
                }
                self.refresh_search_matches();
                Action::None
            }
            KeyCode::Char(character) if !ctrl => {
                if let Some(search) = self.search.as_mut() {
                    search.query.push(character);
                }
                self.refresh_search_matches();
                Action::None
            }
            _ => Action::None,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_modifiers_and_aliases() {
        let chord = Chord::parse("Ctrl+Shift+P").unwrap();
        assert!(chord.ctrl);
        assert!(chord.shift);
        assert_eq!(chord.key, "p");
        assert_eq!(Chord::parse("escape").unwrap().key, "esc");
    }

    #[test]
    fn defaults_do_not_steal_emacs_keys() {
        let bindings = KeyBindings::defaults();
        for forbidden in ["ctrl+a", "ctrl+e", "ctrl+k", "ctrl+u", "ctrl+w", "ctrl+y"] {
            let chord = Chord::parse(forbidden).unwrap();
            assert!(
                !bindings
                    .bindings
                    .values()
                    .flatten()
                    .any(|candidate| candidate == &chord),
                "{forbidden} must stay available to the textarea"
            );
        }
    }

    #[test]
    fn project_bindings_override_defaults() {
        let dir = std::env::temp_dir().join(format!("justcode-keys-{}", std::process::id()));
        let project = dir.join(".justcode");
        std::fs::create_dir_all(&project).unwrap();
        std::fs::write(
            project.join("keybindings.json"),
            r#"{"palette": "ctrl+shift+k"}"#,
        )
        .unwrap();
        let bindings = KeyBindings::load(&dir);
        let event = KeyEvent::new(
            KeyCode::Char('K'),
            KeyModifiers::CONTROL | KeyModifiers::SHIFT,
        );
        assert_eq!(bindings.action_for(&event), Some(BindingAction::Palette));
        std::fs::remove_dir_all(&dir).ok();
    }
}
