#!/usr/bin/env node
// scripts/gen-hub-icons.mjs
//
// Programmatic icon generator. Run once before `cargo build` so the
// icon files referenced by tauri.conf.json exist on disk. Never hand-edit
// the PNGs — re-run this script instead so the source of truth is here.
//
// Usage:  node scripts/gen-hub-icons.mjs
//         # or
//         npm run icons:gen  (from hub/)

import sharp from 'sharp'
import { mkdir, writeFile } from 'node:fs/promises'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const iconDir = resolve(here, '..', 'hub', 'src-tauri', 'icons')

// Tauri-style tray icons are referenced as Image<'static>, not paths, in
// Rust (tray.rs loads them). But tauri.conf.json's bundle.icon list still
// requires on-disk ICO/PNG for installer packaging. Both must exist.

const states = {
  idle:    { ring: '#94a3b8', dot: '#22d3ee' },  // slate ring, cyan dot = ready
  active:  { ring: '#22d3ee', dot: '#a5f3fc' },  // cyan ring, bright cyan = AI driving
  error:   { ring: '#f87171', dot: '#7f1d1d' },  // red ring, dark red core = crashed
  noBackend: { ring: '#94a3b8', dot: '#475569' }, // dim = sidecar dead
}

async function makePng(size, palette) {
  // Render at higher internal resolution and downscale for crisp anti-aliasing.
  const hi = 256
  const cx = hi / 2
  const cy = hi / 2

  const buf = Buffer.alloc(hi * hi * 4) // RGBA
  const R_outer = hi / 2 - 4
  const R_ring  = hi / 2 - 12
  const R_dot   = hi / 2 - 32

  const ringColor = hexToRgb(palette.ring)
  const dotColor  = hexToRgb(palette.dot)

  for (let y = 0; y < hi; y++) {
    for (let x = 0; x < hi; x++) {
      const dx = x - cx
      const dy = y - cy
      const d  = Math.sqrt(dx * dx + dy * dy)
      const o = (y * hi + x) * 4

      let r = 0, g = 0, b = 0, a = 0
      if (d <= R_outer) {
        // Antialiased ring
        if (d >= R_ring - 1.5 && d <= R_outer + 1.5) {
          // outer ring band
          const t = Math.min(1, R_outer - d)
          r = ringColor.r
          g = ringColor.g
          b = ringColor.b
          a = Math.round(255 * clamp(t / 1.5))
        } else if (d <= R_dot + 1.5) {
          // antialiased dot
          const t = Math.min(1, R_dot - d + 1.5)
          r = dotColor.r
          g = dotColor.g
          b = dotColor.b
          a = Math.round(255 * clamp(t / 1.5))
        } else {
          // gap between ring and dot — transparent
          r = 0; g = 0; b = 0; a = 0
        }
      }
      buf[o + 0] = r
      buf[o + 1] = g
      buf[o + 2] = b
      buf[o + 3] = a
    }
  }

  return sharp(buf, { raw: { width: hi, height: hi, channels: 4 } })
    .resize(size, size)
    .png()
    .toBuffer()
}

function clamp(v) { return v < 0 ? 0 : v > 1 ? 1 : v }
function hexToRgb(hex) {
  const h = hex.replace('#', '')
  return {
    r: parseInt(h.slice(0, 2), 16),
    g: parseInt(h.slice(2, 4), 16),
    b: parseInt(h.slice(4, 6), 16),
  }
}

await mkdir(iconDir, { recursive: true })

// 1) Bundle icons Tauri installer needs.
const bundlePngs = [
  { name: '32x32.png',        size: 32 },
  { name: '128x128.png',      size: 128 },
  { name: '128x128@2x.png',   size: 256 },
]
for (const { name, size } of bundlePngs) {
  const png = await makePng(size, states.idle)
  await writeFile(resolve(iconDir, name), png)
  console.log(`icons/${name} (${size}x${size}) written`)
}

// 2) Tray-state icons (all 4, same 64x64 base).
for (const [state, palette] of Object.entries(states)) {
  const png = await makePng(64, palette)
  await writeFile(resolve(iconDir, `${state}.png`), png)
  console.log(`icons/${state}.png (64x64) written`)
}

// 3) .ico — Tauri requires this for Windows bundling. Compose from PNGs.
const png256 = await makePng(256, states.idle)
await sharp(png256).toFile(resolve(iconDir, 'icon.ico'))
console.log('icons/icon.ico written')

console.log('done.')
