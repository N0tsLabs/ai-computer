# screenpilot

> **面向视觉大模型的语义化桌面自动化工具**，附带精美的接管叠加层，
> 让用户**实时看到 AI 在点哪里**，随时可按 **Esc 收回控制权**。

```bash
npm install -g @n0ts123/screenpilot
```

## MCP 配置（一行接入，推荐）

在 Claude Desktop / Claude Code / Cursor / Continue 中添加：

```jsonc
{
  "mcpServers": {
    "screenpilot": {
      "command": "npx",
      "args": ["-y", "@n0ts123/screenpilot", "screenpilot-mcp"]
    }
  }
}
```

或用 Claude Code CLI：

```bash
claude mcp add screenpilot --scope user --transport stdio -- npx -y @n0ts123/screenpilot screenpilot-mcp
```

AI 即刻获得 `snap` / `windows` / `focus` / `tap` / `write` / `hotkey` /
`wheel` / `drag` / `findOnScreen` / `startOverlay` / `stopOverlay` /
`overlayEvent` / `where` 等原生工具调用。详见 [`skills/SKILL.md`](./skills/SKILL.md)。

![hero](docs/hero.png)

---

## 🤖 把这整段复制给你的 AI 助手

> **适用于 Claude Code / Cursor / Codex 等 AI 编程工具。** 克隆本仓库后
> 直接粘贴这段，AI 会自动安装、编译、验证。

````markdown
请在一台 Windows 设备上配置 `screenpilot` 桌面自动化工具包。按以下步骤执行：

1. **检查环境** — Node 18+、Rust、MSVC C++ Build Tools、WebView2 Runtime。
   缺什么就告诉我安装链接，不要跳过。

   ```bash
   node scripts/check-toolchain.js
   ```

2. **安装 Node 依赖。**

   ```bash
   npm install
   ```

3. **编译 overlay 二进制**（Tauri/Rust → 约 3 MB 的 `screenpilot-overlay.exe`）。
   首次编译需要下载约 400 个 crate，预计 3–5 分钟。请用 PowerShell，**不能用 Git Bash**，
   否则 PATH 里的 GNU `link.exe` 会和 MSVC 冲突导致链接失败。

   ```bash
   npm run build:overlay
   ```

4. **验证是否正常** — 运行纯视觉演示（不触碰桌面，只展示 overlay 动画）。

   ```bash
   node demos/visual-only.js
   ```

   你应该能看到，每台显示器上：
   - 屏幕边缘有柔和的青色呼吸光晕
   - 一个发光的虚拟光标飞过屏幕四角和中心
   - 点击波纹 / 拖拽轨迹
   - 底部中央不断弹出操作卡片流
   - 顶部中央有状态药丸："screenpilot · 演示中 · 按 Esc 收回控制"

5. **回复一句话**，说明结果，并提供二进制文件的路径
   （`bin/win32-x64/screenpilot-overlay.exe`）。

如果任一步骤失败，**停下来**告诉我具体错误，不要敷衍。
````

---

## 它是什么

`screenpilot` 让视觉大语言模型（Claude、GPT-4V、Gemini、Qwen-VL…）真正操控
Windows 桌面。相比纯截图方案有两大优势：

| 优势 | 实现方式 |
|---|---|
| **更便宜** | 无需每步都"截图 → 模型猜坐标 → 点击"；用 `findOnScreen("登录")` 直接通过 Windows UI Automation 在 50 ms 内拿到精确桌面坐标 — 零图片 token。 |
| **让用户更放心** | AI 接管桌面时，每块屏幕边缘有柔和呼吸光晕，虚拟光标镜像 AI 的操作轨迹，底部中央实时推送操作卡片流（"点击 (420, 180)" / "输入 \"hello\"" / "快捷键 ctrl+s"），顶部始终有"按 Esc 收回控制"的提示。 |

当 UI 树查不到元素时（DirectUI 应用、自定义绘制画布），截图+视觉方案随时可用。

## 三大目标定位策略

| 策略 | 适用场景 | 成本 |
|---|---|---|
| **可见文本** — `tapByText("登录")` | 有无障碍树的主流应用（Office、Edge、原生 Win32） | 零图片 token |
| **UI 树** — `findOnScreen("保存")` | 同上，但需要所有匹配元素及其坐标 | 零图片 token |
| **视觉+坐标** — `tap({x, y, viewport})` | DirectUI / Canvas / 微信类不透明应用 | 消耗图片 token |

三种策略可在同一轮中自由混搭。

## 接管叠加层（Overlay）

调用 `startOverlay()` 后，每台连接中的显示器上会出现：

- 围绕屏幕边缘的**青色呼吸光晕**（支持 DPI 感知，完美贴合边框）
- 顶部中央**状态药丸**： `● AI 接管中 · 按 Esc 收回控制`
- **虚拟光标**：从代码调用的每个 `tap/move/drag` 都会被镜像显示
- 点击**波纹**：按按钮类型着色（青色=左键，橙色=右键，紫色=双击）
- **拖拽轨迹**：渐变消失的路径点
- **底部中央卡片流**：最近 5 条操作可见，最早的自然渐隐
- **按 Esc → 平滑渐隐 → 向代码发送 `aborted` 事件**

叠加层是**点击穿透的**——用户可以在它显示时正常操作桌面。AI 的鼠标/键盘注入在底层。
叠加层只拦截 Esc 键。

```js
import * as sp from 'screenpilot'

await sp.withOverlay(async () => {
  await sp.tapByText('登录')
  await sp.write('alice@example.com')
  await sp.hotkey('tab')
  await sp.write('hunter2')
  await sp.hotkey('enter')
}, {
  label: 'Claude · 正在登录',
  onEvent: (ev) => {
    if (ev.kind === 'aborted') throw new Error('user-aborted')
  },
})
```

## 30 行实现最小智能体

```js
import * as sp from 'screenpilot'
import Anthropic from '@anthropic-ai/sdk'

const claude = new Anthropic()

await sp.withOverlay(async () => {
  // 先走低成本路径
  let matches = await sp.findOnScreen('登录')
  if (matches.length === 1) {
    await sp.tap({ x: matches[0].center.x, y: matches[0].center.y })
    return
  }
  // 降级到视觉方案
  const shot = await sp.snap({ path: './step.png' })
  const msg = await claude.messages.create({
    model: 'claude-opus-4-8',
    tools: [{ type: 'computer_20251124', name: 'computer',
              display_width_px: shot.viewWidth,
              display_height_px: shot.viewHeight }],
    messages: [{ role: 'user', content: [
      { type: 'image', source: { type: 'base64',
        media_type: 'image/png',
        data: await readFile(shot.path, 'base64') } },
      { type: 'text', text: '点击登录按钮。' },
    ]}],
  })
  const action = msg.content.find(c => c.type === 'tool_use').input
  await sp.tap({ x: action.coordinate[0], y: action.coordinate[1],
                 viewport: shot.viewport })
}, { label: 'Claude · 自动登录中' })
```

## CLI 速览

```bash
screenpilot snap shot.png --json
screenpilot snap --handle 67890 --json
screenpilot snap --full --json                 # 所有显示器拼接

screenpilot tap --text "保存"                   # 按可见文本点击
screenpilot tap --text "用户名" --role Edit
screenpilot tap -x 400 -y 220 --viewport "vp1:..."

screenpilot write "hello, 世界 🌍"             # Unicode（无需输入法）
screenpilot hotkey "ctrl+s"
screenpilot wheel down --amount 5
screenpilot drag 100,200 500,600

screenpilot peek --windows                     # 列出窗口
screenpilot peek --tree --depth 6              # UI 树
screenpilot peek --text "保存"                  # 按文本查找 → 坐标

screenpilot overlay on --label "Claude · 接管中"
screenpilot overlay on --duration 8000         # 8 秒后自动隐藏
screenpilot overlay off

screenpilot where                              # 光标 + 前台窗口
screenpilot focus 79825004                     # 把窗口提到前台
```

`sp` 是短别名。每个命令都有 `--help`。

## 架构

```
┌────────────────────────────────────────────────────────┐
│  CLI / Library API (src/cli, src/index.js)             │
└────────────────────────────────────────────────────────┘
                       │
       ┌───────────────┼────────────────┬──────────────┐
       ▼               ▼                ▼              ▼
┌────────────┐ ┌──────────────┐ ┌──────────────┐ ┌──────────────┐
│ Viewport   │ │ UI Tree      │ │ Win32 FFI    │ │ Overlay      │
│ (vp1:)     │ │ (PS + UIA)   │ │ (koffi)      │ │ (Tauri exe)  │
└────────────┘ └──────────────┘ └──────────────┘ └──────────────┘
                       │                │              │
                       ▼                ▼              ▼
              ┌──────────────┐ ┌─────────────────┐ ┌──────────────┐
              │ PowerShell + │ │ user32/gdi32/   │ │ WebView2 +   │
              │ .NET UIA     │ │ shcore          │ │ CSS animation│
              └──────────────┘ └─────────────────┘ └──────────────┘
```

`koffi` 直接调用 Win32 API——JS 侧无需原生编译。Tauri overlay 是一个约 3 MB 的可执行文件，
预编译后随 npm 包发布。

## 与同类工具对比

| 项目 | 方式 | 优势 | 局限 |
|---|---|---|---|
| `usecomputer` (npm) | 原生 Zig 二进制，纯截图 | 单个小体积 exe | 每步消耗 vision token，没有 UI 树，没有接管叠加层 |
| `pyautogui` | Python，截图+图像匹配 | 成熟，可脚本化 | 没有无障碍树，没有 Unicode 输入，没有叠加层 |
| `robotjs` | Node 原生插件 | 原生速度 | 需要 `node-gyp`，没有 UI 树，没有叠加层 |
| **`screenpilot`** | Node + koffi + UIA 树 + Tauri 叠加层 | 三级目标定位策略，精美的用户界面叠加层，多显示器+DPI 感知，安装无需编译 | 目前仅 Windows (v0.2.x) |

## 计划中但尚未实现

- **macOS / Linux 后端** — 架构已考虑跨平台，但 Windows 优先发布 v0.2.x。
- **OCR 降级** — 计划 v0.3（RapidOCR + ONNX Runtime），使隐藏 UI 树的应用也能按文本点击。
- **MCP 服务器模式** — 计划 v0.3（**已实现！**）。
- **录制回放** — 计划 v0.4；录制一次操作，确定性回放，彻底节省 vision token。

## 演示

```bash
node demos/visual-only.js      # 纯 overlay 动画，不碰桌面
node demos/showcase.js         # 完整的真实应用自动化 + overlay
node demos/aim-hold.js         # 保持光标 + overlay 不动，方便截图
node demos/notepad.js          # 最小示例：打开记事本、打字、截图
```

## 许可

MIT
