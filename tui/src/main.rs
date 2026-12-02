mod app;
mod backend;
mod protocol;
mod theme;
mod ui;

use std::io;
use std::path::PathBuf;
use std::time::Duration;

use crate::app::{Action, App, NoticeKind};
use crate::backend::{Backend, BackendMessage, BackendOptions};
use crate::theme::Theme;
use anyhow::{Context, Result};
use clap::Parser;
use crossterm::event::{
    DisableFocusChange, DisableMouseCapture, EnableFocusChange, EnableMouseCapture,
    Event as TermEvent, EventStream, MouseEventKind,
};
use crossterm::execute;
use futures_util::StreamExt;
use ratatui::DefaultTerminal;
use tokio::time::{MissedTickBehavior, interval};

/// Full-screen terminal UI for justcode.
#[derive(Debug, Parser)]
#[command(
    name = "justcode-tui",
    version,
    about = "Full-screen terminal UI for justcode"
)]
struct Args {
    /// Model id to send to the endpoint
    #[arg(short = 'm', long)]
    model: Option<String>,

    /// OpenAI-compatible base URL, for example https://host/v1
    #[arg(long, value_name = "URL")]
    base_url: Option<String>,

    /// API key. Optional for endpoints that do not require one
    #[arg(long, value_name = "KEY")]
    api_key: Option<String>,

    /// Model to try if the active one is unavailable (repeatable)
    #[arg(
        long = "fallback-model",
        alias = "fallback-models",
        value_name = "ID",
        value_delimiter = ','
    )]
    fallback_models: Vec<String>,

    /// Do not try other free models advertised by the endpoint
    #[arg(long)]
    no_auto_fallback: bool,

    /// Working directory for the agent
    #[arg(long, value_name = "DIR")]
    cwd: Option<PathBuf>,

    /// Path to the Node backend (src/rpc.ts)
    #[arg(long, value_name = "PATH")]
    backend: Option<PathBuf>,

    /// Colour theme: justcode, midnight, mono
    #[arg(long, default_value = "justcode")]
    theme: String,

    /// Auto-approve every tool call
    #[arg(short = 'y', long)]
    yolo: bool,

    /// Start in plan mode (no writes, no commands)
    #[arg(long)]
    plan: bool,

    /// Auto-approve file writes, but keep asking for other tools
    #[arg(long)]
    accept_edits: bool,

    /// Show model reasoning
    #[arg(long)]
    reasoning: bool,

    /// Reasoning effort: none, minimal, low, medium, high, or max
    #[arg(long = "reasoning-effort", alias = "think", value_name = "LEVEL")]
    reasoning_effort: Option<String>,

    /// Resume a saved session id
    #[arg(long, value_name = "ID")]
    resume: Option<String>,

    /// Resume the most recent session in this directory
    #[arg(short = 'c', long = "continue")]
    continue_session: bool,
}

#[tokio::main]
async fn main() -> Result<()> {
    let args = Args::parse();

    let theme = Theme::from_name(&args.theme).ok_or_else(|| {
        anyhow::anyhow!(
            "unknown theme {:?}; try justcode, midnight, or mono",
            args.theme
        )
    })?;

    let cwd = match args.cwd {
        Some(dir) => dir,
        None => std::env::current_dir().context("could not read the current directory")?,
    };
    if !cwd.is_dir() {
        anyhow::bail!("working directory does not exist: {}", cwd.display());
    }

    let script = match args.backend {
        Some(script) => script,
        None => BackendOptions::find_script()?,
    };

    let options = BackendOptions {
        script,
        cwd: cwd.clone(),
        model: args.model,
        base_url: args.base_url,
        api_key: args.api_key,
        fallback_models: args.fallback_models,
        auto_fallback: !args.no_auto_fallback,
        yolo: args.yolo,
        plan: args.plan,
        accept_edits: args.accept_edits,
        reasoning: args.reasoning,
        reasoning_effort: args.reasoning_effort,
        resume: args.resume,
        continue_session: args.continue_session,
    };

    let mut backend = Backend::spawn(options)
        .await
        .context("failed to start the justcode backend")?;
    let mut app = App::new(theme);
    app.cwd = cwd.display().to_string();
    if let Action::Command { id, name, args } = app.bootstrap() {
        backend.command(&id, &name, args).await?;
    }

    let mut terminal = ratatui::init();
    if let Err(error) = execute!(io::stdout(), EnableMouseCapture, EnableFocusChange) {
        ratatui::restore();
        return Err(error.into());
    }
    install_panic_hook();

    let result = run(&mut terminal, &mut app, &mut backend).await;

    let _ = execute!(io::stdout(), DisableFocusChange, DisableMouseCapture);
    ratatui::restore();
    backend.close().await;

    result
}

fn install_panic_hook() {
    let previous = std::panic::take_hook();
    std::panic::set_hook(Box::new(move |info| {
        let _ = crossterm::terminal::disable_raw_mode();
        let _ = execute!(
            io::stdout(),
            DisableFocusChange,
            DisableMouseCapture,
            crossterm::terminal::LeaveAlternateScreen
        );
        previous(info);
    }));
}

async fn run(terminal: &mut DefaultTerminal, app: &mut App, backend: &mut Backend) -> Result<()> {
    let mut events = EventStream::new();
    let mut tick = interval(Duration::from_millis(90));
    tick.set_missed_tick_behavior(MissedTickBehavior::Skip);

    loop {
        terminal.draw(|frame| ui::draw(frame, app))?;

        tokio::select! {
            maybe = events.next() => {
                match maybe {
                    Some(Ok(TermEvent::Key(key))) => {
                        let action = app.handle_key(key);
                        if apply(action, app, backend, terminal).await? {
                            break;
                        }
                    }
                    Some(Ok(TermEvent::FocusGained)) => app.set_focused(true),
                    Some(Ok(TermEvent::FocusLost)) => app.set_focused(false),
                    Some(Ok(TermEvent::Mouse(mouse))) => match mouse.kind {
                        MouseEventKind::ScrollUp => {
                            app.scroll = app.scroll.saturating_add(3).min(app.max_scroll);
                        }
                        MouseEventKind::ScrollDown => {
                            app.scroll = app.scroll.saturating_sub(3);
                        }
                        _ => {}
                    },
                    Some(Ok(TermEvent::Resize(_, _))) => app.invalidate(),
                    Some(Ok(_)) => {}
                    Some(Err(error)) => {
                        app.notice(NoticeKind::Error, format!("input error: {error}"));
                    }
                    None => break,
                }
            }
            message = backend.rx.recv() => {
                match message {
                    Some(BackendMessage::Event(event)) => app.on_event(*event),
                    Some(BackendMessage::ParseError(error)) => {
                        app.notice(NoticeKind::Warn, format!("protocol: {error}"));
                    }
                    Some(BackendMessage::Stderr(line)) => {
                        app.last_stderr = Some(line);
                    }
                    Some(BackendMessage::Closed(reason)) => {
                        app.on_backend_closed(reason);
                        break;
                    }
                    None => {
                        app.on_backend_closed("the connection closed".to_string());
                        break;
                    }
                }
            }
            _ = tick.tick() => app.on_tick(),
        }

        if app.should_quit {
            break;
        }
    }

    Ok(())
}

async fn apply(
    action: Action,
    app: &mut App,
    backend: &mut Backend,
    terminal: &mut DefaultTerminal,
) -> Result<bool> {
    match action {
        Action::None => Ok(false),
        Action::Quit => {
            app.should_quit = true;
            Ok(true)
        }
        Action::Prompt(text) => {
            backend.prompt(&text).await?;
            Ok(false)
        }
        Action::Cancel => {
            backend.cancel().await?;
            Ok(false)
        }
        Action::Permission { id, answer } => {
            backend.permission(&id, &answer).await?;
            Ok(false)
        }
        Action::Command { id, name, args } => {
            backend.command(&id, &name, args).await?;
            Ok(false)
        }
        Action::ExternalEditor => {
            edit_prompt(app, terminal)?;
            Ok(false)
        }
    }
}

fn edit_prompt(app: &mut App, terminal: &mut DefaultTerminal) -> Result<()> {
    let path = std::env::temp_dir().join(format!("justcode-prompt-{}.md", std::process::id()));
    let mut options = std::fs::OpenOptions::new();
    options.write(true).create(true).truncate(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.mode(0o600);
    }
    let mut file = options
        .open(&path)
        .context("could not create the prompt file")?;
    std::io::Write::write_all(&mut file, app.composer_text().as_bytes())
        .context("could not write the prompt file")?;
    drop(file);

    let editor = std::env::var("VISUAL")
        .or_else(|_| std::env::var("EDITOR"))
        .unwrap_or_else(|_| "vi".to_string());
    let mut parts = editor.split_whitespace();
    let program = parts.next().unwrap_or("vi");
    let args: Vec<&str> = parts.collect();

    ratatui::restore();
    let _ = execute!(io::stdout(), DisableFocusChange, DisableMouseCapture);
    let status = std::process::Command::new(program)
        .args(&args)
        .arg(&path)
        .status();
    *terminal = ratatui::init();
    let _ = execute!(io::stdout(), EnableMouseCapture, EnableFocusChange);

    let text = std::fs::read_to_string(&path).unwrap_or_default();
    let _ = std::fs::remove_file(&path);

    if let Err(error) = status {
        app.notice(
            NoticeKind::Error,
            format!("Could not open {editor}: {error}"),
        );
        return Ok(());
    }
    app.set_composer_text(text.trim_end_matches('\n'));
    app.invalidate();
    Ok(())
}
