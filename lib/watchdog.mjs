import { ConductorError } from './errors.mjs'
import { WATCHDOG_DEFAULTS } from './limits.mjs'

const TERMINAL = new Set(['completed', 'error', 'cancelled', 'stopped', 'paused', 'failed'])

/**
 * Background size watchdog for Motrix tasks. It deliberately uses a
 * self-scheduling timeout (not setInterval): a slow RPC must never overlap the
 * next poll. All timers are unref'ed; dispose() clears every timer and lease.
 */
export function createWatchdog({
  pollMs = WATCHDOG_DEFAULTS.pollMs,
  maxLifetimeMs = WATCHDOG_DEFAULTS.maxLifetimeMs,
  maxFailures = WATCHDOG_DEFAULTS.maxFailures,
  retainUncertain = false,
  status,
  control,
  update = () => {},
  onLimit = () => {},
  onGone = () => {},
  onError = () => {},
  now = () => Date.now(),
  setTimeoutImpl = setTimeout,
  clearTimeoutImpl = clearTimeout,
} = {}) {
  const entries = new Map()
  const mutations = new Set()
  let closed = false
  let closing

  function mutate(entry, action, options) {
    const pending = Promise.resolve().then(() => {
      if (closed || entry.cancelled) return
      return control(entry.nativeId, action, options)
    }).finally(() => mutations.delete(pending))
    mutations.add(pending)
    return pending
  }

  function schedule(entry, delay = pollMs) {
    if (closed || entry.cancelled || entry.timer) return
    entry.timer = setTimeoutImpl(() => {
      entry.timer = null
      void tick(entry)
    }, Math.max(1, delay))
    entry.timer?.unref?.()
  }

  function finalize(entry, reason, task = null, error = null) {
    if (entry.finalized) return
    entry.finalized = true
    entry.cancelled = true
    if (entry.timer) {
      clearTimeoutImpl(entry.timer)
      entry.timer = null
    }
    entries.delete(entry.ref)
    if (task) update(entry.ref, task)
    if (reason === 'gone') onGone(entry)
    else if (reason === 'limit') onLimit(entry, task, error)
    else if (reason === 'rpc' || reason === 'lifetime') onError(entry, error, reason)
    try {
      entry.lease?.release?.()
    } catch {
      // A lease release must never turn a watchdog failure into a crash.
    }
  }

  async function tick(entry) {
    if (closed || entry.cancelled || entry.running || entry.finalized) return
    entry.running = true
    try {
      let task
      try {
        task = await status(entry.nativeId)
      } catch (error) {
        if (closed || entry.cancelled) return
        entry.failures += 1
        if (entry.failures >= maxFailures) {
          const failure = new ConductorError('E_ENGINE_UNAVAILABLE', 'Motrix watchdog 连续 ' + entry.failures + ' 次查询失败', {
            info: { failures: entry.failures, last_error: error?.message || String(error) }, cause: error,
          })
          if (retainUncertain) {
            onError(entry, failure, 'rpc')
            schedule(entry, Math.min(pollMs * 2 ** Math.min(entry.failures, 4), 8000))
          } else finalize(entry, 'rpc', null, failure)
          return
        }
        schedule(entry, Math.min(pollMs * 2 ** entry.failures, 8_000))
        return
      }

      if (closed || entry.cancelled) return
      entry.failures = 0
      if (!task) {
        finalize(entry, 'gone')
        return
      }
      const exceeds = Number.isFinite(entry.maxBytes) && entry.maxBytes > 0 && Number(task.bytesDone) > entry.maxBytes
      if (!retainUncertain || !exceeds) update(entry.ref, task)

      const statusName = String(task.status || '').toLowerCase()
      if (TERMINAL.has(statusName) && !(retainUncertain && exceeds)) {
        finalize(entry, 'terminal', task)
        return
      }

      if (exceeds) {
        let cleanup = 'ok'
        try {
          await mutate(entry, 'purge', { deleteFiles: true })
          if (closed || entry.cancelled) return
          if (retainUncertain) {
            const confirmed = await status(entry.nativeId)
            if (confirmed && !TERMINAL.has(String(confirmed.status || '').toLowerCase())) throw new Error('purge not confirmed')
          }
        } catch {
          cleanup = 'failed'
        }
        const error = new ConductorError(
          'E_IO',
          `Motrix 任务 ${task.bytesDone} 字节超过上限 ${entry.maxBytes} 字节`,
          { info: { kind: 'limit', bytes: task.bytesDone, max_bytes: entry.maxBytes, cleanup } },
        )
        if (closed || entry.cancelled) return
        if (retainUncertain && cleanup === 'failed') {
          onLimit(entry, task, error)
          schedule(entry)
        } else finalize(entry, 'limit', retainUncertain ? { ...task, status: 'failed' } : task, error)
        return
      }

      if (now() - entry.startedAt > maxLifetimeMs) {
        if (retainUncertain && entry.lifetimeAttempted) { schedule(entry); return }
        entry.lifetimeAttempted = true
        let confirmed = null
        try {
          await mutate(entry, 'pause', { deleteFiles: false })
          if (closed || entry.cancelled) return
          if (retainUncertain) confirmed = await status(entry.nativeId)
        } catch { /* Native execution remains uncertain until observed stopped. */ }
        const error = new ConductorError('E_IO', 'Motrix 任务超过看门狗生命周期上限 ' + maxLifetimeMs + 'ms，已尝试暂停', {
          info: { kind: 'lifetime', max_lifetime_ms: maxLifetimeMs },
        })
        if (closed || entry.cancelled) return
        if (retainUncertain && (!confirmed || !TERMINAL.has(String(confirmed.status || '').toLowerCase()))) {
          onError(entry, error, 'lifetime')
          schedule(entry)
        } else finalize(entry, 'lifetime', confirmed || task, error)
        return
      }

      schedule(entry)
    } finally {
      entry.running = false
    }
  }

  function track({ ref, nativeId, maxBytes, lease }) {
    if (closed) {
      lease?.release?.()
      return false
    }
    if (entries.has(ref)) {
      // A later status/download call owns the same task; keep the existing
      // timer rather than creating a second monitor for one native id.
      lease?.release?.()
      return false
    }
    const entry = {
      ref,
      nativeId,
      maxBytes,
      lease,
      timer: null,
      running: false,
      cancelled: false,
      finalized: false,
      failures: 0,
      startedAt: now(),
    }
    entries.set(ref, entry)
    schedule(entry)
    return true
  }

  function stop(ref, reason = 'stop') {
    const entry = entries.get(ref)
    if (!entry) return false
    finalize(entry, reason)
    return true
  }

  function has(ref) {
    return entries.has(ref)
  }

  function size() {
    return entries.size
  }

  function closeAll() {
    if (closing) return closing
    closed = true
    for (const entry of [...entries.values()]) {
      entry.cancelled = true
      entry.finalized = true
      if (entry.timer) {
        clearTimeoutImpl(entry.timer)
        entry.timer = null
      }
      try {
        if (!retainUncertain) entry.lease?.release?.()
      } catch {
        // ignore
      }
    }
    entries.clear()
    closing = Promise.allSettled([...mutations]).then(() => {})
    return closing
  }

  /** Test seam: run one poll immediately without waiting for the timer. */
  async function tickNow(ref) {
    const entry = entries.get(ref)
    if (!entry) return false
    if (entry.timer) {
      clearTimeoutImpl(entry.timer)
      entry.timer = null
    }
    await tick(entry)
    return true
  }

  return { track, stop, has, size, closeAll, tickNow }
}
