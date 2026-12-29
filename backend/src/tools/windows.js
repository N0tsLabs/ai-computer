// backend/src/tools/windows.js
import { z } from 'zod'
import * as w32 from '../ffi/win32.js'

export const schema = z.object({
  includeHidden: z.boolean().optional().default(false),
}).strict()

export const mutating = false  // read-only, parallel-safe

export async function run({ includeHidden }) {
  const list = w32.listWindows({ visibleOnly: !includeHidden })
  // Annotate: derive `visible` from rect size to match the previous CLI output.
  return list.map(w => ({
    handle: w.handle,
    title: w.title,
    className: w.className,
    pid: w.pid,
    x: w.x, y: w.y,
    width: w.width, height: w.height,
    visible: w.width > 10 && w.height > 10,
  }))
}