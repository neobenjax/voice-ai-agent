const B64_CHARS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/'

const B64_LOOKUP = (() => {
  const map = new Uint8Array(128)
  for (let i = 0; i < B64_CHARS.length; i++) {
    map[B64_CHARS.charCodeAt(i)] = i
  }
  return map
})()

/**
 * Memory-safe chunked Base64 encoder for Zepp OS QuickJS (avoids OOM string concatenation).
 */
export function arrayBufferToBase64(buffer) {
  const bytes = new Uint8Array(buffer)
  const len = bytes.length
  const chunks = []
  const chunkSize = 768 // multiple of 3
  for (let start = 0; start < len; start += chunkSize) {
    const end = Math.min(start + chunkSize, len)
    const parts = []
    for (let i = start; i < end; i += 3) {
      const a = bytes[i]
      const b = i + 1 < len ? bytes[i + 1] : 0
      const c = i + 2 < len ? bytes[i + 2] : 0
      const triple = (a << 16) | (b << 8) | c
      parts.push(
        B64_CHARS[(triple >> 18) & 63],
        B64_CHARS[(triple >> 12) & 63],
        i + 1 < len ? B64_CHARS[(triple >> 6) & 63] : '=',
        i + 2 < len ? B64_CHARS[triple & 63] : '='
      )
    }
    chunks.push(parts.join(''))
  }
  return chunks.join('')
}

/**
 * Zero-copy-friendly Base64 decoder to ArrayBuffer for writing reply.mp3 via @zos/fs.
 */
export function base64ToArrayBuffer(b64) {
  const clean = String(b64 || '')
  const len = clean.length
  let pad = 0
  if (len >= 2 && clean[len - 1] === '=') pad += 1
  if (len >= 2 && clean[len - 2] === '=') pad += 1
  const outLen = Math.floor((len * 3) / 4) - pad
  const bytes = new Uint8Array(outLen)
  let p = 0
  for (let i = 0; i < len; i += 4) {
    const a = B64_LOOKUP[clean.charCodeAt(i)]
    const b = B64_LOOKUP[clean.charCodeAt(i + 1)]
    const c = B64_LOOKUP[clean.charCodeAt(i + 2)]
    const d = B64_LOOKUP[clean.charCodeAt(i + 3)]
    const triple = (a << 18) | (b << 12) | (c << 6) | d
    if (p < outLen) bytes[p++] = (triple >> 16) & 255
    if (p < outLen) bytes[p++] = (triple >> 8) & 255
    if (p < outLen) bytes[p++] = triple & 255
  }
  return bytes.buffer
}

/**
 * Strips markdown symbols (*, _, `, #) for clean glanceable smartwatch transcription.
 */
export function cleanDisplayText(text, maxLen = 220) {
  return String(text || '')
    .replace(/[*_`#]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, maxLen)
}

/**
 * Formats seconds as tabular MM:SS (e.g. 00:04).
 */
export function formatTimerMMSS(totalSec) {
  const s = Math.max(0, Math.floor(totalSec || 0))
  const mm = String(Math.floor(s / 60)).padStart(2, '0')
  const ss = String(s % 60).padStart(2, '0')
  return `${mm}:${ss}`
}
