use serde::Deserialize;
use serde_json::json;

use super::*;
use crate::fuzzy;

pub const SLASH_COMMANDS: &[(&str, &str)] = &[
    ("/help", "Show keyboard shortcuts and commands"),
    ("/clear", "Start a fresh conversation"),
    ("/compact", "Summarize the conversation to save context"),
    ("/model", "Switch the active model"),
    ("/models", "List models advertised by the endpoint"),
    ("/sessions", "Browse, resume, or fork saved sessions"),
    ("/plan", "Toggle Plan / Build mode (Plan is read-only)"),
    ("/mode", "Switch between plan and build mode"),
    ("/commands", "List custom Markdown commands"),
    ("/yolo", "Toggle auto-approving every tool call"),
    ("/reasoning", "Show or hide model reasoning"),
    (
        "/think",
        "Set reasoning effort (off, low, medium, high, max)",
    ),
    ("/cost", "Show token totals and context usage"),
    ("/audit", "Show the audit log for this session"),
    ("/checkpoints", "List checkpoints for this session"),
    ("/checkpoint", "Create a manual checkpoint"),
    ("/rewind", "Pick a checkpoint to restore"),
    ("/tools", "Show available tools and their permissions"),
    ("/skills", "List installed SKILL.md skills"),
    ("/ps", "List background shell jobs"),
    ("/mcp", "Show configured MCP servers"),
    ("/connection", "Re-check the model endpoint"),
    ("/init", "Generate a JUSTCODE.md for this repository"),
    ("/theme", "Cycle or set the colour theme"),
    ("/mouse", "Toggle terminal mouse capture"),
    ("/quit", "Exit justcode"),
];

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CommandItem {
    pub name: String,
    pub description: String,
}

#[derive(Debug, Clone, Deserialize)]
pub struct CustomCommandInfo {
    pub name: String,
    #[serde(default)]
    pub description: String,
    #[serde(default)]
    pub source: String,
}

impl App {
    pub fn all_commands(&self) -> Vec<CommandItem> {
        let mut items: Vec<CommandItem> = SLASH_COMMANDS
            .iter()
            .map(|(name, description)| CommandItem {
                name: (*name).to_string(),
                description: (*description).to_string(),
            })
            .collect();
        for command in &self.commands {
            items.push(CommandItem {
                name: format!("/{}", command.name),
                description: if command.description.trim().is_empty() {
                    format!("custom command ({})", command.source)
                } else {
                    command.description.clone()
                },
            });
        }
        items
    }

    pub fn slash_matches(&self) -> Vec<CommandItem> {
        let text = self.composer_text();
        if !text.starts_with('/') || text.contains(char::is_whitespace) {
            return Vec::new();
        }
        if let Some((cached, items)) = self.slash_cache.borrow().as_ref()
            && cached == &text
        {
            return items.clone();
        }
        let all = self.all_commands();
        let items: Vec<CommandItem> = fuzzy::rank(&all, text.trim_start_matches('/'), |item| {
            item.name.trim_start_matches('/').to_string()
        })
        .into_iter()
        .map(|index| all[index].clone())
        .collect();
        *self.slash_cache.borrow_mut() = Some((text, items.clone()));
        items
    }

    pub(crate) fn complete_slash(&mut self) {
        let matches = self.slash_matches();
        if matches.is_empty() {
            return;
        }
        let index = self.slash_index.min(matches.len() - 1);
        let name = matches[index].name.clone();
        self.composer.clear();
        self.composer.insert_str(format!("{name} "));
        self.slash_index = 0;
    }

    pub(crate) fn submit(&mut self, steer: bool) -> Action {
        let raw = self.composer_text();
        let text = self.expand_pastes(&raw).trim().to_string();
        if text.is_empty() {
            return Action::None;
        }
        if text.starts_with('/') {
            return self.run_slash(&text);
        }
        if let Some(command) = text.strip_prefix('!') {
            let command = command.trim().to_string();
            if command.is_empty() {
                self.notice(NoticeKind::Warn, "Usage: ! <shell command>");
                return Action::None;
            }
            if self.busy {
                self.notice(
                    NoticeKind::Warn,
                    "A request is already running. Press Esc to cancel.",
                );
                return Action::None;
            }
            if self.mode == Mode::Plan {
                self.notice(
                    NoticeKind::Warn,
                    "Plan mode is read-only. Switch modes to run shell commands.",
                );
                return Action::None;
            }
            self.push_history(text.clone());
            self.clear_after_submit();
            self.push_entry(Entry::User(text.clone()));
            self.status = "running shell…".to_string();
            self.busy = true;
            self.started_at = Some(std::time::Instant::now());
            self.first_token_at = None;
            self.turn_output_tokens = 0;
            self.turn_output_start = self.usage.output_tokens;
            self.scroll = 0;
            let index = self.entries.len();
            self.push_entry(Entry::Tool(ToolCard::single(
                "bash".to_string(),
                command.chars().take(100).collect(),
            )));
            let action = self.new_request(
                RequestKind::Shell(index),
                "shell.run",
                json!({ "command": command }),
            );
            return action;
        }
        if self.busy {
            self.push_history(text.clone());
            self.clear_after_submit();
            self.push_entry(Entry::User(text.clone()));
            self.scroll = 0;
            if steer {
                self.steering.push(text.clone());
                Action::Steer(text)
            } else {
                self.queued.push(text.clone());
                Action::Queue(text)
            }
        } else {
            self.push_history(text.clone());
            self.clear_after_submit();
            self.push_entry(Entry::User(text.clone()));
            self.busy = true;
            self.status = "thinking…".to_string();
            self.started_at = Some(std::time::Instant::now());
            self.first_token_at = None;
            self.turn_output_tokens = 0;
            self.turn_output_start = self.usage.output_tokens;
            self.scroll = 0;
            Action::Prompt(text)
        }
    }

    pub(crate) fn run_slash(&mut self, text: &str) -> Action {
        let mut parts = text.splitn(2, char::is_whitespace);
        let command = parts.next().unwrap_or_default();
        let argument = parts.next().unwrap_or_default().trim().to_string();
        self.clear_after_submit();

        match command {
            "/help" => {
                self.modal = Some(Modal::Help);
                Action::None
            }
            "/clear" => self.new_request(RequestKind::Plain, "session.clear", json!({})),
            "/compact" => {
                if self.busy {
                    self.notice(NoticeKind::Warn, "Wait for the current request to finish.");
                    return Action::None;
                }
                self.new_request(RequestKind::Plain, "session.compact", json!({}))
            }
            "/model" | "/models" => {
                if argument.is_empty() {
                    self.open_models()
                } else {
                    self.new_request(
                        RequestKind::Plain,
                        "model.set",
                        json!({ "model": argument }),
                    )
                }
            }
            "/sessions" | "/resume" => self.open_sessions(),
            "/plan" => self.set_mode(self.next_mode()),
            "/mode" => {
                let mode = if argument.is_empty() {
                    self.next_mode().to_string()
                } else {
                    argument.to_ascii_lowercase().replace('_', "-")
                };
                self.set_mode(&mode)
            }
            "/commands" => {
                if self.commands.is_empty() {
                    self.notice(
                        NoticeKind::Info,
                        "No custom commands. Add Markdown files under ~/.config/justcode/commands/ or ./.justcode/commands/.",
                    );
                } else {
                    let mut text = String::from("Custom commands:\n");
                    for command in &self.commands {
                        text.push_str(&format!(
                            "  /{:<20} {}\n",
                            command.name, command.description
                        ));
                    }
                    self.notice(NoticeKind::Info, text.trim_end().to_string());
                }
                Action::None
            }
            "/yolo" => {
                let enabled = !self.yolo;
                self.yolo = enabled;
                self.new_request(
                    RequestKind::Plain,
                    "yolo.set",
                    json!({ "enabled": enabled }),
                )
            }
            "/reasoning" => {
                let enabled = !self.reasoning;
                self.reasoning = enabled;
                self.new_request(
                    RequestKind::Plain,
                    "reasoning.set",
                    json!({ "enabled": enabled }),
                )
            }
            "/think" | "/effort" => {
                let level = argument.trim().to_ascii_lowercase();
                if level.is_empty() {
                    let current = self.reasoning_effort.as_deref().unwrap_or("model default");
                    self.notice(NoticeKind::Info, format!("Reasoning effort: {current}."));
                    self.notice(
                        NoticeKind::Info,
                        "Set with /think none|minimal|low|medium|high|max (or off).",
                    );
                    return Action::None;
                }
                let effort = if level == "off" {
                    "none".to_string()
                } else {
                    level
                };
                let clear = effort == "auto" || effort == "default";
                let valid = ["none", "minimal", "low", "medium", "high", "max"];
                if !clear && !valid.contains(&effort.as_str()) {
                    self.notice(
                        NoticeKind::Warn,
                        format!(
                            "Unknown effort \"{effort}\". Use none, minimal, low, medium, high, max, or off."
                        ),
                    );
                    return Action::None;
                }
                self.reasoning_effort = if clear { None } else { Some(effort.clone()) };
                self.new_request(
                    RequestKind::Plain,
                    "reasoning.effort",
                    if clear {
                        json!({ "effort": null })
                    } else {
                        json!({ "effort": effort })
                    },
                )
            }
            "/cost" => self.new_request(RequestKind::Cost, "cost.get", json!({})),
            "/audit" => self.new_request(RequestKind::Audit, "audit.list", json!({ "limit": 50 })),
            "/checkpoints" => self.new_request(
                RequestKind::Checkpoints,
                "checkpoints.list",
                json!({ "limit": 50 }),
            ),
            "/checkpoint" => self.new_request(
                RequestKind::Checkpoint,
                "checkpoint.create",
                json!({ "label": argument }),
            ),
            "/rewind" => {
                if argument.is_empty() {
                    self.open_rewind()
                } else {
                    match argument.trim().parse::<u64>() {
                        Ok(id) => self.new_request(
                            RequestKind::Rewind,
                            "checkpoint.rewind",
                            json!({ "id": id }),
                        ),
                        Err(_) => {
                            self.notice(
                                NoticeKind::Warn,
                                "Usage: /rewind [checkpoint-id]  (Esc Esc opens the picker)",
                            );
                            Action::None
                        }
                    }
                }
            }
            "/tools" => {
                self.notice(NoticeKind::Info, "Loading tool permissions…");
                self.new_request(RequestKind::Tools, "tools.list", json!({}))
            }
            "/skills" => self.new_request(RequestKind::Skills, "skills.list", json!({})),
            "/ps" => self.new_request(RequestKind::Jobs, "ps.list", json!({})),
            "/mcp" => self.new_request(RequestKind::Mcp, "mcp.list", json!({})),
            "/connection" => {
                self.connection = Connection::Checking;
                self.new_request(RequestKind::Plain, "connection.check", json!({}))
            }
            "/init" => {
                if self.busy {
                    self.notice(NoticeKind::Warn, "Wait for the current request to finish.");
                    return Action::None;
                }
                self.new_request(RequestKind::Plain, "init", json!({}))
            }
            "/theme" => {
                let theme = if argument.is_empty() {
                    self.theme.next()
                } else {
                    match Theme::from_name(&argument) {
                        Some(theme) => theme,
                        None => {
                            self.notice(
                                NoticeKind::Warn,
                                format!(
                                    "Unknown theme \"{argument}\". Use justcode, midnight, mono, light, or terminal."
                                ),
                            );
                            return Action::None;
                        }
                    }
                };
                self.set_theme(theme);
                self.notice(NoticeKind::Info, format!("Theme: {}.", self.theme.name));
                Action::None
            }
            "/mouse" => {
                self.mouse_capture = !self.mouse_capture;
                let enabled = self.mouse_capture;
                self.notice(
                    NoticeKind::Info,
                    format!("Mouse capture {}.", if enabled { "on" } else { "off" }),
                );
                Action::SetMouse(enabled)
            }
            "/quit" | "/exit" => {
                self.should_quit = true;
                Action::Quit
            }
            other => {
                let name = other.trim_start_matches('/');
                if let Some(custom) = self
                    .commands
                    .iter()
                    .find(|custom| custom.name == name)
                    .cloned()
                {
                    if self.busy {
                        self.notice(NoticeKind::Warn, "Wait for the current request to finish.");
                        return Action::None;
                    }
                    self.push_history(text.to_string());
                    self.push_entry(Entry::User(text.to_string()));
                    self.busy = true;
                    self.status = "thinking…".to_string();
                    self.started_at = Some(std::time::Instant::now());
                    self.first_token_at = None;
                    self.turn_output_tokens = 0;
                    self.turn_output_start = self.usage.output_tokens;
                    self.scroll = 0;
                    return self.new_request(
                        RequestKind::Custom,
                        "custom.run",
                        json!({ "name": custom.name, "arguments": argument }),
                    );
                }
                self.notice(NoticeKind::Warn, format!("Unknown command: {other}"));
                Action::None
            }
        }
    }

    pub(crate) fn next_mode(&self) -> &'static str {
        match self.mode.next() {
            Mode::Plan => "plan",
            Mode::Build => "build",
        }
    }

    pub(crate) fn set_mode(&mut self, mode: &str) -> Action {
        let Some(mode) = Mode::from_name(mode) else {
            self.notice(
                NoticeKind::Warn,
                format!("Unknown mode \"{mode}\". Use plan or build."),
            );
            return Action::None;
        };
        self.mode = mode;
        let canonical = match mode {
            Mode::Plan => "plan",
            Mode::Build => "build",
        };
        self.new_request(RequestKind::Plain, "mode.set", json!({ "mode": canonical }))
    }
}
