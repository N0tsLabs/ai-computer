// backend/src/tools/focus.js
import { z } from 'zod'
import * as w32 from '../ffi/win32.js'
import { pushOverlay } from '../core/overlay-bridge.js'
import { withAbortCheck } from '../core/abort-watch.js'

export const schema = z.object({
  handle: z.number().int().positive(),
  narrate: z.string().max(120).optional(),
}).strict()

export const mutating = true  // changes foreground state → mutex it

export async function run({ handle, narrate }) {
  const info = w32.focusWindow(handle)
  if (narrate) pushOverlay({ kind: 'custom', text: '决策', detail: narrate })

  return { ok: true, foreground: info }
}