// hub/src-tauri/src/lib.rs
//
// screenpilot-hub — Tauri 2 tray process.
//
// Lifecycle:
//   1. Read or generate hub.json (config::load_or_init).
//   2. Mirror token+port into cli-config.json for the thin CLI.
//   3. Install the SKILL.md resource into %APPDATA%\screenpilot\skills\.
//   4. Build the Tauri app:
//        - register the global-shortcut plugin (future Esc handling).
//        - in setup(): install tray, spawn sidecar, start heartbeat.
//   5. The tray's "Quit" menu calls app.exit(0), which tears down the
//      sidecar via Drop on the JoinHandle. Best-effort — if the user
//      kills hub via Task Manager the sidecar orphan will be cleaned
//      up by the next hub start (Phase 5 adds a PID file to detect).

pub mod commands;
pub mod config;
pub mod sidecar;
pub mod tray;

use std::path::PathBuf;

use tauri::Manager;

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    // 1+2+3: persistent config, sidecar prerequisite
    let cfg = config::load_or_init();
    if let Err(e) = config::write_cli_config(&cfg) {
        eprintln!("[hub] write_cli_config failed: {e}");
    }
    if let Err(e) = config::install_bundled_skill(include_str!(
        "../resources/skills/screenpilot/SKILL.md"
    )) {
        eprintln!("[hub] install_bundled_skill failed: {e}");
    }

    // 4: locate backend entry point. From the hub binary's CWD the
    // natural layout is `../backend/src/index.js`. We try a few
    // candidates so this works both in dev (cargo build) and after
    // bundling.
    let backend_entry =
        resolve_backend_entry().unwrap_or_else(|| fallback_backend_entry());

    eprintln!(
        "[hub] backend entry point: {}",
        backend_entry.display()
    );

    // Snapshot what we need before Tauri::run takes over. We pass copies
    // through a move closure — `tauri::Builder::setup` is `Fn` so we
    // can't hand it mutable refs that survive across the .run() call.
    let spawn_cfg = cfg.clone();
    let spawn_entry = backend_entry.clone();

    tauri::Builder::default()
        .plugin(tauri_plugin_global_shortcut::Builder::new().build())
        .invoke_handler(tauri::generate_handler![
            commands::get_hub_state,
            commands::get_port,
            commands::ping,
        ])
        .setup(move |app| {
            // Tray first — guarantees the user sees something even if
            // the sidecar fails to spawn.
            tray::install(&app.handle())?;

            // Sidecar spawn.
            match sidecar::spawn_sidecar(&spawn_cfg, &spawn_entry) {
                Some(handle) => {
                    eprintln!("[hub] sidecar pid={:?}", handle.child_pid);
                    // Move the handle into app state so we can kill on
                    // exit later if we want.
                    app.manage(handle);
                    // Start heartbeat AFTER spawn. It polls /health and
                    // /status, mirroring activeSession into HubState.
                    sidecar::start_heartbeat(spawn_cfg.port, spawn_cfg.token.clone());
                }
                None => {
                    eprintln!("[hub] sidecar spawn failed — node.exe not found?");
                    sidecar::set_state(sidecar::HubState::Error { last_code: -1 });
                }
            }

            Ok(())
        })
        .on_window_event(|window, event| {
            if let tauri::WindowEvent::CloseRequested { api, .. } = event {
                // Hiding rather than exiting — the hub stays alive in
                // the tray. The "Quit" menu is the only way out.
                if window.label() == "dashboard" {
                    let _ = window.hide();
                    api.prevent_close();
                }
            }
        })
        .run(tauri::generate_context!())
        .expect("error while running screenpilot-hub");
}

/// Best-effort: where is `node backend/src/index.js`? We try a list of
/// layouts in priority order. Returns the first one that exists.
fn resolve_backend_entry() -> Option<PathBuf> {
    // The candidate paths are relative to the hub binary's CWD. When
    // dev-running via `cargo run` inside hub/src-tauri, CWD is
    // hub/src-tauri and ../backend/src/index.js resolves correctly.
    // When the binary is bundled later, these get rewritten by the
    // installer (Phase 5).
    let candidates = [
        "../backend/src/index.js",
        "backend/src/index.js",
        "../../backend/src/index.js",
    ];
    for c in candidates {
        let p = PathBuf::from(c);
        if p.is_file() {
            return Some(p);
        }
    }
    None
}

fn fallback_backend_entry() -> PathBuf {
    eprintln!(
        "[hub] WARN: backend entry not found in any expected location; \
         spawning nonexistent path. The sidecar thread will fail and \
         heartbeat will report NoBackend until you cd into the repo."
    );
    PathBuf::from("../backend/src/index.js")
}
