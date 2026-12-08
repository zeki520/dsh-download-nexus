import { ConductorError } from './errors.mjs'
const NETWORK = new Set(['ECONNRESET', 'ECONNREFUSED', 'EPIPE', 'ETIMEDOUT', 'EAI_AGAIN', 'ERR_STREAM_PREMATURE_CLOSE'])
const TRANSIENT_HTTP = new Set([408, 429, 500, 502, 503, 504])
const HTTP_DATE = /^(Mon|Tue|Wed|Thu|Fri|Sat|Sun), [0-9]{2} (Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec) [0-9]{4} [0-9]{2}:[0-9]{2}:[0-9]{2} GMT$/
function serverDelay(value, now) {
  if (typeof value !== 'string') return 0
  const text = value.trim()
  if (/^[0-9]+$/.test(text)) {
    const seconds = Number(text)
    return Number.isSafeInteger(seconds) && seconds <= Number.MAX_SAFE_INTEGER / 1000 ? seconds * 1000 : Infinity
  }
  if (!HTTP_DATE.test(text)) return 0
  const at = Date.parse(text)
  return Number.isFinite(at) && new Date(at).toUTCString() === text ? Math.max(0, at - now()) : 0
}
export function nextRetryDelay({ error, attempt, waitedMs = 0, now = Date.now, random = Math.random } = {}) {
  if (!Number.isSafeInteger(attempt) || attempt < 1 || attempt >= 3 || !Number.isSafeInteger(waitedMs) || waitedMs < 0) return null
  const info = error?.info
  if (info?.submission === 'unknown' || info?.submission_unknown === true || info?.result_unknown === true) return null
  const code = error?.code
  const eligible = NETWORK.has(code) || (code === 'E_IO' && (TRANSIENT_HTTP.has(info?.status) || NETWORK.has(error?.cause?.code)))
  if (!eligible) return null
  const sample = random(), jitter = Number.isFinite(sample) ? Math.min(1, Math.max(0, sample)) : 0
  const backoff = Math.floor(250 * 2 ** (attempt - 1) * (1 + jitter / 4))
  const delay = Math.max(backoff, serverDelay(info?.retryAfter, now))
  return Number.isSafeInteger(delay) && delay <= 5000 && waitedMs + delay <= 15000 ? delay : null
}
export async function abortableSleep(delayMs, { signal } = {}) {
  if (signal?.aborted) throw new ConductorError('E_CANCELLED', '重试等待已取消')
  if (!Number.isSafeInteger(delayMs) || delayMs < 0 || delayMs > 5000) throw new ConductorError('E_TARGET', '重试等待超出边界')
  await new Promise((resolve, reject) => {
    let settled = false
    const finish = error => {
      if (settled) return
      settled = true; clearTimeout(timer); signal?.removeEventListener('abort', onAbort)
      if (error) reject(error); else resolve()
    }
    const onAbort = () => finish(new ConductorError('E_CANCELLED', '重试等待已取消'))
    const timer = setTimeout(() => finish(), delayMs)
    signal?.addEventListener('abort', onAbort, { once: true })
    if (signal?.aborted) onAbort()
  })
}
