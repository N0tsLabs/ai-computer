// backend/src/core/abort-watch.js
// Soul contract #3: Esc → AI immediately knows → stop subsequent actions.
//
// Two layers:
//   - requireActiveAbort() — checked at request entry; throws SESSION_ABORTED fast.
//   - withAbortCheck(fn) — wraps long-running actions, polls 50ms for abort.
//
// Both share the active session state in session.js.

import { session } from './session.js'

export class AbortError extends Error {
  constructor() {
    super('session was aborted by user')
    this.code = 'SESSION_ABORTED'
  }
}

export function requireActiveAbort() {
  return session.requireActive()
}

export async function withAbortCheck(action, { pollMs = 50, timeoutMs = 30_000 } = {}) {
  // Verify session is alive before we even start.
  session.requireActive()

  let aborted = false
  let resolveAbort
  const abortPromise = new Promise((resolve) => { resolveAbort = resolve })

  // Watcher: 50ms poll for abort state.
  const watcher = setInterval(() => {
    if (session.peek()?.aborted) {
      aborted = true
      clearInterval(watcher)
      resolveAbort()
    }
  }, pollMs)

  // Timeout.
  const timer = setTimeout(() => resolveAbort('TIMEOUT'), timeoutMs)

  try {
    const actionPromise = Promise.resolve().then(action)

    while (true) {
      const result = await Promise.race([
        actionPromise.then((r) => ({ kind: 'done', value: r })).catch((e) => ({ kind: 'error', error: e })),
        abortPromise.then(() => ({ kind: 'abort' })),
      ])

      if (result.kind === 'done') return result.value
      if (result.kind === 'error') throw result.error
      if (result.kind === 'abort') throw new AbortError()
    }
  } finally {
    clearInterval(watcher)
    clearTimeout(timer)
  }
}