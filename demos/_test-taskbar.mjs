#!/usr/bin/env node
import * as sp from '../src/index.js'

await sp.startOverlay({ label: 'Claude · 读取任务栏定位微信' })

await sp.overlayEvent({
  kind: 'custom',
  text: '思考',
  detail: '用户反馈: overlay 叙述缺失 + 任务栏数据没用上。承认:之前只在终端写文字,没推 overlay 卡;只 snap 看图,没用 listWindows({visibleOnly:false}) 拿结构化数据。现在同一个进程里补做两件事。',
})

await sp.overlayEvent({
  kind: 'custom',
  text: '决策',
  detail: '调用 w32.listWindows({visibleOnly:false}) 枚举所有顶层窗口(包括隐藏的),筛 className 含 Task/Shell 的任务栏相关项和 title 含 微信 的窗口。',
})

const all = sp.windows({ visibleOnly: false })
const visible = sp.windows({ visibleOnly: true })

const taskbarLike = all.filter(w => /Task|Shell|tray|WeChat|Weixin|微信/i.test(w.className) || /微信|WeChat|Weixin/i.test(w.title))
const wechatLike = all.filter(w => /WeChat|Weixin|微信/i.test(w.title) || w.className.startsWith('WeChat') || w.className.startsWith('Weixin'))

await sp.overlayEvent({
  kind: 'custom',
  text: '结果',
  detail: `总计 ${all.length} 个顶层窗口 / 可见 ${visible.length} 个 / 任务栏类 ${taskbarLike.length} 个 / 微信类 ${wechatLike.length} 个`,
})

console.log('=== TOTAL:', all.length, '/ VISIBLE:', visible.length, '/ TASKBAR-LIKE:', taskbarLike.length, '/ WECHAT-LIKE:', wechatLike.length, '===\n')

console.log('--- 任务栏/微信/Shell 相关窗口 ---')
for (const w of [...wechatLike, ...taskbarLike.filter(t => !wechatLike.includes(t))]) {
  console.log(`  hwnd=${w.handle} pid=${w.pid} cls="${w.className}" title="${w.title}" rect=(${w.x},${w.y},${w.width}x${w.height})`)
}

console.log('\n--- 全部窗口(简表,只显示 className 和 title 前 40 字) ---')
for (const w of all) {
  const t = w.title.length > 40 ? w.title.slice(0, 40) + '…' : w.title
  console.log(`  hwnd=${w.handle} pid=${w.pid} cls="${w.className}" title="${t}" rect=(${w.x},${w.y},${w.width}x${w.height}) vis=${w.width>10 && w.height>10}`)
}

await sp.overlayEvent({
  kind: 'custom',
  text: '下一步',
  detail: '如果输出里没看到 微信 相关窗口,说明 Weixin 进程的顶层窗口被分离/隐藏,需要在任务栏子窗口树里再钻一层(EnumChildWindows)找 MSTaskListWClass 下的按钮。',
})