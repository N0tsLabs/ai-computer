# screenpilot 重构 — HANDOFF

> 接手前先读这个。Next session 任何 AI / 开发者从这里继续。

**日期**：2026-07-16
**当前会话结束于**：Phase 2 完成，Phase 0/1/2 测试全绿
**下一个工作目录**：`D:\project\ai-computer`
**Node**：必须用 `D:\software\nvm\v20.19.6\node.exe`（PowerShell 默认 `D:\software\nodejs\node.exe` 是 v16，太老）

---

## 1. 一句话项目

`screenpilot` 是个 Windows 桌面自动化工具包。当前正从 v0.0.1（CLI/MCP/库 三形态）重构为 v1.0.0（hub 服务 + 薄 CLI + skill 文档）。**核心变化**：所有 AI agent 通过 Bash 调薄 CLI 跟常驻 hub 服务对话，hub 服务是进程级状态的真常驻进程，overlay 状态不再丢。

**完整设计**：`docs/superpowers/specs/2026-07-14-screenpilot-hub-design.md`（必读，~27 KB）

---

## 2. 已完成的（不要重做）

### 2.1 架构决策（用户已批准，不可改）

- **表面**：只留 hub 服务 + 薄 CLI。**删除**旧 CLI、删除 `import * as sp from 'screenpilot'` 库 API、不做 MCP endpoint
- **进程**：3 进程拓扑
  - `screenpilot-hub.exe` (Tauri Rust，托盘长驻)
  - `screenpilot-hub-backend.js` (Node sidecar，由 hub spawn，长驻)
  - `screenpilot-overlay.exe` (现有 Tauri overlay，**仅 active session 期间 spawn**)
  - `screenpilot.exe` (薄 CLI，每次 AI 调用 spawn 一次)
- **协议**：AI 用 Bash 调 CLI → CLI 发 HTTP 到 `http://127.0.0.1:17860` + `X-Screenpilot-Token` header
- **并发**：单 active session（第一个 `session/begin` 拿到锁，其他 AI 收到 `AI_BUSY`）
- **三条灵魂契约**（灵魂，不可改）：
  1. **接管必亮屏**：`session/begin` 同步等 overlay `ready`，否则返回 `OVERLAY_NOT_READY`
  2. **全程叙述**：tool 调用自动推 overlay 卡片 + AI 必须调 `POST /narrate` 推思考卡
  3. **Esc 必停手**：每个 tool 端点入口检查 abort；动作执行期间 50ms 轮询；abort 后返回 `SESSION_ABORTED`（HTTP 409, CLI 退出码 6）

### 2.2 已实现文件

```
D:\project\ai-computer\
├── package.json                          ← workspaces: ["backend","cli","hub"] (改了)
├── docs/superpowers/specs/
│   └── 2026-07-14-screenpilot-hub-design.md   ← 设计文档 (27 KB, 完整)
└── backend/                              ← Phase 1+2 完整实现
    ├── package.json
    ├── src/
    │   ├── index.js                      ← sidecar 入口
    │   ├── server.js                     ← Express + 11 tools + session + abort
    │   ├── errors.js                     ← 14 个稳定错误码 + HTTP 状态 + CLI 退出码
    │   ├── core/
    │   │   ├── session.js                ← 单 active 锁 + abort 状态机
    │   │   ├── log-ring.js               ← 200 条环形缓冲
    │   │   ├── abort-watch.js            ← withAbortCheck (50ms 轮询)
    │   │   ├── overlay-bridge.js         ← pushOverlay 包装
    │   │   ├── overlay-process.js        ← spawn/kill overlay.exe (从旧 src/core/overlay.js 搬)
    │   │   ├── ui-tree.js                ← PowerShell UIA 包装 (路径已修)
    │   │   └── viewport.js               ← 原封不动搬
    │   ├── ffi/
    │   │   ├── win32.js                  ← 原封不动搬 (koffi FFI)
    │   │   └── ui-tree.ps1               ← 原封不动搬
    │   ├── routes/                       ← (空, 路由都写在 server.js)
    │   └── tools/                        ← 11 个 tool 全部就绪
    │       ├── snap.js                   ← viewport + base64 + maxEdge
    │       ├── tap.js                    ← viewport→desktop + 280ms 飞光标
    │       ├── drag.js                   ← bezier 控制点可选
    │       ├── write.js                  ← Unicode 直接注入
    │       ├── hotkey.js                 ← "ctrl+s" 风格
    │       ├── wheel.js                  ← up/down/left/right
    │       ├── focus.js
    │       ├── windows.js                ← 数组结果 → {ok,items,count}
    │       ├── peek.js                   ← UIA 树 dump
    │       ├── find-on-screen.js         ← UI 树按文本查找
    │       └── where.js
    └── tests/
        └── e2e.test.js                   ← 32 个测试 (全绿)
```

### 2.3 测试结果（**32/32 绿**）

```
# tests 32
# pass 32
# fail 0
# duration_ms 3543
```

覆盖：鉴权 (401/403)、session lifecycle、AI_BUSY、abort、SESSION_ABORTED、11 个 tool 的 schema (BAD_INPUT)、overlay narration、logs ring、错误码稳定性。

### 2.4 旧代码状态

- `src/cli/`、`src/mcp/`、旧 `src/core/index.js`、`scripts/sp-call.js`、`scripts/sp-shell.js` **未删除**（兼容现有 demos）
- 旧 `src/core/overlay.js` 已**搬迁到 `backend/src/core/overlay-process.js`**（路径已修：overlay 二进制定位改成 `../../../overlay/...`）
- 旧 `src/native/win32.js`、`src/native/ui-tree.ps1`、`src/core/viewport.js`、`src/core/ui-tree.js` **已复制到 backend/src/** 对应位置

→ **下一步某个 phase 会删除整个 `src/` 目录**

---

## 3. 未完成（按优先级）

### Phase 3: Tauri Rust hub 托盘进程（**最高优先级**）

**目录**：`hub/`（还没创建）

**需要做**：
```
hub/
├── package.json                         ← 暂时只是 workspace 占位, 不需要 scripts
├── src-tauri/
│   ├── Cargo.toml                       ← tauri = "2", tauri-plugin-global-shortcut, tokio
│   ├── tauri.conf.json                  ← productName=screenpilot-hub, identifier=dev.screenpilot.hub
│   ├── build.rs                         ← tauri_build::build()
│   ├── capabilities/default.json        ← Tauri 2 权限白名单
│   ├── icons/                           ← 4 个尺寸 PNG (32, 128, 256, 512), 程序化生成 cyan dot
│   ├── resources/
│   │   └── skills/screenpilot/SKILL.md  ← 完整 SKILL.md (Phase 6 写, 现在留 placeholder)
│   └── src/
│       ├── main.rs                      ← Tauri 入口
│       ├── tray.rs                      ← 托盘菜单 (4 状态图标 idle/active/error/no-backend)
│       ├── sidecar.rs                   ← spawn node, stdin 写命令/stdout 读事件, 心跳, 崩溃重启
│       ├── commands.rs                  ← webview invoke: get_status/get_logs/get_cursor_pos
│       ├── config.rs                    ← 读写 %APPDATA%\screenpilot\hub.json
│       └── lib.rs
```

**Rust 主要模块要点**（参考设计文档 §3.1）：
- `tray.rs`：注册菜单项"打开仪表盘/打开调试面板/设置/打开日志文件夹/退出"；根据 sidecar 上报的 state 切换图标
- `sidecar.rs`：
  - 启动时 spawn `node backend/src/index.js`（node 路径从 PATH 找，**必须用 v20.19.6**，不是 v16）
  - stdin 写 `{"cmd":"init","token":"<uuid>","port":17860}` 让 sidecar 启动
  - 监听 stdout 的 JSON Lines events（`session-changed` / `log-entry` 等）
  - 心跳：每 5s 给 sidecar 发 `{"cmd":"ping"}`，无回应 30s 标记不健康
  - 崩溃：自动重启，最多 3 次/分钟
- `commands.rs`：暴露给 webview 的 Tauri commands
- `config.rs`：
  - 首次启动生成 token = uuid v4
  - 存 `%APPDATA%\screenpilot\hub.json` (chmod 600)
  - 复制到 `%APPDATA%\screenpilot\cli-config.json` (CLI 读这里)

**已知踩坑**：
- PowerShell `where.exe node` 显示多个版本，必须选 v20.19.6
- Tauri 2 tray icon 必须传 `Image` 类型（RGBA buffer，不是路径）
- `tauri::async_runtime::spawn` 跑 sidecar 子进程
- 不要在 Rust 里做 FFI —— 全部委托给 sidecar

**预计工时**：5-7 天（其中首次 Tauri 编译 ~3-5 分钟）

### Phase 4: UI (Dashboard + Debug Panel)

**目录**：`hub/src-tauri/resources/ui/`

**两个 webview 页面**：
1. `dashboard.html` — 当前 session 状态卡 + 最近 50 条操作日志表（从 `/logs` 拉）
2. `debug.html` — 4 个调试面板
   - 活动元素查看器：鼠标悬停某个 UI 元素 → 实时显示其 UIA role/name/bounds/中心点 + 复制坐标按钮
   - 后台进程列表：调用 `/tool/windows?includeHidden=true`
   - 任务栏按钮列表：调用 `/tool/peek` 后过滤 `TaskBar/Shell_TrayWnd` 子节点
   - 实时光标位置：Tauri command `get_cursor_pos` 100ms 轮询

**共享资源**：
- `shared.css` — 深色主题 + cyan 强调色（跟 overlay 一致）
- `app.js` — Tauri invoke 包 + fetch `/ui/*` 包装

### Phase 5: 打包 + 安装

- **CLI pkg 打包**：`cli/src/bin.js` → `bin/screenpilot.exe`（用 `npx pkg` 或 Bun 打包单 exe）
- **Tauri release**：`hub/src-tauri` → `bin/screenpilot-hub.exe`（`cargo build --release`）
- **NSIS 安装脚本**：
  - 安装三件套（hub + CLI + overlay）到 `%LOCALAPPDATA%\screenpilot\`
  - 注册 Run 键（开机自启）
  - 创建 `%APPDATA%\screenpilot\` 目录
  - 添加"卸载"到控制面板
- **`scripts/install-hub.js`** 新建
- **`scripts/uninstall.js`** 新建
- **`scripts/postinstall.js`** 重构（增加 hub + CLI 安装）

### Phase 6: 文档 + examples

- **`skills/SKILL.md`** 完全重写 → 移到 `hub/src-tauri/resources/skills/screenpilot/SKILL.md`，反映：
  - 三条灵魂契约（必读章节）
  - 所有 14 个 HTTP 端点 + CLI 退出码映射
  - 14 个错误码字典
  - 完整 ReAct 循环示例
- **`README.md`** 完全重写 → 反映新架构
- **`examples/`** 重写 `demos/` 的 60 个 → 只保留 3-5 个代表性（notepad、wechat-moments、showcase）
- **`tests/integration/wechat-moments.e2e.js`** 端到端集成测试

---

## 4. 下一步怎么开始

### 4.1 立即可做的事

**首选：Phase 3**（架构完成的最后一英里）

1. 创建 `hub/src-tauri/Cargo.toml`：
   ```toml
   [package]
   name = "screenpilot-hub"
   version = "0.1.0"
   edition = "2021"
   
   [build-dependencies]
   tauri-build = { version = "2", features = [] }
   
   [dependencies]
   tauri = { version = "2", features = ["tray-icon"] }
   tauri-plugin-global-shortcut = "2"
   tokio = { version = "1", features = ["full"] }
   serde = { version = "1", features = ["derive"] }
   serde_json = "1"
   uuid = { version = "1", features = ["v4"] }
   ```

2. 创建 `hub/src-tauri/tauri.conf.json`（参考 `overlay/src-tauri/tauri.conf.json` 现有配置做最小修改）

3. 写 `hub/src-tauri/src/main.rs` + `tray.rs` + `sidecar.rs`

4. 程序化生成图标：用 Rust 在 `build.rs` 里写 RGBA buffer 写 PNG（cyan dot）

### 4.2 验证当前状态

**重新跑后端**：
```powershell
# 启动 (后台, 不要等待!)
Start-Process -FilePath "D:\project\ai-computer\demos\_start-backend.bat" -WindowStyle Hidden -RedirectStandardOutput "D:\project\ai-computer\demos\backend.out.log" -RedirectStandardError "D:\project\ai-computer\demos\backend.err.log"

# 测试 (短命命令, 每次都 < 5s)
Invoke-RestMethod -Uri "http://127.0.0.1:17860/health"
Invoke-RestMethod -Uri "http://127.0.0.1:17860/status" -Headers @{ "X-Screenpilot-Token" = "test123" }
```

**跑测试**：
```powershell
& "D:\software\nvm\v20.19.6\node.exe" --test "D:\project\ai-computer\backend\tests\e2e.test.js"
```
应该输出 `# pass 32 / # fail 0`

### 4.3 关键文件位置速查

- 设计文档：`docs/superpowers/specs/2026-07-14-screenpilot-hub-design.md`
- 后端入口：`backend/src/index.js`
- 后端服务：`backend/src/server.js`
- 错误码常量：`backend/src/errors.js`
- 灵魂契约 #3 实现：`backend/src/core/abort-watch.js`
- 灵魂契约 #1 实现：`backend/src/server.js` 的 `/session/begin` 端点
- 灵魂契约 #2 实现：`backend/src/server.js` 的 `/narrate` 端点 + 各 tool 的 `pushOverlay`
- 测试：`backend/tests/e2e.test.js`
- 启动脚本（demo 用）：`demos/_start-backend.bat`

---

## 5. 工具定义完整参考（AI 决策用）

### 5.1 11 个 tool 的 zod schema 速查

| tool | mutating | 关键字段 |
|---|---|---|
| `snap` | true | `handle?` / `path?` / `region?` / `maxEdge?`(默认 1568) |
| `tap` | true | `x` / `y` / `viewport` (vp1:...) / `button?` / `count?` / `narrate?` |
| `drag` | true | `fromX,fromY,toX,toY,viewport` / `controlX?,controlY?` / `button?` / `narrate?` |
| `write` | true | `text` / `delayMs?` / `narrate?` |
| `hotkey` | true | `chord` ("ctrl+s") / `count?` / `narrate?` |
| `wheel` | true | `direction` / `amount` / `x?,y?` / `viewport?` / `narrate?` |
| `focus` | true | `handle` / `narrate?` |
| `windows` | false | `includeHidden?` |
| `peek` | false | `handle?` / `maxDepth?` / `minSize?` |
| `find-on-screen` | false | `text` / `role?` / `handle?` |
| `where` | false | (无字段) |

### 5.2 14 个错误码（AI 强依赖，绝不能改字符串）

`BAD_INPUT`(400, cli:1) / `UNAUTHORIZED`(401, cli:3) / `FORBIDDEN`(403, cli:3) / `UNKNOWN_TOOL`(404, cli:1) / `NOT_IN_SESSION`(409, cli:8) / `AI_BUSY`(409, cli:4) / **`SESSION_ABORTED`(409, cli:6)** / `OVERLAY_NOT_READY`(503, cli:5) / `OVERLAY_CRASHED`(503, cli:5) / `OVERLAY_DEAD`(503, cli:5) / `FFI_FAILED`(500, cli:7) / `DESKTOP_LOCKED`(500, cli:7) / `INTERNAL_ERROR`(500, cli:8) / `REQUEST_TIMEOUT`(504, cli:8)

### 5.3 HTTP API 完整路由表

```
GET  /health                          (no auth)
GET  /status                          (auth)
POST /session/begin                   (auth, body: {label, agent})
POST /session/end                     (auth, body: {sessionId})
POST /tool/:name                      (auth, body: tool-specific)
POST /narrate                         (auth, body: {text, detail?})
POST /overlay/event                   (auth, body: {kind, text?, detail?})
POST /overlay/update-label            (auth, body: {text})
GET  /logs?limit=N                    (auth)
GET  /ui/*                            (no auth, 仅 hub webview 用 - v2)
```

---

## 6. 设计决策回顾（不要重讨论）

| 决策 | 选择 | 原因 |
|---|---|---|
| 协议 | HTTP + 薄 CLI（**不用 MCP**） | 用户偏好 skill，HTTP 更通用，任何 AI 都能用 Bash 调 CLI |
| 多客户端 | 严格单 active session | 用户原话："AI 要接管" — 接管只能是主角 |
| Hub 形态 | Tauri Rust + Node sidecar | 用户选：复用 90% 现有 Node/koffi 代码，比全 Rust 重写快 |
| Overlay 生命周期 | 与 hub 分离进程，按需 spawn | 空闲时不占内存 |
| Token | uuid v4，无轮换（v1） | 文件权限 (chmod 600) 够用 |
| 端口 | 17860（hardcode 默认） | 不冲突标准端口 |
| 绑定 | 只 127.0.0.1 | 永远 localhost-only |
| Unicode 输入 | KEYEVENTF_UNICODE 直接注入 | 不依赖 IME，中文/emoji 都能输 |
| Snap 模式 | 全屏 + 窗口 handle | 故意不做任意矩形裁剪（避免 AI 反复试小区域浪费 round-trip） |
| 测试 | node --test（无需 jest/vitest） | Node 18+ 内置 |

---

## 7. 给下一个工具的提示

1. **不要重新讨论架构** — 用户已经批了设计文档的 §1-§5 + 灵魂契约
2. **不要删 src/ 目录** — 兼容现有 demos；Phase 5/6 才删
3. **不要破坏 monorepo workspaces** — root `package.json` 已加 `workspaces`，后续 `hub/package.json` 也得加
4. **Tauri 编译慢** — 首次 ~3-5 分钟，后续 incremental ~30s；用 `cargo build`（debug）迭代，发布用 `cargo build --release`
5. **图标生成** — 不要找 PNG 文件，用 Rust 在 `build.rs` 程序化生成 cyan 圆形 PNG（避免引入二进制资源到 git）
6. **后端启动方式** — **永远用 Start-Process + Hidden + Redirect**，绝不直接 `node src/index.js` 跑前台（shell 会卡死）
7. **测试 Node 版本** — `D:\software\nvm\v20.19.6\node.exe`，不是 v16
8. **PowerShell 特殊字符** — JSON 体里 `"` 要用 backtick 转义或用单引号外层
9. **不要 commit** — 按 CLAUDE.md 铁律，等用户明确说"提交"
10. **不要用 MCP 测试** — 那是已经被否决的方向

---

## 8. 如果用户问"我们现在到底能做到什么"

**当前可演示的能力**：
- ✅ 任何 AI agent 用 Bash + 薄 CLI 模式（CLI 还没写，但可以用 curl 直接打 HTTP）
- ✅ 11 个 tool 全部 schema 校验通过
- ✅ 真截图：snap 端到端可用，已在 `demos/step-from-hub.png` 保存过真实截图
- ✅ 单 active session 锁
- ✅ Esc → SESSION_ABORTED 退出码 6

**当前不能演示的**：
- ❌ 接管 overlay 闪烁（因为还没 Tauri hub 来 spawn overlay；overlay 子进程管理代码已就绪，但需 hub 触发）
- ❌ UI 仪表盘 / 调试面板（Phase 4）
- ❌ 开机自启 / 卸载（Phase 5）

**手动 demo 后端**（绕过 CLI）：
```bash
# 后台启动
Start-Process -FilePath "D:\project\ai-computer\demos\_start-backend.bat" -WindowStyle Hidden -RedirectStandardOutput "D:\project\ai-computer\demos\backend.out.log" -RedirectStandardError "D:\project\ai-computer\demos\backend.err.log"

# 短命命令测
$h = @{ "X-Screenpilot-Token" = "test123" }
$ct = "application/json"
$r = Invoke-RestMethod -Uri "http://127.0.0.1:17860/session/begin" -Method POST -Headers $h -ContentType $ct -Body '{"label":"demo","agent":"manual"}'
$snap = Invoke-RestMethod -Uri "http://127.0.0.1:17860/tool/snap" -Method POST -Headers $h -ContentType $ct -Body '{}'
Invoke-RestMethod -Uri "http://127.0.0.1:17860/session/end" -Method POST -Headers $h -ContentType $ct -Body "{`"sessionId`":`"$($r.sessionId)`"}"

# 停止
Get-Process -Name "node" | Where-Object { $_.Path -like "*nvm*" } | Stop-Process -Force
```

---

**最后一句话**：设计锁定，Phase 1+2 完整可运行，剩 Phase 3-6 全是执行，不是决策。