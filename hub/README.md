# screenpilot hub

Tauri 2 tray process (Rust). Long-lived. Owns the Node sidecar
(`../backend/src/index.js`) and ships the bundled SKILL.md to
`%APPDATA%\screenpilot\skills\` on first run.

Responsibilities (no business logic in Rust — everything delegates to the sidecar):

| module | purpose |
|---|---|
| `main.rs`       | Tauri entry point |
| `lib.rs`        | Build, manage lifecycle of tray + sidecar |
| `tray.rs`       | Status icon (idle / active / error / no-backend) + right-click menu |
| `sidecar.rs`    | `spawn(node backend/src/index.js)` with `SCREENPILOT_TOKEN` + `SCREENPILOT_PORT` env, stdout JSON Lines, 5 s heartbeat, crash-restart ≤ 3 / minute |
| `config.rs`     | First-run: generate `token = uuid v4`, write `%APPDATA%\screenpilot\hub.json` (chmod 600) and mirror `cli-config.json` |
| `commands.rs`   | Tauri `invoke_handler` surface (`get_status`, `get_logs`, `get_cursor_pos`) — wired up in Phase 4 |
| `resources/skills/screenpilot/SKILL.md` | AI-facing skill doc — Phase 6 will rewrite; placeholder lives here now |

Build: `npm run build:debug` (incremental) or `npm run build:release`.
