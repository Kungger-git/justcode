//! Deterministic fixtures shared by the screenshot example and the snapshot
//! tests. Nothing here talks to a backend or touches the user's config.

use ratatui::crossterm::event::{KeyCode, KeyEvent};

use crate::app::{ModelInfo, SessionSummary};
use crate::protocol::{Event, SessionInfo};
use crate::{App, Theme};

pub fn model(id: &str, name: &str, context: u64) -> ModelInfo {
    ModelInfo {
        id: id.to_string(),
        name: Some(name.to_string()),
        context: Some(context),
        source: None,
    }
}

pub fn session(id: &str, title: &str, updated_at: u64, model: &str) -> SessionSummary {
    SessionSummary {
        id: id.to_string(),
        title: title.to_string(),
        cwd: "/home/dev/justcode".to_string(),
        updated_at,
        model: model.to_string(),
    }
}

pub fn demo_app() -> App {
    let mut app = App::new(Theme::MONO);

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
        plan: true,
        mode: Some("plan".to_string()),
        yolo: false,
        reasoning: false,
        reasoning_effort: None,
        bell: false,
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
        cached_tokens: 16_000,
        cache_hit: Some(0.73),
    });
    app.on_event(Event::TurnEnd {
        cancelled: false,
        failed: false,
    });

    app
}
