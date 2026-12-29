#!/usr/bin/env node
import * as sp from '../src/index.js'

const allHidden = sp.windows({ visibleOnly: false })
const visible = sp.windows({ visibleOnly: true })

console.log('--- ALL WINDOWS (visibleOnly: false) ---')
console.log(`count: ${allHidden.length}`)
for (const w of allHidden) {
  const tag = w.className.match(/Task|Shell|tray|WeChat|Weixin/i) ? '★ ' : '   '
  console.log(`${tag}hwnd=${w.handle} pid=${w.pid} cls=${w.className} title="${w.title}" rect=(${w.x},${w.y},${w.width}x${w.height})`)
}

console.log('\n--- VISIBLE WINDOWS ONLY ---')
console.log(`count: ${visible.length}`)
for (const w of visible) {
  const tag = w.className.match(/Task|Shell|tray|WeChat|Weixin/i) ? '★ ' : '   '
  console.log(`${tag}hwnd=${w.handle} pid=${w.pid} cls=${w.className} title="${w.title}" rect=(${w.x},${w.y},${w.width}x${w.height})`)
}