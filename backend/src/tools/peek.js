// backend/src/tools/peek.js
// UI Automation tree dump of foreground window (or a specific handle).
// Returns raw tree; flatten/find handled by callers.

import { z } from 'zod'
import { dumpTree } from '../core/ui-tree.js'

export const schema = z.object({
  handle: z.number().int().positive().optional(),
  maxDepth: z.number().int().min(1).max(20).optional().default(10),
  minSize: z.number().int().min(0).optional().default(4),
}).strict()

export const mutating = false

export async function run({ handle, maxDepth, minSize }) {
  const tree = await dumpTree({
    handle,
    foreground: !handle,
    maxDepth,
    minSize,
  })
  return { ok: true, tree }
}