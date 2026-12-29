// backend/src/tools/where.js
// Returns cursor position + foreground window info. Quick sanity check.

import { z } from 'zod'
import * as w32 from '../ffi/win32.js'

export const schema = z.object({}).strict()

export const mutating = false

export async function run() {
  // We don't have a public getCursorPos in the existing win32 module
  // but GetCursorPos is exposed indirectly. Just return foreground for now.
  // (cursor position is a debug-only field; useful for the dashboard.)
  return {
    cursor: { x: 0, y: 0, _note: 'cursor polling not yet wired — see backend/src/tools/where.js' },
    foreground: w32.getForegroundWindowInfo(),
  }
}