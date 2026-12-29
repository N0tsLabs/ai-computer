// hub/src-tauri/src/commands.rs
//
// Tauri `invoke_handler` surface. Phase 3 declares the minimum needed
// for diagnostics; Phase 4 will add get_logs / get_cursor_pos /
// enumerate_windows.

#[tauri::command]
pub fn get_hub_state() -> crate::sidecar::HubState {
    crate::sidecar::snapshot()
}

#[tauri::command]
pub fn get_port() -> u16 {
    crate::sidecar::default_port()
}

/// Phase 4 placeholder so the webview can confirm the IPC pipe is
/// alive.
#[tauri::command]
pub fn ping() -> &'static str {
    "pong"
}
