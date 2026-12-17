use std::io;
use std::path::PathBuf;
use std::time::{Duration, Instant};

use anyhow::{Context, Result};
use clap::Parser;
use crossterm::event::{
    DisableBracketedPaste, DisableFocusChange, DisableMouseCapture, EnableBracketedPaste,
    EnableFocusChange, EnableMouseCapture, Event as TermEvent, EventStream,
    KeyboardEnhancementFlags, MouseEventKind, PopKeyboardEnhancementFlags,
    PushKeyboardEnhancementFlags,
};
use crossterm::execute;
use futures_util::StreamExt;
use justcode_tui::app::{Action, App, KeyBindings, NoticeKind};
use justcode_tui::backend::{Backend, BackendMessage, BackendOptions};
use justcode_tui::theme::Theme;
use ratatui::DefaultTerminal;
use ratatui::backend::CrosstermBackend;
use ratatui::{Terminal, TerminalOptions, Viewport};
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

    /// Named profile from the config file
    #[arg(short = 'P', long, value_name = "NAME")]
    profile: Option<String>,

    /// Run one prompt through the non-interactive CLI and exit
    #[arg(short = 'p', long = "print")]
    print: bool,

    /// Prompt to forward to the CLI in print mode
    #[arg(trailing_var_arg = true, value_name = "PROMPT")]
    prompt: Vec<String>,

    /// Working directory for the agent
    #[arg(long, value_name = "DIR")]
    cwd: Option<PathBuf>,

    /// Path to the Node backend (src/rpc.ts)
    #[arg(long, value_name = "PATH")]
    backend: Option<PathBuf>,

    /// Colour theme: mono, justcode, midnight, light, terminal
    #[arg(long, value_name = "NAME")]
    theme: Option<String>,

    /// Auto-approve every tool call
    #[arg(short = 'y', long)]
    yolo: bool,

    /// Start in read-only plan mode (the default)
    #[arg(long)]
    plan: bool,

    /// Start in build mode (writes, edits, and bash ask first)
    #[arg(long, conflicts_with = "plan")]
    build: bool,

    /// Start in auto mode (small-model risk checks approve low-risk calls)
    #[arg(long, conflicts_with_all = ["plan", "build"])]
    auto: bool,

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

    /// Start in an existing git worktree created by /worktree
    #[arg(long, value_name = "NAME")]
    worktree: Option<String>,

    /// Use an inline viewport and terminal scrollback instead of the alternate screen
    #[arg(long)]
    inline: bool,

    /// Do not capture mouse events (toggle later with the keybinding)
    #[arg(long)]
    no_mouse: bool,
}

/// Arguments forwarded to the Node CLI when `-p` is used.
fn forward_cli_args(args: &Args) -> Vec<String> {
    let mut forwarded = vec!["-p".to_string()];
    if let Some(model) = &args.model {
        forwarded.push("--model".to_string());
        forwarded.push(model.clone());
    }
    if let Some(base_url) = &args.base_url {
        forwarded.push("--base-url".to_string());
        forwarded.push(base_url.clone());
    }
    if let Some(api_key) = &args.api_key {
        forwarded.push("--api-key".to_string());
        forwarded.push(api_key.clone());
    }
    if let Some(profile) = &args.profile {
        forwarded.push("--profile".to_string());
        forwarded.push(profile.clone());
    }
    if args.yolo {
        forwarded.push("--yolo".to_string());
    }
    if args.plan {
        forwarded.push("--plan".to_string());
    }
    if args.build {
        forwarded.push("--build".to_string());
    }
    if args.auto {
        forwarded.push("--auto".to_string());
    }
    if args.reasoning {
        forwarded.push("--reasoning".to_string());
    }
    if let Some(effort) = &args.reasoning_effort {
        forwarded.push("--reasoning-effort".to_string());
        forwarded.push(effort.clone());
    }
    if let Some(resume) = &args.resume {
        forwarded.push("--resume".to_string());
        forwarded.push(resume.clone());
    }
    if args.continue_session {
        forwarded.push("--continue".to_string());
    }
    if let Some(worktree) = &args.worktree {
        forwarded.push("--worktree".to_string());
        forwarded.push(worktree.clone());
    }
    let prompt = args.prompt.join(" ").trim().to_string();
    if !prompt.is_empty() {
        forwarded.push(prompt);
    }
    forwarded
}

/// Replace the TUI with the non-interactive CLI so `justcode -p` behaves like
/// the Node entry point instead of opening the full-screen interface.
fn run_cli(args: &Args) -> Result<()> {
    let backend = match args.backend.clone() {
        Some(path) => path,
        None => BackendOptions::find_script()?,
    };
    let extension = backend
        .extension()
        .and_then(|value| value.to_str())
        .unwrap_or("ts");
    let cli = backend.with_file_name(format!("cli.{extension}"));
    if !cli.is_file() {
        anyhow::bail!("could not find the CLI next to {}", backend.display());
    }
    let runner = std::env::var("JUSTCODE_NODE").unwrap_or_else(|_| "node".to_string());
    let mut command = std::process::Command::new(runner);
    command.arg(cli).args(forward_cli_args(args));
    if let Some(cwd) = &args.cwd {
        command.current_dir(cwd);
    }
    let status = command
        .status()
        .with_context(|| format!("failed to start the justcode CLI for {}", backend.display()))?;
    std::process::exit(status.code().unwrap_or(1));
}

#[tokio::main]
async fn main() -> Result<()> {
    let args = Args::parse();

    if args.print {
        return run_cli(&args);
    }

    let theme = match args.theme.as_deref() {
        Some(name) => Theme::from_name(name).ok_or_else(|| {
            anyhow::anyhow!(
                "unknown theme {name:?}; try mono, justcode, midnight, light, or terminal"
            )
        })?,
        None => justcode_tui::theme::load_saved().unwrap_or(Theme::MONO),
    };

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

    let mode = if args.plan {
        Some("plan".to_string())
    } else if args.build {
        Some("build".to_string())
    } else if args.auto {
        Some("auto".to_string())
    } else {
        None
    };
    let options = BackendOptions {
        script,
        cwd: cwd.clone(),
        model: args.model,
        base_url: args.base_url,
        api_key: args.api_key,
        profile: args.profile,
        yolo: args.yolo,
        mode,
        reasoning: args.reasoning,
        reasoning_effort: args.reasoning_effort,
        resume: args.resume,
        continue_session: args.continue_session,
        worktree: args.worktree,
    };

    let mut backend = Backend::spawn(options)
        .await
        .context("failed to start the justcode backend")?;
    let mut app = App::new(theme);
    app.cwd = cwd.display().to_string();
    app.persist_theme = true;
    app.keybindings = KeyBindings::load_or_create(&cwd);
    app.mouse_capture = !args.no_mouse;
    app.inline = args.inline || std::env::var("JUSTCODE_INLINE").ok().as_deref() == Some("1");
    if let Action::Command { id, name, args } = app.bootstrap() {
        backend.command(&id, &name, args).await?;
    }

    let mut terminal = init_terminal(app.inline)?;
    enable_terminal_features(app.mouse_capture)?;
    install_panic_hook(app.inline);

    let result = run(&mut terminal, &mut app, &mut backend).await;

    disable_terminal_features();
    restore_terminal(app.inline);
    backend.close().await;

    result
}

fn default_editor() -> &'static str {
    if cfg!(windows) { "notepad" } else { "vi" }
}

fn default_pager() -> &'static str {
    if cfg!(windows) { "more" } else { "less -R" }
}

fn enable_terminal_features(mouse: bool) -> Result<()> {
    let mut stdout = io::stdout();
    // Keyboard enhancement is what makes Shift+Enter distinguishable from
    // Enter. Not every terminal implements it, so a rejection must not stop
    // the TUI from starting.
    let _ = execute!(
        stdout,
        PushKeyboardEnhancementFlags(KeyboardEnhancementFlags::DISAMBIGUATE_ESCAPE_CODES)
    );
    execute!(stdout, EnableFocusChange, EnableBracketedPaste)?;
    if mouse {
        execute!(stdout, EnableMouseCapture)?;
    }
    Ok(())
}

fn disable_terminal_features() {
    let mut stdout = io::stdout();
    let _ = execute!(
        stdout,
        PopKeyboardEnhancementFlags,
        DisableBracketedPaste,
        DisableFocusChange,
        DisableMouseCapture
    );
}

fn set_mouse(enabled: bool) -> Result<()> {
    let mut stdout = io::stdout();
    if enabled {
        execute!(stdout, EnableMouseCapture)?;
    } else {
        execute!(stdout, DisableMouseCapture)?;
    }
    Ok(())
}

fn init_terminal(inline: bool) -> Result<DefaultTerminal> {
    if inline {
        crossterm::terminal::enable_raw_mode()?;
        let height = crossterm::terminal::size()
            .map(|(_, height)| height)
            .unwrap_or(24);
        let viewport = (height / 2).clamp(6, 16);
        let backend = CrosstermBackend::new(io::stdout());
        Ok(Terminal::with_options(
            backend,
            TerminalOptions {
                viewport: Viewport::Inline(viewport),
            },
        )?)
    } else {
        Ok(ratatui::init())
    }
}

fn restore_terminal(inline: bool) {
    if inline {
        let _ = crossterm::terminal::disable_raw_mode();
        let _ = execute!(io::stdout(), crossterm::cursor::Show);
    } else {
        ratatui::restore();
    }
}

fn install_panic_hook(inline: bool) {
    let previous = std::panic::take_hook();
    std::panic::set_hook(Box::new(move |info| {
        let _ = crossterm::terminal::disable_raw_mode();
        if inline {
            let _ = execute!(
                io::stdout(),
                PopKeyboardEnhancementFlags,
                DisableBracketedPaste,
                DisableFocusChange,
                DisableMouseCapture,
                crossterm::cursor::Show
            );
        } else {
            let _ = execute!(
                io::stdout(),
                PopKeyboardEnhancementFlags,
                DisableBracketedPaste,
                DisableFocusChange,
                DisableMouseCapture,
                crossterm::terminal::LeaveAlternateScreen
            );
        }
        previous(info);
    }));
}

const FRAME_INTERVAL: Duration = Duration::from_millis(16);

async fn run(terminal: &mut DefaultTerminal, app: &mut App, backend: &mut Backend) -> Result<()> {
    let mut events = EventStream::new();
    let mut tick = interval(Duration::from_millis(90));
    tick.set_missed_tick_behavior(MissedTickBehavior::Skip);
    let mut inline_state = justcode_tui::inline::InlineState::new();

    let mut redraw = true;
    let mut last_draw = Instant::now() - FRAME_INTERVAL;

    loop {
        if redraw {
            // Coalesce bursts of events into at most ~60 frames per second.
            let elapsed = last_draw.elapsed();
            if elapsed < FRAME_INTERVAL {
                tokio::time::sleep(FRAME_INTERVAL - elapsed).await;
            }
            if app.inline {
                inline_state.flush(terminal, app)?;
            }
            draw_synchronized(terminal, app)?;
            last_draw = Instant::now();
            redraw = false;
            app.needs_redraw = false;
        }

        tokio::select! {
            maybe = events.next() => {
                match maybe {
                    Some(Ok(TermEvent::Key(key))) => {
                        let action = app.handle_key(key);
                        redraw = true;
                        if apply(action, app, backend, terminal).await? {
                            break;
                        }
                    }
                    Some(Ok(TermEvent::Paste(text))) => {
                        let action = app.handle_paste(&text);
                        redraw = true;
                        if apply(action, app, backend, terminal).await? {
                            break;
                        }
                    }
                    Some(Ok(TermEvent::FocusGained)) => app.set_focused(true),
                    Some(Ok(TermEvent::FocusLost)) => app.set_focused(false),
                    Some(Ok(TermEvent::Mouse(mouse))) => match mouse.kind {
                        MouseEventKind::ScrollUp => {
                            app.scroll_up(3);
                            redraw = true;
                        }
                        MouseEventKind::ScrollDown => {
                            app.scroll_down(3);
                            redraw = true;
                        }
                        // Mouse moves are ignored entirely: no redraw, no work.
                        _ => {}
                    },
                    Some(Ok(TermEvent::Resize(_, _))) => {
                        app.invalidate();
                        redraw = true;
                    }
                    Some(Err(error)) => {
                        app.notice(NoticeKind::Error, format!("input error: {error}"));
                        redraw = true;
                    }
                    None => break,
                }
            }
            message = backend.rx.recv() => {
                let mut closed = false;
                handle_backend(message, app, &mut closed);
                // Drain everything the backend has already produced so a burst
                // of stream deltas becomes one frame instead of hundreds.
                while let Ok(next) = backend.rx.try_recv() {
                    handle_backend(Some(next), app, &mut closed);
                    if closed {
                        break;
                    }
                }
                redraw = true;
                if closed {
                    break;
                }
            }
            // The tick only runs while a turn is active.
            _ = tick.tick(), if app.busy => {
                app.on_tick();
                redraw = true;
            }
        }

        if app.should_quit {
            break;
        }
    }

    Ok(())
}

fn handle_backend(message: Option<BackendMessage>, app: &mut App, closed: &mut bool) {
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
            *closed = true;
        }
        None => {
            app.on_backend_closed("the connection closed".to_string());
            *closed = true;
        }
    }
}

/// Draw inside a terminal synchronized-update block so partial frames never
/// flash on screen. Fall back to a plain draw if the terminal rejects it.
fn draw_synchronized(terminal: &mut DefaultTerminal, app: &mut App) -> Result<()> {
    use crossterm::SynchronizedUpdate;

    let mut stdout = io::stdout();
    let draw = |terminal: &mut DefaultTerminal, app: &mut App| -> Result<()> {
        if app.inline {
            terminal.draw(|frame| justcode_tui::ui::draw_inline(frame, app))?;
        } else {
            terminal.draw(|frame| justcode_tui::ui::draw(frame, app))?;
        }
        Ok(())
    };
    match stdout.sync_update(|_| draw(terminal, app)) {
        Ok(result) => {
            result?;
        }
        Err(_) => {
            draw(terminal, app)?;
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
        Action::Queue(text) => {
            backend.prompt_with_mode(&text, "queue").await?;
            Ok(false)
        }
        Action::Steer(text) => {
            backend.prompt_with_mode(&text, "steer").await?;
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
        Action::Question { id, answer } => {
            backend.question(&id, &answer).await?;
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
        Action::OpenPager(text) => {
            open_pager(app, terminal, &text)?;
            Ok(false)
        }
        Action::SetMouse(enabled) => {
            if let Err(error) = set_mouse(enabled) {
                app.notice(
                    NoticeKind::Warn,
                    format!("Could not change mouse capture: {error}"),
                );
            }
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
        .unwrap_or_else(|_| default_editor().to_string());
    let mut parts = editor.split_whitespace();
    let program = parts.next().unwrap_or("vi");
    let args: Vec<&str> = parts.collect();

    let inline = app.inline;
    restore_terminal(inline);
    disable_terminal_features();
    let status = std::process::Command::new(program)
        .args(&args)
        .arg(&path)
        .status();
    *terminal = init_terminal(inline)?;
    enable_terminal_features(app.mouse_capture)?;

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

fn open_pager(app: &mut App, terminal: &mut DefaultTerminal, text: &str) -> Result<()> {
    let path = std::env::temp_dir().join(format!("justcode-pager-{}.txt", std::process::id()));
    std::fs::write(&path, text).context("could not write the pager file")?;

    let pager = std::env::var("PAGER").unwrap_or_else(|_| default_pager().to_string());
    let mut parts = pager.split_whitespace();
    let program = parts.next().unwrap_or("less");
    let args: Vec<&str> = parts.collect();

    let inline = app.inline;
    restore_terminal(inline);
    disable_terminal_features();
    let status = std::process::Command::new(program)
        .args(&args)
        .arg(&path)
        .status();
    *terminal = init_terminal(inline)?;
    enable_terminal_features(app.mouse_capture)?;
    let _ = std::fs::remove_file(&path);

    if let Err(error) = status {
        app.notice(
            NoticeKind::Error,
            format!("Could not open {pager}: {error}"),
        );
    }
    app.invalidate();
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn editor_default_matches_the_platform() {
        if cfg!(windows) {
            assert_eq!(default_editor(), "notepad");
        } else {
            assert_eq!(default_editor(), "vi");
        }
    }

    #[test]
    fn pager_default_matches_the_platform() {
        if cfg!(windows) {
            assert_eq!(default_pager(), "more");
        } else {
            assert_eq!(default_pager(), "less -R");
        }
    }

    #[test]
    fn print_mode_forwards_the_prompt_and_flags_to_the_cli() {
        let args = Args::parse_from([
            "justcode-tui",
            "-p",
            "--profile",
            "work",
            "-m",
            "test-model",
            "--yolo",
            "explain",
            "this",
            "repo",
        ]);
        let forwarded = forward_cli_args(&args);
        assert_eq!(forwarded[0], "-p");
        assert!(
            forwarded
                .windows(2)
                .any(|pair| pair[0] == "--profile" && pair[1] == "work")
        );
        assert!(
            forwarded
                .windows(2)
                .any(|pair| pair[0] == "--model" && pair[1] == "test-model")
        );
        assert!(forwarded.contains(&"--yolo".to_string()));
        assert_eq!(
            forwarded.last().map(String::as_str),
            Some("explain this repo")
        );
    }
}
