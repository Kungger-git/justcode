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
        accent: rgb(245, 245, 245),
        accent2: rgb(190, 190, 190),
        success: rgb(220, 220, 220),
        warn: rgb(200, 200, 200),
        error: rgb(255, 255, 255),
        border: rgb(55, 55, 55),
        border_focus: rgb(200, 200, 200),
        user: rgb(240, 240, 240),
        tool: rgb(180, 180, 180),
        reasoning: rgb(120, 120, 120),
        code_bg: rgb(24, 24, 24),
        selection: rgb(45, 45, 45),
    };

    pub fn from_name(name: &str) -> Option<Theme> {
        match name.trim().to_ascii_lowercase().as_str() {
            "justcode" | "dark" => Some(Self::JUSTCODE),
            "midnight" | "violet" => Some(Self::MIDNIGHT),
            "mono" | "monochrome" | "grayscale" | "default" => Some(Self::MONO),
            _ => None,
        }
    }

    pub fn next(self) -> Theme {
        match self.name {
            "justcode" => Self::MIDNIGHT,
            "midnight" => Self::MONO,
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
    fn cycling_from_mono_reaches_justcode() {
        assert_eq!(Theme::MONO.next(), Theme::JUSTCODE);
    }
}
