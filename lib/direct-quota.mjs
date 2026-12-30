import { ConductorError } from './errors.mjs'

const cancelled = () => new ConductorError('E_CANCELLED', '连接等待已取消')
const integer = (value, fallback, ceiling) => Number.isSafeInteger(value) && value > 0 ? Math.min(value, ceiling) : fallback
const hostOf = value => new URL(value).hostname.toLowerCase()
function retryDelay(value, stamp) {
  if (typeof value !== 'string') return 0
  const text = value.trim()
  if (/^[0-9]+$/.test(text)) {
    const seconds = Number(text)
    return Number.isSafeInteger(seconds) && seconds <= Number.MAX_SAFE_INTEGER / 1000 ? seconds * 1000 : Infinity
  }
  if (!/^(Mon|Tue|Wed|Thu|Fri|Sat|Sun), [0-9]{2} (Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec) [0-9]{4} [0-9]{2}:[0-9]{2}:[0-9]{2} GMT$/.test(text)) return 0
  const at = Date.parse(text)
  return Number.isFinite(at) && new Date(at).toUTCString() === text ? Math.max(0, at - stamp) : 0
}

/** FIFO among eligible requests. Host cooldown waiters never reserve global capacity. */
export function createConnectionQuota({ globalLimit = 16, hostLimit = 6, cooldownMs = 2000, recoverAfterMs = 60000, maxWaitMs = 15000, now = Date.now } = {}) {
  globalLimit = integer(globalLimit, 16, 64); hostLimit = integer(hostLimit, 6, 16)
  cooldownMs = integer(cooldownMs, 2000, 300000); recoverAfterMs = integer(recoverAfterMs, 60000, 3600000)
  maxWaitMs = integer(maxWaitMs, 15000, 300000)
  const hosts = new Map(), waiting = []
  let active = 0, timer, closed = false
  function stateOf(host) {
    let state = hosts.get(host)
    if (!state) {
      if (hosts.size >= 1024) {
        for (const [key, value] of hosts) {
          if (!value.active && value.until <= now() && !waiting.some(entry => entry.host === key)) hosts.delete(key)
          if (hosts.size < 768) break
        }
        if (hosts.size >= 1024) throw new ConductorError('E_RESOURCE', '站点连接预算已满，请稍后重试')
      }
      state = { active: 0, limit: hostLimit, until: 0, lastLimited: null, failures: 0 }
      hosts.set(host, state)
    }
    return state
  }
  function finish(entry, error) {
    const at = waiting.indexOf(entry)
    if (at >= 0) waiting.splice(at, 1)
    entry.signal?.removeEventListener('abort', entry.abort)
    if (error) entry.reject(error)
    else {
      const state = hosts.get(entry.host)
      state.active++; active++
      let released = false
      entry.resolve(() => {
        if (released) return
        released = true; state.active--; active--
        drain()
      })
    }
  }
  function drain() {
    clearTimeout(timer); timer = undefined
    let next = Infinity
    const stamp = now()
    for (const entry of [...waiting]) {
      const state = hosts.get(entry.host)
      if (closed || entry.signal?.aborted) { finish(entry, cancelled()); continue }
      if (state.until - stamp > maxWaitMs) {
        finish(entry, new ConductorError('E_RATE_LIMIT', '站点冷却超过本次预算，请稍后重试')); continue
      }
      if (state.until <= stamp && state.active < state.limit && active < globalLimit) { finish(entry); continue }
      next = Math.min(next, state.until > stamp ? state.until : Infinity)
    }
    if (waiting.length && Number.isFinite(next)) timer = setTimeout(drain, Math.max(1, Math.min(2147483647, next - now())))
  }
  return {
    acquire(url, { signal } = {}) {
      if (closed || signal?.aborted) return Promise.reject(cancelled())
      let host
      try { host = hostOf(url); stateOf(host) } catch (error) { return Promise.reject(error) }
      if (waiting.length >= 4096) return Promise.reject(new ConductorError('E_RESOURCE', '连接等待队列已满'))
      return new Promise((resolve, reject) => {
        const entry = { host, signal, resolve, reject }
        entry.abort = () => { finish(entry, cancelled()); drain() }
        waiting.push(entry); signal?.addEventListener('abort', entry.abort, { once: true })
        drain()
      })
    },
    onLimited(url, value) {
      const state = stateOf(hostOf(url)), stamp = now(), cooling = state.until > stamp
      if (!cooling) { state.limit = Math.max(1, Math.floor(state.limit / 2)); state.failures++ }
      const backoff = Math.min(30000, cooldownMs * 2 ** Math.min(4, state.failures - 1))
      state.until = Math.max(state.until, stamp + Math.max(backoff, retryDelay(value, stamp)))
      state.lastLimited = stamp
      drain()
    },
    onSuccess(url) {
      const state = stateOf(hostOf(url)), stamp = now()
      if (state.limit < hostLimit && state.lastLimited !== null && stamp - state.lastLimited >= recoverAfterMs) {
        state.limit++; state.lastLimited = stamp
      }
      if (state.limit === hostLimit) state.failures = 0
    },
    snapshot() {
      return { active, waiting: waiting.length, globalLimit, hosts: [...hosts].map(([host, state]) => ({ host, active: state.active, limit: state.limit, cooldownMs: Math.max(0, state.until - now()) })) }
    },
    close() { closed = true; drain() },
  }
}
