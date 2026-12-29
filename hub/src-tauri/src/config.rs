// hub/src-tauri/src/config.rs
//
// Persisted hub configuration under %APPDATA%\screenpilot\.
// Layout:
//
//   %APPDATA%\screenpilot\
//   ├── hub.json           ← source of truth (port, token, autoStart)
//   ├── cli-config.json    ← mirror that the thin CLI reads
//   ├── skills\screenpilot\SKILL.md   ← copied on first run from bundled resource
//   └── logs\hub-backend.jsonl        ← rotated by sidecar (not our concern)
//
// We do NOT chmod 600 — Windows file ACL semantics differ from POSIX and
// NTFS ACL CRUD via std is painful. The mitigation is the same as for
// node-ssh tooling: trust the user-account boundary. Documented in the
// threat model in docs/superpowers/specs/.../auth.md.
//
// All operations are best-effort and log on failure — a corrupt config
// file should never prevent hub from starting. We just re-generate.

use std::fs;
use std::io;
use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};

const APP_DIR: &str = "screenpilot";
const HUB_JSON: &str = "hub.json";
const CLI_CONFIG_JSON: &str = "cli-config.json";
const SKILLS_SUBDIR: &str = "skills";
const SKILL_NAME: &str = "SKILL.md";
const SKILL_BUNDLE_PATH: &str = "skills/screenpilot/SKILL.md";

pub const DEFAULT_PORT: u16 = 17860;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct HubConfig {
    pub token: String,
    pub port: u16,
    #[serde(default = "default_auto_start")]
    pub auto_start: bool,
    pub created_at: String,
}

fn default_auto_start() -> bool {
    true
}

/// Root of `%APPDATA%\screenpilot\` (resolves to e.g.
/// `C:\Users\<u>\AppData\Roaming\screenpilot`).
pub fn app_dir() -> io::Result<PathBuf> {
    let appdata = std::env::var_os("APPDATA")
        .ok_or_else(|| io::Error::new(io::ErrorKind::NotFound, "APPDATA env var not set"))?;
    Ok(PathBuf::from(appdata).join(APP_DIR))
}

/// Returns the on-disk hub.json or initialises a fresh one. Never errors —
/// a brand-new install just generates a token.
pub fn load_or_init() -> HubConfig {
    let dir = match app_dir() {
        Ok(d) => d,
        Err(e) => {
            eprintln!("[hub-config] APPDATA missing ({e}); using ephemeral defaults");
            return ephemeral_default();
        }
    };
    if let Err(e) = fs::create_dir_all(&dir) {
        eprintln!("[hub-config] create_dir_all({}) failed: {e}", dir.display());
    }

    let hub_path = dir.join(HUB_JSON);
    match fs::read_to_string(&hub_path) {
        Ok(text) => match serde_json::from_str::<HubConfig>(&text) {
            Ok(cfg) => {
                eprintln!(
                    "[hub-config] loaded {} (port={}, token=set)",
                    hub_path.display(),
                    cfg.port
                );
                return cfg;
            }
            Err(e) => {
                eprintln!(
                    "[hub-config] corrupt hub.json ({e}); regenerating"
                );
            }
        },
        Err(e) if e.kind() == io::ErrorKind::NotFound => {
            eprintln!("[hub-config] no hub.json yet — first run");
        }
        Err(e) => {
            eprintln!("[hub-config] read failed: {e}");
        }
    }

    let cfg = HubConfig {
        token: uuid::Uuid::new_v4().to_string(),
        port: DEFAULT_PORT,
        auto_start: true,
        created_at: now_iso(),
    };
    if let Err(e) = write_hub_json(&dir, &cfg) {
        eprintln!("[hub-config] persist failed: {e} — running with in-memory only");
    }
    cfg
}

/// Mirror the (token, port) pair into cli-config.json so the thin CLI
/// (which spawns and dies within ~100 ms) doesn't have to talk to us at
/// startup. CLI reads this every time it runs.
pub fn write_cli_config(cfg: &HubConfig) -> io::Result<()> {
    let dir = app_dir()?;
    fs::create_dir_all(&dir)?;
    let path = dir.join(CLI_CONFIG_JSON);
    let body = serde_json::json!({
        "token": cfg.token,
        "port": cfg.port,
    });
    fs::write(&path, serde_json::to_string_pretty(&body).unwrap())
}

/// Copy the bundled SKILL.md into %APPDATA%\screenpilot\skills\ so an AI
/// agent loadable by an external skill loader (Claude / Cursor / Codex)
/// picks it up. Idempotent. The bundled copy always wins — that's by
/// design; user local edits would be lost on upgrade otherwise.
pub fn install_bundled_skill(bundled: &str) -> io::Result<PathBuf> {
    let dir = app_dir()?;
    let skill_dir = dir.join(SKILLS_SUBDIR).join("screenpilot");
    fs::create_dir_all(&skill_dir)?;
    let target = skill_dir.join(SKILL_NAME);
    fs::write(&target, bundled)?;
    Ok(target)
}

pub fn bundled_skill_marker() -> &'static str {
    SKILL_BUNDLE_PATH
}

fn write_hub_json(dir: &Path, cfg: &HubConfig) -> io::Result<()> {
    let path = dir.join(HUB_JSON);
    let body = serde_json::to_string_pretty(cfg)
        .map_err(|e| io::Error::new(io::ErrorKind::Other, e))?;
    fs::write(&path, body)
}

fn now_iso() -> String {
    // Avoid an extra chrono dep here — RFC 3339 "Z" time is enough for
    // a write-once config file.
    let secs = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0);
    chrono_like_rfc3339(secs)
}

/// Minimal ISO-8601 / RFC-3339 formatter that doesn't depend on chrono's
/// `now()` (we still need chrono in deps for future date math, but this
/// stays self-contained so unit tests don't need a clock).
fn chrono_like_rfc3339(secs: u64) -> String {
    // Simple Gregorian calendar from epoch. Good enough for a createdAt
    // stamp on a config file.
    let days = (secs / 86_400) as i64;
    let sec_of_day = (secs % 86_400) as u32;
    let (y, m, d) = civil_from_days(days);
    let (hh, mm, ss) = (sec_of_day / 3600, (sec_of_day / 60) % 60, sec_of_day % 60);
    format!("{y:04}-{m:02}-{d:02}T{hh:02}:{mm:02}:{ss:02}Z")
}

// Howard Hinnant's date algorithm — public domain.
fn civil_from_days(z: i64) -> (i32, u32, u32) {
    let z = z + 719_468;
    let era = if z >= 0 { z } else { z - 146_096 } / 146_097;
    let doe = (z - era * 146_097) as u64;
    let yoe = (doe - doe / 1460 + doe / 36524 - doe / 146_096) / 365;
    let y = yoe as i64 + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = (doy - (153 * mp + 2) / 5 + 1) as u32;
    let m = if mp < 10 { mp + 3 } else { mp - 9 } as u32;
    let y = if m <= 2 { y + 1 } else { y } as i32;
    (y, m, d)
}

fn ephemeral_default() -> HubConfig {
    HubConfig {
        token: uuid::Uuid::new_v4().to_string(),
        port: DEFAULT_PORT,
        auto_start: true,
        created_at: "ephemeral".into(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn civil_date_epoch() {
        // 1970-01-01
        assert_eq!(civil_from_days(0), (1970, 1, 1));
    }

    #[test]
    fn civil_date_known() {
        // 2000-01-01 = days 10957 from epoch
        assert_eq!(civil_from_days(10957), (2000, 1, 1));
    }

    #[test]
    fn rfc3339_format() {
        assert_eq!(chrono_like_rfc3339(0), "1970-01-01T00:00:00Z");
    }
}
