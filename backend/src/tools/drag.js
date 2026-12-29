// backend/src/tools/drag.js
import { z } from 'zod'
import * as w32 from '../ffi/win32.js'
import { Viewport } from '../core/viewport.js'
import { pushOverlay } from '../core/overlay-bridge.js'
import { withAbortCheck } from '../core/abort-watch.js'

export const schema = z.object({
  fromX: z.number().int(),
  fromY: z.number().int(),
  toX: z.number().int(),
  toY: z.number().int(),
  viewport: z.string().regex(/^vp1:/),
  controlX: z.number().int().optional(),
  controlY: z.number().int().optional(),
  button: z.enum(['left', 'right', 'middle']).optional().default('left'),
  narrate: z.string().max(120).optional(),
}).strict()

export const mutating = true

export async function run(args) {
  const vp = Viewport.parse(args.viewport)
  const from = vp.toScreen({ x: args.fromX, y: args.fromY })
  const to = vp.toScreen({ x: args.toX, y: args.toY })
  let control
  if (args.controlX !== undefined && args.controlY !== undefined) {
    control = vp.toScreen({ x: args.controlX, y: args.controlY })
  }

  pushOverlay({ kind: 'cursor', x: from.x, y: from.y })
  if (args.narrate) pushOverlay({ kind: 'custom', text: '思考', detail: args.narrate })
  await new Promise(r => setTimeout(r, 280))
  pushOverlay({ kind: 'drag', fromX: from.x, fromY: from.y, toX: to.x, toY: to.y })

  await withAbortCheck(() =>
    w32.drag({ from, to, control, button: args.button })
  )

  return { ok: true, from, to, control: control || null }
}