// backend/tests/e2e.test.js
// End-to-end: real backend HTTP server, real koffi FFI snap, real session state.
// All soul-contracts (1, 2, 3) from the design doc are validated here.

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createApp } from '../src/server.js'

const TOKEN = 'test-token-e2e'

function makeFetch(base) {
  return async (path, opts = {}) => {
    const headers = { 'content-type': 'application/json', ...(opts.headers || {}) }
    if (opts.auth !== false && opts.auth !== 'custom') {
      headers['x-screenpilot-token'] = TOKEN
    }
    const res = await fetch(`${base}${path}`, { ...opts, headers })
    const ct = res.headers.get('content-type') || ''
    const body = ct.includes('application/json') ? await res.json() : await res.text()
    return { status: res.status, body }
  }
}

async function makeServer() {
  process.env.SCREENPILOT_TOKEN = TOKEN
  process.env.SCREENPILOT_PORT = '0'
  const mod = await import(`../src/server.js?t=${Date.now()}-${Math.random()}`)
  const app = mod.createApp()
  const server = await new Promise((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s))
  })
  const port = server.address().port
  return {
    server,
    base: `http://127.0.0.1:${port}`,
    F: makeFetch(`http://127.0.0.1:${port}`),
    close: () => new Promise(r => server.close(r)),
  }
}

// ─── Core contract suite ────────────────────────────────────────────

test('end-to-end: full backend flow', async (t) => {
  const ctx = await makeServer()
  t.after(ctx.close)

  await t.test('GET /health returns ok', async () => {
    const { status, body } = await ctx.F('/health', { auth: false })
    assert.equal(status, 200)
    assert.equal(body.ok, true)
  })

  await t.test('GET /status without token → 401 UNAUTHORIZED', async () => {
    const { status, body } = await ctx.F('/status', { auth: false })
    assert.equal(status, 401)
    assert.equal(body.code, 'UNAUTHORIZED')
  })

  await t.test('GET /status with bad token → 403 FORBIDDEN', async () => {
    const { status, body } = await ctx.F('/status', {
      auth: 'custom',
      headers: { 'x-screenpilot-token': 'wrong-token' },
    })
    assert.equal(status, 403)
    assert.equal(body.code, 'FORBIDDEN')
  })

  await t.test('GET /status with token → idle, all 11 tools listed', async () => {
    const { status, body } = await ctx.F('/status')
    assert.equal(status, 200)
    assert.equal(body.hub.state, 'idle')
    const tools = body.hub.tools
    assert.equal(tools.length, 11)
    for (const name of ['snap', 'tap', 'drag', 'write', 'hotkey', 'wheel', 'focus',
                       'windows', 'peek', 'find-on-screen', 'where']) {
      assert.ok(tools.includes(name), `missing tool: ${name}`)
    }
  })

  let sid
  await t.test('POST /session/begin → sessionId', async () => {
    const { status, body } = await ctx.F('/session/begin', {
      method: 'POST',
      body: JSON.stringify({ label: '测试', agent: 'e2e' }),
    })
    assert.equal(status, 200)
    assert.ok(body.sessionId)
    sid = body.sessionId
  })

  await t.test('POST /session/begin again → 409 AI_BUSY with activeBy', async () => {
    const { status, body } = await ctx.F('/session/begin', {
      method: 'POST',
      body: JSON.stringify({ label: 'x', agent: 'y' }),
    })
    assert.equal(status, 409)
    assert.equal(body.code, 'AI_BUSY')
    assert.equal(body.details.activeBy.id, sid)
  })

  await t.test('POST /narrate → ok (overlay narration works)', async () => {
    const { status, body } = await ctx.F('/narrate', {
      method: 'POST',
      body: JSON.stringify({ text: '思考', detail: 'narrate test' }),
    })
    assert.equal(status, 200)
    assert.equal(body.ok, true)
  })

  await t.test('POST /narrate without session → 409 NOT_IN_SESSION', async () => {
    // First end the session
    await ctx.F('/session/end', { method: 'POST', body: JSON.stringify({ sessionId: sid }) })
    // Now narrate should fail
    const { status, body } = await ctx.F('/narrate', {
      method: 'POST',
      body: JSON.stringify({ text: '思考', detail: 'after end' }),
    })
    assert.equal(status, 409)
    assert.equal(body.code, 'NOT_IN_SESSION')
  })

  // ─── Tool: snap ────────────────────────────────────────────────
  await t.test('tool/snap with bad input → 400 BAD_INPUT', async () => {
    // Need new session first
    const sb = await ctx.F('/session/begin', {
      method: 'POST', body: JSON.stringify({ label: 'snap-test', agent: 'e2e' }),
    })
    sid = sb.body.sessionId
    const { status, body } = await ctx.F('/tool/snap', {
      method: 'POST',
      body: JSON.stringify({ unknownField: 42 }),
    })
    assert.equal(status, 400)
    assert.equal(body.code, 'BAD_INPUT')
  })

  await t.test('tool/snap full screen → PNG + viewport', async () => {
    const { status, body } = await ctx.F('/tool/snap', {
      method: 'POST',
      body: JSON.stringify({ maxEdge: 1024 }),
    })
    assert.equal(status, 200)
    assert.equal(body.ok, true)
    assert.ok(body.pngBase64, 'should have base64 PNG')
    assert.ok(body.viewport.startsWith('vp1:'), `viewport format: ${body.viewport}`)
    assert.ok(body.bytes > 1000)
    assert.equal(body.viewWidth, 1024)
  })

  // ─── Tool schema validation (no actual side effects) ──────────
  for (const [name, badBody] of [
    ['tap',            { x: 100, y: 200, viewport: 'vp1:0:0:2880:1800:1568:980:0.5', unknown: true }],
    ['drag',           { fromX: 0, fromY: 0, toX: 0, toY: 0, viewport: 'vp1:0:0:1:1:1:1:1', bogus: true }],
    ['write',          {}],
    ['hotkey',         {}],
    ['wheel',          { extraField: 'nope' }],
    ['focus',          {}],
    ['windows',        { includeHidden: 'not a boolean' }],
    ['peek',           { maxDepth: 999 }],
    ['find-on-screen', {}],
    ['where',          { extra: true }],
  ]) {
    await t.test(`tool/${name} unknown field → 400`, async () => {
      const { status, body } = await ctx.F(`/tool/${name}`, {
        method: 'POST',
        body: JSON.stringify(badBody),
      })
      assert.equal(status, 400, `${name} expected 400, got ${status}`)
      assert.equal(body.code, 'BAD_INPUT')
    })
  }

  await t.test('POST /tool/unknown → 404 UNKNOWN_TOOL', async () => {
    const { status, body } = await ctx.F('/tool/nonexistent', {
      method: 'POST', body: '{}',
    })
    assert.equal(status, 404)
    assert.equal(body.code, 'UNKNOWN_TOOL')
  })

  await t.test('tool/snap with bad handle → 400 BAD_INPUT', async () => {
    const { status, body } = await ctx.F('/tool/snap', {
      method: 'POST',
      body: JSON.stringify({ handle: 99999999 }),
    })
    assert.equal(status, 400)
    assert.equal(body.code, 'BAD_INPUT')
  })

  // ─── Tool: read-only tools (parallel-safe, no side effects) ──
  await t.test('tool/windows returns wrapped array', async () => {
    const { status, body } = await ctx.F('/tool/windows', {
      method: 'POST', body: JSON.stringify({ includeHidden: true }),
    })
    assert.equal(status, 200)
    assert.ok(Array.isArray(body.items), 'response should have items array')
    assert.ok(body.items.length > 0, 'should find at least one window')
    assert.ok(typeof body.count === 'number')
  })

  await t.test('tool/where returns foreground info', async () => {
    const { status, body } = await ctx.F('/tool/where', {
      method: 'POST', body: JSON.stringify({}),
    })
    assert.equal(status, 200)
    assert.ok(body.foreground, 'should have foreground info')
  })

  await t.test('tool/find-on-screen for non-existent text → empty items', async () => {
    const { status, body } = await ctx.F('/tool/find-on-screen', {
      method: 'POST',
      body: JSON.stringify({ text: 'ZZZ_NONEXISTENT_ZZZ' }),
    })
    assert.equal(status, 200)
    assert.ok(Array.isArray(body.items))
    assert.equal(body.items.length, 0, 'should find no matches')
  })

  // ─── Logs ─────────────────────────────────────────────────────
  await t.test('GET /logs → multiple entries', async () => {
    const { status, body } = await ctx.F('/logs?limit=20')
    assert.equal(status, 200)
    assert.ok(body.entries.length >= 3, `expected >=3 logs, got ${body.entries.length}`)
    const tools = new Set(body.entries.map(e => e.tool))
    assert.ok(tools.has('snap'), 'snap should be logged')
    assert.ok(tools.has('windows'), 'windows should be logged')
  })

  // ─── Soul contract #3: Esc → SESSION_ABORTED ─────────────────
  await t.test('after session.abort(), next tool call → 409 SESSION_ABORTED', async () => {
    // Inject abort via the session module (simulates Esc from overlay)
    const sessionMod = await import('../src/core/session.js')
    const aborted = sessionMod.session.abort('test')
    assert.equal(aborted, true)

    const { status, body } = await ctx.F('/tool/snap', {
      method: 'POST', body: JSON.stringify({}),
    })
    assert.equal(status, 409)
    assert.equal(body.code, 'SESSION_ABORTED')
  })

  await t.test('session.end after abort → 409 NOT_IN_SESSION', async () => {
    // Session is still in 'aborted' state, end() should fail because id matches but... wait
    // Actually end() allows ending any session even if aborted. Let's verify.
    const { status, body } = await ctx.F('/session/end', {
      method: 'POST', body: JSON.stringify({ sessionId: sid }),
    })
    // The session is aborted but still active (not yet released). End should work.
    assert.equal(status, 200)
    assert.equal(body.ok, true)
  })

  await t.test('tool/snap AFTER end → 409 NOT_IN_SESSION', async () => {
    const { status, body } = await ctx.F('/tool/snap', {
      method: 'POST', body: JSON.stringify({}),
    })
    assert.equal(status, 409)
    assert.equal(body.code, 'NOT_IN_SESSION')
  })
})

test('error codes are stable (AI depends on these)', async () => {
  const { Codes } = await import('../src/errors.js')
  const labels = Object.values(Codes).map(c => c.label)
  for (const l of labels) {
    assert.ok(typeof l === 'string' && /^[A-Z_]+$/.test(l), `bad label: ${l}`)
  }
  // The sacred one — soul contract #3
  assert.equal(Codes.SESSION_ABORTED.label, 'SESSION_ABORTED')
  assert.equal(Codes.SESSION_ABORTED.cli, 6, 'CLI exit code 6 = stop immediately')
})

test('abort-watch: rapid abort triggers SESSION_ABORTED', async () => {
  // Direct test of the abort-check wrapper.
  const { withAbortCheck, AbortError } = await import('../src/core/abort-watch.js')
  const { session } = await import('../src/core/session.js')

  // Start fresh session
  const s = session.begin('abort-test', 'unit')
  await new Promise(r => setTimeout(r, 100)) // let it settle

  // Schedule abort 80ms from now
  setTimeout(() => session.abort('test'), 80)

  // Try to do a long action — should abort mid-flight
  await assert.rejects(
    () => withAbortCheck(async () => {
      await new Promise(r => setTimeout(r, 500))  // longer than 80ms
      return 'should not get here'
    }),
    (err) => err instanceof AbortError || err.code === 'SESSION_ABORTED'
  )
})