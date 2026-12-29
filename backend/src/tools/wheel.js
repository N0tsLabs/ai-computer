// backend/src/tools/wheel.js
import { z } from 'zod'
import * as w32 from '../ffi/win32.js'
import { Viewport } from '../core/viewport.js'
import { pushOverlay } from '../core/overlay-bridge.js'
import { withAbortCheck } from '../core/abort-watch.js'

export const schema = z.object({
  direction: z.enum(['up', 'down', 'left', 'right']).optional().default('down'),
  amount: z.number().int().min(1).max(50).optional().default(3),
  x: z.number().int().optional(),
  y: z.number().int().optional(),
  viewport: z.string().regex(/^vp1:/).optional(),
  narrate: z.string().max(120).optional(),
}).strict()

export const mutating = true

export async function run(args) {
  let at
  if (typeof args.x === 'number' && typeof args.y === 'number') {
    at = args.viewport
      ? Viewport.parse(args.viewport).toScreen({ x: args.x, y: args.y })
      : { x: args.x, y: args.y }
  }
  if (args.narrate) pushOverlay({ kind: 'custom', text: '思考', detail: args.narrate })
  pushOverlay({ kind: 'scroll', x: at?.x, y: at?.y, text: `${args.direction} × ${args.amount}` })

  await withAbortCheck(() =>
    w32.scroll({ direction: args.direction, amount: args.amount, x: at?.x, y: at?.y })
  )

  return { ok: true, direction: args.direction, amount: args.amount, at }
}