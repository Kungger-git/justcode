use ratatui::Frame;
use ratatui::layout::{Alignment, Constraint, Layout, Rect};
use ratatui::style::{Modifier, Style};
use ratatui::text::{Line, Span, Text};
use ratatui::widgets::{
    Block, BorderType, Clear, Paragraph, Scrollbar, ScrollbarOrientation, ScrollbarState, Wrap,
};

use crate::app::{App, Connection, Entry, Modal, Mode, NoticeKind, ToolCard, Usage, VERSION};
use crate::theme::Theme;

pub fn draw(frame: &mut Frame, app: &mut App) {
    let area = frame.area();
    let theme = app.theme;
    frame.render_widget(
        Block::default().style(Style::default().bg(theme.bg).fg(theme.fg)),
        area,
    );

    if area.height < 8 || area.width < 30 {
        let paragraph =
            Paragraph::new("Terminal is too small for justcode.\nResize to at least 30x8.")
                .style(theme.text())
                .wrap(Wrap { trim: true });
        frame.render_widget(paragraph, area);
        return;
    }

    let composer_height = composer_height(app);
    let chunks = Layout::vertical([
        Constraint::Length(1),
        Constraint::Length(1),
        Constraint::Min(3),
        Constraint::Length(composer_height),
        Constraint::Length(1),
    ])
    .split(area);

    draw_header(frame, app, chunks[0], chunks[1]);
    draw_transcript(frame, app, chunks[2]);
    draw_composer(frame, app, chunks[3]);
    draw_status(frame, app, chunks[4]);

    if !app.slash_matches().is_empty() {
        draw_slash_popup(frame, app, chunks[2]);
    } else if app.mention_query().is_some() && !app.mention_matches().is_empty() {
        draw_mention_popup(frame, app, chunks[2]);
    }

    match app.modal.clone() {
        Some(Modal::Permission(permission)) => draw_permission(frame, app, permission),
        Some(Modal::Models) => draw_models(frame, app),
        Some(Modal::Sessions) => draw_sessions(frame, app),
        Some(Modal::Help) => draw_help(frame, app),
        Some(Modal::Palette) => draw_palette(frame, app),
        Some(Modal::History) => draw_history(frame, app),
        None => {}
    }
}

fn composer_height(app: &App) -> u16 {
    let lines = app.composer.lines().len() as u16;
    (lines + 2).clamp(3, 10)
}

fn draw_header(frame: &mut Frame, app: &App, area: Rect, rule: Rect) {
    let theme = app.theme;
    if area.height == 0 {
        return;
    }
    let right_width = 24.min(area.width / 2);
    let chunks =
        Layout::horizontal([Constraint::Min(10), Constraint::Length(right_width)]).split(area);

    let title = app.session.title.trim();
    let mut left = vec![
        Span::styled(
            "justcode",
            Style::default()
                .fg(theme.accent)
                .add_modifier(Modifier::BOLD),
        ),
        Span::styled(format!(" v{VERSION}"), Style::default().fg(theme.dim)),
        Span::styled("   ", Style::default()),
    ];
    if !app.model.is_empty() {
        left.push(Span::styled(
            app.model.clone(),
            Style::default()
                .fg(theme.accent2)
                .add_modifier(Modifier::BOLD),
        ));
    }
    let endpoint = short_endpoint(&app.endpoint);
    if !endpoint.is_empty() {
        left.push(Span::styled(
            format!("  ·  {endpoint}"),
            Style::default().fg(theme.dim),
        ));
    }
    if !title.is_empty() {
        left.push(Span::styled(
            format!("  ·  {title}"),
            Style::default().fg(theme.dim),
        ));
    }
    frame.render_widget(
        Paragraph::new(Line::from(left)).style(theme.text()),
        chunks[0],
    );

    let (dot, color) = match app.connection {
        Connection::Online => ("●", theme.success),
        Connection::Checking => ("●", theme.warn),
        Connection::Offline => ("●", theme.error),
        Connection::Unknown => ("○", theme.dim),
    };
    let mut right = vec![
        Span::styled(format!("{dot} "), Style::default().fg(color)),
        Span::styled(app.connection.label(), Style::default().fg(color)),
    ];
    if !app.api_key {
        right.push(Span::styled("  no key", Style::default().fg(theme.dim)));
    }
    frame.render_widget(
        Paragraph::new(Line::from(right))
            .alignment(Alignment::Right)
            .style(theme.text()),
        chunks[1],
    );

    let rule_line: String = "─".repeat(rule.width as usize);
    frame.render_widget(
        Paragraph::new(rule_line).style(Style::default().fg(theme.border)),
        rule,
    );
}

fn draw_transcript(frame: &mut Frame, app: &mut App, area: Rect) {
    let theme = app.theme;
    if area.height == 0 || area.width < 8 {
        return;
    }
    let view = Rect {
        x: area.x + 2,
        y: area.y,
        width: area.width.saturating_sub(4),
        height: area.height,
    };
    if view.width == 0 {
        return;
    }

    if app.cache_dirty || app.cache_width != view.width {
        app.cache = build_transcript(app, view.width);
        app.cache_width = view.width;
        app.cache_dirty = false;
    }

    if app.cache.is_empty() {
        app.max_scroll = 0;
        let hint = Paragraph::new(vec![
            Line::from(""),
            Line::from(vec![
                Span::styled("  Welcome to ", Style::default().fg(theme.dim)),
                Span::styled(
                    "justcode",
                    Style::default()
                        .fg(theme.accent)
                        .add_modifier(Modifier::BOLD),
                ),
                Span::styled(".", Style::default().fg(theme.dim)),
            ]),
            Line::from(""),
            Line::from(Span::styled(
                "  Ask for a change, or type / for commands.",
                Style::default().fg(theme.dim),
            )),
        ])
        .style(theme.text())
        .wrap(Wrap { trim: false });
        frame.render_widget(hint, view);
        return;
    }

    let paragraph = Paragraph::new(Text::from(app.cache.clone()))
        .style(theme.text())
        .wrap(Wrap { trim: false });
    let total = paragraph.line_count(view.width);
    let max_scroll = total.saturating_sub(view.height as usize);
    app.max_scroll = max_scroll.min(u16::MAX as usize) as u16;
    let scroll = app
        .max_scroll
        .saturating_sub(app.scroll.min(app.max_scroll));
    let paragraph = paragraph.scroll((scroll, 0));
    frame.render_widget(paragraph, view);

    if app.max_scroll > 0 {
        let mut state = ScrollbarState::new(app.max_scroll as usize).position(scroll as usize);
        let scrollbar = Scrollbar::new(ScrollbarOrientation::VerticalRight)
            .begin_symbol(None)
            .end_symbol(None)
            .track_symbol(Some("│"))
            .thumb_symbol("█")
            .style(Style::default().fg(theme.border))
            .thumb_style(Style::default().fg(theme.dim));
        frame.render_stateful_widget(
            scrollbar,
            Rect {
                x: area.x,
                y: area.y + 1,
                width: area.width,
                height: area.height.saturating_sub(2),
            },
            &mut state,
        );
    }
}

fn build_transcript(app: &App, width: u16) -> Vec<Line<'static>> {
    let theme = app.theme;
    let mut lines: Vec<Line<'static>> = Vec::new();
    let last_index = app.entries.len().saturating_sub(1);

    for (index, entry) in app.entries.iter().enumerate() {
        match entry {
            Entry::User(text) => {
                lines.push(Line::from(""));
                push_prefixed(&mut lines, "❯ ", theme.user, text, theme.fg, true);
                lines.push(Line::from(""));
            }
            Entry::Assistant(text) => {
                let options = theme.markdown_options().table_width(width.max(20));
                let rendered = tui_markdown::from_str_with_options(text, &options);
                let mut owned: Vec<Line<'static>> =
                    rendered.lines.into_iter().map(owned_line).collect();
                if app.busy && index == last_index {
                    if let Some(last) = owned.last_mut() {
                        last.spans
                            .push(Span::styled("▊", Style::default().fg(theme.accent)));
                    } else {
                        owned.push(Line::from(Span::styled(
                            "▊",
                            Style::default().fg(theme.accent),
                        )));
                    }
                }
                lines.extend(owned);
                lines.push(Line::from(""));
            }
            Entry::Reasoning(text) => {
                if !app.reasoning {
                    continue;
                }
                push_prefixed(
                    &mut lines,
                    "· ",
                    theme.reasoning,
                    text,
                    theme.reasoning,
                    false,
                );
                lines.push(Line::from(""));
            }
            Entry::Tool(card) => {
                lines.push(Line::from(""));
                push_tool(&mut lines, card, app, theme);
                lines.push(Line::from(""));
            }
            Entry::Notice { kind, text } => {
                let (icon, color) = match kind {
                    NoticeKind::Info => ("·", theme.dim),
                    NoticeKind::Success => ("✓", theme.success),
                    NoticeKind::Warn => ("!", theme.warn),
                    NoticeKind::Error => ("✗", theme.error),
                };
                push_prefixed(&mut lines, &format!("{icon} "), color, text, color, false);
            }
        }
    }
    lines
}

fn push_prefixed(
    lines: &mut Vec<Line<'static>>,
    prefix: &str,
    prefix_color: ratatui::style::Color,
    text: &str,
    body: ratatui::style::Color,
    bold_first: bool,
) {
    if text.is_empty() {
        lines.push(Line::from(Span::styled(
            prefix.to_string(),
            Style::default().fg(prefix_color),
        )));
        return;
    }
    for (index, raw) in text.split('\n').enumerate() {
        let marker = if index == 0 {
            prefix.to_string()
        } else {
            " ".repeat(prefix.chars().count())
        };
        let mut spans = vec![Span::styled(marker, Style::default().fg(prefix_color))];
        let mut style = Style::default().fg(body);
        if bold_first && index == 0 {
            style = style.add_modifier(Modifier::BOLD);
        }
        spans.push(Span::styled(raw.to_string(), style));
        lines.push(Line::from(spans));
    }
}

fn push_tool(lines: &mut Vec<Line<'static>>, card: &ToolCard, app: &App, theme: Theme) {
    let (icon, color) = if card.output.is_none() {
        (spinner(app.spinner), theme.accent)
    } else if card.is_error {
        ("✗", theme.error)
    } else {
        ("✓", theme.success)
    };
    let arrow = if card.expanded { "▾" } else { "▸" };
    let mut title = vec![
        Span::styled(format!("{arrow} "), Style::default().fg(theme.dim)),
        Span::styled(format!("{icon} "), Style::default().fg(color)),
        Span::styled(
            card.name.clone(),
            Style::default().fg(theme.tool).add_modifier(Modifier::BOLD),
        ),
    ];
    if !card.summary.is_empty() {
        title.push(Span::styled(
            format!("  {}", first_line(&card.summary, 100)),
            Style::default().fg(theme.dim),
        ));
    }
    if card.output.is_some() && card.duration_ms > 0 {
        title.push(Span::styled(
            format!("  ·  {}", format_duration(card.duration_ms)),
            Style::default().fg(theme.dim),
        ));
    }
    lines.push(Line::from(title));

    if let Some(output) = &card.output {
        let limit = if card.expanded { 160 } else { 8 };
        let diff_output = matches!(card.name.as_str(), "edit" | "multiedit");
        let mut rendered = 0usize;
        for raw in output.lines() {
            if rendered >= limit {
                break;
            }
            let style = if diff_output {
                diff_style(raw, theme)
            } else {
                None
            };
            if let Some(style) = style {
                let text = replace_tabs(raw);
                lines.push(Line::from(vec![
                    Span::styled("  │ ", Style::default().fg(theme.border)),
                    Span::styled(text, style),
                ]));
            } else {
                let text = replace_tabs(raw);
                let color = if card.is_error { theme.error } else { theme.fg };
                lines.push(Line::from(vec![
                    Span::styled("  │ ", Style::default().fg(theme.border)),
                    Span::styled(text, Style::default().fg(color)),
                ]));
            }
            rendered += 1;
        }
        let total = output.lines().count();
        if total > rendered {
            lines.push(Line::from(vec![
                Span::styled("  │ ", Style::default().fg(theme.border)),
                Span::styled(
                    format!("… {} more lines  (Ctrl+E to expand)", total - rendered),
                    Style::default()
                        .fg(theme.dim)
                        .add_modifier(Modifier::ITALIC),
                ),
            ]));
        }
    }
}

fn diff_style(raw: &str, theme: Theme) -> Option<Style> {
    let first = raw.chars().next()?;
    match first {
        '+' => Some(Style::default().fg(theme.success)),
        '-' => Some(Style::default().fg(theme.error)),
        '@' => Some(Style::default().fg(theme.accent2)),
        '\\' => Some(Style::default().fg(theme.dim)),
        _ if raw.starts_with("diff ") => Some(
            Style::default()
                .fg(theme.accent)
                .add_modifier(Modifier::BOLD),
        ),
        _ => None,
    }
}

fn draw_composer(frame: &mut Frame, app: &mut App, area: Rect) {
    let theme = app.theme;
    let focused = app.modal.is_none();
    let border = if focused {
        theme.border_focus
    } else {
        theme.border
    };
    let title = if app.busy { " working " } else { " message " };
    app.composer.set_block(
        Block::bordered()
            .border_type(BorderType::Rounded)
            .border_style(Style::default().fg(border))
            .title(Line::from(Span::styled(
                title,
                Style::default().fg(if app.busy { theme.warn } else { theme.dim }),
            ))),
    );
    app.composer
        .set_cursor_style(Style::default().fg(theme.bg).bg(if focused {
            theme.accent
        } else {
            theme.dim
        }));
    let view = area;
    frame.render_widget(&app.composer, view);
}

fn draw_status(frame: &mut Frame, app: &App, area: Rect) {
    let theme = app.theme;
    if area.height == 0 {
        return;
    }
    let right_width = 66.min(area.width);
    let chunks =
        Layout::horizontal([Constraint::Min(10), Constraint::Length(right_width)]).split(area);

    let mut left: Vec<Span<'static>> = Vec::new();
    let mode_color = match app.mode {
        Mode::Plan => theme.warn,
        Mode::Build => theme.success,
    };
    let mode_label = format!(" {} ", app.mode.label());
    left.push(Span::styled(
        mode_label,
        Style::default()
            .fg(theme.bg)
            .bg(mode_color)
            .add_modifier(Modifier::BOLD),
    ));
    left.push(Span::raw(" "));
    if app.yolo {
        left.push(Span::styled(
            " YOLO ",
            Style::default()
                .fg(theme.bg)
                .bg(theme.error)
                .add_modifier(Modifier::BOLD),
        ));
        left.push(Span::raw(" "));
    }
    if app.reasoning {
        left.push(Span::styled(
            " REASONING ",
            Style::default().fg(theme.bg).bg(theme.accent2),
        ));
        left.push(Span::raw(" "));
    }
    if let Some(effort) = app.reasoning_effort.as_deref() {
        left.push(Span::styled(
            format!(" THINK:{} ", effort.to_ascii_uppercase()),
            Style::default().fg(theme.bg).bg(theme.accent),
        ));
        left.push(Span::raw(" "));
    }
    if app.busy {
        left.push(Span::styled(
            format!("{} ", spinner(app.spinner)),
            Style::default().fg(theme.accent),
        ));
        left.push(Span::styled(
            if app.status.is_empty() {
                "working…".to_string()
            } else {
                app.status.clone()
            },
            Style::default().fg(theme.fg),
        ));
    } else if !app.status.is_empty() {
        left.push(Span::styled(
            app.status.clone(),
            Style::default().fg(theme.dim),
        ));
    } else {
        left.push(Span::styled("ready", Style::default().fg(theme.dim)));
    }
    if let Some(note) = &app.connection_note
        && app.connection == Connection::Offline
    {
        left.push(Span::styled(
            format!("  ({})", first_line(note, 60)),
            Style::default().fg(theme.error),
        ));
    }
    if let Some(branch) = &app.git_branch {
        left.push(Span::styled(
            format!("  {branch}{}", if app.git_dirty { "*" } else { "" }),
            Style::default().fg(theme.accent2),
        ));
    }
    if !app.busy {
        left.push(Span::styled(
            "  Ctrl+K · Ctrl+R · Ctrl+G",
            Style::default().fg(theme.border),
        ));
    }
    frame.render_widget(
        Paragraph::new(Line::from(left)).style(theme.text()),
        chunks[0],
    );

    let right = usage_line(&app.usage, theme);
    frame.render_widget(
        Paragraph::new(Line::from(right))
            .alignment(Alignment::Right)
            .style(theme.text()),
        chunks[1],
    );
}

fn usage_line(usage: &Usage, theme: Theme) -> Vec<Span<'static>> {
    let mut spans = Vec::new();
    if usage.messages > 0 {
        spans.push(Span::styled(
            format!("{} msg  ", usage.messages),
            Style::default().fg(theme.dim),
        ));
    }
    if usage.input_tokens > 0 || usage.output_tokens > 0 {
        spans.push(Span::styled(
            format!(
                "↑{}  ↓{}  ",
                short_tokens(usage.input_tokens),
                short_tokens(usage.output_tokens)
            ),
            Style::default().fg(theme.dim),
        ));
    }
    if usage.context_window > 0 {
        let percent =
            ((usage.estimated as f64 / usage.context_window as f64) * 100.0).clamp(0.0, 100.0);
        let color = if percent >= 90.0 {
            theme.error
        } else if percent >= 70.0 {
            theme.warn
        } else {
            theme.success
        };
        let width = 10;
        let filled = ((percent / 100.0) * width as f64).round() as usize;
        let bar: String = (0..width)
            .map(|index| if index < filled { '▰' } else { '▱' })
            .collect();
        spans.push(Span::styled(bar, Style::default().fg(color)));
        spans.push(Span::styled(
            format!(
                " {:>3.0}%  {}/{}",
                percent,
                short_tokens(usage.estimated),
                short_tokens(usage.context_window)
            ),
            Style::default().fg(theme.dim),
        ));
    }
    if usage.cost > 0.0 {
        let cost = if usage.cost < 0.01 {
            format!("  ${:.4}", usage.cost)
        } else {
            format!("  ${:.2}", usage.cost)
        };
        spans.push(Span::styled(cost, Style::default().fg(theme.accent2)));
    }
    spans
}

fn draw_slash_popup(frame: &mut Frame, app: &App, area: Rect) {
    let matches = app.slash_matches();
    if matches.is_empty() {
        return;
    }
    let theme = app.theme;
    let height = (matches.len() as u16 + 2)
        .min(area.height.saturating_sub(2).max(3))
        .min(10);
    let width = 64.min(area.width.saturating_sub(4)).max(24);
    let popup = Rect {
        x: area.x + 2,
        y: area.y + area.height.saturating_sub(height),
        width,
        height,
    };
    frame.render_widget(Clear, popup);
    let block = Block::bordered()
        .border_type(BorderType::Rounded)
        .border_style(Style::default().fg(theme.border))
        .title(Line::from(Span::styled(
            " commands ",
            Style::default().fg(theme.dim),
        )))
        .style(Style::default().bg(theme.panel));
    let inner = block.inner(popup);
    frame.render_widget(block, popup);

    let max_items = inner.height as usize;
    let start = if app.slash_index >= max_items {
        app.slash_index + 1 - max_items
    } else {
        0
    };
    let mut lines: Vec<Line<'static>> = Vec::new();
    for (index, item) in matches.iter().enumerate().skip(start).take(max_items) {
        let selected = index == app.slash_index.min(matches.len().saturating_sub(1));
        let style = if selected {
            Style::default().fg(theme.bg).bg(theme.accent)
        } else {
            Style::default().fg(theme.fg)
        };
        let mut spans = vec![Span::styled(
            format!(" {:<16} ", item.name),
            style.add_modifier(if selected {
                Modifier::BOLD
            } else {
                Modifier::empty()
            }),
        )];
        spans.push(Span::styled(
            item.description.clone(),
            if selected {
                Style::default().fg(theme.bg).bg(theme.accent)
            } else {
                Style::default().fg(theme.dim)
            },
        ));
        lines.push(Line::from(spans));
    }
    frame.render_widget(
        Paragraph::new(lines)
            .style(Style::default().bg(theme.panel))
            .wrap(Wrap { trim: false }),
        inner,
    );
}

fn draw_mention_popup(frame: &mut Frame, app: &App, area: Rect) {
    let matches = app.mention_matches();
    if matches.is_empty() {
        return;
    }
    let theme = app.theme;
    let height = (matches.len() as u16 + 2)
        .min(area.height.saturating_sub(2).max(3))
        .min(12);
    let width = 72.min(area.width.saturating_sub(4)).max(24);
    let popup = Rect {
        x: area.x + 2,
        y: area.y + area.height.saturating_sub(height),
        width,
        height,
    };
    frame.render_widget(Clear, popup);
    let block = Block::bordered()
        .border_type(BorderType::Rounded)
        .border_style(Style::default().fg(theme.border))
        .title(Line::from(Span::styled(
            " files ",
            Style::default().fg(theme.dim),
        )))
        .style(Style::default().bg(theme.panel));
    let inner = block.inner(popup);
    frame.render_widget(block, popup);

    let max_items = inner.height as usize;
    let start = if app.mention_index >= max_items {
        app.mention_index + 1 - max_items
    } else {
        0
    };
    let mut lines: Vec<Line<'static>> = Vec::new();
    for (index, file) in matches.iter().enumerate().skip(start).take(max_items) {
        let selected = index == app.mention_index.min(matches.len().saturating_sub(1));
        let style = if selected {
            Style::default().fg(theme.bg).bg(theme.accent)
        } else {
            Style::default().fg(theme.fg)
        };
        lines.push(Line::from(vec![
            Span::styled(if selected { " ▸ " } else { "   " }, style),
            Span::styled(file.clone(), style.add_modifier(Modifier::BOLD)),
        ]));
    }
    frame.render_widget(
        Paragraph::new(lines).style(Style::default().bg(theme.panel)),
        inner,
    );
}

fn modal_area(frame: &Frame, width: u16, height: u16) -> Rect {
    let area = frame.area();
    // Stay below the header and above the composer/status bar.
    let available = Rect {
        x: area.x,
        y: area.y.saturating_add(2),
        width: area.width,
        height: area.height.saturating_sub(6),
    };
    let width = width.min(available.width.saturating_sub(2)).max(20);
    let height = height.min(available.height).max(8);
    Rect {
        x: available.x + (available.width.saturating_sub(width)) / 2,
        y: available.y + (available.height.saturating_sub(height)) / 2,
        width,
        height,
    }
}

fn modal_block(theme: Theme, title: &str, footer: &str) -> Block<'static> {
    Block::bordered()
        .border_type(BorderType::Rounded)
        .border_style(Style::default().fg(theme.accent))
        .style(Style::default().bg(theme.panel).fg(theme.fg))
        .title(Line::from(Span::styled(
            format!(" {title} "),
            Style::default()
                .fg(theme.accent)
                .add_modifier(Modifier::BOLD),
        )))
        .title_bottom(Line::from(Span::styled(
            format!(" {footer} "),
            Style::default().fg(theme.dim),
        )))
}

fn draw_permission(frame: &mut Frame, app: &App, permission: crate::app::Permission) {
    let theme = app.theme;
    let area = modal_area(frame, 92, 27);
    frame.render_widget(Clear, area);
    let block = modal_block(
        theme,
        "permission required",
        "y once · a always this session · n deny · Esc deny",
    );
    let inner = block.inner(area);
    frame.render_widget(block, area);

    let chunks = Layout::vertical([
        Constraint::Length(1),
        Constraint::Min(4),
        Constraint::Length(3),
    ])
    .split(inner);

    let tool_line = vec![
        Span::styled("  tool   ", Style::default().fg(theme.dim)),
        Span::styled(
            permission.tool.clone(),
            Style::default().fg(theme.tool).add_modifier(Modifier::BOLD),
        ),
        Span::styled(
            format!("   {}", first_line(&permission.summary, 90)),
            Style::default().fg(theme.fg),
        ),
    ];
    frame.render_widget(
        Paragraph::new(Line::from(tool_line)).wrap(Wrap { trim: false }),
        chunks[0],
    );

    let preview_block = Block::bordered()
        .border_type(BorderType::Rounded)
        .border_style(Style::default().fg(theme.border))
        .title(Line::from(Span::styled(
            " preview ",
            Style::default().fg(theme.dim),
        )));
    let preview_inner = preview_block.inner(chunks[1]);
    frame.render_widget(preview_block, chunks[1]);
    let preview = permission.preview.clone().unwrap_or_else(|| {
        if let Some(command) = permission
            .args
            .get("command")
            .and_then(|value| value.as_str())
        {
            format!("$ {command}")
        } else {
            String::from("(no preview available)")
        }
    });
    let diff_preview = matches!(permission.tool.as_str(), "edit" | "multiedit" | "write");
    let mut lines: Vec<Line<'static>> = Vec::new();
    for raw in preview.lines().take(400) {
        let style = if diff_preview {
            diff_style(raw, theme).unwrap_or(Style::default().fg(theme.fg))
        } else {
            Style::default().fg(theme.fg)
        };
        lines.push(Line::from(Span::styled(replace_tabs(raw), style)));
    }
    frame.render_widget(Paragraph::new(lines).style(theme.text()), preview_inner);

    let keys = vec![
        Span::styled("  ", Style::default()),
        Span::styled(
            " y ",
            Style::default()
                .fg(theme.bg)
                .bg(theme.success)
                .add_modifier(Modifier::BOLD),
        ),
        Span::styled(" allow once    ", Style::default().fg(theme.dim)),
        Span::styled(
            " a ",
            Style::default()
                .fg(theme.bg)
                .bg(theme.warn)
                .add_modifier(Modifier::BOLD),
        ),
        Span::styled(" allow for session    ", Style::default().fg(theme.dim)),
        Span::styled(
            " n ",
            Style::default()
                .fg(theme.bg)
                .bg(theme.error)
                .add_modifier(Modifier::BOLD),
        ),
        Span::styled(" deny", Style::default().fg(theme.dim)),
    ];
    frame.render_widget(Paragraph::new(Line::from(keys)), chunks[2]);
}

fn draw_models(frame: &mut Frame, app: &App) {
    let theme = app.theme;
    let area = modal_area(frame, 74, 22);
    frame.render_widget(Clear, area);
    let block = modal_block(theme, "models", "Enter select · ↑↓ move · Esc close");
    let inner = block.inner(area);
    frame.render_widget(block, area);

    if app.models.is_empty() {
        frame.render_widget(
            Paragraph::new(Line::from(Span::styled(
                "  No models available.",
                Style::default().fg(theme.dim),
            ))),
            inner,
        );
        return;
    }

    let height = inner.height as usize;
    let start = if app.model_index >= height {
        app.model_index + 1 - height
    } else {
        0
    };
    let mut lines: Vec<Line<'static>> = Vec::new();
    for (index, model) in app.models.iter().enumerate().skip(start).take(height) {
        let selected = index == app.model_index;
        let current = model.id == app.model;
        let marker = if current { "●" } else { " " };
        let style = if selected {
            Style::default().fg(theme.bg).bg(theme.accent)
        } else if current {
            Style::default().fg(theme.accent)
        } else {
            Style::default().fg(theme.fg)
        };
        let mut spans = vec![
            Span::styled(format!(" {marker} "), style),
            Span::styled(model.id.clone(), style.add_modifier(Modifier::BOLD)),
        ];
        if let Some(name) = &model.name {
            spans.push(Span::styled(
                format!("  {name}"),
                if selected {
                    Style::default().fg(theme.bg).bg(theme.accent)
                } else {
                    Style::default().fg(theme.dim)
                },
            ));
        }
        if let Some(context) = model.context {
            spans.push(Span::styled(
                format!("  ctx {}", short_tokens(context)),
                if selected {
                    Style::default().fg(theme.bg).bg(theme.accent)
                } else {
                    Style::default().fg(theme.dim)
                },
            ));
        }
        lines.push(Line::from(spans));
    }
    frame.render_widget(Paragraph::new(lines).style(theme.text()), inner);
}

fn window_start(index: usize, visible: usize) -> usize {
    if visible == 0 || index < visible {
        0
    } else {
        index + 1 - visible
    }
}

fn draw_sessions(frame: &mut Frame, app: &App) {
    let theme = app.theme;
    let area = modal_area(frame, 84, 24);
    frame.render_widget(Clear, area);
    let block = modal_block(theme, "sessions", "Enter resume · ↑↓ move · Esc close");
    let inner = block.inner(area);
    frame.render_widget(block, area);

    if app.sessions.is_empty() {
        frame.render_widget(
            Paragraph::new(Line::from(Span::styled(
                "  No saved sessions yet.",
                Style::default().fg(theme.dim),
            ))),
            inner,
        );
        return;
    }

    // Each session occupies a title row plus a details row.
    let height = (inner.height as usize / 2).max(1);
    let start = window_start(app.session_index, height);
    let mut lines: Vec<Line<'static>> = Vec::new();
    for (index, session) in app.sessions.iter().enumerate().skip(start).take(height) {
        let selected = index == app.session_index;
        let style = if selected {
            Style::default().fg(theme.bg).bg(theme.accent)
        } else {
            Style::default().fg(theme.fg)
        };
        let dim = if selected {
            Style::default().fg(theme.bg).bg(theme.accent)
        } else {
            Style::default().fg(theme.dim)
        };
        let title = if session.title.trim().is_empty() {
            "(untitled)".to_string()
        } else {
            session.title.clone()
        };
        let when = chrono::DateTime::from_timestamp_millis(session.updated_at as i64)
            .map(|time| time.format("%b %d %H:%M").to_string())
            .unwrap_or_default();
        lines.push(Line::from(vec![
            Span::styled(if selected { " ▸ " } else { "   " }, style),
            Span::styled(first_line(&title, 50), style.add_modifier(Modifier::BOLD)),
            Span::styled(format!("   {when}"), dim),
            Span::styled(format!("   {}", session.model), dim),
        ]));
        lines.push(Line::from(vec![
            Span::styled("     ", Style::default()),
            Span::styled(
                format!("{}  {}", session.id, first_line(&session.cwd, 60)),
                dim,
            ),
        ]));
    }
    frame.render_widget(Paragraph::new(lines).style(theme.text()), inner);
}

fn draw_history(frame: &mut Frame, app: &App) {
    let theme = app.theme;
    let area = modal_area(frame, 88, 22);
    frame.render_widget(Clear, area);
    let block = modal_block(
        theme,
        "history",
        "type filter · Enter insert · ↑↓ move · Esc close",
    );
    let inner = block.inner(area);
    frame.render_widget(block, area);

    let matches = app.history_matches();
    let mut lines: Vec<Line<'static>> = vec![Line::from(vec![
        Span::styled("  search  ", Style::default().fg(theme.dim)),
        Span::styled(app.history_query.clone(), Style::default().fg(theme.accent)),
        Span::styled("▊", Style::default().fg(theme.accent)),
    ])];
    if matches.is_empty() {
        lines.push(Line::from(Span::styled(
            "  No matching prompts.",
            Style::default().fg(theme.dim),
        )));
    }
    let max_items = inner.height.saturating_sub(2) as usize;
    let start = if app.history_index >= max_items {
        app.history_index + 1 - max_items
    } else {
        0
    };
    for (position, index) in matches.iter().enumerate().skip(start).take(max_items) {
        let Some(text) = app.history.get(*index) else {
            continue;
        };
        let selected = position == app.history_index.min(matches.len().saturating_sub(1));
        let style = if selected {
            Style::default().fg(theme.bg).bg(theme.accent)
        } else {
            Style::default().fg(theme.fg)
        };
        lines.push(Line::from(vec![
            Span::styled(if selected { " ▸ " } else { "   " }, style),
            Span::styled(first_line(text, 90), style),
        ]));
    }
    frame.render_widget(Paragraph::new(lines).style(theme.text()), inner);
}

fn draw_palette(frame: &mut Frame, app: &App) {
    let theme = app.theme;
    let commands = app.all_commands();
    let height = (commands.len() as u16 + 2).min(30);
    let area = modal_area(frame, 76, height);
    frame.render_widget(Clear, area);
    let block = modal_block(theme, "commands", "Enter run · ↑↓ move · Esc close");
    let inner = block.inner(area);
    frame.render_widget(block, area);

    let height = inner.height as usize;
    let start = window_start(app.palette_index, height);
    let mut lines: Vec<Line<'static>> = Vec::new();
    for (index, item) in commands.iter().enumerate().skip(start).take(height) {
        let selected = index == app.palette_index;
        let style = if selected {
            Style::default().fg(theme.bg).bg(theme.accent)
        } else {
            Style::default().fg(theme.fg)
        };
        let dim = if selected {
            Style::default().fg(theme.bg).bg(theme.accent)
        } else {
            Style::default().fg(theme.dim)
        };
        lines.push(Line::from(vec![
            Span::styled(
                format!(" {:<18} ", item.name),
                style.add_modifier(Modifier::BOLD),
            ),
            Span::styled(item.description.clone(), dim),
        ]));
    }
    frame.render_widget(
        Paragraph::new(lines)
            .style(theme.text())
            .wrap(Wrap { trim: false }),
        inner,
    );
}

fn draw_help(frame: &mut Frame, app: &App) {
    let theme = app.theme;
    let area = modal_area(frame, 82, 36);
    frame.render_widget(Clear, area);
    let block = modal_block(theme, "help", "Esc close");
    let inner = block.inner(area);
    frame.render_widget(block, area);

    let mut lines: Vec<Line<'static>> = Vec::new();
    let section = |lines: &mut Vec<Line<'static>>, title: &str| {
        lines.push(Line::from(vec![Span::styled(
            format!("  {title}"),
            Style::default()
                .fg(theme.accent2)
                .add_modifier(Modifier::BOLD),
        )]));
    };
    let key = |lines: &mut Vec<Line<'static>>, keys: &str, description: &str| {
        lines.push(Line::from(vec![
            Span::styled(format!("  {keys:<22}"), Style::default().fg(theme.accent)),
            Span::styled(description.to_string(), Style::default().fg(theme.fg)),
        ]));
    };

    section(&mut lines, "Keys");
    key(&mut lines, "Enter", "send the message");
    key(&mut lines, "Alt+Enter / Ctrl+J", "insert a newline");
    key(&mut lines, "Esc", "cancel the current request");
    key(&mut lines, "Ctrl+C", "cancel, clear, or quit");
    key(&mut lines, "Ctrl+Q", "quit justcode");
    key(&mut lines, "Ctrl+K", "command palette");
    key(&mut lines, "Ctrl+O / Ctrl+S", "models / sessions");
    key(&mut lines, "Ctrl+R", "search prompt history");
    key(&mut lines, "Ctrl+G", "edit the prompt in $EDITOR");
    key(&mut lines, "Shift+Tab", "toggle plan / build mode");
    key(&mut lines, "Ctrl+P", "toggle plan / build mode");
    key(&mut lines, "Ctrl+Y", "toggle reasoning display");
    key(&mut lines, "Ctrl+T", "cycle colour theme");
    key(&mut lines, "Ctrl+L", "clear the transcript");
    key(&mut lines, "Ctrl+E", "expand the most recent tool output");
    key(&mut lines, "PageUp / PageDown", "scroll the transcript");
    lines.push(Line::from(""));
    section(&mut lines, "Composer");
    key(&mut lines, "/", "commands and custom commands");
    key(&mut lines, "@", "attach a file by name");
    key(&mut lines, "!", "run a shell command directly");
    lines.push(Line::from(""));
    section(&mut lines, "Connection");
    lines.push(Line::from(vec![
        Span::styled("  endpoint  ", Style::default().fg(theme.dim)),
        Span::styled(app.endpoint.clone(), Style::default().fg(theme.fg)),
    ]));
    lines.push(Line::from(vec![
        Span::styled("  api key   ", Style::default().fg(theme.dim)),
        Span::styled(
            if app.api_key { "configured" } else { "not set" }.to_string(),
            Style::default().fg(if app.api_key {
                theme.success
            } else {
                theme.warn
            }),
        ),
    ]));
    lines.push(Line::from(vec![
        Span::styled("  cwd       ", Style::default().fg(theme.dim)),
        Span::styled(app.cwd.clone(), Style::default().fg(theme.fg)),
    ]));
    lines.push(Line::from(""));
    lines.push(Line::from(Span::styled(
        "  Set the endpoint with --base-url, JUSTCODE_BASE_URL, or config.json.",
        Style::default().fg(theme.dim),
    )));
    lines.push(Line::from(Span::styled(
        "  Set the key with --api-key, JUSTCODE_API_KEY, or config.json.",
        Style::default().fg(theme.dim),
    )));

    frame.render_widget(
        Paragraph::new(lines)
            .style(theme.text())
            .wrap(Wrap { trim: false }),
        inner,
    );
}

fn owned_line(line: Line<'_>) -> Line<'static> {
    let spans: Vec<Span<'static>> = line
        .spans
        .into_iter()
        .map(|span| Span::styled(span.content.into_owned(), span.style))
        .collect();
    let mut owned = Line::from(spans);
    owned.style = line.style;
    owned.alignment = line.alignment;
    owned
}

fn spinner(index: usize) -> &'static str {
    const FRAMES: [&str; 10] = ["⠋", "⠙", "⠹", "⠸", "⠼", "⠴", "⠦", "⠧", "⠇", "⠏"];
    FRAMES[index % FRAMES.len()]
}

fn first_line(text: &str, limit: usize) -> String {
    let line = text.lines().next().unwrap_or_default().trim();
    let mut out: String = line.chars().take(limit).collect();
    if line.chars().count() > limit {
        out.push('…');
    }
    out
}

fn replace_tabs(raw: &str) -> String {
    raw.replace('\t', "    ")
}

fn format_duration(ms: u64) -> String {
    if ms < 1000 {
        format!("{ms}ms")
    } else if ms < 60_000 {
        format!("{:.1}s", ms as f64 / 1000.0)
    } else {
        format!("{}m{}s", ms / 60_000, (ms % 60_000) / 1000)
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

fn short_endpoint(endpoint: &str) -> String {
    if endpoint.is_empty() {
        return String::new();
    }
    endpoint
        .trim_start_matches("https://")
        .trim_start_matches("http://")
        .trim_end_matches('/')
        .to_string()
}

#[cfg(test)]
pub(crate) fn build_transcript_for_test(app: &App, width: u16) -> Vec<Line<'static>> {
    build_transcript(app, width)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::app::{App, Entry, ToolCard};

    fn line_with<'a>(lines: &'a [Line<'static>], needle: &str) -> &'a Line<'static> {
        lines
            .iter()
            .find(|line| line.to_string().contains(needle))
            .unwrap_or_else(|| panic!("no line containing {needle:?}"))
    }

    #[test]
    fn window_start_scrolls_to_keep_the_selection_visible() {
        assert_eq!(window_start(0, 5), 0);
        assert_eq!(window_start(4, 5), 0);
        assert_eq!(window_start(5, 5), 1);
        assert_eq!(window_start(12, 5), 8);
    }

    #[test]
    fn bash_output_is_not_treated_as_a_diff() {
        let mut app = App::new(crate::theme::Theme::MONO);
        app.entries.push(Entry::Tool(ToolCard {
            name: "bash".to_string(),
            summary: "cat file".to_string(),
            output: Some("+ ordinary\n- ordinary".to_string()),
            duration_ms: 1,
            is_error: false,
            expanded: true,
        }));
        let lines = build_transcript(&app, 80);
        let plus = line_with(&lines, "+ ordinary");
        let color = plus.spans.last().and_then(|span| span.style.fg);
        assert_ne!(color, Some(app.theme.success));
        assert_ne!(color, Some(app.theme.error));
    }

    #[test]
    fn edit_output_keeps_diff_colours() {
        let mut app = App::new(crate::theme::Theme::MONO);
        app.entries.push(Entry::Tool(ToolCard {
            name: "edit".to_string(),
            summary: "file.rs".to_string(),
            output: Some("+ added\n- removed".to_string()),
            duration_ms: 1,
            is_error: false,
            expanded: true,
        }));
        let lines = build_transcript(&app, 80);
        assert_eq!(
            line_with(&lines, "+ added")
                .spans
                .last()
                .and_then(|span| span.style.fg),
            Some(app.theme.success)
        );
        assert_eq!(
            line_with(&lines, "- removed")
                .spans
                .last()
                .and_then(|span| span.style.fg),
            Some(app.theme.error)
        );
    }
}
