use serde::Deserialize;
use serde_json::Value;

#[derive(Debug, Clone, Default, Deserialize)]
#[allow(dead_code)]
pub struct SessionInfo {
    #[serde(default)]
    pub id: String,
    #[serde(default)]
    pub title: String,
    #[serde(default)]
    pub cwd: String,
    #[serde(default)]
    pub model: String,
    #[serde(default)]
    pub messages: u64,
    #[serde(default)]
    pub estimated_tokens: u64,
    #[serde(default)]
    pub input_tokens: u64,
    #[serde(default)]
    pub output_tokens: u64,
}

#[derive(Debug, Clone, Deserialize)]
pub struct HistoryToolCall {
    #[serde(default)]
    pub id: String,
    #[serde(default)]
    pub name: String,
    #[serde(default)]
    pub summary: String,
}

#[derive(Debug, Clone, Deserialize)]
pub struct HistoryMessage {
    #[serde(default)]
    pub role: String,
    #[serde(default)]
    pub content: Option<String>,
    #[serde(default)]
    pub tool_call_id: Option<String>,
    #[serde(default)]
    pub tool_calls: Vec<HistoryToolCall>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(tag = "type", rename_all = "snake_case")]
#[allow(dead_code)]
pub enum Event {
    #[serde(rename_all = "snake_case")]
    Ready {
        #[serde(default)]
        version: String,
        #[serde(default)]
        cwd: String,
        #[serde(default)]
        endpoint: String,
        #[serde(default)]
        model: String,
        #[serde(default)]
        api_key: bool,
        #[serde(default)]
        connected: bool,
        #[serde(default)]
        session: SessionInfo,
        #[serde(default)]
        plan: bool,
        #[serde(default)]
        yolo: bool,
        #[serde(default)]
        reasoning: bool,
        #[serde(default)]
        reasoning_effort: Option<String>,
        #[serde(default)]
        git_branch: Option<String>,
        #[serde(default)]
        git_dirty: bool,
    },
    Text {
        text: String,
    },
    Reasoning {
        text: String,
    },
    ToolStart {
        id: String,
        name: String,
        #[serde(default)]
        summary: String,
        #[serde(default)]
        args: Value,
    },
    ToolEnd {
        id: String,
        name: String,
        #[serde(default)]
        output: String,
        #[serde(default)]
        duration_ms: u64,
        #[serde(default)]
        is_error: bool,
    },
    PermissionRequest {
        id: String,
        tool: String,
        #[serde(default)]
        summary: String,
        #[serde(default)]
        args: Value,
        #[serde(default)]
        preview: Option<String>,
    },
    Usage {
        #[serde(default)]
        input_tokens: u64,
        #[serde(default)]
        output_tokens: u64,
        #[serde(default)]
        estimated: u64,
        #[serde(default)]
        context_window: u64,
        #[serde(default)]
        messages: u64,
        #[serde(default)]
        cost: f64,
    },
    TurnUsage {
        #[serde(default)]
        index: u64,
        #[serde(default)]
        model: String,
        #[serde(default)]
        input_tokens: u64,
        #[serde(default)]
        output_tokens: u64,
        #[serde(default)]
        cost: Option<f64>,
        #[serde(default)]
        duration_ms: u64,
    },
    Status {
        #[serde(default)]
        text: String,
    },
    Notice {
        text: String,
    },
    Error {
        message: String,
    },
    TurnStart,
    TurnEnd {
        #[serde(default)]
        cancelled: bool,
        #[serde(default)]
        failed: bool,
    },
    State {
        #[serde(default)]
        session: SessionInfo,
        #[serde(default)]
        model: String,
        #[serde(default)]
        endpoint: String,
        #[serde(default)]
        api_key: bool,
        #[serde(default)]
        plan: bool,
        #[serde(default)]
        yolo: bool,
        #[serde(default)]
        reasoning: bool,
        #[serde(default)]
        reasoning_effort: Option<String>,
        #[serde(default)]
        git_branch: Option<String>,
        #[serde(default)]
        git_dirty: bool,
    },
    Connection {
        #[serde(default)]
        state: String,
        #[serde(default)]
        message: Option<String>,
        #[serde(default)]
        models: Option<u64>,
    },
    Model {
        model: String,
    },
    Session(SessionInfo),
    History {
        #[serde(default)]
        messages: Vec<HistoryMessage>,
    },
    Response {
        id: String,
        #[serde(default)]
        ok: bool,
        #[serde(default)]
        value: Option<Value>,
        #[serde(default)]
        error: Option<String>,
    },
    Fatal {
        message: String,
    },
    Pong,
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_streaming_events() {
        let text: Event = serde_json::from_str(r#"{"type":"text","text":"hello"}"#).unwrap();
        assert!(matches!(text, Event::Text { text } if text == "hello"));

        let tool: Event = serde_json::from_str(
            r#"{"type":"tool_end","id":"t1","name":"read","output":"ok","duration_ms":7,"is_error":false}"#,
        )
        .unwrap();
        match tool {
            Event::ToolEnd {
                id,
                duration_ms,
                is_error,
                ..
            } => {
                assert_eq!(id, "t1");
                assert_eq!(duration_ms, 7);
                assert!(!is_error);
            }
            other => panic!("unexpected event: {other:?}"),
        }
    }

    #[test]
    fn parses_state_and_session_events() {
        let state: Event = serde_json::from_str(
            r#"{"type":"state","model":"m","endpoint":"http://x/v1","session":{"id":"s1","title":"t","messages":2}}"#,
        )
        .unwrap();
        match state {
            Event::State { model, session, .. } => {
                assert_eq!(model, "m");
                assert_eq!(session.id, "s1");
                assert_eq!(session.messages, 2);
            }
            other => panic!("unexpected event: {other:?}"),
        }

        let session: Event =
            serde_json::from_str(r#"{"type":"session","id":"s2","title":"next"}"#).unwrap();
        assert!(matches!(session, Event::Session(info) if info.id == "s2"));
    }

    #[test]
    fn tolerates_missing_optional_fields() {
        let ready: Event = serde_json::from_str(r#"{"type":"ready","model":"m"}"#).unwrap();
        assert!(
            matches!(ready, Event::Ready { model, session, .. } if model == "m" && session.id.is_empty())
        );

        let usage: Event =
            serde_json::from_str(r#"{"type":"usage","estimated":100,"context_window":1000}"#)
                .unwrap();
        assert!(matches!(usage, Event::Usage { estimated: 100, .. }));
    }

    #[test]
    fn parses_turn_usage() {
        let usage: Event = serde_json::from_str(
            r#"{"type":"turn_usage","index":2,"input_tokens":100,"output_tokens":20,"cost":0.01}"#,
        )
        .unwrap();
        assert!(matches!(
            usage,
            Event::TurnUsage {
                index: 2,
                input_tokens: 100,
                output_tokens: 20,
                cost: Some(cost),
                ..
            } if (cost - 0.01).abs() < f64::EPSILON
        ));
    }

    #[test]
    fn parses_mode_git_and_cost_state() {
        let state: Event = serde_json::from_str(
            r#"{"type":"state","model":"m","plan":true,"mode":"plan","reasoning_effort":"high","git_branch":"main","git_dirty":true}"#,
        )
        .unwrap();
        match state {
            Event::State {
                plan,
                reasoning_effort,
                git_branch,
                git_dirty,
                ..
            } => {
                assert!(plan);
                assert_eq!(reasoning_effort.as_deref(), Some("high"));
                assert_eq!(git_branch.as_deref(), Some("main"));
                assert!(git_dirty);
            }
            other => panic!("unexpected event: {other:?}"),
        }

        let usage: Event = serde_json::from_str(
            r#"{"type":"usage","estimated":100,"context_window":1000,"cost":0.25}"#,
        )
        .unwrap();
        assert!(matches!(usage, Event::Usage { cost, .. } if (cost - 0.25).abs() < f64::EPSILON));
    }
}
