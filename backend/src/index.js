// backend/src/index.js
// Entry point — invoked by hub.exe via `node src/index.js`.

import { start } from './server.js'

start().catch((e) => {
  console.error('[hub-backend] fatal:', e)
  process.exit(1)
})

// Surface unexpected errors so hub.exe can restart us.
process.on('uncaughtException', (e) => {
  console.error('[hub-backend] uncaught:', e)
})
process.on('unhandledRejection', (e) => {
  console.error('[hub-backend] unhandled rejection:', e)
})