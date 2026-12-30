import { performance } from 'node:perf_hooks'
import { ConductorError } from './errors.mjs'

const cancelled = () => new ConductorError('E_CANCELLED', '下载限速等待已取消')
function rate(value) {
  if (!Number.isSafeInteger(value) || value < 0 || value > 1024 ** 3) throw new ConductorError('E_TARGET', '下载限速必须为 0 至 1 GiB/s 的整数字节数')
  return value
}
function bucket(speed, at) {
  const capacity = speed ? Math.min(65536, Math.max(1, speed / 20)) : Infinity
  return { speed, capacity, tokens: capacity, at }
}
function refill(state, at) {
  if (state.speed) state.tokens = Math.min(state.capacity, state.tokens + Math.max(0, at - state.at) * state.speed / 1000)
  state.at = at
}

/** Engine-wide and per-task byte buckets. Both budgets are consumed together. */
export function createDirectRateLimiter({ globalSpeedBps = 0, now = () => performance.now() } = {}) {
  const global = bucket(rate(globalSpeedBps), now()), pending = [], tasks = new Set()
  let timer, closed = false
  function finish(entry, error) {
    const index = pending.indexOf(entry)
    if (index >= 0) pending.splice(index, 1)
    entry.signal?.removeEventListener('abort', entry.abort)
    if (error) entry.reject(error); else entry.resolve()
  }
  function drain() {
    clearTimeout(timer); timer = undefined
    const at = now()
    refill(global, at)
    for (const task of tasks) refill(task, at)
    let next = Infinity, progressed
    do {
      progressed = false
      for (const entry of [...pending]) {
        if (closed || entry.task.closed || entry.signal?.aborted) { finish(entry, cancelled()); progressed = true; continue }
        const quantum = Math.min(entry.remaining, entry.task.quantum)
        const taskMissing = entry.task.speed ? Math.max(0, quantum - entry.task.tokens) * 1000 / entry.task.speed : 0
        // A task without its own budget must not reserve global capacity.
        if (taskMissing > 0.001) { next = Math.min(next, taskMissing); continue }
        const globalMissing = global.speed ? Math.max(0, quantum - global.tokens) * 1000 / global.speed : 0
        // Preserve the turn of the first task-ready waiter. Otherwise a stream
        // of smaller quanta can consume each refill and starve larger ones.
        if (globalMissing > 0.001) { next = Math.min(next, globalMissing); break }
        if (global.speed) global.tokens = Math.max(0, global.tokens - quantum)
        if (entry.task.speed) entry.task.tokens = Math.max(0, entry.task.tokens - quantum)
        entry.remaining -= quantum; progressed = true
        if (!entry.remaining) finish(entry)
        else { pending.splice(pending.indexOf(entry), 1); pending.push(entry) }
        // One quantum per eligible turn, including callers requesting multiple
        // quanta in a single take(). Segment waiters share their task bucket.
        break
      }
    } while (progressed && pending.length)
    if (pending.length && Number.isFinite(next)) timer = setTimeout(drain, Math.max(1, Math.ceil(next)))
  }
  return {
    createTask(maxSpeedBps = 0) {
      if (closed) throw cancelled()
      const task = bucket(rate(maxSpeedBps), now())
      task.closed = false
      task.quantum = Math.max(1, Math.floor(Math.min(65536, global.capacity, task.capacity)))
      tasks.add(task)
      return {
        get limited() { return Boolean(global.speed || task.speed) },
        get chunkSize() { return task.quantum },
        take(bytes, { signal } = {}) {
          if (closed || task.closed || signal?.aborted) return Promise.reject(cancelled())
          if (!Number.isSafeInteger(bytes) || bytes < 0) return Promise.reject(new ConductorError('E_TARGET', '限速字节预算无效'))
          if (!bytes || (!global.speed && !task.speed)) return Promise.resolve()
          if (pending.length >= 4096) return Promise.reject(new ConductorError('E_RESOURCE', '下载限速等待队列已满'))
          return new Promise((resolve, reject) => {
            const entry = { task, remaining: bytes, signal, resolve, reject }
            entry.abort = () => { finish(entry, cancelled()); drain() }
            pending.push(entry); signal?.addEventListener('abort', entry.abort, { once: true }); drain()
          })
        },
        close() { task.closed = true; tasks.delete(task); drain() },
      }
    },
    snapshot() { return { globalSpeedBps: global.speed, waiting: pending.length, tasks: tasks.size } },
    close() { closed = true; for (const task of tasks) task.closed = true; tasks.clear(); drain() },
  }
}
