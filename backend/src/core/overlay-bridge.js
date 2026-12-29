// backend/src/core/overlay-bridge.js
// Bridge between tools and the (separately-running) overlay.exe subprocess.
// Falls back to a no-op when overlay isn't started yet (e.g. before session/begin
// or after session/end).

import { isOverlayActive, overlayEvent } from './overlay-process.js'

export function pushOverlay(ev) {
  if (!isOverlayActive()) return false
  try { return overlayEvent(ev) } catch { return false }
}