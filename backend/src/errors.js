// backend/src/errors.js
// Stable error codes — AI depends on these strings. Changes are breaking.

export const Codes = Object.freeze({
  BAD_INPUT:        { http: 400, cli: 1, label: 'BAD_INPUT' },
  UNAUTHORIZED:     { http: 401, cli: 3, label: 'UNAUTHORIZED' },
  FORBIDDEN:        { http: 403, cli: 3, label: 'FORBIDDEN' },
  UNKNOWN_TOOL:     { http: 404, cli: 1, label: 'UNKNOWN_TOOL' },
  NOT_IN_SESSION:   { http: 409, cli: 8, label: 'NOT_IN_SESSION' },
  AI_BUSY:          { http: 409, cli: 4, label: 'AI_BUSY' },
  SESSION_ABORTED:  { http: 409, cli: 6, label: 'SESSION_ABORTED' },
  OVERLAY_NOT_READY:{ http: 503, cli: 5, label: 'OVERLAY_NOT_READY' },
  OVERLAY_CRASHED:  { http: 503, cli: 5, label: 'OVERLAY_CRASHED' },
  OVERLAY_DEAD:     { http: 503, cli: 5, label: 'OVERLAY_DEAD' },
  FFI_FAILED:       { http: 500, cli: 7, label: 'FFI_FAILED' },
  DESKTOP_LOCKED:   { http: 500, cli: 7, label: 'DESKTOP_LOCKED' },
  INTERNAL_ERROR:   { http: 500, cli: 8, label: 'INTERNAL_ERROR' },
  REQUEST_TIMEOUT:  { http: 504, cli: 8, label: 'REQUEST_TIMEOUT' },
})

export function errorResponse(code, message, details) {
  const meta = Codes[code] || Codes.INTERNAL_ERROR
  return {
    ok: false,
    code: meta.label,
    message: message || '',
    ...(details !== undefined ? { details } : {}),
  }
}

export function httpStatusFor(code) {
  return (Codes[code] || Codes.INTERNAL_ERROR).http
}

export function cliExitFor(code) {
  return (Codes[code] || Codes.INTERNAL_ERROR).cli
}