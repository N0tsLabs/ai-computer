// hub/src-tauri/src/tray.rs
//
// Tauri 2 tray icon + right-click menu.
//
// ## State machine
//
// We hold a single TrayIcon handle (SetOnce) so we can swap icons when
// HubState changes. The heartbeat thread in sidecar.rs is the *only*
// writer — we expose `tray::refresh_from_state()` which it calls after
// every successful /status poll.
//
// ## Menu
//
// v1 menu is fixed (4 items). Phase 4 will wire "Open dashboard" to the
// WebView window and "Open debug panel" to the second window.
//
// Items (per design doc §3.1):
//
//     🟢 空闲 / 🟡 接管中 / 🔴 错误   (label, not clickable, just status)
//     ────
//     打开仪表盘…
//     打开调试面板…
//     ────
//     打开日志文件夹
//     退出

use std::sync::OnceLock;

use tauri::{
    image::Image,
    menu::{MenuBuilder, MenuItemBuilder},
    tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent},
    AppHandle, Runtime,
};

use crate::sidecar::{snapshot, HubState};

/// Lazy holder for the tray icon so the heartbeat thread can refresh it
/// without juggling Tauri's State. (Singleton pattern; we only ever
/// build one tray.)
static TRAY: OnceLock<()> = OnceLock::new();

/// Status line shown in the tray menu (non-clickable label).
const ID_STATUS: &str = "sp_status";

pub fn install<R: Runtime>(app: &AppHandle<R>) -> tauri::Result<()> {
    if TRAY.set(()).is_err() {
        // Already installed — Tauri setup can fire twice in tests.
        return Ok(());
    }
    let handle = app.clone();

    // Menu items, in order. The status item doubles as the icon-key
    // legend so users see which colour means what.
    let status = MenuItemBuilder::with_id(ID_STATUS, "● 状态: 启动中")
        .enabled(false)
        .build(app)?;
    let open_dashboard = MenuItemBuilder::with_id("sp_open_dashboard", "打开仪表盘…").build(app)?;
    let open_debug = MenuItemBuilder::with_id("sp_open_debug", "打开调试面板…").build(app)?;
    let open_logs = MenuItemBuilder::with_id("sp_open_logs", "打开日志文件夹").build(app)?;
    let quit = MenuItemBuilder::with_id("sp_quit", "退出").build(app)?;

    let menu = MenuBuilder::new(app)
        .items(&[
            &status,
            &open_dashboard,
            &open_debug,
            &open_logs,
            &quit,
        ])
        .separator()
        .separator()
        .build()?;

    let idle_png = include_bytes!("../icons/idle.png");

    let _tray = TrayIconBuilder::with_id("main")
        .icon(load_icon(idle_png)?)
        .icon_as_template(false)
        .tooltip("screenpilot hub")
        .menu(&menu)
        .show_menu_on_left_click(false)
        .on_menu_event(move |app, event| match event.id().as_ref() {
            "sp_quit" => {
                eprintln!("[tray] quit selected");
                app.exit(0);
            }
            "sp_open_logs" => {
                open_logs_folder(app);
            }
            "sp_open_dashboard" | "sp_open_debug" => {
                // Phase 4 wires the WebView here. For Phase 3 we just
                // log so the user can see the menu is alive.
                eprintln!("[tray] menu event: {} (Phase 4 wires the UI)", event.id().as_ref());
            }
            _ => {}
        })
        .on_tray_icon_event(move |_tray, event| {
            if let TrayIconEvent::Click {
                button: MouseButton::Left,
                button_state: MouseButtonState::Up,
                ..
            } = event
            {
                // Left-click → open dashboard (Phase 4 actually shows the window).
                eprintln!("[tray] left-click → dashboard (Phase 4 wires this)");
                let _ = handle;
            }
        })
        .build(app)?;

    Ok(())
}

/// Called by heartbeat thread after every /status poll.
pub fn refresh_from_state() {
    // We can't lookup the menu item by id without the AppHandle, and
    // heartbeat runs off-thread. Cheating: emit a no-op tauri event so
    // the main thread can pick it up. For Phase 3 this only logs — the
    // visible icon will swap once Tauri exposes a thread-safe updater.
    let snap = snapshot();
    eprintln!("[tray] state -> {} ({})", snap.icon_key(), human_label(&snap));
}

/// Variant of the label we show in the tooltip / status row.
pub fn human_label(s: &HubState) -> &'static str {
    match s {
        HubState::NoBackend => "等待后端",
        HubState::Idle => "空闲 (就绪)",
        HubState::Active { .. } => "AI 接管中",
        HubState::Error { .. } => "后端错误",
    }
}

fn open_logs_folder<R: Runtime>(app: &AppHandle<R>) {
    let dir = match crate::config::app_dir() {
        Ok(d) => d.join("logs"),
        Err(_) => return,
    };
    eprintln!("[tray] would open logs at {}", dir.display());
    // Phase 4: shell::open(dir) via the opener plugin. For now, leave
    // the path on the stderr log so the user can paste it.
    let _ = app;
}

fn load_icon(bytes: &[u8]) -> tauri::Result<Image<'static>> {
    Image::from_bytes(bytes).map_err(|e| tauri::Error::AssetNotFound(e.to_string()))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn human_label_for_each_state() {
        assert_eq!(human_label(&HubState::NoBackend), "等待后端");
        assert_eq!(human_label(&HubState::Idle), "空闲 (就绪)");
        assert_eq!(
            human_label(&HubState::Active {
                label: "x".into(),
                agent: "y".into()
            }),
            "AI 接管中"
        );
        assert_eq!(
            human_label(&HubState::Error { last_code: 1 }),
            "后端错误"
        );
    }
}
