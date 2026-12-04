//! Off-screen render benchmark for the transcript.
//!
//! ```bash
//! cargo run --release --manifest-path tui/Cargo.toml --example render_bench
//! ```
//!
//! Builds a transcript with 2,000 entries and streams 5,000 tokens, timing the
//! idle draw loop and the streaming path. This is the benchmark used to check
//! the incremental-rendering work.

use std::time::Instant;

use justcode_tui::app::{Entry, ToolCard};
use justcode_tui::protocol::Event;
use justcode_tui::{App, Theme, draw};
use ratatui::Terminal;
use ratatui::backend::TestBackend;

const WIDTH: u16 = 120;
const HEIGHT: u16 = 44;
const ENTRIES: usize = 2_000;
const TOKENS: usize = 5_000;

fn main() -> Result<(), Box<dyn std::error::Error>> {
    let mut app = App::new(Theme::MONO);
    seed(&mut app);
    let mut terminal = Terminal::new(TestBackend::new(WIDTH, HEIGHT))?;

    // Warm the cache so the idle measurement is steady state.
    terminal.draw(|frame| draw(frame, &mut app))?;

    let frames = 200;
    let started = Instant::now();
    for _ in 0..frames {
        terminal.draw(|frame| draw(frame, &mut app))?;
    }
    let idle = started.elapsed().as_secs_f64() * 1000.0 / frames as f64;
    println!("idle draw:        {idle:8.3} ms/frame ({ENTRIES} entries)");

    // A full relayout, as happens on a terminal resize.
    let started = Instant::now();
    app.invalidate();
    terminal.draw(|frame| draw(frame, &mut app))?;
    println!(
        "full rebuild:     {:8.3} ms",
        started.elapsed().as_secs_f64() * 1000.0
    );

    // Stream tokens. Draw every 16 tokens, roughly a 60fps consumer.
    app.on_event(Event::TurnStart);
    let started = Instant::now();
    let mut draws = 0usize;
    for index in 0..TOKENS {
        app.on_event(Event::Text {
            text: format!("token{index} "),
        });
        if index % 16 == 0 {
            terminal.draw(|frame| draw(frame, &mut app))?;
            draws += 1;
        }
    }
    terminal.draw(|frame| draw(frame, &mut app))?;
    draws += 1;
    let elapsed = started.elapsed().as_secs_f64() * 1000.0;
    println!(
        "stream 5k tokens: {elapsed:8.3} ms total, {:.3} ms/token, {draws} frames",
        elapsed / TOKENS as f64
    );

    Ok(())
}

fn seed(app: &mut App) {
    app.on_event(Event::TurnStart);
    for index in 0..ENTRIES {
        match index % 4 {
            0 => app.on_event(Event::Text {
                text: format!(
                    "Paragraph {index}: the quick brown fox jumps over the lazy dog. \
                     This line exists to exercise markdown rendering and wrapping."
                ),
            }),
            1 => app.on_event(Event::ToolStart {
                id: format!("tool_{index}"),
                name: if index % 8 == 1 { "edit" } else { "read" }.to_string(),
                summary: format!("src/module_{index}.rs"),
                args: serde_json::json!({ "path": format!("src/module_{index}.rs") }),
            }),
            2 => app.on_event(Event::ToolEnd {
                id: format!("tool_{}", index - 1),
                name: "read".to_string(),
                output: (0..12)
                    .map(|line| format!("{line:>4}  let value_{index}_{line} = compute();"))
                    .collect::<Vec<_>>()
                    .join("\n"),
                duration_ms: 4,
                is_error: false,
            }),
            _ => app.entries.push(Entry::User(format!(
                "Request {index}: please inspect the module and summarise the change."
            ))),
        }
    }
    let mut card = ToolCard::single("bash".to_string(), "npm test".to_string());
    card.output = Some(
        (0..40)
            .map(|line| format!("✔ test {line} (12ms)"))
            .collect::<Vec<_>>()
            .join("\n"),
    );
    card.duration_ms = 1_200;
    card.started = None;
    app.entries.push(Entry::Tool(card));
    app.on_event(Event::TurnEnd {
        cancelled: false,
        failed: false,
    });
    app.invalidate();
}
