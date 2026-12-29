// backend/src/tools/tap.js
import { z } from 'zod'
import * as w32 from '../ffi/win32.js'
import { Viewport } from '../core/viewport.js'
import { pushOverlay } from '../core/overlay-bridge.js'
import { withAbortCheck } from '../core/abort-watch.js'

export const schema = z.object({
  x: z.number().int(),
  y: z.number().int(),
  viewport: z.string().regex(/^vp1:/),
  button: z.enum(['left', 'right', 'middle']).optional().default('left'),
  count: z.number().int().min(1).max(3).optional().default(1),
  narrate: z.string().max(120).optional(),
}).strict()

export const mutating = true

export async function run({ x, y, viewport, button, count, narrate }) {
  const pt = Viewport.parse(viewport).toScreen({ x, y })
  const flavour = count >= 2 ? 'double-click' : button === 'right' ? 'right-click' : 'click'

  // Pre-flight: virtual cursor flies to target, 280ms CSS transition
  pushOverlay({ kind: 'cursor', x: pt.x, y: pt.y })
  if (narrate) pushOverlay({ kind: 'custom', text: '思考', detail: narrate })
  await new Promise(r => setTimeout(r, 280))

  pushOverlay({ kind: flavour, x: pt.x, y: pt.y })

  await withAbortCheck(() =>
    w32.click({ x: pt.x, y: pt.y, button, count, modifiers: [] })
  )

  return { ok: true, point: pt, flavour }
}