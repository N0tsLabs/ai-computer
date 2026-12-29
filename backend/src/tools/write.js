// backend/src/tools/write.js
// Unicode-safe typing via Win32 KEYEVENTF_UNICODE (no IME dependency).

import { z } from 'zod'
import * as w32 from '../ffi/win32.js'
import { pushOverlay } from '../core/overlay-bridge.js'
import { withAbortCheck } from '../core/abort-watch.js'

export const schema = z.object({
  text: z.string().min(1).max(10_000),
  delayMs: z.number().int().min(0).max(1000).optional().default(0),
  narrate: z.string().max(120).optional(),
}).strict()

export const mutating = true

export async function run({ text, delayMs, narrate }) {
  const preview = text.length > 30 ? text.slice(0, 30) + '…' : text
  if (narrate) pushOverlay({ kind: 'custom', text: '思考', detail: narrate })
  pushOverlay({ kind: 'type', text: preview })

  await withAbortCheck(() => w32.typeText(text, { delayMs }))

  return { ok: true, chars: text.length, unicodeMode: true }
}