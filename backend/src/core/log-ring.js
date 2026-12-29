// backend/src/core/log-ring.js
// 200-entry ring buffer of recent tool calls, surfaced via /logs and dashboard.

const MAX = 200

const ring = []
let next = 0

export function record(entry) {
  const e = {
    ts: Date.now(),
    sessionId: entry.sessionId || null,
    agent: entry.agent || null,
    tool: entry.tool,
    args: sanitizeArgs(entry.tool, entry.args),
    result: entry.result,
    durationMs: entry.durationMs ?? 0,
    cardPushed: !!entry.cardPushed,
    errorStack: entry.errorStack,
  }
  ring[next] = e
  next = (next + 1) % MAX
  return e
}

function sanitizeArgs(tool, args) {
  if (!args || typeof args !== 'object') return args
  const out = { ...args }
  if (tool === 'write' && typeof out.text === 'string') {
    out.text = out.text.length > 30 ? out.text.slice(0, 30) + '…' : out.text
  }
  return out
}

export function recent(limit = 20) {
  const n = Math.min(limit, ring.length)
  const out = new Array(n)
  for (let i = 0; i < n; i++) {
    out[i] = ring[(next - 1 - i + MAX) % MAX]
  }
  return out.filter(Boolean)
}

export function size() {
  return ring.length < MAX ? ring.length : MAX
}