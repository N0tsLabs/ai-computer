// backend/src/tools/hotkey.js
import { z } from 'zod'
import * as w32 from '../ffi/win32.js'
import { pushOverlay } from '../core/overlay-bridge.js'
import { withAbortCheck } from '../core/abort-watch.js'

export const schema = z.object({
  chord: z.string().min(1).max(50),
  count: z.number().int().min(1).max(10).optional().default(1),
  narrate: z.string().max(120).optional(),
}).strict()

export const mutating = true

export async function run({ chord, count, narrate }) {
  if (narrate) pushOverlay({ kind: 'custom', text: '思考', detail: narrate })
  pushOverlay({ kind: 'hotkey', text: chord })

  for (let i = 0; i < count; i++) {
    await withAbortCheck(() => w32.pressKey(chord))
    if (i < count - 1) await new Promise(r => setTimeout(r, 30))
  }

  return { ok: true, chord, count }
}