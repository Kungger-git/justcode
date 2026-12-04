use super::*;
use crate::fuzzy;

impl App {
    pub fn composer_text(&self) -> String {
        self.composer.lines().join("\n")
    }

    pub fn composer_is_empty(&self) -> bool {
        self.composer_text().trim().is_empty()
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
        self.history_pos = None;
    }

    pub fn clear_composer(&mut self) {
        self.composer.clear();
        self.pastes.clear();
        self.history_pos = None;
        self.history_draft.clear();
    }

    /// Insert a paste. Very large pastes become removable chips so they cannot
    /// make the composer unusable.
    pub fn handle_paste(&mut self, text: &str) -> Action {
        if self.modal.is_some() || self.search.is_some() {
            return Action::None;
        }
        let normalized = text.replace("\r\n", "\n").replace('\r', "\n");
        let lines = normalized.lines().count();
        if lines > 6 || normalized.len() > 400 {
            self.next_paste += 1;
            let chip = PasteChip {
                id: self.next_paste,
                text: normalized,
                lines,
            };
            let marker = chip.marker();
            self.pastes.push(chip);
            self.composer.insert_str(marker);
            Action::None
        } else {
            self.composer.insert_str(normalized);
            Action::None
        }
    }

    /// Replace paste markers in `text` with their original contents.
    pub fn expand_pastes(&self, text: &str) -> String {
        let mut expanded = text.to_string();
        for chip in &self.pastes {
            expanded = expanded.replace(&chip.marker(), &chip.text);
        }
        expanded
    }

    pub(crate) fn clear_after_submit(&mut self) {
        self.composer.clear();
        self.pastes.clear();
        self.history_pos = None;
        self.history_draft.clear();
    }

    pub(crate) fn push_history(&mut self, text: String) {
        self.history.push(text);
        if self.history.len() > 200 {
            self.history.remove(0);
        }
        self.history_pos = None;
        self.history_draft.clear();
    }

    /// The `@file` token currently being typed, if any.
    pub fn mention_query(&self) -> Option<String> {
        let text = self.composer_text();
        let last = text.split(char::is_whitespace).next_back().unwrap_or("");
        last.strip_prefix('@').map(|query| query.to_string())
    }

    pub fn mention_matches(&self) -> Vec<String> {
        let text = self.composer_text();
        let Some(query) = self.mention_query() else {
            return Vec::new();
        };
        if self.files.is_empty() {
            return Vec::new();
        }
        if let Some((cached, items)) = self.mention_cache.borrow().as_ref()
            && cached == &text
        {
            return items.clone();
        }
        let ranked = fuzzy::rank(&self.files, &query, |file| file.clone());
        let items: Vec<String> = ranked
            .into_iter()
            .take(10)
            .map(|index| self.files[index].clone())
            .collect();
        *self.mention_cache.borrow_mut() = Some((text, items.clone()));
        items
    }

    pub(crate) fn complete_mention(&mut self) {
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

    pub(crate) fn history_previous(&mut self) {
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

    pub(crate) fn history_next(&mut self) {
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
}
