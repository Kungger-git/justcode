use crate::fuzzy;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum PickerKind {
    Models,
    Sessions,
    Palette,
    Rewind,
    Effort,
    Theme,
    Mode,
}

#[derive(Debug, Clone)]
pub struct PickerItem {
    pub id: String,
    pub label: String,
    pub description: String,
    pub meta: String,
    pub current: bool,
    /// Extra action label shown in the footer, e.g. "fork".
    pub extra: Option<String>,
}

impl PickerItem {
    pub fn new(id: impl Into<String>, label: impl Into<String>) -> Self {
        Self {
            id: id.into(),
            label: label.into(),
            description: String::new(),
            meta: String::new(),
            current: false,
            extra: None,
        }
    }

    pub fn description(mut self, description: impl Into<String>) -> Self {
        self.description = description.into();
        self
    }

    pub fn meta(mut self, meta: impl Into<String>) -> Self {
        self.meta = meta.into();
        self
    }

    pub fn current(mut self, current: bool) -> Self {
        self.current = current;
        self
    }

    pub fn extra(mut self, extra: impl Into<String>) -> Self {
        self.extra = Some(extra.into());
        self
    }
}

#[derive(Debug, Clone)]
pub struct Picker {
    pub kind: PickerKind,
    pub title: String,
    pub items: Vec<PickerItem>,
    pub query: String,
    pub selected: usize,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum PickerOutcome {
    Selected(String),
    Fork(String),
    Cancelled,
}

impl Picker {
    pub fn new(kind: PickerKind, title: impl Into<String>, items: Vec<PickerItem>) -> Self {
        let selected = items.iter().position(|item| item.current).unwrap_or(0);
        Self {
            kind,
            title: title.into(),
            items,
            query: String::new(),
            selected,
        }
    }

    /// Indices into `items`, best match first. The picker is fuzzy, so typing
    /// "srcbt" finds "src/backend.rs" without a substring match.
    pub fn filtered(&self) -> Vec<usize> {
        if self.items.is_empty() {
            return Vec::new();
        }
        fuzzy::rank(&self.items, &self.query, |item| {
            if item.description.is_empty() {
                item.label.clone()
            } else {
                format!("{} {}", item.label, item.description)
            }
        })
    }

    pub fn selected_item(&self) -> Option<&PickerItem> {
        let filtered = self.filtered();
        if filtered.is_empty() {
            return None;
        }
        let index = self.selected.min(filtered.len() - 1);
        self.items.get(filtered[index])
    }

    pub fn clamp(&mut self) {
        let len = self.filtered().len();
        if len == 0 {
            self.selected = 0;
        } else {
            self.selected = self.selected.min(len - 1);
        }
    }

    pub fn move_by(&mut self, delta: isize) {
        let len = self.filtered().len();
        if len == 0 {
            self.selected = 0;
            return;
        }
        let current = self.selected.min(len - 1) as isize;
        self.selected = (current + delta).rem_euclid(len as isize) as usize;
    }

    pub fn push(&mut self, character: char) {
        self.query.push(character);
        self.selected = 0;
    }

    pub fn backspace(&mut self) {
        self.query.pop();
        self.selected = 0;
    }

    pub fn footer(&self) -> String {
        match self.kind {
            PickerKind::Sessions => {
                "Enter resume · Ctrl+F fork · ↑↓ move · type to filter · Esc close".to_string()
            }
            PickerKind::Models => "Enter select · ↑↓ move · type to filter · Esc close".to_string(),
            PickerKind::Rewind => "Enter rewind · ↑↓ move · type to filter · Esc close".to_string(),
            PickerKind::Palette => "Enter run · ↑↓ move · type to filter · Esc close".to_string(),
            PickerKind::Effort | PickerKind::Theme | PickerKind::Mode => {
                "Enter apply · ↑↓ move · type to filter · Esc close".to_string()
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn picker() -> Picker {
        Picker::new(
            PickerKind::Models,
            "models",
            vec![
                PickerItem::new("one", "first model"),
                PickerItem::new("two", "second model"),
            ],
        )
    }

    #[test]
    fn typing_filters_fuzzily() {
        let mut picker = picker();
        for character in "scnd".chars() {
            picker.push(character);
        }
        assert_eq!(picker.filtered(), vec![1]);
        assert_eq!(picker.selected_item().unwrap().id, "two");
    }

    #[test]
    fn movement_wraps_and_clamps() {
        let mut picker = picker();
        picker.move_by(-1);
        assert_eq!(picker.selected, 1);
        picker.move_by(1);
        assert_eq!(picker.selected, 0);
    }
}
