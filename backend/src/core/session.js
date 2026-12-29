// backend/src/core/session.js
// Single-active session state. The brain of the hub.

import { randomUUID } from 'node:crypto'
import { EventEmitter } from 'node:events'

class SessionState {
  constructor() {
    this.active = null         // { id, label, agent, startedAt, aborted: boolean }
    this.events = new EventEmitter()
  }

  begin(label, agent) {
    if (this.active && !this.active.aborted) {
      const err = new Error('another session is active')
      err.code = 'AI_BUSY'
      err.activeBy = { ...this.active }
      throw err
    }
    const session = {
      id: randomUUID(),
      label: String(label || 'AI 接管中').slice(0, 50),
      agent: String(agent || 'unknown').slice(0, 30),
      startedAt: Date.now(),
      aborted: false,
    }
    this.active = session
    this.events.emit('change', { kind: 'begin', session })
    return session
  }

  end(id) {
    if (!this.active) return { ok: true, durationMs: 0 }
    if (this.active.id !== id) {
      const err = new Error('session id mismatch')
      err.code = 'NOT_IN_SESSION'
      throw err
    }
    const durationMs = Date.now() - this.active.startedAt
    const ended = this.active
    this.active = null
    this.events.emit('change', { kind: 'end', session: ended, durationMs })
    return { ok: true, durationMs }
  }

  abort(by = 'user') {
    if (!this.active || this.active.aborted) return false
    this.active.aborted = true
    this.active.abortedAt = Date.now()
    this.active.abortedBy = by
    this.events.emit('change', { kind: 'abort', session: this.active })
    return true
  }

  requireActive() {
    if (!this.active) {
      const err = new Error('no active session')
      err.code = 'NOT_IN_SESSION'
      throw err
    }
    if (this.active.aborted) {
      const err = new Error('session was aborted')
      err.code = 'SESSION_ABORTED'
      err.abortedAt = this.active.abortedAt
      throw err
    }
    return this.active
  }

  peek() {
    return this.active ? { ...this.active } : null
  }

  onChange(handler) {
    this.events.on('change', handler)
    return () => this.events.off('change', handler)
  }
}

export const session = new SessionState()