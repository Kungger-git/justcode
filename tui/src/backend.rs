use std::path::PathBuf;
use std::process::Stdio;

use anyhow::{Context, Result, anyhow};
use serde_json::{Value, json};
use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};
use tokio::process::{Child, ChildStdin, Command};
use tokio::sync::mpsc;

use crate::protocol::Event;

/// Messages flowing from the Node backend into the TUI event loop.
#[derive(Debug)]
pub enum BackendMessage {
    Event(Box<Event>),
    ParseError(String),
    Stderr(String),
    Closed(String),
}

/// Options used to launch the Node backend.
#[derive(Debug, Clone, Default)]
pub struct BackendOptions {
    pub script: PathBuf,
    pub cwd: PathBuf,
    pub model: Option<String>,
    pub base_url: Option<String>,
    pub api_key: Option<String>,
    pub profile: Option<String>,
    pub yolo: bool,
    /// Explicit approval-mode flag; omitted to let the backend use its saved mode.
    pub mode: Option<String>,
    pub reasoning: bool,
    pub reasoning_effort: Option<String>,
    pub resume: Option<String>,
    pub continue_session: bool,
    pub worktree: Option<String>,
}

impl BackendOptions {
    /// Find `src/rpc.ts` (or a packaged `dist/rpc.js`) without needing configuration.
    pub fn find_script() -> Result<PathBuf> {
        if let Ok(value) = std::env::var("JUSTCODE_BACKEND") {
            let path = PathBuf::from(value);
            if path.is_file() {
                return Ok(path);
            }
            return Err(anyhow!(
                "JUSTCODE_BACKEND points to {}, which is not a file",
                path.display()
            ));
        }

        let mut candidates: Vec<PathBuf> = Vec::new();
        if let Ok(cwd) = std::env::current_dir() {
            candidates.push(cwd.join("src/rpc.ts"));
            candidates.push(cwd.join("dist/rpc.js"));
        }
        if let Ok(exe) = std::env::current_exe() {
            // Workspace layout: target/debug/justcode-tui -> repository root.
            if let Some(root) = exe.ancestors().nth(3) {
                candidates.push(root.join("src/rpc.ts"));
                candidates.push(root.join("dist/rpc.js"));
            }
            // Standalone tui/ layout: tui/target/debug/justcode-tui -> repository root.
            if let Some(root) = exe.ancestors().nth(4) {
                candidates.push(root.join("src/rpc.ts"));
                candidates.push(root.join("dist/rpc.js"));
            }
            if let Some(dir) = exe.parent() {
                candidates.push(dir.join("src/rpc.ts"));
            }
        }

        for candidate in candidates {
            if candidate.is_file() {
                return Ok(candidate);
            }
        }

        Err(anyhow!(
            "could not find the justcode backend (src/rpc.ts). \
             Run the TUI from the repository root or pass --backend <path>."
        ))
    }
}

pub struct Backend {
    stdin: ChildStdin,
    child: Child,
    pub rx: mpsc::UnboundedReceiver<BackendMessage>,
}

impl Backend {
    pub async fn spawn(options: BackendOptions) -> Result<Self> {
        let script = if options.script.as_os_str().is_empty() {
            BackendOptions::find_script()?
        } else {
            options.script.clone()
        };

        if !script.is_file() {
            return Err(anyhow!("backend script not found: {}", script.display()));
        }

        let runner = std::env::var("JUSTCODE_NODE").unwrap_or_else(|_| "node".to_string());
        let mut command = Command::new(&runner);
        command
            .arg(&script)
            .arg("--cwd")
            .arg(&options.cwd)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .kill_on_drop(true);

        // Node only reads this at startup, and the cache roughly halves cold
        // module loading. Respect an explicit setting from the environment.
        if std::env::var_os("NODE_COMPILE_CACHE").is_none() {
            let cache_home = std::env::var_os("XDG_CACHE_HOME")
                .map(PathBuf::from)
                .or_else(|| {
                    std::env::var_os("HOME").map(|home| PathBuf::from(home).join(".cache"))
                });
            if let Some(cache_home) = cache_home {
                command.env(
                    "NODE_COMPILE_CACHE",
                    cache_home.join("justcode").join("compile"),
                );
            }
        }

        if let Some(model) = options.model.as_deref() {
            command.arg("--model").arg(model);
        }
        if let Some(base_url) = options.base_url.as_deref() {
            command.arg("--base-url").arg(base_url);
        }
        if let Some(api_key) = options.api_key.as_deref() {
            command.arg("--api-key").arg(api_key);
        }
        if let Some(profile) = options.profile.as_deref() {
            command.arg("--profile").arg(profile);
        }
        if options.yolo {
            command.arg("--yolo");
        }
        if let Some(mode) = options.mode.as_deref() {
            let flag = match mode {
                "plan" => "--plan",
                "build" => "--build",
                "auto" => "--auto",
                other => return Err(anyhow!("unknown approval mode {other:?}")),
            };
            command.arg(flag);
        }
        if options.reasoning {
            command.arg("--reasoning");
        }
        if let Some(effort) = options.reasoning_effort.as_deref() {
            command.arg("--reasoning-effort").arg(effort);
        }
        if let Some(resume) = options.resume.as_deref() {
            command.arg("--resume").arg(resume);
        } else if options.continue_session {
            command.arg("--continue");
        }
        if let Some(worktree) = options.worktree.as_deref() {
            command.arg("--worktree").arg(worktree);
        }

        let mut child = command
            .spawn()
            .with_context(|| format!("failed to start {runner} {}", script.display()))?;

        let stdin = child
            .stdin
            .take()
            .ok_or_else(|| anyhow!("backend stdin is unavailable"))?;
        let stdout = child
            .stdout
            .take()
            .ok_or_else(|| anyhow!("backend stdout is unavailable"))?;
        let stderr = child.stderr.take();

        let (tx, rx) = mpsc::unbounded_channel();

        let out_tx = tx.clone();
        tokio::spawn(async move {
            let mut lines = BufReader::new(stdout).lines();
            loop {
                match lines.next_line().await {
                    Ok(Some(line)) => {
                        let trimmed = line.trim();
                        if trimmed.is_empty() {
                            continue;
                        }
                        match serde_json::from_str::<Event>(trimmed) {
                            Ok(event) => {
                                if out_tx.send(BackendMessage::Event(Box::new(event))).is_err() {
                                    break;
                                }
                            }
                            Err(error) => {
                                let _ = out_tx.send(BackendMessage::ParseError(format!(
                                    "{error}: {trimmed}"
                                )));
                            }
                        }
                    }
                    Ok(None) => {
                        let _ =
                            out_tx.send(BackendMessage::Closed("the backend exited".to_string()));
                        break;
                    }
                    Err(error) => {
                        let _ = out_tx.send(BackendMessage::Closed(format!(
                            "could not read from the backend: {error}"
                        )));
                        break;
                    }
                }
            }
        });

        if let Some(stderr) = stderr {
            let err_tx = tx.clone();
            tokio::spawn(async move {
                let mut lines = BufReader::new(stderr).lines();
                while let Ok(Some(line)) = lines.next_line().await {
                    if err_tx.send(BackendMessage::Stderr(line)).is_err() {
                        break;
                    }
                }
            });
        }

        Ok(Self { stdin, child, rx })
    }

    async fn write_line(&mut self, line: String) -> Result<()> {
        self.stdin
            .write_all(line.as_bytes())
            .await
            .context("failed to write to the backend")?;
        self.stdin
            .write_all(b"\n")
            .await
            .context("failed to write to the backend")?;
        self.stdin
            .flush()
            .await
            .context("failed to flush the backend")?;
        Ok(())
    }

    pub async fn send(&mut self, value: Value) -> Result<()> {
        self.write_line(value.to_string()).await
    }

    pub async fn prompt(&mut self, text: &str) -> Result<()> {
        self.send(json!({ "type": "prompt", "text": text })).await
    }

    /// Send a prompt that is queued or steered into the running turn.
    pub async fn prompt_with_mode(&mut self, text: &str, mode: &str) -> Result<()> {
        self.send(json!({ "type": "prompt", "text": text, "mode": mode }))
            .await
    }

    pub async fn command(&mut self, id: &str, name: &str, args: Value) -> Result<()> {
        self.send(json!({
            "type": "command",
            "id": id,
            "name": name,
            "args": args,
        }))
        .await
    }

    pub async fn permission(&mut self, id: &str, answer: &str) -> Result<()> {
        self.send(json!({ "type": "permission", "id": id, "answer": answer }))
            .await
    }

    pub async fn question(&mut self, id: &str, answer: &[String]) -> Result<()> {
        self.send(json!({ "type": "question", "id": id, "answer": answer }))
            .await
    }

    pub async fn cancel(&mut self) -> Result<()> {
        self.send(json!({ "type": "cancel" })).await
    }

    /// Ask the backend to save and exit, then wait briefly for it to finish.
    pub async fn close(&mut self) {
        let _ = self.send(json!({ "type": "shutdown" })).await;
        let _ = self.stdin.shutdown().await;
        if tokio::time::timeout(std::time::Duration::from_millis(1500), self.child.wait())
            .await
            .is_err()
        {
            let _ = self.child.start_kill();
        }
    }
}
