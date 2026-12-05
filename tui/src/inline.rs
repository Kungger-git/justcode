use anyhow::Result;
use ratatui::DefaultTerminal;
use ratatui::text::Line;
use ratatui::widgets::{Paragraph, Widget, Wrap};

use crate::app::App;
use crate::ui;

/// Tracks which transcript entries have already been written above the inline
/// viewport so they become ordinary terminal scrollback.
pub struct InlineState {
    printed: usize,
    width: u16,
    generation: u64,
}

impl Default for InlineState {
    fn default() -> Self {
        Self::new()
    }
}

impl InlineState {
    pub fn new() -> Self {
        Self {
            printed: 0,
            width: 0,
            generation: 0,
        }
    }

    /// Flush newly finalized entries into the terminal's scrollback.
    pub fn flush(&mut self, terminal: &mut DefaultTerminal, app: &mut App) -> Result<()> {
        if self.generation != app.transcript_generation {
            self.generation = app.transcript_generation;
            self.printed = 0;
        }
        let size = terminal.size()?;
        let width = size.width.saturating_sub(4);
        if width == 0 {
            return Ok(());
        }
        ui::ensure_cache(app, width, size.height as usize);
        if self.width != width {
            // Re-wrapped lines cannot be rewritten above the viewport. Treat
            // everything as printed after a resize to avoid duplicate output.
            self.width = width;
            self.printed = ui::finalized_count(app);
            return Ok(());
        }
        let finalized = ui::finalized_count(app);
        if finalized <= self.printed {
            return Ok(());
        }
        let mut lines: Vec<Line<'static>> = Vec::new();
        for entry in app.entry_cache.iter().take(finalized).skip(self.printed) {
            lines.extend(entry.lines.iter().cloned());
        }
        self.printed = finalized;
        if lines.is_empty() {
            return Ok(());
        }
        let height = lines.len() as u16;
        terminal.insert_before(height, |buf| {
            Paragraph::new(lines)
                .style(app.theme.text())
                .wrap(Wrap { trim: false })
                .render(buf.area, buf);
        })?;
        Ok(())
    }

    /// Reset tracking when the transcript is replaced (new/loaded session).
    pub fn reset(&mut self) {
        self.printed = 0;
        self.width = 0;
        self.generation = 0;
    }
}
