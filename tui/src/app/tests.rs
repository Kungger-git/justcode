use super::*;
use crate::protocol::Event;
use ratatui::crossterm::event::{KeyCode, KeyEvent, KeyEventKind, KeyModifiers};
use serde_json::json;

fn app() -> App {
    App::new(Theme::MONO)
}

fn key(code: KeyCode) -> KeyEvent {
    KeyEvent::new(code, KeyModifiers::NONE)
}

fn ctrl(character: char) -> KeyEvent {
    KeyEvent::new(KeyCode::Char(character), KeyModifiers::CONTROL)
}

fn alt(character: char) -> KeyEvent {
    KeyEvent::new(KeyCode::Char(character), KeyModifiers::ALT)
}

#[test]
fn streams_assistant_text_into_one_entry() {
    let mut app = app();
    app.on_event(Event::TurnStart);
    app.on_event(Event::Text {
        text: "Hel".to_string(),
    });
    app.on_event(Event::Text {
        text: "lo".to_string(),
    });
    assert!(app.busy);
    assert_eq!(app.entries.len(), 1);
    match &app.entries[0] {
        Entry::Assistant(text) => assert_eq!(text, "Hello"),
        other => panic!("expected assistant text, got {other:?}"),
    }
}

#[test]
fn a_tool_card_is_updated_when_the_tool_finishes() {
    let mut app = app();
    app.on_event(Event::ToolStart {
        id: "tool_1".to_string(),
        name: "bash".to_string(),
        summary: "echo hi".to_string(),
        args: json!({}),
    });
    app.on_event(Event::ToolEnd {
        id: "tool_1".to_string(),
        name: "bash".to_string(),
        output: "hi\n".to_string(),
        duration_ms: 12,
        is_error: false,
    });
    match &app.entries[0] {
        Entry::Tool(card) => {
            assert_eq!(card.name, "bash");
            assert_eq!(card.output.as_deref(), Some("hi\n"));
            assert_eq!(card.duration_ms, 12);
            assert!(!card.is_error);
            assert!(!card.is_running());
        }
        other => panic!("expected a tool card, got {other:?}"),
    }
}

#[test]
fn consecutive_reads_are_grouped_into_one_card() {
    let mut app = app();
    app.on_event(Event::ToolStart {
        id: "read_1".to_string(),
        name: "read".to_string(),
        summary: "src/main.rs".to_string(),
        args: json!({}),
    });
    app.on_event(Event::ToolStart {
        id: "read_2".to_string(),
        name: "read".to_string(),
        summary: "src/app.rs".to_string(),
        args: json!({}),
    });
    assert_eq!(app.entries.len(), 1);
    let Entry::Tool(card) = &app.entries[0] else {
        panic!("expected a tool card");
    };
    assert_eq!(card.calls.len(), 2);
    assert!(card.is_running());

    app.on_event(Event::ToolEnd {
        id: "read_1".to_string(),
        name: "read".to_string(),
        output: "one".to_string(),
        duration_ms: 3,
        is_error: false,
    });
    app.on_event(Event::ToolEnd {
        id: "read_2".to_string(),
        name: "read".to_string(),
        output: "two".to_string(),
        duration_ms: 5,
        is_error: false,
    });
    let Entry::Tool(card) = &app.entries[0] else {
        panic!("expected a tool card");
    };
    assert!(!card.is_running());
    assert_eq!(card.duration_ms, 8);
    assert_eq!(card.calls.len(), 2);
}

#[test]
fn todo_tool_output_updates_the_panel() {
    let mut app = app();
    app.update_todos("1. [x] read code\n2. [>] write tests\n3. [ ] ship\n");
    assert_eq!(app.todos.len(), 3);
    assert_eq!(app.todos[0].status, TodoStatus::Done);
    assert_eq!(app.todos[1].status, TodoStatus::InProgress);
    assert_eq!(app.todos[2].status, TodoStatus::Pending);
}

#[test]
fn denying_a_permission_adds_a_notice_and_returns_the_answer() {
    let mut app = app();
    app.on_event(Event::PermissionRequest {
        id: "perm_1".to_string(),
        tool: "write".to_string(),
        summary: "notes.txt".to_string(),
        args: json!({ "path": "notes.txt" }),
        preview: None,
    });
    assert!(matches!(app.modal, Some(Modal::Permission(_))));

    let action = app.handle_key(key(KeyCode::Esc));
    match action {
        Action::Permission { id, answer } => {
            assert_eq!(id, "perm_1");
            assert_eq!(answer, "deny");
        }
        other => panic!("expected a permission action, got {other:?}"),
    }
    assert!(app.pending_permission.is_none());
    assert!(app.modal.is_none());
    assert!(app.entries.iter().any(|entry| matches!(
        entry,
        Entry::Notice {
            kind: NoticeKind::Warn,
            ..
        }
    )));
}

#[test]
fn models_response_populates_the_picker() {
    let mut app = app();
    let action = app.open_models();
    let Action::Command { id, name, .. } = action else {
        panic!("expected a command action");
    };
    assert_eq!(name, "models.list");
    assert!(app.models_loading);

    app.on_event(Event::Response {
        id,
        ok: true,
        value: Some(json!([
            { "id": "one", "name": "One", "context": 32000 },
            { "id": "two" }
        ])),
        error: None,
    });
    assert!(!app.models_loading);
    assert_eq!(app.models.len(), 2);
    match &app.modal {
        Some(Modal::Picker(picker)) => {
            assert_eq!(picker.kind, PickerKind::Models);
            assert_eq!(picker.items.len(), 2);
        }
        other => panic!("expected the model picker, got {other:?}"),
    }
}

#[test]
fn sessions_picker_supports_forking() {
    let mut app = app();
    app.sessions = vec![crate::protocol::SessionSummary {
        id: "ses_1".to_string(),
        title: "old work".to_string(),
        cwd: "/tmp".to_string(),
        updated_at: 0,
        model: "m".to_string(),
    }];
    app.show_sessions_picker();
    let action = app.handle_key(KeyEvent::new(KeyCode::Char('f'), KeyModifiers::CONTROL));
    match action {
        Action::Command { name, args, .. } => {
            assert_eq!(name, "session.fork");
            assert_eq!(args["id"], "ses_1");
        }
        other => panic!("expected a fork command, got {other:?}"),
    }
}

#[test]
fn resume_with_an_id_loads_that_session_instead_of_opening_the_picker() {
    let mut app = app();
    let action = app.run_slash("/resume ses_42");
    match action {
        Action::Command { name, args, .. } => {
            assert_eq!(name, "session.load");
            assert_eq!(args["id"], "ses_42");
        }
        other => panic!("expected a session load command, got {other:?}"),
    }
    assert!(app.modal.is_none());
}

#[test]
fn slash_popup_filters_as_you_type() {
    let mut app = app();
    app.composer.insert_str("/mo");
    let matches = app.slash_matches();
    assert!(matches.iter().any(|item| item.name == "/model"));
    assert!(matches.iter().any(|item| item.name == "/models"));
    assert!(!matches.iter().any(|item| item.name == "/help"));

    let action = app.handle_key(key(KeyCode::Enter));
    assert!(matches!(action, Action::None));
    assert_eq!(app.composer_text(), "/model ");
}

#[test]
fn exactly_typed_slash_command_runs_immediately() {
    let mut app = app();
    app.composer.insert_str("/theme light");
    app.handle_key(key(KeyCode::Enter));
    assert_eq!(app.theme.name, "light");
    assert!(app.composer_is_empty());
}

#[test]
fn effort_replaces_think_in_the_command_list() {
    assert!(SLASH_COMMANDS.iter().any(|(name, _)| *name == "/effort"));
    assert!(SLASH_COMMANDS.iter().all(|(name, _)| *name != "/think"));
}

#[test]
fn effort_command_sets_effort_and_emits_a_command() {
    let mut app = app();
    app.composer.insert_str("/effort high");
    let action = app.handle_key(key(KeyCode::Enter));
    match action {
        Action::Command { name, args, .. } => {
            assert_eq!(name, "reasoning.effort");
            assert_eq!(args["effort"], "high");
        }
        other => panic!("expected a reasoning command, got {other:?}"),
    }
    assert_eq!(app.reasoning_effort.as_deref(), Some("high"));
}

#[test]
fn effort_off_maps_to_none_and_default_clears_it() {
    let mut app = app();
    app.composer.insert_str("/effort off");
    let action = app.handle_key(key(KeyCode::Enter));
    let Action::Command { args, .. } = action else {
        panic!("expected a reasoning command");
    };
    assert_eq!(args["effort"], "none");
    assert_eq!(app.reasoning_effort.as_deref(), Some("none"));

    app.composer.insert_str("/effort default");
    let action = app.handle_key(key(KeyCode::Enter));
    let Action::Command { args, .. } = action else {
        panic!("expected a reasoning command");
    };
    assert!(args["effort"].is_null());
    assert_eq!(app.reasoning_effort, None);
}

#[test]
fn effort_without_argument_opens_a_picker_and_applies_selection() {
    let mut app = app();
    app.reasoning_effort = Some("high".to_string());
    app.composer.insert_str("/effort");
    assert!(matches!(app.handle_key(key(KeyCode::Enter)), Action::None));
    match &app.modal {
        Some(Modal::Picker(picker)) => {
            assert_eq!(picker.kind, PickerKind::Effort);
            assert_eq!(picker.items.len(), 7);
            let current = picker.items.iter().find(|item| item.current).unwrap();
            assert_eq!(current.id, "high");
        }
        other => panic!("expected the effort picker, got {other:?}"),
    }

    for character in "low".chars() {
        app.handle_key(key(KeyCode::Char(character)));
    }
    let action = app.handle_key(key(KeyCode::Enter));
    let Action::Command { name, args, .. } = action else {
        panic!("expected a reasoning command");
    };
    assert_eq!(name, "reasoning.effort");
    assert_eq!(args["effort"], "low");
    assert_eq!(app.reasoning_effort.as_deref(), Some("low"));
    assert!(app.modal.is_none());
}

#[test]
fn theme_without_argument_opens_a_picker_and_applies_selection() {
    let mut app = app();
    app.composer.insert_str("/theme");
    assert!(matches!(app.handle_key(key(KeyCode::Enter)), Action::None));
    match &app.modal {
        Some(Modal::Picker(picker)) => {
            assert_eq!(picker.kind, PickerKind::Theme);
            assert_eq!(picker.items.len(), Theme::ALL.len());
            let current = picker.items.iter().find(|item| item.current).unwrap();
            assert_eq!(current.id, "mono");
        }
        other => panic!("expected the theme picker, got {other:?}"),
    }

    for character in "light".chars() {
        app.handle_key(key(KeyCode::Char(character)));
    }
    assert!(matches!(app.handle_key(key(KeyCode::Enter)), Action::None));
    assert_eq!(app.theme.name, "light");
    assert!(app.modal.is_none());
}

#[test]
fn mode_without_argument_opens_a_picker_and_switches_mode() {
    let mut app = app();
    app.composer.insert_str("/mode");
    assert!(matches!(app.handle_key(key(KeyCode::Enter)), Action::None));
    match &app.modal {
        Some(Modal::Picker(picker)) => {
            assert_eq!(picker.kind, PickerKind::Mode);
            assert_eq!(picker.items.len(), 3);
            let current = picker.items.iter().find(|item| item.current).unwrap();
            assert_eq!(current.id, "plan");
        }
        other => panic!("expected the mode picker, got {other:?}"),
    }

    for character in "auto".chars() {
        app.handle_key(key(KeyCode::Char(character)));
    }
    let action = app.handle_key(key(KeyCode::Enter));
    let Action::Command { name, args, .. } = action else {
        panic!("expected a mode command");
    };
    assert_eq!(name, "mode.set");
    assert_eq!(args["mode"], "auto");
    assert_eq!(app.mode, Mode::Auto);
    assert!(app.modal.is_none());
}

#[test]
fn default_mode_is_plan() {
    let app = app();
    assert_eq!(app.mode, Mode::Plan);
}

#[test]
fn shift_tab_cycles_plan_build_and_auto() {
    let mut app = app();
    let action = app.handle_key(KeyEvent::new(KeyCode::BackTab, KeyModifiers::SHIFT));
    let Action::Command { name, args, .. } = action else {
        panic!("expected a mode command");
    };
    assert_eq!(name, "mode.set");
    assert_eq!(args["mode"], "build");
    assert_eq!(app.mode, Mode::Build);

    let action = app.handle_key(KeyEvent::new(KeyCode::BackTab, KeyModifiers::SHIFT));
    let Action::Command { args, .. } = action else {
        panic!("expected a mode command");
    };
    assert_eq!(args["mode"], "auto");
    assert_eq!(app.mode, Mode::Auto);

    let action = app.handle_key(KeyEvent::new(KeyCode::BackTab, KeyModifiers::SHIFT));
    let Action::Command { args, .. } = action else {
        panic!("expected a mode command");
    };
    assert_eq!(args["mode"], "plan");
    assert_eq!(app.mode, Mode::Plan);
}

#[test]
fn mode_command_rejects_accept_edits() {
    let mut app = app();
    app.set_composer_text("/mode accept-edits");
    let action = app.handle_key(key(KeyCode::Enter));
    assert!(matches!(action, Action::None));
    assert_eq!(app.mode, Mode::Plan);
}

#[test]
fn review_and_worktree_commands_parse_their_arguments() {
    let mut app = app();
    app.set_composer_text("/review base main");
    match app.handle_key(key(KeyCode::Enter)) {
        Action::Command { name, args, .. } => {
            assert_eq!(name, "review.start");
            assert_eq!(args["staged"], false);
            assert_eq!(args["base"], "main");
        }
        other => panic!("expected a review command, got {other:?}"),
    }

    app.set_composer_text("/review staged");
    match app.handle_key(key(KeyCode::Enter)) {
        Action::Command { args, .. } => {
            assert_eq!(args["staged"], true);
            assert_eq!(args["base"], "");
        }
        other => panic!("expected a review command, got {other:?}"),
    }

    app.set_composer_text("/worktree new feature main");
    match app.handle_key(key(KeyCode::Enter)) {
        Action::Command { name, args, .. } => {
            assert_eq!(name, "worktree.new");
            assert_eq!(args["name"], "feature");
            assert_eq!(args["base"], "main");
        }
        other => panic!("expected a worktree command, got {other:?}"),
    }
}

#[test]
fn custom_commands_appear_in_the_palette_and_run() {
    let mut app = app();
    app.commands.push(CustomCommandInfo {
        name: "team/review".to_string(),
        description: "Review the change".to_string(),
        source: "project".to_string(),
    });
    app.composer.insert_str("/team");
    let matches = app.slash_matches();
    assert!(matches.iter().any(|item| item.name == "/team/review"));

    app.set_composer_text("/team/review src/auth.ts");
    let action = app.handle_key(key(KeyCode::Enter));
    match action {
        Action::Command { name, args, .. } => {
            assert_eq!(name, "custom.run");
            assert_eq!(args["name"], "team/review");
            assert_eq!(args["arguments"], "src/auth.ts");
        }
        other => panic!("expected a custom command action, got {other:?}"),
    }
    assert!(app.busy);
}

#[test]
fn mention_completion_replaces_the_partial_token() {
    let mut app = app();
    app.files = vec!["src/auth.ts".to_string(), "src/provider.ts".to_string()];
    app.set_composer_text("check @aut");
    assert_eq!(app.mention_matches(), vec!["src/auth.ts".to_string()]);
    app.handle_key(key(KeyCode::Tab));
    assert_eq!(app.composer_text(), "check @src/auth.ts ");
}

#[test]
fn history_search_filters_and_inserts_a_prompt() {
    let mut app = app();
    app.history = vec![
        "fix the parser".to_string(),
        "write the docs".to_string(),
        "fix the tests".to_string(),
    ];
    app.handle_key(alt('r'));
    assert!(matches!(app.modal, Some(Modal::History)));
    for c in "fix".chars() {
        app.handle_key(key(KeyCode::Char(c)));
    }
    app.handle_key(key(KeyCode::Enter));
    assert!(app.modal.is_none());
    assert_eq!(app.composer_text(), "fix the tests");
}

#[test]
fn text_replace_finalizes_or_removes_streamed_text() {
    let mut app = app();
    app.on_event(Event::TurnStart);
    app.on_event(Event::Text {
        text: "<tool_call>raw".to_string(),
    });
    app.on_event(Event::TextReplace {
        text: String::new(),
    });
    assert!(app.entries.is_empty());

    app.on_event(Event::Text {
        text: "escaped\\nraw".to_string(),
    });
    app.on_event(Event::TextReplace {
        text: "formatted\nraw".to_string(),
    });
    assert_eq!(app.entries.len(), 1);
    match &app.entries[0] {
        Entry::Assistant(text) => assert_eq!(text, "formatted\nraw"),
        other => panic!("expected assistant text, got {other:?}"),
    }
}

#[test]
fn history_prefers_formatted_display_text() {
    let mut app = app();
    app.on_event(Event::History {
        messages: vec![
            crate::protocol::HistoryMessage {
                role: "assistant".to_string(),
                content: Some(
                    "<tool_call>{\"name\":\"write\",\"arguments\":{}}</tool_call>".to_string(),
                ),
                display: Some(String::new()),
                tool_call_id: None,
                tool_calls: Vec::new(),
            },
            crate::protocol::HistoryMessage {
                role: "assistant".to_string(),
                content: Some("raw\\nescaped".to_string()),
                display: Some("clean\ntext".to_string()),
                tool_call_id: None,
                tool_calls: Vec::new(),
            },
        ],
    });
    let assistant: Vec<&String> = app
        .entries
        .iter()
        .filter_map(|entry| match entry {
            Entry::Assistant(text) => Some(text),
            _ => None,
        })
        .collect();
    assert_eq!(assistant.len(), 1);
    assert_eq!(assistant[0], "clean\ntext");
}

#[test]
fn resumed_history_replays_tool_cards_and_results() {
    let mut app = app();
    app.on_event(Event::History {
        messages: vec![
            crate::protocol::HistoryMessage {
                role: "user".to_string(),
                content: Some("read the file".to_string()),
                display: None,
                tool_call_id: None,
                tool_calls: Vec::new(),
            },
            crate::protocol::HistoryMessage {
                role: "assistant".to_string(),
                content: None,
                display: None,
                tool_call_id: None,
                tool_calls: vec![crate::protocol::HistoryToolCall {
                    id: "call_1".to_string(),
                    name: "read".to_string(),
                    summary: "src/main.ts".to_string(),
                }],
            },
            crate::protocol::HistoryMessage {
                role: "tool".to_string(),
                content: Some("Error: missing file".to_string()),
                display: None,
                tool_call_id: Some("call_1".to_string()),
                tool_calls: Vec::new(),
            },
        ],
    });

    let cards: Vec<&ToolCard> = app
        .entries
        .iter()
        .filter_map(|entry| match entry {
            Entry::Tool(card) => Some(card),
            _ => None,
        })
        .collect();
    assert_eq!(cards.len(), 1);
    assert_eq!(cards[0].name, "read");
    assert_eq!(cards[0].summary, "src/main.ts");
    assert_eq!(cards[0].output.as_deref(), Some("Error: missing file"));
    assert!(cards[0].is_error);
}

#[test]
fn resumed_session_prompts_are_searchable() {
    let mut app = app();
    app.on_event(Event::History {
        messages: vec![
            crate::protocol::HistoryMessage {
                role: "user".to_string(),
                content: Some("fix the parser regression".to_string()),
                display: None,
                tool_call_id: None,
                tool_calls: Vec::new(),
            },
            crate::protocol::HistoryMessage {
                role: "assistant".to_string(),
                content: Some("Done.".to_string()),
                display: None,
                tool_call_id: None,
                tool_calls: Vec::new(),
            },
            crate::protocol::HistoryMessage {
                role: "user".to_string(),
                content: Some("write the docs".to_string()),
                display: None,
                tool_call_id: None,
                tool_calls: Vec::new(),
            },
        ],
    });
    app.handle_key(alt('r'));
    for c in "parser".chars() {
        app.handle_key(key(KeyCode::Char(c)));
    }
    app.handle_key(key(KeyCode::Enter));
    assert_eq!(app.composer_text(), "fix the parser regression");
}

#[test]
fn bang_runs_a_shell_command_and_creates_a_tool_card() {
    let mut app = app();
    app.mode = Mode::Build;
    app.set_composer_text("! echo hi");
    let action = app.handle_key(key(KeyCode::Enter));
    match action {
        Action::Command { name, args, .. } => {
            assert_eq!(name, "shell.run");
            assert_eq!(args["command"], "echo hi");
        }
        other => panic!("expected a shell command action, got {other:?}"),
    }
    assert!(app.busy);
    assert!(matches!(
        app.entries.last(),
        Some(Entry::Tool(card)) if card.name == "bash"
    ));
}

#[test]
fn plan_mode_blocks_bang_shell_commands() {
    let mut app = app();
    app.mode = Mode::Plan;
    app.set_composer_text("! rm -rf build");
    let action = app.handle_key(key(KeyCode::Enter));
    assert!(matches!(action, Action::None));
    assert!(!app.busy);
    assert!(app.entries.iter().any(|entry| matches!(
        entry,
        Entry::Notice {
            kind: NoticeKind::Warn,
            ..
        }
    )));
}

#[test]
fn alt_g_requests_the_external_editor() {
    let mut app = app();
    let action = app.handle_key(alt('g'));
    assert!(matches!(action, Action::ExternalEditor));
}

#[test]
fn typing_at_lazily_loads_the_file_list() {
    let mut app = app();
    let action = app.handle_key(key(KeyCode::Char('@')));
    match action {
        Action::Command { name, .. } => assert_eq!(name, "files.list"),
        other => panic!("expected a files request, got {other:?}"),
    }
    assert!(app.files_loading);
}

#[test]
fn cycling_the_theme_keeps_the_composer_text() {
    let mut app = app();
    app.set_composer_text("keep this\nand this");
    app.handle_key(alt('t'));
    assert_eq!(app.composer_text(), "keep this\nand this");
    assert_eq!(app.theme.name, "light");
}

#[test]
fn permission_enter_does_not_approve() {
    let mut app = app();
    app.on_event(Event::PermissionRequest {
        id: "perm_1".to_string(),
        tool: "write".to_string(),
        summary: "notes.txt".to_string(),
        args: json!({ "path": "notes.txt" }),
        preview: None,
    });
    let action = app.handle_key(key(KeyCode::Enter));
    assert!(matches!(action, Action::None));
    assert!(app.pending_permission.is_some());
    assert!(matches!(app.modal, Some(Modal::Permission(_))));
}

#[test]
fn bracketed_paste_adds_multiline_text_without_submitting() {
    let mut app = app();
    let action = app.handle_paste("first line\nsecond line");
    assert!(matches!(action, Action::None));
    assert_eq!(app.composer_text(), "first line\nsecond line");
    assert!(!app.busy);
}

#[test]
fn large_pastes_become_chips_and_expand_on_submit() {
    let mut app = app();
    let big = "line\n".repeat(40);
    app.handle_paste(&big);
    assert_eq!(app.pastes.len(), 1);
    assert!(app.composer_text().contains("[pasted #1: 40 lines]"));
    assert!(!app.composer_text().contains("line\nline"));

    let action = app.handle_key(key(KeyCode::Enter));
    let Action::Prompt(text) = action else {
        panic!("expected a prompt action");
    };
    assert!(text.contains("line\nline"));
    assert!(app.pastes.is_empty());
}

#[test]
fn key_release_events_are_ignored() {
    let mut app = app();
    let mut event = KeyEvent::new(KeyCode::Char('x'), KeyModifiers::NONE);
    event.kind = KeyEventKind::Release;
    let action = app.handle_key(event);
    assert!(matches!(action, Action::None));
    assert!(app.composer_is_empty());
}

#[test]
fn emacs_composer_keys_reach_the_textarea() {
    let mut app = app();
    app.set_composer_text("hello world");
    app.handle_key(ctrl('a'));
    app.handle_key(key(KeyCode::Char('X')));
    assert_eq!(app.composer_text(), "Xhello world");
}

#[test]
fn shift_enter_inserts_a_newline() {
    let mut app = app();
    app.composer.insert_str("first");
    app.handle_key(KeyEvent::new(KeyCode::Enter, KeyModifiers::SHIFT));
    app.composer.insert_str("second");
    assert_eq!(app.composer_text(), "first\nsecond");
    assert!(!app.busy);
}

#[test]
fn double_escape_opens_the_rewind_picker() {
    let mut app = app();
    let first = app.handle_key(key(KeyCode::Esc));
    assert!(matches!(first, Action::None));
    assert!(app.modal.is_none());
    let second = app.handle_key(key(KeyCode::Esc));
    match second {
        Action::Command { name, .. } => assert_eq!(name, "checkpoints.list"),
        other => panic!("expected a checkpoint request, got {other:?}"),
    }
    assert_eq!(
        app.pending_requests.values().next(),
        Some(&RequestKind::RewindList)
    );
}

#[test]
fn spinner_ticks_refresh_running_tool_cards() {
    let mut app = app();
    app.busy = true;
    app.cache_dirty = false;
    app.on_tick();
    assert_eq!(app.spinner, 1);
    assert!(app.spinner_dirty);
    assert!(app.needs_redraw);
}

#[test]
fn hidden_reasoning_is_kept_and_can_be_expanded() {
    let mut app = app();
    app.reasoning = false;
    app.on_event(Event::Reasoning {
        text: "hidden thought".to_string(),
    });
    assert!(app.entries.iter().any(
        |entry| matches!(entry, Entry::Reasoning(reasoning) if reasoning.text == "hidden thought")
    ));

    app.reasoning = true;
    app.invalidate();
    let lines = crate::ui::build_transcript_for_test(&app, 80);
    let rendered = lines
        .iter()
        .map(|line| line.to_string())
        .collect::<Vec<_>>()
        .join("\n");
    assert!(rendered.contains("hidden thought"));
}

#[test]
fn command_requests_are_registered_for_their_responses() {
    let mut app = app();
    app.mode = Mode::Plan;
    let action = app.handle_key(KeyEvent::new(KeyCode::BackTab, KeyModifiers::SHIFT));
    let Action::Command { id, .. } = action else {
        panic!("expected a command action");
    };
    assert!(app.pending_requests.contains_key(&id));

    app.on_event(Event::Response {
        id,
        ok: false,
        value: None,
        error: Some("nope".to_string()),
    });
    assert!(app.pending_requests.is_empty());
}

#[test]
fn enter_while_busy_queues_and_alt_enter_steers() {
    let mut app = app();
    app.busy = true;

    app.set_composer_text("run the tests");
    let action = app.handle_key(KeyEvent::new(KeyCode::Enter, KeyModifiers::NONE));
    assert!(matches!(action, Action::Queue(text) if text == "run the tests"));
    assert_eq!(app.queued, vec!["run the tests".to_string()]);
    assert!(app.steering.is_empty());
    assert!(app.composer_is_empty());

    app.set_composer_text("focus on failures");
    let action = app.handle_key(KeyEvent::new(KeyCode::Enter, KeyModifiers::ALT));
    assert!(matches!(action, Action::Steer(text) if text == "focus on failures"));
    assert_eq!(app.steering, vec!["focus on failures".to_string()]);
    assert_eq!(app.queued.len(), 1);
}

#[test]
fn queue_events_replace_chips_and_turn_end_clears_steering() {
    let mut app = app();
    app.on_event(Event::Queue {
        queued: vec!["next".to_string()],
        steering: vec!["guide".to_string()],
    });
    assert_eq!(app.queued, vec!["next".to_string()]);
    assert_eq!(app.steering, vec!["guide".to_string()]);

    app.busy = true;
    app.on_event(Event::TurnEnd {
        cancelled: false,
        failed: false,
    });
    assert!(app.steering.is_empty());
}

#[test]
fn ctrl_f_searches_the_transcript() {
    let mut app = app();
    app.on_event(Event::Text {
        text: "the parser is broken".to_string(),
    });
    let action = app.handle_key(ctrl('f'));
    assert!(matches!(action, Action::None));
    assert!(app.search.is_some());
    for c in "parser".chars() {
        app.handle_key(key(KeyCode::Char(c)));
    }
    let search = app.search.as_ref().unwrap();
    assert_eq!(search.query, "parser");
    assert_eq!(search.matches.len(), 1);
    app.handle_key(key(KeyCode::Esc));
    assert!(app.search.is_none());
}

#[test]
fn mouse_binding_toggles_capture() {
    let mut app = app();
    assert!(app.mouse_capture);
    let action = app.handle_key(alt('m'));
    assert!(matches!(action, Action::SetMouse(false)));
    assert!(!app.mouse_capture);
}

#[test]
fn notifications_use_the_osc_9_escape() {
    assert_eq!(
        osc_notification("justcode", "turn finished"),
        "\u{1b}]9;justcode: turn finished\u{7}"
    );
}

#[test]
fn a_question_modal_returns_the_selected_options() {
    let mut app = app();
    let event: Event = serde_json::from_str(
        r#"{"type":"question","id":"ask_1","question":"Which database?","options":[{"label":"SQLite","value":"sqlite"},{"label":"Postgres","description":"server"}],"multiple":true}"#,
    )
    .unwrap();
    app.on_event(event);
    assert!(matches!(app.modal, Some(Modal::Question(_))));
    app.handle_key(key(KeyCode::Char(' ')));
    app.handle_key(key(KeyCode::Down));
    app.handle_key(key(KeyCode::Char(' ')));
    let action = app.handle_key(key(KeyCode::Enter));
    match action {
        Action::Question { id, answer } => {
            assert_eq!(id, "ask_1");
            assert_eq!(answer, vec!["sqlite".to_string(), "Postgres".to_string()]);
        }
        other => panic!("expected a question answer, got {other:?}"),
    }
    assert!(app.modal.is_none());
}

#[test]
fn the_bell_flag_is_updated_from_state_events() {
    let mut app = app();
    assert!(!app.bell);
    let event: Event = serde_json::from_str(
        r#"{"type":"state","session":{"id":"ses_1","title":"test"},"model":"test-model","endpoint":"https://example.com/v1","plan":false,"yolo":false,"reasoning":false,"reasoning_effort":null,"bell":true,"git_branch":null,"git_dirty":false}"#,
    )
    .unwrap();
    app.on_event(event);
    assert!(app.bell);
}

#[test]
fn deleting_a_session_requires_confirmation() {
    let mut app = app();
    app.session.title = "meeting notes".to_string();
    let action = app.run_slash("/delete");
    assert!(matches!(action, Action::None));
    match &app.modal {
        Some(Modal::Confirm(confirm)) => {
            assert!(confirm.prompt.contains("meeting notes"));
            assert_eq!(confirm.command, "session.delete");
        }
        other => panic!("expected a confirmation, got {other:?}"),
    }
    let action = app.handle_key(key(KeyCode::Char('y')));
    match action {
        Action::Command { name, .. } => assert_eq!(name, "session.delete"),
        other => panic!("expected a delete request, got {other:?}"),
    }
    assert!(app.modal.is_none());
}

#[test]
fn budget_slash_command_sets_and_reads_caps() {
    let mut app = app();
    match app.run_slash("/budget session 5") {
        Action::Command { name, args, .. } => {
            assert_eq!(name, "budget.set");
            assert_eq!(args["sessionUsd"], 5.0);
        }
        other => panic!("expected budget.set, got {other:?}"),
    }
    match app.run_slash("/budget") {
        Action::Command { name, .. } => assert_eq!(name, "budget.get"),
        other => panic!("expected budget.get, got {other:?}"),
    }
}

#[test]
fn fallback_critic_and_goal_slash_commands_are_wired() {
    let mut app = app();
    match app.run_slash("/fallback off") {
        Action::Command { name, args, .. } => {
            assert_eq!(name, "fallback.set");
            assert_eq!(args["chain"], json!([]));
        }
        other => panic!("expected fallback.set, got {other:?}"),
    }
    match app.run_slash("/critic anthropic/claude-sonnet-4") {
        Action::Command { name, args, .. } => {
            assert_eq!(name, "critic.set");
            assert_eq!(args["model"], "anthropic/claude-sonnet-4");
            assert_eq!(args["enabled"], true);
        }
        other => panic!("expected critic.set, got {other:?}"),
    }
    match app.run_slash("/goal stop") {
        Action::Command { name, .. } => assert_eq!(name, "goal.stop"),
        other => panic!("expected goal.stop, got {other:?}"),
    }
    match app.run_slash("/goal finish the tests") {
        Action::Command { name, args, .. } => {
            assert_eq!(name, "goal.start");
            assert_eq!(args["objective"], "finish the tests");
        }
        other => panic!("expected goal.start, got {other:?}"),
    }
}

#[test]
fn new_slash_commands_appear_in_the_popup() {
    let mut app = app();
    app.composer.insert_str("/go");
    let matches = app.slash_matches();
    assert!(matches.iter().any(|item| item.name == "/goal"));
}
