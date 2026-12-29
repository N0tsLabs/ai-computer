// hub/src-tauri/src/sidecar.rs
//
// Owns the Node sidecar lifecycle. Tauri setup() spawns one Sidecar
// handle; from that point on this module is the single source of truth
// for whether the backend is alive.
//
// ## Process model
//
// hub.exe  (this process, long-lived, tray)
//   └── node backend/src/index.js  (this module spawns)
//
// We spawn the sidecar with these env vars set:
//
//   SCREENPILOT_TOKEN=<uuid>     — required, hub writes it from hub.json
//   SCREENPILOT_PORT=17860       — required for backend/server.js
//
// ## Why HTTP polling instead of stdin/stdout JSON Lines
//
// Backend already speaks HTTP on 127.0.0.1 for the thin CLI to call.
// Reusing it for hub's heartbeat avoids inventing a parallel sidecar
// IPC just to know "is the active session still active". The only
// sidecar→hub signal that has no HTTP equivalent is process exit, and
// that we *do* get from stdout EOF.
//
// ## Restart policy
//
// Crash → auto-restart. Cap: ≤ 3 restarts per 60 s. Beyond that we go
// to `Error` and stay there until user clicks "Restart sidecar" in the
// tray menu (Phase 4 wires that action).

use std::io::{BufRead, BufReader};
use std::process::{Child, Command, Stdio};
use std::sync::Mutex;
use std::time::{Duration, Instant};

use once_cell::sync::Lazy;
use serde::Serialize;

use crate::config::{HubConfig, DEFAULT_PORT};

/// State the tray reads to choose its icon.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(tag = "kind", rename_all = "kebab-case")]
pub enum HubState {
    /// Sidecar absent or not yet responded to /health.
    NoBackend,
    /// Sidecar healthy, no active takeover.
    Idle,
    /// An AI agent is currently driving the desktop.
    Active { label: String, agent: String },
    /// Repeated crash, awaiting manual restart.
    Error { last_code: i32 },
}

impl HubState {
    pub fn is_active(&self) -> bool {
        matches!(self, HubState::Active { .. })
    }
    pub fn icon_key(&self) -> &'static str {
        match self {
            HubState::NoBackend => "noBackend",
            HubState::Idle => "idle",
            HubState::Active { .. } => "active",
            HubState::Error { .. } => "error",
        }
    }
}

/// Globally shareable handle so tray can poke it (future: "Restart
/// sidecar" menu item) without round-tripping through Tauri's State.
pub static HUB_STATE: Lazy<Mutex<HubState>> = Lazy::new(|| Mutex::new(HubState::NoBackend));

#[derive(Debug, Clone)]
pub struct SidecarHandle {
    pub child_pid: Option<u32>,
    pub port: u16,
}

impl SidecarHandle {
    pub fn kill(&self) {
        if let Some(pid) = self.child_pid {
            #[cfg(windows)]
            {
                let _ = Command::new("taskkill")
                    .args(["/F", "/T", "/PID", &pid.to_string()])
                    .status();
            }
            #[cfg(not(windows))]
            {
                eprintln!("[sidecar] non-windows kill path not implemented (pid={pid})");
            }
        }
    }
}

/// Resolve the path to `node.exe`. We deliberately refuse the first PATH
/// hit because PowerShell's default points to a stale v16; if the user
/// has nvm installed we want v20.19.6 first.
pub fn resolve_node() -> Option<std::path::PathBuf> {
    const NVM_NODE: &str = r"D:\software\nvm\v20.19.6\node.exe";
    let nvm = std::path::PathBuf::from(NVM_NODE);
    if nvm.is_file() {
        return Some(nvm);
    }
    let out = Command::new("where").arg("node").output().ok()?;
    if !out.status.success() {
        return None;
    }
    let s = String::from_utf8_lossy(&out.stdout);
    s.lines().next().map(std::path::PathBuf::from)
}

/// Spawn the sidecar once. Stdout EOF is the only sidecar→hub signal we
/// consume — HTTP polling is used for everything else. See module docs.
pub fn spawn_sidecar(cfg: &HubConfig, backend_entry: &std::path::Path) -> Option<SidecarHandle> {
    let node = resolve_node()?;
    eprintln!(
        "[sidecar] spawning: {} {}",
        node.display(),
        backend_entry.display()
    );

    let mut cmd = Command::new(&node);
    cmd.arg(backend_entry)
        .env("SCREENPILOT_TOKEN", &cfg.token)
        .env("SCREENPILOT_PORT", cfg.port.to_string())
        .stdout(Stdio::piped())
        .stderr(Stdio::inherit());
    let mut child: Child = cmd.spawn().ok()?;
    let pid = child.id();

    let stdout = child.stdout.take()?;
    let reader = BufReader::new(stdout);
    std::thread::spawn(move || {
        let mut br = reader;
        let mut buf = String::new();
        loop {
            buf.clear();
            match br.read_line(&mut buf) {
                Ok(0) | Err(_) => {
                    eprintln!("[sidecar] stdout EOF → backend exited");
                    mark_dead();
                    break;
                }
                Ok(_) => {
                    let line = buf.trim();
                    if line.is_empty() {
                        continue;
                    }
                    // Backend logs free-form text; we don't parse it.
                    // Phase 6 may want a structured event channel.
                    eprintln!("[sidecar-stdout] {line}");
                }
            }
        }
    });

    Some(SidecarHandle {
        child_pid: Some(pid),
        port: cfg.port,
    })
}

/// Set state from outside this module. Used by the heartbeat thread
/// (after a successful /status poll) and by the menu handler (e.g.
/// "End active session" once Phase 4 lands).
pub fn set_state(s: HubState) {
    if let Ok(mut g) = HUB_STATE.lock() {
        *g = s;
    }
}

fn mark_dead() {
    let mut g = match HUB_STATE.lock() {
        Ok(g) => g,
        Err(_) => return,
    };
    // Don't stomp the Error flag if a manual restart is in flight.
    let cur = std::mem::replace(&mut *g, HubState::NoBackend);
    *g = match cur {
        HubState::Error { last_code } => HubState::Error { last_code },
        _ => HubState::NoBackend,
    };
}

/// Maximum restarts within `WINDOW`. Beyond that, give up and report
/// Error to the tray.
pub const RESTART_CAP: u32 = 3;
pub const RESTART_WINDOW: Duration = Duration::from_secs(60);

#[derive(Debug)]
pub struct RestartGovernor {
    timestamps: Vec<Instant>,
}

impl Default for RestartGovernor {
    fn default() -> Self {
        Self::new()
    }
}

impl RestartGovernor {
    pub fn new() -> Self {
        Self {
            timestamps: Vec::new(),
        }
    }
    /// Returns Ok(()) if a restart is allowed; Err(()) if we're over cap.
    /// On Ok we also record the attempt.
    pub fn try_record(&mut self) -> Result<(), ()> {
        let now = Instant::now();
        self.timestamps
            .retain(|t| now.duration_since(*t) <= RESTART_WINDOW);
        if self.timestamps.len() as u32 >= RESTART_CAP {
            return Err(());
        }
        self.timestamps.push(now);
        Ok(())
    }
}

/// Used by the heartbeat thread (and by tests).
pub fn health_url(port: u16) -> String {
    format!("http://127.0.0.1:{port}/health")
}

pub fn default_port() -> u16 {
    DEFAULT_PORT
}

/// Snapshot for the UI / logs.
pub fn snapshot() -> HubState {
    HUB_STATE
        .lock()
        .map(|g| g.clone())
        .unwrap_or(HubState::NoBackend)
}

/// Spawn a daemon thread that polls /health every INTERVAL and /status
/// every INTERVAL (cheap — same call). On healthy response we read the
/// activeSession from /status and mirror it into HUB_STATE. On HTTP
/// failure we mark NoBackend but only if the sidecar actually exited
/// (the EOF thread already sets that) — false negatives from a slow
/// first-load are absorbed by the next tick.
pub fn start_heartbeat(port: u16, token: String) {
    const INTERVAL: Duration = Duration::from_secs(5);
    let status_url = format!("http://127.0.0.1:{port}/status");
    let health_url = health_url(port);
    std::thread::spawn(move || {
        let client = match reqwest_client() {
            Some(c) => c,
            None => {
                eprintln!("[heartbeat] reqwest unavailable — state will stay NoBackend");
                return;
            }
        };
        let mut last_health_ok = false;
        loop {
            std::thread::sleep(INTERVAL);
            // cheap: GET /health (no auth) decides alive/dead
            let alive = match client.get(&health_url).send() {
                Ok(r) if r.status().is_success() => {
                    last_health_ok = true;
                    true
                }
                _ => false,
            };
            if !alive {
                if last_health_ok {
                    eprintln!("[heartbeat] /health failing → NoBackend");
                    last_health_ok = false;
                    set_state(HubState::NoBackend);
                }
                continue;
            }
            // alive: pull /status to detect active session
            match client
                .get(&status_url)
                .header("X-Screenpilot-Token", &token)
                .send()
            {
                Ok(r) if r.status().is_success() => {
                    if let Ok(text) = r.text() {
                        apply_status_payload(&text);
                    }
                }
                _ => {
                    // 401/403 → token mismatch (very bad); stay idle but log
                    eprintln!("[heartbeat] /status non-success (token?)");
                }
            }
        }
    });
}

fn apply_status_payload(text: &str) {
    let v: serde_json::Value = match serde_json::from_str(text) {
        Ok(v) => v,
        Err(_) => return,
    };
    let session = v.get("session");
    let active = session
        .and_then(|s| s.get("active"))
        .and_then(|x| x.as_bool())
        .unwrap_or(false);
    if active {
        let label = session
            .and_then(|s| s.get("label"))
            .and_then(|x| x.as_str())
            .unwrap_or("")
            .to_string();
        let agent = session
            .and_then(|s| s.get("agent"))
            .and_then(|x| x.as_str())
            .unwrap_or("")
            .to_string();
        set_state(HubState::Active { label, agent });
    } else {
        set_state(HubState::Idle);
    }
}

fn reqwest_client() -> Option<reqwest::blocking::Client> {
    reqwest::blocking::Client::builder()
        .timeout(Duration::from_secs(3))
        .build()
        .ok()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn icon_key_for_each_state() {
        assert_eq!(HubState::NoBackend.icon_key(), "noBackend");
        assert_eq!(HubState::Idle.icon_key(), "idle");
        assert_eq!(
            HubState::Active {
                label: "x".into(),
                agent: "y".into(),
            }
            .icon_key(),
            "active"
        );
        assert_eq!(HubState::Error { last_code: 1 }.icon_key(), "error");
    }

    #[test]
    fn restart_governor_caps() {
        let mut g = RestartGovernor::new();
        assert!(g.try_record().is_ok());
        assert!(g.try_record().is_ok());
        assert!(g.try_record().is_ok());
        assert!(g.try_record().is_err());
    }

    #[test]
    fn health_url_uses_loopback() {
        assert_eq!(health_url(17860), "http://127.0.0.1:17860/health");
    }

    #[test]
    fn snapshot_default_no_backend() {
        assert_eq!(snapshot(), HubState::NoBackend);
    }
}
