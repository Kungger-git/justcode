use std::path::PathBuf;

use ratatui::style::{Color, Modifier, Style};
use tui_markdown::{Options, StyleSheet};

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Theme {
    pub name: &'static str,
    pub bg: Color,
    pub panel: Color,
    pub fg: Color,
    pub dim: Color,
    pub accent: Color,
    pub accent2: Color,
    pub success: Color,
    pub warn: Color,
    pub error: Color,
    pub border: Color,
    pub border_focus: Color,
    pub user: Color,
    pub tool: Color,
    pub reasoning: Color,
    pub code_bg: Color,
    pub selection: Color,
}

const fn rgb(r: u8, g: u8, b: u8) -> Color {
    Color::Rgb(r, g, b)
}

impl Theme {
    pub const ALL: [Theme; 5] = [
        Self::JUSTCODE,
        Self::MIDNIGHT,
        Self::MONO,
        Self::LIGHT,
        Self::TERMINAL,
    ];

    pub const JUSTCODE: Theme = Theme {
        name: "justcode",
        bg: rgb(9, 12, 18),
        panel: rgb(15, 20, 29),
        fg: rgb(216, 222, 233),
        dim: rgb(92, 103, 120),
        accent: rgb(92, 200, 255),
        accent2: rgb(190, 149, 220),
        success: rgb(132, 214, 114),
        warn: rgb(230, 192, 123),
        error: rgb(240, 113, 120),
        border: rgb(42, 51, 64),
        border_focus: rgb(92, 200, 255),
        user: rgb(92, 200, 255),
        tool: rgb(190, 149, 220),
        reasoning: rgb(112, 128, 148),
        code_bg: rgb(18, 24, 34),
        selection: rgb(35, 48, 66),
    };

    pub const MIDNIGHT: Theme = Theme {
        name: "midnight",
        bg: rgb(12, 10, 24),
        panel: rgb(20, 17, 38),
        fg: rgb(220, 216, 240),
        dim: rgb(108, 102, 140),
        accent: rgb(130, 170, 255),
        accent2: rgb(240, 150, 200),
        success: rgb(130, 220, 160),
        warn: rgb(245, 200, 120),
        error: rgb(255, 120, 140),
        border: rgb(50, 44, 80),
        border_focus: rgb(160, 140, 255),
        user: rgb(130, 170, 255),
        tool: rgb(240, 150, 200),
        reasoning: rgb(128, 120, 160),
        code_bg: rgb(22, 18, 42),
        selection: rgb(40, 34, 72),
    };

    pub const MONO: Theme = Theme {
        name: "mono",
        bg: rgb(8, 8, 8),
        panel: rgb(18, 18, 18),
        fg: rgb(220, 220, 220),
        dim: rgb(110, 110, 110),
        accent: rgb(92, 200, 255),
        accent2: rgb(190, 149, 220),
        success: rgb(132, 214, 114),
        warn: rgb(230, 192, 123),
        error: rgb(240, 113, 120),
        border: rgb(55, 55, 55),
        border_focus: rgb(92, 200, 255),
        user: rgb(92, 200, 255),
        tool: rgb(190, 149, 220),
        reasoning: rgb(112, 128, 148),
        code_bg: rgb(24, 24, 24),
        selection: rgb(45, 45, 45),
    };

    /// A daylight palette with enough contrast for bright terminals.
    pub const LIGHT: Theme = Theme {
        name: "light",
        bg: rgb(250, 249, 246),
        panel: rgb(240, 238, 232),
        fg: rgb(38, 42, 51),
        dim: rgb(112, 116, 126),
        accent: rgb(30, 104, 190),
        accent2: rgb(126, 73, 173),
        success: rgb(29, 128, 72),
        warn: rgb(160, 104, 10),
        error: rgb(190, 47, 58),
        border: rgb(205, 202, 194),
        border_focus: rgb(30, 104, 190),
        user: rgb(30, 104, 190),
        tool: rgb(126, 73, 173),
        reasoning: rgb(125, 123, 115),
        code_bg: rgb(235, 232, 224),
        selection: rgb(218, 226, 240),
    };

    /// Leave colours to the terminal emulator. This is the safest theme for
    /// users who already theme their shell and want justcode to blend in.
    pub const TERMINAL: Theme = Theme {
        name: "terminal",
        bg: Color::Reset,
        panel: Color::Reset,
        fg: Color::Reset,
        dim: Color::DarkGray,
        accent: Color::Cyan,
        accent2: Color::Magenta,
        success: Color::Green,
        warn: Color::Yellow,
        error: Color::Red,
        border: Color::DarkGray,
        border_focus: Color::Cyan,
        user: Color::Cyan,
        tool: Color::Magenta,
        reasoning: Color::DarkGray,
        code_bg: Color::Reset,
        selection: Color::DarkGray,
    };

    pub fn from_name(name: &str) -> Option<Theme> {
        match name.trim().to_ascii_lowercase().as_str() {
            "justcode" | "dark" => Some(Self::JUSTCODE),
            "midnight" | "violet" => Some(Self::MIDNIGHT),
            "mono" | "monochrome" | "grayscale" | "default" => Some(Self::MONO),
            "light" | "day" | "paper" => Some(Self::LIGHT),
            "terminal" | "ansi" | "system" => Some(Self::TERMINAL),
            _ => None,
        }
    }

    pub fn description(self) -> &'static str {
        match self.name {
            "justcode" => "Default cool dark palette",
            "midnight" => "Violet-tinted dark palette",
            "mono" => "Neutral grayscale palette",
            "light" => "Light paper palette",
            "terminal" => "Use the terminal's own colours",
            _ => "",
        }
    }

    pub fn next(self) -> Theme {
        match self.name {
            "justcode" => Self::MIDNIGHT,
            "midnight" => Self::MONO,
            "mono" => Self::LIGHT,
            "light" => Self::TERMINAL,
            _ => Self::JUSTCODE,
        }
    }

    pub fn markdown_options(self) -> Options<MarkdownStyles> {
        Options::new(MarkdownStyles { theme: self })
    }

    pub fn text(self) -> Style {
        Style::default().fg(self.fg).bg(self.bg)
    }
}

/// `$XDG_CONFIG_HOME/justcode` or `~/.config/justcode`.
pub fn config_dir() -> Option<PathBuf> {
    if let Some(value) = std::env::var_os("XDG_CONFIG_HOME")
        && !value.is_empty()
    {
        return Some(PathBuf::from(value).join("justcode"));
    }
    std::env::var_os("HOME").map(|home| PathBuf::from(home).join(".config").join("justcode"))
}

fn config_path() -> Option<PathBuf> {
    config_dir().map(|dir| dir.join("config.json"))
}

/// Read the theme saved by a previous run. Unknown or malformed files are
/// ignored so a bad config can never stop the TUI from starting.
pub fn load_saved() -> Option<Theme> {
    let path = config_path()?;
    let raw = std::fs::read_to_string(path).ok()?;
    let value: serde_json::Value = serde_json::from_str(&raw).ok()?;
    value
        .get("theme")
        .and_then(serde_json::Value::as_str)
        .and_then(Theme::from_name)
}

/// Persist the chosen theme in `config.json`, preserving every other key.
pub fn save(theme: Theme) -> std::io::Result<()> {
    let Some(path) = config_path() else {
        return Ok(());
    };
    let mut value = std::fs::read_to_string(&path)
        .ok()
        .and_then(|raw| serde_json::from_str::<serde_json::Value>(&raw).ok())
        .unwrap_or_else(|| serde_json::json!({}));
    if !value.is_object() {
        value = serde_json::json!({});
    }
    if let Some(object) = value.as_object_mut() {
        object.insert(
            "theme".to_string(),
            serde_json::Value::String(theme.name.to_string()),
        );
    }
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent)?;
    }
    let encoded = serde_json::to_string_pretty(&value).unwrap_or_else(|_| "{}".to_string());
    std::fs::write(path, format!("{encoded}\n"))
}

#[derive(Clone)]
pub struct MarkdownStyles {
    pub theme: Theme,
}

impl StyleSheet for MarkdownStyles {
    fn heading(&self, level: u8) -> Style {
        let color = match level {
            1 => self.theme.accent,
            2 => self.theme.accent2,
            _ => self.theme.accent,
        };
        Style::default().fg(color).add_modifier(Modifier::BOLD)
    }

    fn code(&self) -> Style {
        Style::default().fg(self.theme.fg).bg(self.theme.code_bg)
    }

    fn link(&self) -> Style {
        Style::default()
            .fg(self.theme.accent)
            .add_modifier(Modifier::UNDERLINED)
    }

    fn blockquote(&self) -> Style {
        Style::default()
            .fg(self.theme.reasoning)
            .add_modifier(Modifier::ITALIC)
    }

    fn heading_marker(&self, _level: u8) -> &str {
        ""
    }

    fn code_block_fence(&self) -> &str {
        ""
    }

    fn list_marker(&self) -> Style {
        Style::default().fg(self.theme.accent)
    }

    fn table_header(&self) -> Style {
        Style::default()
            .fg(self.theme.accent2)
            .add_modifier(Modifier::BOLD)
    }

    fn table_border(&self) -> Style {
        Style::default().fg(self.theme.border)
    }

    fn html(&self) -> Style {
        Style::default().fg(self.theme.dim)
    }

    fn math_inline(&self) -> Style {
        Style::default()
            .fg(self.theme.accent2)
            .add_modifier(Modifier::ITALIC)
    }

    fn math_display(&self) -> Style {
        Style::default().fg(self.theme.accent2)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn default_alias_selects_mono() {
        assert_eq!(Theme::from_name("default"), Some(Theme::MONO));
        assert_eq!(Theme::from_name("monochrome"), Some(Theme::MONO));
    }

    #[test]
    fn cycling_from_mono_reaches_light() {
        assert_eq!(Theme::MONO.next(), Theme::LIGHT);
        assert_eq!(Theme::LIGHT.next(), Theme::TERMINAL);
        assert_eq!(Theme::TERMINAL.next(), Theme::JUSTCODE);
    }

    #[test]
    fn light_and_terminal_are_available() {
        assert_eq!(Theme::from_name("light"), Some(Theme::LIGHT));
        assert_eq!(Theme::from_name("ansi"), Some(Theme::TERMINAL));
        assert_eq!(Theme::TERMINAL.bg, Color::Reset);
    }

    #[test]
    fn cycle_visits_every_theme() {
        let mut theme = Theme::JUSTCODE;
        let mut seen = Vec::new();
        for _ in 0..5 {
            seen.push(theme.name);
            theme = theme.next();
        }
        assert_eq!(theme, Theme::JUSTCODE);
        assert_eq!(
            seen,
            vec!["justcode", "midnight", "mono", "light", "terminal"]
        );
    }
}
