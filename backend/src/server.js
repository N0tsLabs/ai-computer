// backend/src/server.js
// Express server. All HTTP routes live here. Whitelist + zod per endpoint.

import express from 'express'
import { z } from 'zod'
import { session } from './core/session.js'
import { Codes, errorResponse, httpStatusFor } from './errors.js'
import { record, recent } from './core/log-ring.js'
import { pushOverlay } from './core/overlay-bridge.js'
import { startOverlay, stopOverlay, isOverlayActive } from './core/overlay-process.js'
import { withAbortCheck, AbortError } from './core/abort-watch.js'

import * as snapTool from './tools/snap.js'
import * as tapTool from './tools/tap.js'
import * as dragTool from './tools/drag.js'
import * as writeTool from './tools/write.js'
import * as hotkeyTool from './tools/hotkey.js'
import * as wheelTool from './tools/wheel.js'
import * as focusTool from './tools/focus.js'
import * as windowsTool from './tools/windows.js'
import * as peekTool from './tools/peek.js'
import * as findOnScreenTool from './tools/find-on-screen.js'
import * as whereTool from './tools/where.js'

const TOKEN_HEADER = 'x-screenpilot-token'
const PORT = parseInt(process.env.SCREENPILOT_PORT || '17860', 10)
const TOKEN = process.env.SCREENPILOT_TOKEN || ''

const toolRegistry = new Map([
  ['snap', snapTool],
  ['tap', tapTool],
  ['drag', dragTool],
  ['write', writeTool],
  ['hotkey', hotkeyTool],
  ['wheel', wheelTool],
  ['focus', focusTool],
  ['windows', windowsTool],
  ['peek', peekTool],
  ['find-on-screen', findOnScreenTool],
  ['where', whereTool],
])

const mutatingTools = new Set(
  [...toolRegistry.entries()].filter(([, t]) => t.mutating).map(([n]) => n)
)

let writeChain = Promise.resolve()
async function withWriteLock(fn) {
  const next = writeChain.then(fn, fn)
  writeChain = next.catch(() => {})
  return next
}

function requireAuth(req, res, next) {
  const tok = req.headers[TOKEN_HEADER]
  if (!tok) return res.status(401).json(errorResponse('UNAUTHORIZED', 'missing X-Screenpilot-Token header'))
  if (tok !== TOKEN) return res.status(403).json(errorResponse('FORBIDDEN', 'token mismatch'))
  next()
}

export function createApp() {
  const app = express()
  app.use(express.json({ limit: '8mb' }))

  app.get('/health', (_req, res) => {
    res.json({ ok: true, version: '0.1.0', uptimeMs: Math.round(process.uptime() * 1000) })
  })

  app.get('/status', requireAuth, (_req, res) => {
    res.json({
      ok: true,
      hub: {
        state: session.peek() ? 'active' : 'idle',
        port: PORT,
        tools: [...toolRegistry.keys()],
        overlayRunning: isOverlayActive(),
      },
      session: session.peek(),
    })
  })

  // ─── Session lifecycle ─────────────────────────────────────────

  app.post('/session/begin', requireAuth, async (req, res) => {
    try {
      const { label, agent } = req.body || {}
      if (typeof label !== 'string' || typeof agent !== 'string') {
        return res.status(400).json(errorResponse('BAD_INPUT', 'label and agent must be strings'))
      }
      const s = session.begin(label, agent)
      // Spawn overlay (soul contract #1: takeover must light up immediately)
      let overlayPid = null
      try {
        const ov = await startOverlay({ label: `AI 接管中 · ${label}` })
        overlayPid = ov.pid
      } catch (ovErr) {
        session.end(s.id)
        return res.status(503).json(errorResponse('OVERLAY_NOT_READY', ovErr.message))
      }
      res.json({ ok: true, sessionId: s.id, overlayPid, startedAt: s.startedAt })
    } catch (e) {
      if (e.code === 'AI_BUSY') {
        return res.status(409).json(errorResponse('AI_BUSY', e.message, { activeBy: e.activeBy }))
      }
      res.status(500).json(errorResponse('INTERNAL_ERROR', e.message))
    }
  })

  app.post('/session/end', requireAuth, async (req, res) => {
    try {
      const { sessionId } = req.body || {}
      if (typeof sessionId !== 'string') {
        return res.status(400).json(errorResponse('BAD_INPUT', 'sessionId required'))
      }
      const r = session.end(sessionId)
      // Soul contract #1: overlay fades out at session end
      try { await stopOverlay() } catch {}
      res.json(r)
    } catch (e) {
      if (e.code === 'NOT_IN_SESSION') {
        return res.status(409).json(errorResponse('NOT_IN_SESSION', e.message))
      }
      res.status(500).json(errorResponse('INTERNAL_ERROR', e.message))
    }
  })

  // ─── Overlay narration (soul contract #2) ─────────────────────

  const narrateSchema = z.object({
    text: z.string().min(1).max(10),
    detail: z.string().max(200).optional(),
  }).strict()

  app.post('/narrate', requireAuth, (req, res) => {
    const parsed = narrateSchema.safeParse(req.body || {})
    if (!parsed.success) return res.status(400).json(errorResponse('BAD_INPUT', parsed.error.message))
    try { session.requireActive() } catch (e) {
      return res.status(httpStatusFor(e.code)).json(errorResponse(e.code, e.message))
    }
    const pushed = pushOverlay({ kind: 'custom', text: parsed.data.text, detail: parsed.data.detail || '' })
    if (!pushed) return res.status(503).json(errorResponse('OVERLAY_DEAD', 'overlay not active'))
    res.json({ ok: true })
  })

  const overlayEventSchema = z.object({
    kind: z.enum(['custom', 'label', 'snap', 'error']),
    text: z.string().max(50).optional(),
    detail: z.string().max(200).optional(),
  }).strict()

  app.post('/overlay/event', requireAuth, (req, res) => {
    const parsed = overlayEventSchema.safeParse(req.body || {})
    if (!parsed.success) return res.status(400).json(errorResponse('BAD_INPUT', parsed.error.message))
    try { session.requireActive() } catch (e) {
      return res.status(httpStatusFor(e.code)).json(errorResponse(e.code, e.message))
    }
    const pushed = pushOverlay(parsed.data)
    if (!pushed) return res.status(503).json(errorResponse('OVERLAY_DEAD', 'overlay not active'))
    res.json({ ok: true })
  })

  const overlayLabelSchema = z.object({
    text: z.string().min(1).max(60),
  }).strict()

  app.post('/overlay/update-label', requireAuth, (req, res) => {
    const parsed = overlayLabelSchema.safeParse(req.body || {})
    if (!parsed.success) return res.status(400).json(errorResponse('BAD_INPUT', parsed.error.message))
    try { session.requireActive() } catch (e) {
      return res.status(httpStatusFor(e.code)).json(errorResponse(e.code, e.message))
    }
    const pushed = pushOverlay({ kind: 'label', text: parsed.data.text })
    if (!pushed) return res.status(503).json(errorResponse('OVERLAY_DEAD', 'overlay not active'))
    res.json({ ok: true })
  })

  // ─── Tool dispatch ─────────────────────────────────────────────

  app.post('/tool/:name', requireAuth, async (req, res) => {
    const name = req.params.name
    const tool = toolRegistry.get(name)
    if (!tool) return res.status(404).json(errorResponse('UNKNOWN_TOOL', `no tool named "${name}"`))
    const parsed = tool.schema.safeParse(req.body || {})
    if (!parsed.success) return res.status(400).json(errorResponse('BAD_INPUT', parsed.error.message, parsed.error.issues))

    let activeSession
    try { activeSession = session.requireActive() }
    catch (e) { return res.status(httpStatusFor(e.code)).json(errorResponse(e.code, e.message)) }

    const t0 = Date.now()
    const exec = async () => {
      try {
        const result = await withAbortCheck(() => tool.run(parsed.data))
        record({
          sessionId: activeSession.id, agent: activeSession.agent,
          tool: name, args: parsed.data, result: 'ok',
          durationMs: Date.now() - t0, cardPushed: !!tool.mutating,
        })
        const payload = Array.isArray(result)
          ? { ok: true, items: result, count: result.length }
          : { ok: true, ...result }
        res.json(payload)
      } catch (e) {
        if (e instanceof AbortError || e.code === 'SESSION_ABORTED') {
          record({
            sessionId: activeSession.id, agent: activeSession.agent,
            tool: name, args: parsed.data, result: 'SESSION_ABORTED',
            durationMs: Date.now() - t0,
          })
          return res.status(409).json(errorResponse('SESSION_ABORTED', e.message))
        }
        const code = e.code && Codes[e.code] ? e.code : 'INTERNAL_ERROR'
        record({
          sessionId: activeSession.id, agent: activeSession.agent,
          tool: name, args: parsed.data, result: code,
          durationMs: Date.now() - t0, errorStack: e.stack,
        })
        res.status(httpStatusFor(code)).json(errorResponse(code, e.message))
      }
    }

    if (mutatingTools.has(name)) await withWriteLock(exec)
    else await exec()
  })

  app.get('/logs', requireAuth, (req, res) => {
    const limit = Math.min(parseInt(req.query.limit || '20', 10) || 20, 200)
    res.json({ ok: true, entries: recent(limit) })
  })

  return app
}

export function start() {
  const app = createApp()
  return new Promise((resolve) => {
    const server = app.listen(PORT, '127.0.0.1', () => {
      console.log(`[hub-backend] listening on http://127.0.0.1:${PORT} (token=${TOKEN ? 'set' : 'EMPTY'})`)
      resolve(server)
    })
  })
}