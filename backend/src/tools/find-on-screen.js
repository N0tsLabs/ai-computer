// backend/src/tools/find-on-screen.js
import { z } from 'zod'
import { dumpTree, findByText, centerOf } from '../core/ui-tree.js'

export const schema = z.object({
  text: z.string().min(1).max(200),
  role: z.string().max(50).optional(),
  handle: z.number().int().positive().optional(),
  maxDepth: z.number().int().min(1).max(20).optional().default(10),
  minSize: z.number().int().min(0).optional().default(4),
}).strict()

export const mutating = false

export async function run({ text, role, handle, maxDepth, minSize }) {
  const tree = await dumpTree({
    handle,
    foreground: !handle,
    maxDepth,
    minSize,
  })
  if (!tree) return []
  const matches = findByText(tree, text, { role: role || null })
  return matches.map(el => ({ ...el, center: centerOf(el) }))
}