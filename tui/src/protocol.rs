//! Wire protocol shared with the Node backend.
//!
//! The types are generated at build time from `schema/protocol.schema.json`.
//! Add or change an event there; do not edit the generated definitions here.

#![allow(dead_code)]

include!(concat!(env!("OUT_DIR"), "/protocol.rs"));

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
    fn parses_queue_and_steering() {
        let queue: Event = serde_json::from_str(
            r#"{"type":"queue","queued":["next"],"steering":["focus on tests"]}"#,
        )
        .unwrap();
        assert!(matches!(
            queue,
            Event::Queue { queued, steering }
                if queued == vec!["next"] && steering == vec!["focus on tests"]
        ));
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

    #[test]
    fn serialises_events_with_their_tag() {
        let event = Event::Text {
            text: "hello".to_string(),
        };
        let encoded = serde_json::to_value(&event).unwrap();
        assert_eq!(encoded["type"], "text");
        assert_eq!(encoded["text"], "hello");
    }
}
