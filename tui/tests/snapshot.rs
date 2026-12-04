//! Snapshot tests for the full-screen renderer.
//!
//! The fixtures come from `justcode_tui::demo`, the same data used for the
//! README screenshots. Set `UPDATE_SNAPSHOTS=1` to rewrite the expected files.

use std::fs;
use std::path::PathBuf;

use justcode_tui::app::{Permission, PickerItem, SearchState};
use justcode_tui::demo::{demo_app, model, session};
use justcode_tui::{App, Modal, Theme, draw};
use ratatui::Terminal;
use ratatui::backend::TestBackend;

const WIDTH: u16 = 120;
const HEIGHT: u16 = 44;

fn snapshot_dir() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("tests/snapshots")
}

fn buffer_text(terminal: &Terminal<TestBackend>) -> String {
    let buffer = terminal.backend().buffer();
    let mut text = String::new();
    for y in 0..HEIGHT {
        let mut line = String::new();
        for x in 0..WIDTH {
            let symbol = buffer.cell((x, y)).map(|cell| cell.symbol()).unwrap_or(" ");
            line.push_str(symbol);
        }
        text.push_str(line.trim_end());
        text.push('\n');
    }
    text
}

fn assert_snapshot(name: &str, app: &mut App) {
    let mut terminal = Terminal::new(TestBackend::new(WIDTH, HEIGHT)).expect("test terminal");
    terminal
        .draw(|frame| draw(frame, app))
        .expect("draw a frame");
    let actual = buffer_text(&terminal);

    let dir = snapshot_dir();
    let path = dir.join(format!("{name}.txt"));
    if std::env::var_os("UPDATE_SNAPSHOTS").is_some() || !path.exists() {
        fs::create_dir_all(&dir).expect("create snapshot directory");
        fs::write(&path, &actual).expect("write snapshot");
    }
    let expected = fs::read_to_string(&path).expect("read snapshot");
    assert_eq!(
        actual, expected,
        "snapshot {name} changed; run with UPDATE_SNAPSHOTS=1 after reviewing"
    );
}

fn models() -> Vec<justcode_tui::ModelInfo> {
    vec![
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
    ]
}

fn sessions() -> Vec<justcode_tui::SessionSummary> {
    vec![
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
    ]
}

#[test]
fn transcript_snapshot() {
    let mut app = demo_app();
    assert_snapshot("transcript", &mut app);
}

#[test]
fn models_picker_snapshot() {
    let mut app = demo_app();
    app.models = models();
    app.show_models_picker();
    if let Some(Modal::Picker(picker)) = &mut app.modal {
        picker.selected = 1;
    }
    assert_snapshot("models", &mut app);
}

#[test]
fn sessions_picker_snapshot() {
    let mut app = demo_app();
    app.sessions = sessions();
    app.show_sessions_picker();
    assert_snapshot("sessions", &mut app);
}

#[test]
fn permission_snapshot() {
    let mut app = demo_app();
    app.modal = Some(Modal::Permission(Permission {
        id: "perm_1".to_string(),
        tool: "edit".to_string(),
        summary: "src/provider.ts".to_string(),
        args: serde_json::json!({ "path": "src/provider.ts" }),
        preview: Some(
            "--- a/src/provider.ts\n\
             +++ b/src/provider.ts\n\
             @@ -118,5 +118,9 @@ async function backoff(attempt: number, response?: Response) {\n\
             -  const delay = Math.min(2 ** attempt * 250, 8000);\n\
             +  const header = response?.headers.get('retry-after');\n\
             +  const hinted = header ? Number(header) * 1000 : Number.NaN;\n\
             +  const delay = Number.isFinite(hinted)\n\
             +    ? Math.min(hinted, 30_000)\n\
             +    : Math.min(2 ** attempt * 250, 8000);\n\
               await sleep(delay);\n\
             }\n"
            .to_string(),
        ),
    }));
    assert_snapshot("permission", &mut app);
}

#[test]
fn help_snapshot() {
    let mut app = demo_app();
    app.modal = Some(Modal::Help);
    assert_snapshot("help", &mut app);
}

#[test]
fn command_popup_snapshot() {
    let mut app = demo_app();
    app.composer.insert_str("/mo");
    assert_snapshot("commands", &mut app);
}

#[test]
fn rewind_picker_snapshot() {
    let mut app = demo_app();
    app.show_rewind_picker(vec![
        PickerItem::new("18", "#18  auto    Dec 04 12:41")
            .description("after tests passed")
            .meta("12.4k / 420 out"),
        PickerItem::new("17", "#17  manual  Dec 04 12:20")
            .description("before refactor")
            .meta("10.1k / 380 out"),
        PickerItem::new("16", "#16  auto    Dec 04 11:58")
            .description("after provider fix")
            .meta("9.8k / 350 out"),
    ]);
    assert_snapshot("rewind", &mut app);
}

#[test]
fn search_snapshot() {
    let mut app = demo_app();
    app.search = Some(SearchState {
        query: "Retry".to_string(),
        matches: vec![0, 3],
        current: 0,
    });
    assert_snapshot("search", &mut app);
}

#[test]
fn light_theme_snapshot() {
    let mut app = demo_app();
    app.set_theme(Theme::LIGHT);
    assert_snapshot("light", &mut app);
}
