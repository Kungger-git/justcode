use ratatui::Frame;
use ratatui::layout::{Alignment, Constraint, Layout, Rect};
use ratatui::style::{Color, Modifier, Style};
use ratatui::text::{Line, Span, Text};
use ratatui::widgets::{
    Block, BorderType, Clear, Paragraph, Scrollbar, ScrollbarOrientation, ScrollbarState, Wrap,
};

use crate::app::{
    App, Connection, Entry, Modal, Mode, NoticeKind, Picker, PickerKind, ReasoningEntry,
    TodoStatus, ToolCard, Usage, VERSION,
};
use crate::diff::{DiffKind, DiffLine};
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
        Some(Modal::Question(question)) => draw_question(frame, app, &question),
        Some(Modal::Confirm(confirm)) => draw_confirm(frame, app, &confirm),
        Some(Modal::Picker(picker)) => draw_picker(frame, app, &picker),
        Some(Modal::Help) => draw_help(frame, app),
        Some(Modal::History) => draw_history(frame, app),
        None => {}
    }
}

pub(crate) fn finalized_count(app: &App) -> usize {
    let last = app.entries.len().saturating_sub(1);
    let mut count = 0;
    for (index, entry) in app.entries.iter().enumerate() {
        let done = match entry {
            Entry::Assistant(_) => !(index == last && app.assistant_open),
            Entry::Reasoning(_) => !(index == last && app.reasoning_open),
            Entry::Tool(card) => !card.is_running(),
            _ => true,
        };
        if !done {
            break;
        }
        count += 1;
    }
    count
}

/// Inline mode: keep the composer and the currently streaming entry live while
/// finalized entries are printed above the viewport into terminal scrollback.
pub fn draw_inline(frame: &mut Frame, app: &mut App) {
    let area = frame.area();
    let theme = app.theme;
    frame.render_widget(
        Block::default().style(Style::default().bg(theme.bg).fg(theme.fg)),
        area,
    );
    if area.height < 4 || area.width < 20 {
        let paragraph =
            Paragraph::new("Terminal is too small for justcode.\nResize to at least 20x4.")
                .style(theme.text())
                .wrap(Wrap { trim: true });
        frame.render_widget(paragraph, area);
        return;
    }

    let composer_height = composer_height(app)
        .min(area.height.saturating_sub(2))
        .max(1);
    let chunks = Layout::vertical([
        Constraint::Min(1),
        Constraint::Length(composer_height),
        Constraint::Length(1),
    ])
    .split(area);

    let live_width = chunks[0].width.saturating_sub(4);
    if live_width > 0 {
        ensure_cache(app, live_width, chunks[0].height as usize);
        let finalized = finalized_count(app);
        let mut lines: Vec<Line<'static>> = Vec::new();
        for entry in app.entry_cache.iter().skip(finalized) {
            lines.extend(entry.lines.iter().cloned());
        }
        let height = chunks[0].height as usize;
        let start = lines.len().saturating_sub(height);
        let tail: Vec<Line<'static>> = lines.drain(start..).collect();
        let view = Rect {
            x: chunks[0].x + 2,
            y: chunks[0].y,
            width: live_width,
            height: chunks[0].height,
        };
        frame.render_widget(
            Paragraph::new(tail)
                .style(theme.text())
                .wrap(Wrap { trim: false }),
            view,
        );
    }

    draw_composer(frame, app, chunks[1]);
    draw_status(frame, app, chunks[2]);

    if !app.slash_matches().is_empty() {
        draw_slash_popup(frame, app, chunks[0]);
    } else if app.mention_query().is_some() && !app.mention_matches().is_empty() {
        draw_mention_popup(frame, app, chunks[0]);
    }

    match app.modal.clone() {
        Some(Modal::Permission(permission)) => draw_permission(frame, app, permission),
        Some(Modal::Question(question)) => draw_question(frame, app, &question),
        Some(Modal::Confirm(confirm)) => draw_confirm(frame, app, &confirm),
        Some(Modal::Picker(picker)) => draw_picker(frame, app, &picker),
        Some(Modal::Help) => draw_help(frame, app),
        Some(Modal::History) => draw_history(frame, app),
        None => {}
    }
}

fn composer_height(app: &App) -> u16 {
    let lines = app.composer.lines().len() as u16;
    let chips = if app.queued.is_empty() && app.steering.is_empty() && app.pastes.is_empty() {
        0
    } else {
        1
    };
    let todos = if app.todos.is_empty() {
        0
    } else {
        (app.todos.len() as u16).min(4) + 1
    };
    (lines + 2 + chips + todos).clamp(3, 18)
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

    ensure_cache(app, view.width, view.height as usize);

    if app.total_height == 0 {
        app.max_scroll = 0;
        app.scroll = 0;
        app.new_lines = 0;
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
            Line::from(Span::styled(
                "  Ctrl+F search · Esc Esc rewind · Alt+M mouse",
                Style::default().fg(theme.border),
            )),
        ])
        .style(theme.text())
        .wrap(Wrap { trim: false });
        frame.render_widget(hint, view);
        return;
    }

    let total = app.total_height;
    let max_scroll = total.saturating_sub(view.height as usize);
    app.max_scroll = max_scroll;
    if let Some(index) = app.pending_scroll_entry.take() {
        let start: usize = app
            .entry_cache
            .iter()
            .take(index)
            .map(|entry| entry.height)
            .sum();
        let target_top = start.min(max_scroll);
        app.scroll = max_scroll - target_top;
        app.new_lines = 0;
    }
    app.scroll = app.scroll.min(max_scroll);
    let top = max_scroll - app.scroll;
    let bottom = top + view.height as usize;

    let mut visible: Vec<Line<'static>> = Vec::with_capacity(view.height as usize);
    let mut cursor = 0usize;
    for entry in &app.entry_cache {
        let start = cursor;
        let end = start + entry.height;
        cursor = end;
        if end <= top {
            continue;
        }
        if start >= bottom {
            break;
        }
        let from = top.saturating_sub(start).min(entry.height);
        let to = entry.height.min(bottom.saturating_sub(start));
        if from < to {
            visible.extend(entry.lines[from..to].iter().cloned());
        }
    }

    frame.render_widget(
        Paragraph::new(Text::from(visible)).style(theme.text()),
        view,
    );

    if app.max_scroll > 0 {
        let mut state = ScrollbarState::new(app.max_scroll).position(top);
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

    if app.new_lines > 0 && app.scroll > 0 {
        draw_new_lines_pill(frame, app, view);
    }
}

fn draw_new_lines_pill(frame: &mut Frame, app: &App, view: Rect) {
    let text = format!(" ↓ {} new ", app.new_lines);
    let width = text.chars().count() as u16;
    if width + 2 > view.width || view.height == 0 {
        return;
    }
    let area = Rect {
        x: view.x + view.width - width - 1,
        y: view.y + view.height - 1,
        width,
        height: 1,
    };
    frame.render_widget(Clear, area);
    frame.render_widget(
        Paragraph::new(Line::from(Span::styled(
            text,
            Style::default().fg(app.theme.bg).bg(app.theme.accent),
        ))),
        area,
    );
}

/// Rebuild only the parts of the transcript that changed.
pub(crate) fn ensure_cache(app: &mut App, width: u16, view_height: usize) {
    if app.cache_width != width {
        app.cache_width = width;
        app.cache_dirty = true;
        app.stream_dirty.clear();
    }

    if app.cache_dirty {
        let mut rebuilt = Vec::with_capacity(app.entries.len());
        for index in 0..app.entries.len() {
            let lines = entry_lines(app, index, width);
            let height = lines.len();
            rebuilt.push(crate::app::CachedEntry { lines, height });
        }
        app.entry_cache = rebuilt;
        app.total_height = app.entry_cache.iter().map(|entry| entry.height).sum();
        app.cache_dirty = false;
        app.stream_dirty.clear();
        app.spinner_dirty = false;
        let max_scroll = app.total_height.saturating_sub(view_height);
        app.max_scroll = max_scroll;
        app.scroll = app.scroll.min(max_scroll);
        if app.scroll == 0 {
            app.new_lines = 0;
        }
        return;
    }

    let dirty = std::mem::take(&mut app.stream_dirty);
    if !dirty.is_empty() {
        let old_total = app.total_height;
        for index in dirty {
            if index >= app.entries.len() {
                continue;
            }
            let old_height = app
                .entry_cache
                .get(index)
                .map(|entry| entry.height)
                .unwrap_or(0);
            let lines = entry_lines(app, index, width);
            let height = lines.len();
            if index >= app.entry_cache.len() {
                app.entry_cache
                    .resize(index + 1, crate::app::CachedEntry::default());
            }
            app.entry_cache[index] = crate::app::CachedEntry { lines, height };
            app.total_height = app.total_height.saturating_sub(old_height) + height;
        }
        let max_scroll = app.total_height.saturating_sub(view_height);
        app.max_scroll = max_scroll;
        if app.scroll > 0 {
            let delta = app.total_height.saturating_sub(old_total);
            app.scroll = (app.scroll + delta).min(max_scroll);
            app.new_lines += delta;
        } else {
            app.scroll = 0;
            app.new_lines = 0;
        }
    }

    if app.spinner_dirty {
        app.spinner_dirty = false;
        for index in 0..app.entries.len() {
            let running = matches!(&app.entries[index], Entry::Tool(card) if card.is_running());
            if !running || index >= app.entry_cache.len() {
                continue;
            }
            let old_height = app.entry_cache[index].height;
            let lines = entry_lines(app, index, width);
            let height = lines.len();
            app.entry_cache[index] = crate::app::CachedEntry { lines, height };
            app.total_height = app.total_height.saturating_sub(old_height) + height;
        }
        let max_scroll = app.total_height.saturating_sub(view_height);
        app.max_scroll = max_scroll;
        app.scroll = app.scroll.min(max_scroll);
    }
}

fn entry_lines(app: &App, index: usize, width: u16) -> Vec<Line<'static>> {
    let theme = app.theme;
    let mut lines: Vec<Line<'static>> = Vec::new();
    let last_index = app.entries.len().saturating_sub(1);
    match &app.entries[index] {
        Entry::User(text) => {
            lines.push(Line::from(""));
            push_prefixed_wrapped(&mut lines, "❯ ", theme.user, text, theme.fg, true, width);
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
            // Default response design: a subtle accent rail keeps model
            // output visually distinct from user prompts and tool cards.
            for line in owned {
                let empty = line
                    .spans
                    .iter()
                    .all(|span| span.content.trim().is_empty());
                if empty {
                    lines.push(Line::from(""));
                    continue;
                }
                let mut prefixed = vec![Span::styled(
                    "▎ ",
                    Style::default().fg(theme.accent),
                )];
                prefixed.extend(line.spans);
                let mut wrapped = Line::from(prefixed);
                wrapped.style = line.style;
                wrapped.alignment = line.alignment;
                lines.extend(wrap_line(wrapped, width as usize, 2));
            }
            lines.push(Line::from(""));
        }
        Entry::Reasoning(reasoning) => {
            push_reasoning(&mut lines, reasoning, app, width);
        }
        Entry::Tool(card) => {
            lines.push(Line::from(""));
            push_tool_wrapped(&mut lines, card, app, theme, width, index);
            lines.push(Line::from(""));
        }
        Entry::Notice { kind, text } => {
            let (icon, color) = match kind {
                NoticeKind::Info => ("·", theme.dim),
                NoticeKind::Success => ("✓", theme.success),
                NoticeKind::Warn => ("!", theme.warn),
                NoticeKind::Error => ("✗", theme.error),
            };
            push_prefixed_wrapped(
                &mut lines,
                &format!("{icon} "),
                color,
                text,
                color,
                false,
                width,
            );
        }
    }
    lines
}

/// A collapsed reasoning block only shows `Thought for Ns`; expanded blocks
/// show the full trace.
fn push_reasoning(
    lines: &mut Vec<Line<'static>>,
    reasoning: &ReasoningEntry,
    app: &App,
    width: u16,
) {
    let theme = app.theme;
    let running = reasoning.duration_ms.is_none();
    let header = if running {
        "Thinking…".to_string()
    } else {
        format!(
            "Thought for {}",
            format_duration(reasoning.duration_ms.unwrap_or(0))
        )
    };
    let mut spans = vec![
        Span::styled("· ", Style::default().fg(theme.reasoning)),
        Span::styled(
            header,
            Style::default()
                .fg(theme.reasoning)
                .add_modifier(Modifier::BOLD),
        ),
    ];
    if !running && !app.reasoning {
        spans.push(Span::styled(
            "  (Alt+Y to show)",
            Style::default().fg(theme.border),
        ));
    }
    lines.extend(wrap_line(Line::from(spans), width as usize, 2));
    if app.reasoning && !reasoning.text.is_empty() {
        push_prefixed_wrapped(
            lines,
            "  ",
            theme.reasoning,
            &reasoning.text,
            theme.reasoning,
            false,
            width,
        );
    }
}

fn push_prefixed_wrapped(
    lines: &mut Vec<Line<'static>>,
    prefix: &str,
    prefix_color: Color,
    text: &str,
    body: Color,
    bold_first: bool,
    width: u16,
) {
    let hanging = prefix.chars().count();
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
            " ".repeat(hanging)
        };
        let mut spans = vec![Span::styled(marker, Style::default().fg(prefix_color))];
        let mut style = Style::default().fg(body);
        if bold_first && index == 0 {
            style = style.add_modifier(Modifier::BOLD);
        }
        spans.push(Span::styled(raw.to_string(), style));
        lines.extend(wrap_line(Line::from(spans), width as usize, hanging));
    }
}

fn push_tool_wrapped(
    lines: &mut Vec<Line<'static>>,
    card: &ToolCard,
    app: &App,
    theme: Theme,
    width: u16,
    index: usize,
) {
    let focused = app.focused_tool == Some(index);
    let (icon, color) = if card.is_running() {
        (spinner(app.spinner), theme.accent)
    } else if card.is_error {
        ("✗", theme.error)
    } else {
        ("✓", theme.success)
    };
    let arrow = if card.expanded { "▾" } else { "▸" };
    let mut title = vec![Span::styled(
        format!("{} ", if focused { "▶" } else { " " }),
        Style::default().fg(if focused {
            theme.border_focus
        } else {
            theme.bg
        }),
    )];
    title.push(Span::styled(
        format!("{arrow} "),
        Style::default().fg(theme.dim),
    ));
    title.push(Span::styled(format!("{icon} "), Style::default().fg(color)));
    title.push(Span::styled(
        card.name.clone(),
        Style::default().fg(theme.tool).add_modifier(Modifier::BOLD),
    ));
    if card.calls.len() > 1 {
        title.push(Span::styled(
            format!("  ×{}", card.calls.len()),
            Style::default().fg(theme.accent2),
        ));
    } else if !card.summary.is_empty() {
        title.push(Span::styled(
            format!("  {}", first_line(&card.summary, 100)),
            Style::default().fg(theme.dim),
        ));
    }
    if card.is_running() {
        title.push(Span::styled(
            format!("  ·  {}", format_duration(card.elapsed_ms())),
            Style::default().fg(theme.dim),
        ));
    } else if card.duration_ms > 0 {
        title.push(Span::styled(
            format!("  ·  {}", format_duration(card.duration_ms)),
            Style::default().fg(theme.dim),
        ));
    }
    if focused {
        title.push(Span::styled(
            "  ·  Alt+E expand / Alt+C copy / Alt+O pager",
            Style::default().fg(theme.border),
        ));
    }
    lines.extend(wrap_line(Line::from(title), width as usize, 0));

    if card.calls.len() > 1 {
        for call in &card.calls {
            let running = call.output.is_none();
            let icon = if running {
                spinner(app.spinner)
            } else if call.is_error {
                "✗"
            } else {
                "✓"
            };
            let color = if running {
                theme.accent
            } else if call.is_error {
                theme.error
            } else {
                theme.success
            };
            let line = Line::from(vec![
                Span::styled("  ├ ", Style::default().fg(theme.border)),
                Span::styled(format!("{icon} "), Style::default().fg(color)),
                Span::styled(
                    first_line(&call.summary, 100),
                    Style::default().fg(theme.fg),
                ),
            ]);
            lines.extend(wrap_line(line, width as usize, 4));
        }
        if !card.expanded {
            let hint = if card.is_running() {
                "reading in parallel…"
            } else {
                "collapsed · Alt+E to expand"
            };
            let line = Line::from(vec![
                Span::styled("  └ ", Style::default().fg(theme.border)),
                Span::styled(
                    hint.to_string(),
                    Style::default()
                        .fg(theme.dim)
                        .add_modifier(Modifier::ITALIC),
                ),
            ]);
            lines.extend(wrap_line(line, width as usize, 4));
            return;
        }
        for call in &card.calls {
            if let Some(output) = &call.output {
                push_tool_output(lines, output, card, theme, width, true);
            }
        }
        return;
    }

    if !card.expanded && card.output.is_some() {
        if let Some(output) = &card.output {
            push_tool_output(lines, output, card, theme, width, false);
        }
        return;
    }

    if let Some(output) = &card.output {
        push_tool_output(lines, output, card, theme, width, true);
    }
}

/// Render tool output. Diffs get line numbers and word highlights; ordinary
/// output is simply clipped and wrapped.
fn push_tool_output(
    lines: &mut Vec<Line<'static>>,
    output: &str,
    card: &ToolCard,
    theme: Theme,
    width: u16,
    expanded: bool,
) {
    let limit = if expanded { 400 } else { 6 };
    if crate::diff::looks_like_diff(output) {
        let parsed = crate::diff::parse(output);
        let number_width = parsed
            .iter()
            .filter_map(|line| line.new_no.or(line.old_no))
            .max()
            .unwrap_or(0)
            .to_string()
            .len()
            .max(2);
        for line in parsed.iter().take(limit) {
            push_diff_line(lines, line, theme, width, number_width);
        }
        if parsed.len() > limit {
            push_more(lines, parsed.len() - limit, width, theme);
        }
        return;
    }

    let mut rendered = 0usize;
    for raw in output.lines() {
        if rendered >= limit {
            break;
        }
        let color = if card.is_error { theme.error } else { theme.fg };
        let line = Line::from(vec![
            Span::styled("  │ ", Style::default().fg(theme.border)),
            Span::styled(replace_tabs(raw), Style::default().fg(color)),
        ]);
        lines.extend(wrap_line(line, width as usize, 4));
        rendered += 1;
    }
    let total = output.lines().count();
    if total > rendered {
        push_more(lines, total - rendered, width, theme);
    }
}

fn push_more(lines: &mut Vec<Line<'static>>, remaining: usize, width: u16, theme: Theme) {
    let line = Line::from(vec![
        Span::styled("  │ ", Style::default().fg(theme.border)),
        Span::styled(
            format!("… {remaining} more lines  (Alt+E to expand)"),
            Style::default()
                .fg(theme.dim)
                .add_modifier(Modifier::ITALIC),
        ),
    ]);
    lines.extend(wrap_line(line, width as usize, 4));
}

fn push_diff_line(
    lines: &mut Vec<Line<'static>>,
    line: &DiffLine,
    theme: Theme,
    width: u16,
    number_width: usize,
) {
    let (color, marker) = match line.kind {
        DiffKind::Add => (theme.success, '+'),
        DiffKind::Remove => (theme.error, '-'),
        DiffKind::Hunk => (theme.accent2, ' '),
        DiffKind::Header => (theme.accent, ' '),
        DiffKind::Context => (theme.dim, ' '),
    };
    let old = line
        .old_no
        .map(|number| format!("{number:>number_width$}"))
        .unwrap_or_else(|| " ".repeat(number_width));
    let new = line
        .new_no
        .map(|number| format!("{number:>number_width$}"))
        .unwrap_or_else(|| " ".repeat(number_width));
    let mut spans = vec![
        Span::styled("  ", Style::default()),
        Span::styled(format!("{old} {new} "), Style::default().fg(theme.border)),
        Span::styled(
            format!("{marker} "),
            Style::default().fg(color).add_modifier(Modifier::BOLD),
        ),
    ];
    spans.extend(highlight_spans(&line.text, line.highlights(), color, theme));
    lines.extend(wrap_line(
        Line::from(spans),
        width as usize,
        4 + number_width * 2,
    ));
}

/// Split `text` into spans so changed character ranges stand out.
fn highlight_spans(
    text: &str,
    highlights: &[(usize, usize)],
    color: Color,
    theme: Theme,
) -> Vec<Span<'static>> {
    let base = Style::default().fg(color);
    if highlights.is_empty() {
        return vec![Span::styled(replace_tabs(text), base)];
    }
    let chars: Vec<char> = text.chars().collect();
    let mut spans = Vec::new();
    let mut cursor = 0usize;
    for (start, end) in highlights {
        let start = (*start).min(chars.len());
        let end = (*end).min(chars.len());
        if start > cursor {
            spans.push(Span::styled(
                chars[cursor..start].iter().collect::<String>(),
                base,
            ));
        }
        if end > start {
            spans.push(Span::styled(
                chars[start..end].iter().collect::<String>(),
                base.bg(theme.selection).add_modifier(Modifier::BOLD),
            ));
        }
        cursor = cursor.max(end);
    }
    if cursor < chars.len() {
        spans.push(Span::styled(
            chars[cursor..].iter().collect::<String>(),
            base,
        ));
    }
    spans
}

/// Split one styled line into display-width-sized chunks, preserving styles.
fn wrap_line(line: Line<'static>, width: usize, hanging: usize) -> Vec<Line<'static>> {
    let width = width.max(1);
    let hanging = hanging.min(width.saturating_sub(1));
    let style = line.style;
    let alignment = line.alignment;
    let mut result: Vec<Line<'static>> = Vec::new();
    let mut current: Vec<Span<'static>> = Vec::new();
    let mut current_width = 0usize;
    let mut avail = width;

    for span in line.spans {
        let span_style = span.style;
        let text = span.content.into_owned();
        let mut chunk = String::new();
        for ch in text.chars() {
            let w = unicode_width::UnicodeWidthChar::width(ch).unwrap_or(0);
            if w == 0 {
                chunk.push(ch);
                continue;
            }
            if current_width + w > avail {
                if !chunk.is_empty() {
                    current.push(Span::styled(std::mem::take(&mut chunk), span_style));
                }
                let mut finished = Line::from(std::mem::take(&mut current));
                finished.style = style;
                finished.alignment = alignment;
                result.push(finished);
                avail = width.saturating_sub(hanging).max(1);
                current_width = 0;
                if hanging > 0 {
                    current.push(Span::raw(" ".repeat(hanging)));
                    current_width = hanging;
                }
            }
            chunk.push(ch);
            current_width += w;
        }
        if !chunk.is_empty() {
            current.push(Span::styled(chunk, span_style));
        }
    }

    if !current.is_empty() || result.is_empty() {
        let mut finished = Line::from(current);
        finished.style = style;
        finished.alignment = alignment;
        result.push(finished);
    }
    result
}

fn draw_composer(frame: &mut Frame, app: &mut App, area: Rect) {
    let theme = app.theme;
    let focused = app.modal.is_none();
    let border = if focused {
        theme.border_focus
    } else {
        theme.border
    };

    let todo_rows = if app.todos.is_empty() {
        0
    } else {
        app.todos.len().min(4) as u16 + 1
    };
    let chip_rows = if app.queued.is_empty() && app.steering.is_empty() && app.pastes.is_empty() {
        0
    } else {
        1
    };
    let chunks = Layout::vertical([
        Constraint::Length(todo_rows),
        Constraint::Length(chip_rows),
        Constraint::Min(3),
    ])
    .split(area);
    if todo_rows > 0 {
        draw_todos(frame, app, chunks[0]);
    }
    if chip_rows > 0 {
        draw_queue_chips(frame, app, chunks[1]);
    }
    let view = chunks[2];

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
    frame.render_widget(&app.composer, view);
}

fn draw_todos(frame: &mut Frame, app: &App, area: Rect) {
    let theme = app.theme;
    if area.height == 0 {
        return;
    }
    let mut lines = vec![Line::from(Span::styled(
        " todos",
        Style::default()
            .fg(theme.accent2)
            .add_modifier(Modifier::BOLD),
    ))];
    for todo in app.todos.iter().take(4) {
        let (icon, color) = match todo.status {
            TodoStatus::Done => ("[x]", theme.success),
            TodoStatus::InProgress => ("[>]", theme.warn),
            TodoStatus::Pending => ("[ ]", theme.dim),
        };
        lines.push(Line::from(vec![
            Span::styled(format!("  {icon} "), Style::default().fg(color)),
            Span::styled(
                first_line(&todo.text, 100),
                Style::default().fg(if todo.status == TodoStatus::Done {
                    theme.dim
                } else {
                    theme.fg
                }),
            ),
        ]));
    }
    frame.render_widget(Paragraph::new(lines).style(theme.text()), area);
}

/// One-line chips for queued messages, steering nudges, and pasted text.
fn draw_queue_chips(frame: &mut Frame, app: &App, area: Rect) {
    let theme = app.theme;
    if area.height == 0 {
        return;
    }
    let mut spans: Vec<Span<'static>> = Vec::new();
    let mut append = |label: &str, text: &str, bg: Color| {
        let short: String = text.chars().take(24).collect();
        let suffix = if text.chars().count() > 24 { "…" } else { "" };
        spans.push(Span::styled(
            format!(" {label} "),
            Style::default()
                .fg(theme.bg)
                .bg(bg)
                .add_modifier(Modifier::BOLD),
        ));
        spans.push(Span::styled(
            format!(" {short}{suffix} "),
            Style::default().fg(theme.fg).bg(theme.panel),
        ));
        spans.push(Span::raw(" "));
    };
    for text in app.steering.iter().take(2) {
        append("steer", text, theme.accent2);
    }
    for text in app.queued.iter().take(2) {
        append("queued", text, theme.warn);
    }
    for paste in app.pastes.iter().take(2) {
        append(
            &format!("paste #{}", paste.id),
            &format!("{} lines", paste.lines),
            theme.accent,
        );
    }
    frame.render_widget(Paragraph::new(Line::from(spans)), area);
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
        Mode::Auto => theme.accent,
    };
    left.push(Span::styled(
        format!(" {} ", app.mode.label()),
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
        let elapsed = format!("{:.1}s", app.elapsed().as_secs_f64());
        let rate = app.tokens_per_second();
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
        left.push(Span::styled(
            format!("  {elapsed}"),
            Style::default().fg(theme.dim),
        ));
        if rate > 0.0 {
            left.push(Span::styled(
                format!("  {rate:.0} tok/s"),
                Style::default().fg(theme.accent2),
            ));
        }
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
            "  F2 · F4 · Ctrl+F",
            Style::default().fg(theme.border),
        ));
    }

    if let Some(search) = &app.search {
        left.push(Span::styled(
            format!(
                "  /{}  {}/{}",
                search.query,
                search.current.saturating_add(1).min(search.matches.len()),
                search.matches.len()
            ),
            Style::default().fg(theme.warn),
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
    if usage.cached_tokens > 0 {
        let percent = usage.cache_hit.unwrap_or(0.0) * 100.0;
        spans.push(Span::styled(
            format!("cache {:.0}%  ", percent.clamp(0.0, 100.0)),
            Style::default().fg(theme.success),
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
    let mut lines: Vec<Line<'static>> = Vec::new();
    if crate::diff::looks_like_diff(&preview) {
        let parsed = crate::diff::parse(&preview);
        for line in parsed.iter().take(400) {
            let (color, marker) = match line.kind {
                DiffKind::Add => (theme.success, '+'),
                DiffKind::Remove => (theme.error, '-'),
                DiffKind::Hunk => (theme.accent2, ' '),
                DiffKind::Header => (theme.accent, ' '),
                DiffKind::Context => (theme.dim, ' '),
            };
            let mut spans = vec![Span::styled(
                format!("{marker} "),
                Style::default().fg(color).add_modifier(Modifier::BOLD),
            )];
            spans.extend(highlight_spans(&line.text, line.highlights(), color, theme));
            lines.push(Line::from(spans));
        }
    } else {
        for raw in preview.lines().take(400) {
            lines.push(Line::from(Span::styled(
                replace_tabs(raw),
                Style::default().fg(theme.fg),
            )));
        }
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

fn draw_question(frame: &mut Frame, app: &App, question: &crate::app::AskQuestion) {
    let theme = app.theme;
    let area = modal_area(frame, 84, 24);
    frame.render_widget(Clear, area);
    let footer = if question.multiple {
        "↑/↓ move · Space toggle · Enter submit · Esc cancel"
    } else {
        "↑/↓ move · Enter choose · Esc cancel"
    };
    let block = modal_block(theme, "question", footer);
    let inner = block.inner(area);
    frame.render_widget(block, area);

    let mut lines: Vec<Line<'static>> = Vec::new();
    for line in wrap_line(
        Line::from(vec![
            Span::styled("  ", Style::default()),
            Span::styled(
                question.question.clone(),
                Style::default().fg(theme.fg).add_modifier(Modifier::BOLD),
            ),
        ]),
        inner.width as usize,
        2,
    ) {
        lines.push(line);
    }
    lines.push(Line::from(""));
    for (index, option) in question.options.iter().enumerate() {
        let selected = index == question.selected;
        let checked = question.checked.get(index).copied().unwrap_or(false);
        let marker = if question.multiple {
            if checked { "[x] " } else { "[ ] " }
        } else if selected {
            "› "
        } else {
            "  "
        };
        let color = if selected { theme.accent } else { theme.fg };
        lines.push(Line::from(vec![
            Span::styled("  ", Style::default()),
            Span::styled(marker.to_string(), Style::default().fg(color)),
            Span::styled(format!("{}. ", index + 1), Style::default().fg(theme.dim)),
            Span::styled(option.label.clone(), Style::default().fg(color)),
            Span::styled(
                option
                    .description
                    .clone()
                    .map(|description| format!("  {description}"))
                    .unwrap_or_default(),
                Style::default().fg(theme.dim),
            ),
        ]));
    }
    frame.render_widget(Paragraph::new(lines).style(theme.text()), inner);
}

fn draw_confirm(frame: &mut Frame, app: &App, confirm: &crate::app::Confirm) {
    let theme = app.theme;
    let area = modal_area(frame, 72, 9);
    frame.render_widget(Clear, area);
    let block = modal_block(theme, "confirm", "y / Enter yes · n / Esc cancel");
    let inner = block.inner(area);
    frame.render_widget(block, area);
    let lines = wrap_line(
        Line::from(vec![
            Span::styled("  ", Style::default()),
            Span::styled(
                confirm.prompt.clone(),
                Style::default().fg(theme.fg).add_modifier(Modifier::BOLD),
            ),
        ]),
        inner.width as usize,
        2,
    );
    frame.render_widget(Paragraph::new(lines).style(theme.text()), inner);
}

fn draw_picker(frame: &mut Frame, app: &App, picker: &Picker) {
    let theme = app.theme;
    let title = picker.title.clone();
    let area = modal_area(frame, 84, 24);
    frame.render_widget(Clear, area);
    let block = modal_block(theme, &title, &picker.footer());
    let inner = block.inner(area);
    frame.render_widget(block, area);

    let filtered = picker.filtered();
    let mut lines: Vec<Line<'static>> = vec![Line::from(vec![
        Span::styled("  filter  ", Style::default().fg(theme.dim)),
        Span::styled(picker.query.clone(), Style::default().fg(theme.accent)),
        Span::styled("▊", Style::default().fg(theme.accent)),
    ])];
    if filtered.is_empty() {
        lines.push(Line::from(Span::styled(
            "  No matches.",
            Style::default().fg(theme.dim),
        )));
    }
    let max_items = inner.height.saturating_sub(2) as usize;
    let start = window_start(picker.selected, max_items);
    for (position, index) in filtered.iter().enumerate().skip(start).take(max_items) {
        let item = &picker.items[*index];
        let selected = position == picker.selected.min(filtered.len().saturating_sub(1));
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
        let marker = if item.current { "●" } else { " " };
        let mut spans = vec![
            Span::styled(if selected { " ▸ " } else { "   " }, style),
            Span::styled(format!("{marker} "), dim),
            Span::styled(item.label.clone(), style.add_modifier(Modifier::BOLD)),
        ];
        if !item.description.is_empty() {
            spans.push(Span::styled(
                format!("  {}", first_line(&item.description, 50)),
                dim,
            ));
        }
        if !item.meta.is_empty() {
            spans.push(Span::styled(format!("  {}", item.meta), dim));
        }
        if let Some(extra) = &item.extra
            && picker.kind == PickerKind::Sessions
        {
            spans.push(Span::styled(format!("  [{extra}]"), dim));
        }
        lines.push(Line::from(spans));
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
        Span::styled(
            app.history_query().to_string(),
            Style::default().fg(theme.accent),
        ),
        Span::styled("▊", Style::default().fg(theme.accent)),
    ])];
    if matches.is_empty() {
        lines.push(Line::from(Span::styled(
            "  No matching prompts.",
            Style::default().fg(theme.dim),
        )));
    }
    let max_items = inner.height.saturating_sub(2) as usize;
    let start = window_start(app.history_index, max_items);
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

fn draw_help(frame: &mut Frame, app: &App) {
    let theme = app.theme;
    let area = modal_area(frame, 82, 38);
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
    let binding = |action: crate::app::BindingAction| {
        let chords = app.keybindings.chords(action);
        if chords.is_empty() {
            "(unbound)".to_string()
        } else {
            chords.join(" / ")
        }
    };

    section(&mut lines, "Composer");
    key(&mut lines, "Enter", "send; queue while a turn is running");
    key(&mut lines, "Shift+Enter", "insert a newline");
    key(&mut lines, "Alt+Enter", "steer the running turn");
    key(&mut lines, "Esc", "cancel the current request");
    key(&mut lines, "Esc Esc", "open the rewind picker");
    key(&mut lines, "Ctrl+C", "cancel, clear, or quit");
    key(&mut lines, "Shift+Tab", "toggle plan / build mode");
    key(&mut lines, "PageUp / PageDown", "scroll the transcript");
    lines.push(Line::from(""));
    section(&mut lines, "Keys");
    key(
        &mut lines,
        &binding(crate::app::BindingAction::Quit),
        "quit",
    );
    key(
        &mut lines,
        &binding(crate::app::BindingAction::Palette),
        "command palette",
    );
    key(
        &mut lines,
        &binding(crate::app::BindingAction::Models),
        "model picker",
    );
    key(
        &mut lines,
        &binding(crate::app::BindingAction::Sessions),
        "session picker (Ctrl+F forks)",
    );
    key(
        &mut lines,
        &binding(crate::app::BindingAction::Search),
        "search the transcript",
    );
    key(
        &mut lines,
        &binding(crate::app::BindingAction::History),
        "search prompt history",
    );
    key(
        &mut lines,
        &binding(crate::app::BindingAction::ToggleReasoning),
        "show / hide reasoning",
    );
    key(
        &mut lines,
        &binding(crate::app::BindingAction::CycleTheme),
        "cycle colour theme",
    );
    key(
        &mut lines,
        &binding(crate::app::BindingAction::ToggleMouse),
        "toggle mouse capture",
    );
    key(
        &mut lines,
        &binding(crate::app::BindingAction::ExternalEditor),
        "edit prompt in $EDITOR",
    );
    key(
        &mut lines,
        &binding(crate::app::BindingAction::NextTool),
        "next tool card",
    );
    key(
        &mut lines,
        &binding(crate::app::BindingAction::PrevTool),
        "previous tool card",
    );
    key(
        &mut lines,
        &binding(crate::app::BindingAction::ExpandTool),
        "expand / collapse tool",
    );
    key(
        &mut lines,
        &binding(crate::app::BindingAction::CopyTool),
        "copy tool output (OSC 52)",
    );
    key(
        &mut lines,
        &binding(crate::app::BindingAction::OpenPager),
        "open tool output in $PAGER",
    );
    key(
        &mut lines,
        &binding(crate::app::BindingAction::Help),
        "this help",
    );
    lines.push(Line::from(""));
    section(&mut lines, "Composer syntax");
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
    lines.push(Line::from(Span::styled(
        "  Keybindings: ~/.config/justcode/keybindings.json and .justcode/keybindings.json",
        Style::default().fg(theme.dim),
    )));

    frame.render_widget(
        Paragraph::new(lines)
            .style(theme.text())
            .wrap(Wrap { trim: false }),
        inner,
    );
}

fn window_start(index: usize, visible: usize) -> usize {
    if visible == 0 || index < visible {
        0
    } else {
        index + 1 - visible
    }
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
    (0..app.entries.len())
        .flat_map(|index| entry_lines(app, index, width))
        .collect()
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
        let mut card = ToolCard::single("bash".to_string(), "cat file".to_string());
        card.output = Some("+ ordinary\n- ordinary".to_string());
        card.duration_ms = 1;
        card.expanded = true;
        card.started = None;
        app.entries.push(Entry::Tool(card));
        let lines = build_transcript_for_test(&app, 80);
        let plus = line_with(&lines, "+ ordinary");
        let color = plus.spans.last().and_then(|span| span.style.fg);
        assert_ne!(color, Some(app.theme.success));
        assert_ne!(color, Some(app.theme.error));
    }

    #[test]
    fn edit_output_keeps_diff_colours_and_line_numbers() {
        let mut app = App::new(crate::theme::Theme::MONO);
        let mut card = ToolCard::single("edit".to_string(), "file.rs".to_string());
        card.output = Some(
            "--- a/file.rs\n+++ b/file.rs\n@@ -1,2 +1,2 @@\n-old line\n+new line\n context\n"
                .to_string(),
        );
        card.duration_ms = 1;
        card.expanded = true;
        card.started = None;
        app.entries.push(Entry::Tool(card));
        let lines = build_transcript_for_test(&app, 80);
        let added = line_with(&lines, "+ new line");
        assert_eq!(
            added.spans.last().and_then(|span| span.style.fg),
            Some(app.theme.success)
        );
        assert!(added.to_string().contains('1'));
        let removed = line_with(&lines, "- old line");
        assert_eq!(
            removed.spans.last().and_then(|span| span.style.fg),
            Some(app.theme.error)
        );
    }

    #[test]
    fn reasoning_collapses_to_a_duration_header() {
        let mut app = App::new(crate::theme::Theme::MONO);
        app.reasoning = false;
        app.entries.push(Entry::Reasoning(ReasoningEntry {
            text: "a private thought".to_string(),
            duration_ms: Some(1500),
        }));
        let lines = build_transcript_for_test(&app, 80);
        let rendered = lines
            .iter()
            .map(|line| line.to_string())
            .collect::<Vec<_>>()
            .join("\n");
        assert!(rendered.contains("Thought for 1.5s"));
        assert!(!rendered.contains("a private thought"));

        app.reasoning = true;
        let lines = build_transcript_for_test(&app, 80);
        let rendered = lines
            .iter()
            .map(|line| line.to_string())
            .collect::<Vec<_>>()
            .join("\n");
        assert!(rendered.contains("a private thought"));
    }
}
