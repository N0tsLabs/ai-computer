// backend/src/tools/snap.js
// First tool ported. Captures full desktop or a window handle.
//
// Schema (zod):
//   handle?: number   - HWND, defaults to full virtual screen
//   path?: string     - absolute path to also write the PNG to disk
//   region?: { x, y, width, height } - desktop coords; alternative to handle
//   maxEdge?: number  - long-edge cap for output PNG (default 1568). 0 disables.

import { z } from 'zod'
import sharp from 'sharp'
import { writeFile } from 'node:fs/promises'
import { dirname } from 'node:path'
import { mkdir } from 'node:fs/promises'
import * as w32 from '../ffi/win32.js'
import { Viewport, planViewSize } from '../core/viewport.js'

const DEFAULT_MAX_EDGE = 1568

export const schema = z.object({
  handle: z.number().int().positive().optional(),
  path: z.string().min(1).optional(),
  region: z.object({
    x: z.number().int(),
    y: z.number().int(),
    width: z.number().int().positive(),
    height: z.number().int().positive(),
  }).optional(),
  maxEdge: z.number().int().nonnegative().optional(),
}).strict()

export const mutating = true  // pushes a "正在截图" card → needs mutex

export async function run(args) {
  const t0 = Date.now()
  let rect
  if (args.region) {
    rect = args.region
  } else if (args.handle) {
    const all = w32.listWindows({ visibleOnly: false })
    const win = all.find(w => w.handle === args.handle)
    if (!win) {
      const e = new Error(`window handle ${args.handle} not found`)
      e.code = 'BAD_INPUT'
      throw e
    }
    rect = { x: win.x, y: win.y, width: win.width, height: win.height }
  } else {
    rect = w32.getVirtualScreen()
  }

  const raw = w32.captureRect(rect)
  const maxEdge = args.maxEdge !== undefined ? args.maxEdge : DEFAULT_MAX_EDGE
  const effectiveMax = maxEdge > 0 ? maxEdge : Math.max(raw.width, raw.height)
  const { viewWidth, viewHeight, scale } = planViewSize(
    { width: raw.width, height: raw.height }, effectiveMax,
  )

  const png = await sharp(raw.data, {
    raw: { width: raw.width, height: raw.height, channels: 4 },
  })
    .resize({ width: viewWidth, height: viewHeight, fit: 'fill' })
    .png({ compressionLevel: 6 })
    .toBuffer()

  if (args.path) {
    await mkdir(dirname(args.path), { recursive: true })
    await writeFile(args.path, png)
  }

  const vp = new Viewport({
    x: rect.x, y: rect.y,
    width: rect.width, height: rect.height,
    viewWidth, viewHeight, scale,
  })

  return {
    pngBase64: png.toString('base64'),
    viewport: vp.toString(),
    captureWidth: rect.width,
    captureHeight: rect.height,
    viewWidth,
    viewHeight,
    captureX: rect.x,
    captureY: rect.y,
    ...(args.path ? { path: args.path } : {}),
    bytes: png.length,
    durationMs: Date.now() - t0,
  }
}