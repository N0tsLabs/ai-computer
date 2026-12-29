# screenpilot 架构重构 — 设计文档

**日期**：2026-07-14
**作者**：brainstorming 会话产出
**状态**：approved（§1-§5 全部获批）

---

## 0. 背景与动机

screenpilot 当前版本（v0.0.1）已发布到 npm，提供 CLI、Node 库、MCP Server 三种使用形态。核心代码 ~2500 行。

### 0.1 当前架构的根本缺陷

`src/core/overlay.js` 第 51-52 行的 `let activeChild = null` / `let activeBus = null` 是**进程级模块状态**。这意味着：

1. **任何一次 `node script.js` 调用都是独立进程**，overlay 状态在进程结束时销毁
2. **CLI 启动的 overlay 与后续 CLI 调用不在同一进程**，`overlayEvent()` 在新进程中返回 `false`
3. **AI 任务流"启动 → 思考 → 再发指令"必须重组进程**，状态全丢
4. 想中途补一句"思考卡"、持续叙述、记录操作日志——全部做不到
5. MCP server 是个单进程长驻服务，是唯一能跨调用保持状态的形态，但**只有 MCP-aware 的客户端能用**

### 0.2 用户实际痛点

> 我想要的效果是一旦开始执行，首先屏幕效果就得运行起来，然后你的思考内容同时输出到屏幕上
> 目前除了截图，不是同时会把各种桌面元素信息，状态栏有什么都发给你吗？
> 我们目前项目的思路是不是有问题？

诊断完全正确。**screenpilot 本质是个"AI 让电脑跑命令"的工具**，但当前架构把"跑命令"和"维持服务"耦合在同一个进程里，违反单一职责。

---

## 1. 架构总览

### 1.1 三进程拓扑

```
┌────────────────────────────────────────────────────────────────┐
│  Windows 用户会话 (Session 1, 非 Session 0)                     │
│                                                                │
│  ┌─────────────────────┐                                       │
│  │  screenpilot-hub    │  ① Tauri 托盘进程 (Rust, 长驻)         │
│  │                     │     · 托盘图标 (🟢🟡🔴)                │
│  │  · spawn sidecar    │     · 仪表盘 + 调试面板 webview        │
│  │  · 监管崩溃         │     · spawn sidecar + 监控心跳         │
│  │  · UI 表现层        │     · 读 %APPDATA%\screenpilot\*.json │
│  └──────────┬──────────┘                                       │
│             │ stdin (JSON cmds) / stdout (events)               │
│             ▼                                                   │
│  ┌──────────────────────────────────────────────────────┐      │
│  │  screenpilot-hub-backend.js  ② Node sidecar (长驻)     │      │
│  │                                                       │      │
│  │  · Express + zod 输入校验                             │      │
│  │  · POST /tool/* : snap/tap/write/hotkey/drag/...      │      │
│  │  · POST /session/{begin,end}                          │      │
│  │  · POST /overlay/event, /narrate                      │      │
│  │  · GET /health, /status, /logs                        │      │
│  │  · koffi FFI → user32/gdi32/kernel32/shcore         │      │
│  │  · PowerShell → UIA 树                                │      │
│  │  · session 状态机 (单 active + abort 监听)             │      │
│  │  · 写工具 mutex, 读工具并行                           │      │
│  │  · 200 条操作日志环形缓冲                              │      │
│  │  · spawn overlay.exe 按需 (stdin/stdout JSON Lines)    │      │
│  │  · 监听 :17860 仅 127.0.0.1                           │      │
│  └──────────────────────────────────────────────────────┘      │
│             ▲                                                   │
│             │ HTTP localhost:17860 + X-Screenpilot-Token        │
│             │                                                   │
│  ┌─────────────────────┐         ┌─────────────────────────┐    │
│  │  screenpilot.exe    │         │  任何 AI Agent          │    │
│  │  ③ 薄 CLI 客户端     │         │  (Claude/Cursor/手敲)    │    │
│  │  (每次 AI 调用, 短命) │         │                         │    │
│  │  · 读 token 文件    │         │  读 SKILL.md            │    │
│  │  · 解析参数, 发 HTTP │         │  跑 Bash 调 CLI         │    │
│  │  · 输出 text/--json  │         │                         │    │
│  └─────────────────────┘         └─────────────────────────┘    │
│                                                                │
│  按需 spawn:                                                   │
│  ┌──────────────────────────────────────────────────────┐      │
│  │  screenpilot-overlay.exe  ④ Tauri overlay (按需)      │      │
│  │  全屏半透明 webview, 呼吸光晕 + 状态药丸 + 卡片流       │      │
│  │  stdin ← hub → 事件  /  stdout → hub → ready/aborted  │      │
│  └──────────────────────────────────────────────────────┘      │
└────────────────────────────────────────────────────────────────┘
```

### 1.2 关键性质

| 性质 | 满足方式 |
|---|---|
| Overlay 状态跨调用持久 | `activeChild` / `activeBus` 在 sidecar 进程内，跨所有 CLI 调用共享 |
| AI 互不干涉 | sidecar 维护 `activeSession`，第一个 `session/begin` 拿到锁，其他 AI 收到 `AI_BUSY` |
| 服务长驻 | hub.exe 用户手动启动 + Run 键开机自启；sidecar 由 hub spawn + 监管崩溃重启 |
| 任意 AI 可用 | 协议是 HTTP，AI 用 Bash 调 CLI 即可，不需要 MCP 支持 |
| overlay 不占空闲内存 | 仅 active session 期间 spawn overlay.exe |

---

## 2. 灵魂契约（不可妥协的需求）

这是 screenpilot 的核心 UX 契约，必须做成硬约束。任何破坏契约的"优化"都是 bug。

### 2.1 契约 1：接管必亮屏

> AI 决定接管 → 即刻亮起接管效果，**用户从不看到 AI 在暗中操作**

**实现**：
- `POST /session/begin` 同步等 overlay `ready` 才返回（最多等 600ms）
- overlay spawn 失败 → 返回 503 `OVERLAY_NOT_READY`，session 不建立
- Tauri hub 预热 overlay 二进制（解压到内存），spawn 时间从 ~200ms 降到 ~30ms
- 过渡 splash：hub 自带临时药丸覆盖 ~300ms 真空期

### 2.2 契约 2：全程叙述

> AI 过程 → 思考内容 + 操作 → 都通过 overlay 通知用户

**实现**：
- **自动卡片**：tool 调用自动推 overlay 卡片（`snap` → "正在截图"，`tap` → "点击 (x, y)"）— 底层已有 `vfxAimAt()` + `vfx()` 行为
- **AI 思考卡**：AI 必须主动调 `POST /narrate {text: "思考", detail: "..."}` 推自定义卡片
- **沉默监测**：hub 监测如果一个 session 超过 5 秒无任何 narrate/card，主动推 `⚠ AI 已沉默 X 秒` 卡片提醒
- **错误必推**：任何 tool 返回错误码时，AI 必须立即 `narrate --text "错误" --detail "<code>: <message>"`

**支持的叙述类型**：`思考` / `决策` / `错误` / `警告` / `完成` / 任意自定义字符串

### 2.3 契约 3：Esc 必停手

> Esc 按下 → overlay 效果终止 + AI 立即知道 → 停止后续操作

**实现**：
- **3a. 入口检查（必做）**：每个 tool/* 端点在执行前查 `activeSession.aborted`，如已中止立即返回 `409 SESSION_ABORTED`
- **3b. 动作内检查（必做）**：动作执行期间 50ms 轮询 abort 状态，触发后立即返回错误（已知妥协：Win32 已发出的 SendInput 无法撤回）
- **3c. 主动推送（v1 不做）**：WebSocket / SSE 推送 abort 事件。v1 用 3a+3b 兜底；v2 加 CLI `--watch-abort` 长驻进程模式

**SKILL.md 强约束**：AI 收到 SESSION_ABORTED 错误或 CLI 退出码 6，**必须立即停止所有后续 screenpilot 调用**，不允许重试或恢复。

---

## 3. 组件分解

### 3.1 ① screenpilot-hub (Tauri 托盘进程)

**职责**：托盘宿主 + UI 容器 + sidecar 监管者。**不做业务逻辑**。

**进程模型**：
- 启动：用户双击 / 开机自启（Run 键）
- 退出：托盘右键菜单 "退出"
- 崩溃：v1 不做崩溃自启，下次手动启动

**Rust 模块**（`hub/src-tauri/src/`）：
| 文件 | 职责 |
|---|---|
| `main.rs` | Tauri 入口、托盘菜单注册 |
| `tray.rs` | 托盘图标（🟢空闲 / 🟡接管中 / 🔴错误）+ 右键菜单 |
| `sidecar.rs` | spawn `node hub-backend.js`，stdin 写命令、stdout 读事件、心跳检测、崩溃重启（最多 3 次/分钟） |
| `commands.rs` | Tauri command（webview 调 Rust）：`get_status` / `get_logs` / `get_cursor_pos` / `enumerate_windows` |
| `config.rs` | 读写 `%APPDATA%\screenpilot\hub.json`（port, token, auto_start） |

**托盘菜单**：
```
🟢 空闲 / 🟡 接管中 / 🔴 错误        ← 状态指示
─────────────
打开仪表盘…
打开调试面板…
─────────────
设置…
打开日志文件夹
─────────────
退出
```

### 3.2 ② screenpilot-hub-backend.js (Node sidecar)

**职责**：HTTP API + session 状态机 + FFI + overlay 管理。**所有业务逻辑在这**。

**进程模型**：
- 启动：被 hub spawn，命令 `node hub-backend.js --port 17860`，stdin 接收 `{"cmd":"init","token":"..."}`
- 退出：stdin 收到 `{"cmd":"shutdown"}` 或 hub 进程死亡
- 崩溃：hub 检测到退出码非 0 → 自动重启

**HTTP 路由表**（白名单硬编码）：

| Method + Path | 类别 | 用途 |
|---|---|---|
| `GET /health` | status | 健康检查 |
| `GET /status` | status | hub + session 状态 |
| `POST /session/begin` | session | 申请 active 锁 |
| `POST /session/end` | session | 释放 active 锁 |
| `POST /tool/snap` | mutating* | 截图 |
| `POST /tool/windows` | read | 列窗口 |
| `POST /tool/focus` | mutating | 聚焦窗口 |
| `POST /tool/tap` | mutating | 点击 |
| `POST /tool/write` | mutating | Unicode 输入 |
| `POST /tool/hotkey` | mutating | 快捷键 |
| `POST /tool/wheel` | mutating | 滚轮 |
| `POST /tool/drag` | mutating | 拖拽 |
| `POST /tool/find-on-screen` | read | UI 树查找 |
| `POST /tool/peek` | read | UI 树 |
| `POST /tool/where` | read | 当前状态 |
| `POST /overlay/event` | overlay | 推自定义卡片 |
| `POST /overlay/update-label` | overlay | 改状态药丸 |
| `POST /narrate` | overlay | AI 叙述专用 alias |
| `GET /logs?limit=N` | status | 操作日志 |
| `GET /ui/*` | internal | hub webview 用，不鉴权 |

\* `snap` 标记为 mutating 是因为它在 active session 内会推"正在截图"卡片，需要走 mutex 保证卡片顺序

**并发模型**：
- 写工具（`tap`/`write`/`hotkey`/`wheel`/`drag`/`focus`/`snap`）：串行 mutex
- 读工具（`windows`/`peek`/`where`/`find-on-screen`/`status`/`logs`）：可并行
- session 生命周期：`begin` 和 `end` 互斥

**错误码目录**（详见 §4.2）：
`BAD_INPUT` / `UNAUTHORIZED` / `FORBIDDEN` / `UNKNOWN_TOOL` / `NOT_IN_SESSION` / `AI_BUSY` / `SESSION_ABORTED` / `OVERLAY_NOT_READY` / `OVERLAY_CRASHED` / `OVERLAY_DEAD` / `FFI_FAILED` / `DESKTOP_LOCKED` / `INTERNAL_ERROR` / `REQUEST_TIMEOUT`

### 3.3 ③ screenpilot CLI (薄客户端)

**职责**：解析参数 → HTTP 请求 → 输出结果。**零状态、零业务**。

**进程模型**：每次 AI 调用新 spawn，~100ms 开销

**二进制位置**：
- `%LOCALAPPDATA%\screenpilot\screenpilot.exe`（pkg 打包单 exe，免 Node 依赖）
- 备选：`npx @n0ts123/screenpilot`（开发用）

**关键设计**：
- 不解析 token，token 存 `%APPDATA%\screenpilot\cli-config.json`（hub 安装时复制）
- 退出码：0 成功 / 1 入参错 / 2 网络错 / 3 鉴权错 / 4 AI_BUSY / 5 OVERLAY 错 / **6 SESSION_ABORTED** / 7 FFI 错 / 8 其他
- 输出格式：默认纯文本，`--json` 输出 JSON
- `--dry-run` 只打印 HTTP 请求不发，用于调试

**命令清单**：
```bash
screenpilot session begin --label "..." --agent "..."
screenpilot session end --session-id <uuid>
screenpilot snap --handle 1234 --json
screenpilot windows [--include-hidden] --json
screenpilot focus --handle 1234
screenpilot tap --x 100 --y 200 --viewport "vp1:..." [--button right] [--count 2] [--narrate "..."]
screenpilot write "你好，世界"
screenpilot hotkey "ctrl+s" [--count 3]
screenpilot wheel down --amount 5
screenpilot drag --from 100,200 --to 500,600 --viewport "vp1:..." [--control 300,50]
screenpilot find-on-screen --text "登录" [--role Button]
screenpilot peek --handle 1234
screenpilot where
screenpilot status
screenpilot logs [--limit 20]
screenpilot narrate --text "思考" --detail "..."
```

### 3.4 ④ screenpilot-overlay.exe (按需)

**职责**：呼吸光晕 + 状态药丸 + 卡片流 + Esc 收回

**进程模型**：
- 启动：sidecar 在 `session/begin` 时 spawn（`spawn(overlayBin, [label])`）
- 退出：sidecar 在 `session/end` 时发 `{"kind":"exit"}` 然后等自然退出

**协议**：**完全沿用现有 stdin/stdout JSON Lines 协议**——不需要改一行业务代码。

### 3.5 ⑤ skills/screenpilot/SKILL.md

**职责**：AI 唯一的接口契约。

**包含内容**：
- 安装 & 启动 hub
- ReAct 循环（每个 session 的标准动作序列）
- 全部 tool 的调用示例
- 三级定位策略（文本 → UI 树 → 视觉坐标）
- viewport 的意义 + stale viewport 是最大坑
- Esc 收回的语义 + 退出码 6 必须停手
- 错误码字典（AI 强依赖）
- 三条灵魂契约（必读章节）
- Troubleshooting

**位置**：`hub/src-tauri/resources/skills/screenpilot/SKILL.md`，hub 安装时复制到 `%LOCALAPPDATA%\screenpilot\skills\`

---

## 4. API 协议细节

### 4.1 鉴权

**Token 生命周期**：
```
hub 首次启动
  → 生成 token = uuidv4()
  → 存 %APPDATA%\screenpilot\hub.json (chmod 600)
  → 复制到 %APPDATA%\screenpilot\cli-config.json

sidecar 启动
  → 从 stdin 读 {"cmd":"init","token":"<uuid>"}
  → 验证 token 与文件一致
  → 启动 HTTP 服务，强制校验每个请求的 X-Screenpilot-Token header

CLI 启动
  → 读 cli-config.json 拿到 token
  → 每个 HTTP 请求带 header
```

**关键决策**：
- 不实现 token 轮换（v1）—— 终身有效靠文件权限保安全
- token 永远只走 header，不走 URL 不走命令行参数（避免泄漏到进程列表）
- 只绑定 `127.0.0.1:17860`，不监听 `0.0.0.0`
- hub webview 不鉴权（进程内跨进程信任）

### 4.2 错误码目录

**响应格式**：
```json
{
  "ok": false,
  "code": "AI_BUSY",
  "message": "Another agent is currently taking over the desktop",
  "details": { "activeBy": { "sessionId": "...", "agent": "Claude Code" } }
}
```

**完整清单**：

| code | HTTP | 触发条件 | AI 应该做什么 |
|---|---|---|---|
| `BAD_INPUT` | 400 | zod 校验失败 | 修正参数重试 |
| `UNAUTHORIZED` | 401 | 缺 token header | 重新读 token 文件 |
| `FORBIDDEN` | 403 | token 不匹配 | 重新安装 |
| `UNKNOWN_TOOL` | 404 | path 不在白名单 | 检查拼写 |
| `NOT_IN_SESSION` | 409 | 调 tool 但 active session 不存在 | 先 `session/begin` |
| `AI_BUSY` | 409 | `session/begin` 时已有 active | 等 / 调 `status` / 放弃 |
| **`SESSION_ABORTED`** | 409 | session 已被 Esc 中止 | **立即停止所有调用** |
| `OVERLAY_NOT_READY` | 503 | overlay 600ms 内未 ready | 5s 后重试 / 放弃 |
| `OVERLAY_CRASHED` | 503 | overlay 中途崩溃 | session 自动结束 |
| `OVERLAY_DEAD` | 503 | 想推 event 但 overlay 已退出 | 重新 session/begin |
| `FFI_FAILED` | 500 | koffi SendInput 返回 0 | 等桌面解锁 |
| `DESKTOP_LOCKED` | 500 | secure desktop 启动 | 提示用户登录 |
| `INTERNAL_ERROR` | 500 | 未捕获异常 | 看 `logs` |
| `REQUEST_TIMEOUT` | 504 | 超过 30s | 检查 hub 健康 |

**CLI 退出码映射**：

| code | CLI exit |
|---|---|
| 成功 | 0 |
| `BAD_INPUT` / `UNKNOWN_TOOL` | 1 |
| 网络错（连接失败 / 超时） | 2 |
| `UNAUTHORIZED` / `FORBIDDEN` | 3 |
| `AI_BUSY` | 4 |
| `OVERLAY_*` | 5 |
| **`SESSION_ABORTED`** | **6**（AI 必停） |
| `FFI_FAILED` / `DESKTOP_LOCKED` | 7 |
| `INTERNAL_ERROR` / 其他 | 8 |

### 4.3 Abort 检查落地

**入口检查（每个 tool/* 端点）**：
```js
app.post('/tool/:name', async (req, res) => {
  if (req.headers['x-screenpilot-token'] !== config.token)
    return res.status(403).json({ ok: false, code: 'FORBIDDEN' })
  if (!activeSession || activeSession.aborted)
    return res.status(409).json({ ok: false, code: 'SESSION_ABORTED' })
  const handler = toolHandlers[req.params.name]
  if (!handler) return res.status(404).json({ ok: false, code: 'UNKNOWN_TOOL' })
  const args = handler.schema.safeParse(req.body)
  if (!args.success) return res.status(400).json({ ok: false, code: 'BAD_INPUT', details: args.error })
  const exec = () => executeWithAbortCheck(() => handler.run(args.data))
  const result = handler.mutating
    ? await writeMutex.runExclusive(exec)
    : await exec()
  res.json(result)
})
```

**动作内检查**：
- 50ms 轮询 `activeSession.aborted`
- 触发后立即返回 `SESSION_ABORTED`
- 已发出的 Win32 `SendInput` 无法撤回 —— SKILL.md 必须告知

### 4.4 关键 tool 的 zod schema

```ts
// session/begin
input:  { label: string (1-50), agent: string (1-30) }
output: { sessionId, overlayPid, activeLockHeld: true }

// session/end
input:  { sessionId: uuid }
output: { ok, durationMs }

// tool/snap
input:  { handle?: number, path?: string, region?: {x,y,w,h} }
output: { pngBase64, viewport, width, height, bytes, path? }

// tool/tap
input:  { x, y, viewport, button?, count?, narrate? }
output: { ok, point: {x, y} }

// tool/write
input:  { text: string (1-10000), narrate? }
output: { ok, chars, unicodeMode: true }

// tool/hotkey
input:  { chord: string, count?, narrate? }
output: { ok }

// tool/drag
input:  { fromX, fromY, toX, toY, viewport, control?, narrate? }
output: { ok, from: {x,y}, to: {x,y} }

// tool/windows
input:  { includeHidden? }
output: Window[]

// POST /narrate
input:  { text: string (1-10), detail: string (1-200) }
output: { ok }

// POST /overlay/event
input:  { kind: 'custom'|'label'|'snap'|'error', text?, detail? }
output: { ok }
```

### 4.5 日志记录

每个 tool 调用都记：
```ts
LogEntry = {
  ts: number,
  sessionId: string,
  agent: string,
  tool: string,
  args: object,  // write.text 截前 30 字 + "...", hotkey.chord 保留, tap.x/y 保留
  result: 'ok' | string,
  durationMs: number,
  cardPushed?: boolean,
  errorStack?: string
}
```
- 环形缓冲 200 条（内存）
- 同时持久化 `%APPDATA%\screenpilot\hub.log.jsonl`（rotation: 单文件 5MB, 保留 3 个）

---

## 5. 文件结构与迁移

### 5.1 目标 monorepo 结构

```
screenpilot/
├── package.json                        ← workspace root
├── README.md
├── LICENSE
│
├── hub/                                ← ① Tauri 托盘应用 (新)
│   ├── src-tauri/
│   │   ├── src/{main,tray,sidecar,commands,config}.rs
│   │   ├── resources/
│   │   │   ├── ui/{dashboard.html,debug.html,shared.css,app.js}
│   │   │   ├── skills/screenpilot/SKILL.md
│   │   │   └── icons/{idle,glow,error}.png
│   │   ├── tauri.conf.json
│   │   └── Cargo.toml
│   └── package.json
│
├── backend/                            ← ② Node sidecar
│   ├── src/
│   │   ├── server.js
│   │   ├── routes/{session,tools,overlay,narration,status,ui-internal}.js
│   │   ├── core/{session,mutex,log-ring,overlay-process,viewport,abort-watch}.js
│   │   ├── tools/{snap,tap,write,hotkey,wheel,drag,focus,windows,peek,find-on-screen,where}.js
│   │   ├── ffi/{win32.js, ui-tree.ps1}
│   │   ├── errors.js
│   │   └── index.js
│   └── package.json
│
├── cli/                                ← ③ 薄客户端
│   ├── src/
│   │   ├── bin.js
│   │   ├── commands/{session,tool,narrate,status,logs}.js
│   │   ├── http.js
│   │   ├── output.js
│   │   ├── token.js
│   │   └── errors.js
│   └── package.json
│
├── overlay/                            ← ④ 现有 Tauri overlay (基本保留)
│   ├── src-tauri/  (微调: 接收 SCREENPILOT_HUB_TOKEN env)
│   └── src/
│
├── bin/                                ← 发布产物
│   └── win32-x64/{screenpilot-hub.exe, screenpilot.exe, screenpilot-overlay.exe}
│
├── examples/                           ← 重命名自 demos/, 重写
│   ├── notepad.js, wechat-moments.js, showcase.js, README.md
│
├── scripts/
│   ├── check-toolchain.js              ← 保留
│   ├── install-overlay.js              ← 保留
│   ├── install-hub.js                  新
│   ├── postinstall.js                  重构
│   └── uninstall.js                    新
│
├── tests/
│   ├── backend/{server,session,abort}.test.js + tools/*.test.js
│   ├── cli/cli.test.js
│   └── integration/wechat-moments.e2e.js
│
└── docs/superpowers/specs/...
```

### 5.2 现有代码迁移对照表

| 现有文件 | 处理 | 去向 |
|---|---|---|
| `src/cli/bin.js` | **删除** | — |
| `src/mcp/server.js` | **删除** | — |
| `scripts/sp-call.js`, `sp-shell.js` | **删除** | — |
| `scripts/_narrate.mjs`, `_list-all-windows.mjs`, `demos/_test-taskbar.mjs` | **删除**（brainstorming 期间产生的临时测试） | — |
| `demos/*.js` (60 个) | **筛选重写** | `examples/` 只保留 3-5 个 |
| `src/native/win32.js` | **保留原封不动** | `backend/src/ffi/win32.js` |
| `src/native/ui-tree.ps1` | **保留原封不动** | `backend/src/ffi/ui-tree.ps1` |
| `src/core/viewport.js` | **保留原封不动** | `backend/src/core/viewport.js` |
| `src/core/ui-tree.js` | **重构拆分** | `backend/src/tools/{peek,find-on-screen}.js` |
| `src/core/overlay.js` | **重构** | `backend/src/core/overlay-process.js` + `abort-watch.js` |
| `src/core/index.js` | **彻底重构** | 拆为 `backend/src/tools/*.js` + `core/session.js` |
| `src/index.js` | **删除** | — |
| `overlay/` (整个 Tauri 项目) | **基本保留** | 微调 `lib.rs` |
| `bin/win32-x64/screenpilot-overlay.exe` | **保留** | 不动 |
| `skills/SKILL.md` | **重写** | `hub/src-tauri/resources/skills/screenpilot/SKILL.md` |
| `scripts/check-toolchain.js` | **保留** | — |
| `scripts/install-overlay.js` | **保留** | — |
| `scripts/postinstall.js` | **重构** | 增加 hub + CLI 安装 |
| `package.json` | **重构** | workspaces, 移除 `bin` |
| `README.md` | **重写** | — |
| `LICENSE` | **保留** | — |
| `test/` (空) | **填入** | `tests/` |

**净代码量**：~2500 行 → ~5000 行（翻倍，模块化 + 测试覆盖）

### 5.3 实施阶段

| Phase | 内容 | 工时 |
|---|---|---|
| **0** | monorepo workspaces + 拆 package.json + 搬 native/viewport + 删旧 CLI/MCP | 1 天 |
| **1** | backend HTTP 服务 + 现有 tools 重构 + cli 薄客户端 | 3-5 天 |
| **2** | session 状态机 + mutex + abort-watch + overlay 子进程管理 | 3-4 天 |
| **3** | Tauri hub (Rust 托盘 + sidecar spawn + 崩溃重启) | 5-7 天 |
| **4** | UI (dashboard.html + debug.html + Tauri commands) | 4-5 天 |
| **5** | 打包 (pkg CLI / Tauri release / NSIS installer / Run key) | 2-3 天 |
| **6** | 测试 (单测 + 集成) + SKILL.md + README 重写 | 2-3 天 |
| **7** | npm publish v1.0.0 + GitHub release | 1 天 |

**总工期预估**：4-5 周全职

### 5.4 v1 明确不做

| 功能 | 原因 |
|---|---|
| Token 轮换 | 安全靠文件权限 |
| WebSocket / SSE abort 推送 | AI 工具不支持长连接，abort-check 够用 |
| CLI `--watch-abort` 长驻 | v2 |
| macOS / Linux 支持 | 整个 Win32 + UIA + Tauri 都要重写 |
| Hub 自动更新 | v1 手动 npm update |
| MCP endpoint | 用户选择 skill > MCP |
| Hub 多实例 / 多用户 | 单 Windows 用户单 hub 假设 |
| `session force-end` | 走 Esc 或等对方结束 |
| 设置页面（表单 UI） | 托盘右键菜单够用 |
| 截图历史画廊 | 走 `examples/` 自己保管 |
| 插件系统 | tool 列表硬编码 |
| 英文 SKILL.md | v1 只中文 |

---

## 6. 风险与妥协

### 6.1 已知技术妥协

| 风险 | 影响 | 缓解 |
|---|---|---|
| 已发出的 Win32 `SendInput` 无法撤回 | Esc 在 click down 与 click up 之间可能落下半个 click | SKILL.md 告知；尽量降低动作粒度 |
| 50ms abort 轮询 = ≤100ms Esc 响应延迟 | 用户按 Esc 后 AI 仍可能执行最多 100ms | 1s 内足以感知为"立即" |
| Tauri 预热 overlay 二进制可能占用内存 | hub 进程基线内存增大 | 二进制已 3.4MB，可接受 |
| pkg 打包 CLI 增加 30MB | 安装包变大 | 单 exe 用户体验更好，权衡可接受 |
| 单 Windows 用户假设 | 多人共享机器场景不工作 | v2 可加 hub 实例命名空间 |

### 6.2 v1 不做但用户可能问的

- "能不能在 macOS 用" → v2
- "能不能看历史会话" → 走 logs + 自己存档
- "能不能远程控制" → 1.0 永远 localhost only
- "token 怎么换" → v1 不支持轮换

---

## 7. 验收标准

v1.0.0 发布必须满足：

- [ ] 全新 Windows 11 机器 `npm i -g @n0ts123/screenpilot` 一次安装成功
- [ ] 安装后重启 → 托盘图标自动出现
- [ ] 任何 AI agent（Claude Desktop / Cursor / Claude Code / 手敲 curl）都能跑通 SKILL.md 中的最小示例
- [ ] Esc 按下 ≤100ms 内 AI 收到 SESSION_ABORTED 并停止
- [ ] 多 AI 同时连：第一个 session/begin 成功，其他收到 AI_BUSY
- [ ] 接管期必亮屏；session/end 后 overlay 完全消失
- [ ] 操作日志可在仪表盘看到最近 50 条
- [ ] 调试面板能列出当前所有窗口 + 任务栏按钮 + 实时光标位置
- [ ] 卸载脚本 `npm uninstall -g` 干净清理（无残留进程、文件、注册表项）

---

**文档结束。下一步：本次会话执行 Phase 0（仓库重组）+ Phase 1 部分（backend HTTP 骨架 + snap 端到端），其余阶段下次会话继续。**