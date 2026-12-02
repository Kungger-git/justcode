//! Renders the TUI off-screen and writes the screenshots used by the README.
//!
//! ```bash
//! cargo run --manifest-path tui/Cargo.toml --example render_demo
//! ```
//!
//! Each frame is drawn into a `TestBackend` buffer, converted to SVG, and then
//! rasterised to PNG with `rsvg-convert` when that tool is installed. Output
//! lands in `docs/screenshots/`.

use std::path::Path;
use std::process::Command;

use justcode_tui::app::{ModelInfo, Permission, SessionSummary};
use justcode_tui::protocol::{Event, SessionInfo};
use justcode_tui::{App, Modal, Theme, draw};
use ratatui::Terminal;
use ratatui::backend::TestBackend;
use ratatui::buffer::Buffer;
use ratatui::crossterm::event::{KeyCode, KeyEvent};
use ratatui::style::{Color, Modifier};

const WIDTH: u16 = 120;
const HEIGHT: u16 = 44;

const CELL_W: f32 = 8.0;
const CELL_H: f32 = 17.0;
const FONT_SIZE: f32 = 13.3333;
const FONT_STACK: &str = "'JetBrainsMono Nerd Font', 'JetBrainsMono NF', 'JetBrains Mono', \
                          'DejaVu Sans Mono', 'Liberation Mono', monospace";

fn main() -> Result<(), Box<dyn std::error::Error>> {
    let out_dir = Path::new(env!("CARGO_MANIFEST_DIR"))
        .parent()
        .expect("tui/ has a parent")
        .join("docs/screenshots");
    std::fs::create_dir_all(&out_dir)?;

    let mut terminal = Terminal::new(TestBackend::new(WIDTH, HEIGHT))?;
    let mut app = demo_app();

    shoot(&mut terminal, &mut app, &out_dir, "transcript")?;

    app.modal = Some(Modal::Models);
    app.models = vec![
        model("deepseek/deepseek-v4.1-flash-1017", "Particle 1", 32_000),
        model(
            "nvidia/nemotron-3-ultra-550b-a55b:free",
            "Nemotron 3 Ultra",
            128_000,
        ),
        model("google/gemma-4-31b-it:free", "Gemma 4 31B", 128_000),
        model(
            "baidu/ernie-5.5-flash-preview:free",
            "ERNIE 5.5 Flash",
            64_000,
        ),
        model("qwen/qwen3-coder-30b:free", "Qwen3 Coder 30B", 262_000),
        model("anthropic/claude-sonnet-4.5", "Claude Sonnet 4.5", 200_000),
    ];
    app.model_index = 1;
    shoot(&mut terminal, &mut app, &out_dir, "models")?;

    app.modal = Some(Modal::Permission(Permission {
        id: "perm_1".to_string(),
        tool: "edit".to_string(),
        summary: "src/provider.ts".to_string(),
        args: serde_json::json!({ "path": "src/provider.ts" }),
        preview: Some(
            "--- a/src/provider.ts\n\
             +++ b/src/provider.ts\n\
             @@ -118,9 +118,13 @@ async function backoff(attempt: number, response?: Response) {\n\
             -  const delay = Math.min(2 ** attempt * 250, 8000);\n\
             -  await sleep(delay);\n\
             +  const header = response?.headers.get('retry-after');\n\
             +  const hinted = header ? Number(header) * 1000 : Number.NaN;\n\
             +  const delay = Number.isFinite(hinted)\n\
             +    ? Math.min(hinted, 30_000)\n\
             +    : Math.min(2 ** attempt * 250, 8000);\n\
             +  await sleep(delay);\n\
             }\n"
            .to_string(),
        ),
    }));
    shoot(&mut terminal, &mut app, &out_dir, "permission")?;

    app.modal = Some(Modal::Sessions);
    app.sessions = vec![
        session(
            "ses_7f2a91",
            "Fix retry backoff",
            1_764_500_000_000,
            "deepseek/deepseek-v4.1-flash-1017",
        ),
        session(
            "ses_3c8d04",
            "Add multiedit tool",
            1_764_400_000_000,
            "nvidia/nemotron-3-ultra-550b-a55b:free",
        ),
        session(
            "ses_91be27",
            "Explain the JSONL backend",
            1_764_200_000_000,
            "google/gemma-4-31b-it:free",
        ),
        session(
            "ses_55a0c3",
            "(untitled)",
            1_764_100_000_000,
            "deepseek/deepseek-v4.1-flash-1017",
        ),
    ];
    app.session_index = 0;
    shoot(&mut terminal, &mut app, &out_dir, "sessions")?;

    app.modal = Some(Modal::Help);
    shoot(&mut terminal, &mut app, &out_dir, "help")?;

    app.modal = None;
    app.composer.insert_str("/mo");
    shoot(&mut terminal, &mut app, &out_dir, "commands")?;

    Ok(())
}

fn model(id: &str, name: &str, context: u64) -> ModelInfo {
    ModelInfo {
        id: id.to_string(),
        name: Some(name.to_string()),
        context: Some(context),
    }
}

fn session(id: &str, title: &str, updated_at: u64, model: &str) -> SessionSummary {
    SessionSummary {
        id: id.to_string(),
        title: title.to_string(),
        cwd: "/home/dev/justcode".to_string(),
        updated_at,
        model: model.to_string(),
    }
}

fn demo_app() -> App {
    let mut app = App::new(Theme::JUSTCODE);

    app.on_event(Event::Ready {
        version: "0.1.0".to_string(),
        cwd: "/home/dev/justcode".to_string(),
        endpoint: "https://openrouter.ai/api/v1".to_string(),
        model: "deepseek/deepseek-v4.1-flash-1017".to_string(),
        api_key: true,
        connected: true,
        session: SessionInfo {
            id: "ses_7f2a91".to_string(),
            title: "Fix retry backoff".to_string(),
            cwd: "/home/dev/justcode".to_string(),
            model: "deepseek/deepseek-v4.1-flash-1017".to_string(),
            messages: 9,
            estimated_tokens: 18_400,
            input_tokens: 21_930,
            output_tokens: 1_284,
        },
        plan: false,
        accept_edits: false,
        yolo: false,
        reasoning: false,
        reasoning_effort: None,
        git_branch: Some("main".to_string()),
        git_dirty: true,
    });
    app.on_event(Event::Connection {
        state: "online".to_string(),
        message: None,
        models: Some(142),
    });

    app.composer
        .insert_str("The retry test in test/provider.test.ts is failing. Can you fix it?");
    app.handle_key(KeyEvent::from(KeyCode::Enter));

    app.on_event(Event::TurnStart);
    app.on_event(Event::Text {
        text: "Let me read the test and the retry helper.".to_string(),
    });
    app.on_event(Event::ToolStart {
        id: "t1".to_string(),
        name: "read".to_string(),
        summary: "test/provider.test.ts".to_string(),
        args: serde_json::json!({ "path": "test/provider.test.ts" }),
    });
    app.on_event(Event::ToolEnd {
        id: "t1".to_string(),
        name: "read".to_string(),
        output: "  41  it('honours Retry-After', async () => {\n  42    const res = new Response('', { status: 429, headers: { 'retry-after': '2' } });\n  43    await backoff(1, res);\n".to_string(),
        duration_ms: 3,
        is_error: false,
    });
    app.on_event(Event::Text {
        text: "`backoff()` ignores the `Retry-After` header, so the test's 2s floor is never met."
            .to_string(),
    });
    app.on_event(Event::ToolStart {
        id: "t3".to_string(),
        name: "edit".to_string(),
        summary: "src/provider.ts".to_string(),
        args: serde_json::json!({ "path": "src/provider.ts" }),
    });
    app.on_event(Event::ToolEnd {
        id: "t3".to_string(),
        name: "edit".to_string(),
        output: "--- a/src/provider.ts\n+++ b/src/provider.ts\n@@ -118,4 +118,8 @@ async function backoff(attempt: number, response?: Response) {\n-  const delay = Math.min(2 ** attempt * 250, 8000);\n+  const header = response?.headers.get('retry-after');\n+  const hinted = header ? Number(header) * 1000 : Number.NaN;\n+  const delay = Number.isFinite(hinted)\n+    ? Math.min(hinted, 30_000)\n+    : Math.min(2 ** attempt * 250, 8000);\n   await sleep(delay);\n }\n".to_string(),
        duration_ms: 11,
        is_error: false,
    });
    app.on_event(Event::ToolStart {
        id: "t4".to_string(),
        name: "bash".to_string(),
        summary: "npm test".to_string(),
        args: serde_json::json!({ "command": "npm test" }),
    });
    app.on_event(Event::ToolEnd {
        id: "t4".to_string(),
        name: "bash".to_string(),
        output: "> node --test test/\n\n✔ provider honours Retry-After (2014ms)\n✔ provider retries on 5xx (312ms)\n✔ agent streams tool calls (48ms)\n\nℹ pass 3  ℹ fail 0\n".to_string(),
        duration_ms: 2_480,
        is_error: false,
    });
    app.on_event(Event::Text {
        text: "All three tests pass. The fix honours a server-supplied delay, capped at 30s so a bad header cannot stall the agent, and keeps the exponential curve as the fallback.".to_string(),
    });
    app.on_event(Event::Usage {
        input_tokens: 21_930,
        output_tokens: 1_284,
        estimated: 18_400,
        context_window: 32_000,
        messages: 9,
        cost: 0.0042,
    });
    app.on_event(Event::TurnEnd {
        cancelled: false,
        failed: false,
    });

    app
}

fn shoot(
    terminal: &mut Terminal<TestBackend>,
    app: &mut App,
    out_dir: &Path,
    name: &str,
) -> Result<(), Box<dyn std::error::Error>> {
    terminal.draw(|frame| draw(frame, app))?;
    let svg = buffer_to_svg(terminal.backend().buffer(), WIDTH, HEIGHT, app.theme);

    let png_path = out_dir.join(format!("{name}.png"));
    let svg_path = out_dir.join(format!("{name}.svg"));
    std::fs::write(&svg_path, &svg)?;

    let converted = Command::new("rsvg-convert")
        .arg("-o")
        .arg(&png_path)
        .arg(&svg_path)
        .status()
        .map(|status| status.success())
        .unwrap_or(false);

    if converted {
        std::fs::remove_file(&svg_path)?;
        println!("wrote {}", png_path.display());
    } else {
        println!(
            "wrote {} (install rsvg-convert to also produce PNG)",
            svg_path.display()
        );
    }
    Ok(())
}

fn buffer_to_svg(buffer: &Buffer, width: u16, height: u16, theme: Theme) -> String {
    let svg_w = width as f32 * CELL_W;
    let svg_h = height as f32 * CELL_H;
    let mut svg = String::with_capacity(1 << 20);

    svg.push_str(&format!(
        "<svg xmlns=\"http://www.w3.org/2000/svg\" width=\"{svg_w:.0}\" height=\"{svg_h:.0}\" \
         viewBox=\"0 0 {svg_w:.0} {svg_h:.0}\">\n"
    ));
    svg.push_str(&format!(
        "<rect width=\"100%\" height=\"100%\" fill=\"{}\"/>\n",
        hex(theme.bg, theme.bg)
    ));
    svg.push_str(&format!(
        "<style>text{{font-family:{FONT_STACK};font-size:{FONT_SIZE}px;white-space:pre;}}</style>\n"
    ));

    for y in 0..height {
        push_backgrounds(&mut svg, buffer, y, width, theme);
        push_text(&mut svg, buffer, y, width, theme);
    }

    svg.push_str("</svg>\n");
    svg
}

fn push_backgrounds(svg: &mut String, buffer: &Buffer, y: u16, width: u16, theme: Theme) {
    let mut run_start = 0u16;
    let mut run_bg = cell_bg(buffer, 0, y, theme);

    for x in 1..=width {
        let bg = if x < width {
            cell_bg(buffer, x, y, theme)
        } else {
            Color::Reset
        };
        if bg != run_bg {
            if run_bg != theme.bg {
                let w = (x - run_start) as f32 * CELL_W;
                svg.push_str(&format!(
                    "<rect x=\"{:.1}\" y=\"{:.1}\" width=\"{:.1}\" height=\"{:.1}\" fill=\"{}\"/>\n",
                    run_start as f32 * CELL_W,
                    y as f32 * CELL_H,
                    w,
                    CELL_H,
                    hex(run_bg, theme.bg)
                ));
            }
            run_start = x;
            run_bg = bg;
        }
    }
}

fn push_text(svg: &mut String, buffer: &Buffer, y: u16, width: u16, theme: Theme) {
    let baseline = y as f32 * CELL_H + CELL_H * 0.76;
    let mut run: Option<(u16, String, Color, Modifier)> = None;

    for x in 0..=width {
        let cell = if x < width { buffer.cell((x, y)) } else { None };
        let symbol = cell.map(|cell| cell.symbol()).unwrap_or("");

        let current = cell.and_then(|cell| {
            if symbol.is_empty() || symbol == " " {
                return None;
            }
            let (fg, modifier) = resolve(cell.fg, cell.bg, cell.modifier, theme);
            Some((fg, modifier))
        });

        match (&mut run, current) {
            (Some((_, text, fg, modifier)), Some((next_fg, next_modifier)))
                if *fg == next_fg && *modifier == next_modifier =>
            {
                text.push_str(symbol);
            }
            _ => {
                if let Some((start, text, fg, modifier)) = run.take() {
                    emit_run(svg, start, baseline, &text, fg, modifier);
                }
                if let Some((fg, modifier)) = current {
                    run = Some((x, symbol.to_string(), fg, modifier));
                }
            }
        }
    }

    if let Some((start, text, fg, modifier)) = run {
        emit_run(svg, start, baseline, &text, fg, modifier);
    }
}

fn emit_run(
    svg: &mut String,
    start: u16,
    baseline: f32,
    text: &str,
    fg: Color,
    modifier: Modifier,
) {
    let mut style = String::new();
    if modifier.contains(Modifier::BOLD) {
        style.push_str("font-weight:700;");
    }
    if modifier.contains(Modifier::ITALIC) {
        style.push_str("font-style:italic;");
    }
    if modifier.contains(Modifier::UNDERLINED) {
        style.push_str("text-decoration:underline;");
    }
    if modifier.contains(Modifier::CROSSED_OUT) {
        style.push_str("text-decoration:line-through;");
    }
    if modifier.contains(Modifier::DIM) {
        style.push_str("opacity:0.65;");
    }
    let style = if style.is_empty() {
        String::new()
    } else {
        format!(" style=\"{style}\"")
    };
    svg.push_str(&format!(
        "<text x=\"{:.1}\" y=\"{:.1}\" fill=\"{}\"{} xml:space=\"preserve\">{}</text>\n",
        start as f32 * CELL_W,
        baseline,
        hex(fg, Color::Rgb(216, 222, 233)),
        style,
        escape(text)
    ));
}

fn resolve(fg: Color, bg: Color, modifier: Modifier, theme: Theme) -> (Color, Modifier) {
    let fg = if fg == Color::Reset { theme.fg } else { fg };
    let bg = if bg == Color::Reset { theme.bg } else { bg };
    if modifier.contains(Modifier::REVERSED) {
        (bg, modifier - Modifier::REVERSED)
    } else {
        (fg, modifier)
    }
}

fn cell_bg(buffer: &Buffer, x: u16, y: u16, theme: Theme) -> Color {
    let Some(cell) = buffer.cell((x, y)) else {
        return theme.bg;
    };
    let bg = if cell.bg == Color::Reset {
        theme.bg
    } else {
        cell.bg
    };
    if cell.modifier.contains(Modifier::REVERSED) {
        if cell.fg == Color::Reset {
            theme.fg
        } else {
            cell.fg
        }
    } else {
        bg
    }
}

fn hex(color: Color, fallback: Color) -> String {
    let (r, g, b) = match color {
        Color::Rgb(r, g, b) => (r, g, b),
        Color::Reset => match fallback {
            Color::Rgb(r, g, b) => (r, g, b),
            _ => (0, 0, 0),
        },
        Color::Black => (0, 0, 0),
        Color::Red => (205, 49, 49),
        Color::Green => (13, 188, 121),
        Color::Yellow => (229, 229, 16),
        Color::Blue => (36, 114, 200),
        Color::Magenta => (188, 63, 188),
        Color::Cyan => (17, 168, 205),
        Color::Gray => (229, 229, 229),
        Color::DarkGray => (102, 102, 102),
        Color::LightRed => (241, 76, 76),
        Color::LightGreen => (35, 209, 139),
        Color::LightYellow => (245, 245, 67),
        Color::LightBlue => (59, 142, 234),
        Color::LightMagenta => (214, 112, 214),
        Color::LightCyan => (41, 184, 219),
        Color::White => (255, 255, 255),
        Color::Indexed(_) => (216, 222, 233),
    };
    format!("#{r:02X}{g:02X}{b:02X}")
}

fn escape(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    for ch in text.chars() {
        match ch {
            '&' => out.push_str("&amp;"),
            '<' => out.push_str("&lt;"),
            '>' => out.push_str("&gt;"),
            '"' => out.push_str("&quot;"),
            '\'' => out.push_str("&apos;"),
            _ => out.push(ch),
        }
    }
    out
}
