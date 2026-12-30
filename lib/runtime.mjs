import { createHash } from 'node:crypto'
import { ConductorError } from './errors.mjs'
import { assertSafeDir } from './paths.mjs'
import { createWatchdog } from './watchdog.mjs'

import { TASK_STATES } from './task-state.mjs'
import { createTaskSnapshot, parseTaskSnapshot } from './task-snapshot.mjs'
export { TASK_STATES } from './task-state.mjs'
const TERMINAL = new Set(['completed', 'failed', 'cancelled'])
const OBSERVABLE_STOP = new Set([...TERMINAL, 'paused', 'interrupted', 'submission_unknown'])
const ACTIVE = new Set(['starting', 'downloading', 'verifying'])
function canonical(status) {
  const value = String(status || '').toLowerCase()
  return ({ error: 'failed', stopped: 'paused', active: 'downloading', seeding: 'downloading', fetching_metadata: 'starting', finalizing: 'verifying', waiting: 'queued' })[value] || (TASK_STATES.includes(value) ? value : 'downloading')
}
function number(value) { return typeof value === 'number' && Number.isFinite(value) ? value : null }
function cancelled() { return new ConductorError('E_CANCELLED', '下载已取消') }
function pause(ms, signal) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) { reject(cancelled()); return }
    const done = () => { signal?.removeEventListener('abort', abort); resolve() }
    const timer = setTimeout(done, ms)
    const abort = () => { clearTimeout(timer); signal?.removeEventListener('abort', abort); reject(cancelled()) }
    signal?.addEventListener('abort', abort, { once: true })
  })
}

/** One owner of task state, background execution, observation and queue leases. */
export function createDownloadRuntime({ checkpoints, restoreDirect, registry, queue, engines, cfg, watchdog: providedWatchdog, store, now = Date.now, closeObservers } = {}) {
  const jobs = new Map()
  const cleanups = new Set()
  let closed = false
  let disposal

  let taskStore
  let loaded = false
  let initialized = !store
  let initializing = Boolean(store)
  let revision = 0
  let dirty = false
  let scheduled = false
  let storageFailure
  let writes = Promise.resolve()
  function storageError(error) {
    if (error instanceof ConductorError && String(error.code).startsWith('E_STORAGE')) return error
    return new ConductorError('E_STORAGE', '任务账本持久化结果不确定，运行时已停止接收新操作', { cause: error })
  }
  function healthy() {
    if (closed) throw new ConductorError('E_CANCELLED', '下载运行时已关闭')
    if (storageFailure) throw storageFailure
  }
  function markDirty() {
    dirty = true
    if (!taskStore || initializing || scheduled) return
    scheduled = true
    queueMicrotask(() => { scheduled = false; void commit().catch(() => {}) })
  }
  function commit() {
    if (!taskStore || !loaded || initializing) return Promise.resolve()
    if (storageFailure) return Promise.reject(storageFailure)
    if (!dirty) return writes.then(() => { if (storageFailure) throw storageFailure })
    let snapshot
    try { snapshot = createTaskSnapshot(registry.list(), { revision: ++revision }) } catch (error) {
      storageFailure ||= storageError(error)
      return Promise.reject(storageFailure)
    }
    dirty = false
    const pending = writes.then(() => { if (storageFailure) throw storageFailure; return taskStore.save(snapshot) }).catch(error => { storageFailure ||= storageError(error); throw storageFailure })
    writes = pending.catch(() => {})
    return pending
  }
  function recoveredJob(record) {
    const job = { record, controller: new AbortController(), lease: null, settled: true, recovered: true, promise: Promise.resolve() }
    jobs.set(record.ref, job)
    return job
  }
  async function reconcile(record) {
    const job = recoveredJob(record)
    if (TERMINAL.has(record.task?.status)) return
    if (record.engineId === 'direct' && checkpoints && engines.direct?.capabilities?.resume && !record.nativeId) {
      try {
        job.checkpoint = checkpoints(record)
        const input = await job.checkpoint.restore()
        job.request = { engineId: 'direct', input }
        job.recovered = true
        captureMetrics(record, { bytesDone: record.task.bytesDone, bytesTotal: record.task.bytesTotal, progress: record.task.progress })
        if (record.task.status !== 'paused') job.autorun = true
        return
      } catch { /* No authenticated checkpoint: preserve legacy interruption handling. */ }
    }
    if (record.engineId !== 'motrix') {
      record.recovery = { needsConfirmation: true, reason: 'process_handle_lost' }
      transition(record, 'interrupted')
      return
    }
    if (!record.nativeId) {
      const unknown = record.task?.status === 'submission_unknown' || ['dispatching', 'unknown'].includes(record.submission?.phase)
      record.recovery = { needsConfirmation: true, reason: unknown ? 'submission_unconfirmed' : 'not_dispatched' }
      if (unknown) { job.lease = queue.adopt(record.engineId); if (record.submission) record.submission.phase = 'unknown' }
      transition(record, unknown ? 'submission_unknown' : 'interrupted')
      return
    }
    // Count external work before querying it, including debt above a lowered limit.
    job.lease = queue.adopt(record.engineId)
    try {
      const task = await engines.motrix.status(record.nativeId)
      if (closed) return
      record.recovery = { needsConfirmation: !task, reason: task ? 'native_reconnected' : 'native_gone' }
      if (task) await ingest(record, task)
      else { transition(record, 'interrupted'); release(job) }
    } catch (error) {
      record.recovery = { needsConfirmation: true, reason: 'native_status_unavailable' }
      transition(record, 'interrupted', { errorCode: error.code || 'E_ENGINE_UNAVAILABLE' })
    }
    if (!TERMINAL.has(record.task?.status) && record.task?.status !== 'paused') monitor(record)
  }
  async function initialize() {
    if (!store) return
    try {
      taskStore = await store
      if (!taskStore || typeof taskStore.load !== 'function' || typeof taskStore.save !== 'function' || typeof taskStore.close !== 'function') throw new ConductorError('E_STORAGE', '任务账本接口不完整')
      if (closed) return
      const snapshot = parseTaskSnapshot(await taskStore.load())
      if (closed) return
      revision = snapshot.revision
      registry.restore(snapshot)
      loaded = true
      registry.prune?.()
      for (const record of registry.list()) { if (closed) return; await reconcile(record) }
      if (closed) return
      initializing = false
      markDirty()
      await commit()
      initialized = true
      if (!closed) for (const job of jobs.values()) if (job.autorun) restartDirect(job)
    } catch (error) { storageFailure ||= storageError(error); throw storageFailure }
  }

  function jobFor(record) { return jobs.get(record.ref) }
  // Sampling provenance is process-local: recovered disk metrics are not new observations.
  function captureMetrics(record, task) {
    const sampled = record.metricSamples ||= {}
    const versions = record.metricVersions ||= {}
    for (const key of ['progress', 'bytesDone', 'bytesTotal', 'speedBps', 'etaSec']) {
      const value = number(task[key])
      if (value !== null && value >= 0) { sampled[key] = now(); versions[key] = (versions[key] || 0) + 1 }
    }
  }
  function measured(record, key) {
    const value = number(record.task?.[key])
    if (value === null || value < 0) return null
    return Object.hasOwn(record.metricSamples || {}, key) || TERMINAL.has(record.task?.status) ? value : null
  }
  function release(job) {
    if (!job?.lease) return
    const lease = job.lease
    job.lease = null
    lease.release()
  }
  function transition(record, state, patch = {}) {
    const previous = record.task || {}
    if (TERMINAL.has(previous.status) && state !== previous.status) return record
    const next = { ...previous, ...patch, status: state }
    if (TERMINAL.has(state) && record.recovery?.reason === 'direct_resuming') record.recovery = { needsConfirmation:false, reason:'' }
    if (TERMINAL.has(state)) { next.finishedAt ||= Date.now(); next.speedBps = 0; next.etaSec = null }
    else if (['paused', 'interrupted', 'submission_unknown'].includes(state)) { next.speedBps = 0; next.etaSec = null }
    registry.update(record.ref, next)
    if (previous.status !== state) record.history = [...(record.history || []), { status: state, at: record.updatedAt }].slice(-100)
    markDirty()
    return record
  }
  function applyTask(record, task) {
    if (!task) return record
    const state = canonical(task.status)
    captureMetrics(record, task)
    transition(record, state, task)
    if (TERMINAL.has(state) || state === 'paused') {
      release(jobFor(record))
      watchdog.stop(record.publicRef || record.ref, 'confirmed')
    }
    return record
  }
  function ingest(record, task) {
    if (record.engineId !== 'motrix' || !task || !(Number(task.bytesDone) > cfg.maxBytes)) return Promise.resolve(applyTask(record, task))
    const job = jobFor(record)
    if (job?.cleanupPromise) return job.cleanupPromise
    // A read becomes lifecycle-owned work before it can mutate the native task.
    const pending = Promise.resolve().then(() => closed ? record : cleanupOverLimit(record, task)).finally(() => {
      cleanups.delete(pending)
      if (job?.cleanupPromise === pending) job.cleanupPromise = null
    })
    cleanups.add(pending)
    if (job) job.cleanupPromise = pending
    return pending
  }
  async function cleanupOverLimit(record, task) {
    transition(record, 'verifying', task)
    try {
      await engines.motrix.control(record.nativeId, 'purge', { deleteFiles: true })
      const deadline = Date.now() + 5000
      for (;;) {
        const stopped = await engines.motrix.status(record.nativeId)
        if (!stopped || OBSERVABLE_STOP.has(canonical(stopped.status))) break
        if (Date.now() >= deadline) throw new ConductorError('E_IO', '超限清理后任务仍在运行')
        await pause(Math.min(cfg.pollMs || 250, 250))
      }
      transition(record, 'failed', { error: 'Motrix 任务超过上限 ' + cfg.maxBytes + ' 字节', errorCode: 'E_IO' })
      release(jobFor(record))
      watchdog.stop(record.publicRef || record.ref, 'confirmed')
    } catch (error) {
      transition(record, 'interrupted', { error: error.message, errorCode: error.code || 'E_IO' })
      monitor(record)
    }
    return record
  }
  const watchdog = providedWatchdog || createWatchdog({
    retainUncertain: true,
    pollMs: cfg.pollMs,
    status: nativeId => engines.motrix.status(nativeId),
    control: (nativeId, action, options) => engines.motrix.control(nativeId, action, options),
    update(ref, task) { const record = registry.get(ref); if (record) applyTask(record, task) },
    onGone(entry) {
      const record = registry.get(entry.ref)
      if (record) { transition(record, 'cancelled'); release(jobFor(record)) }
    },
    onLimit(entry, task, error) {
      const record = registry.get(entry.ref)
      if (record) transition(record, error?.info?.cleanup === 'failed' ? 'interrupted' : 'failed', { error: error.message, errorCode: error.code })
    },
    onError(entry, error) {
      const record = registry.get(entry.ref)
      if (record) transition(record, 'interrupted', { error: error.message, errorCode: error.code || 'E_ENGINE_UNAVAILABLE' })
    },
  })

  function capabilities(record) {
    const job = jobFor(record)
    const declared = engines[record.engineId]?.capabilities
    const native = Boolean(record.nativeId)
    const state = record.task?.status
    const motrix = record.engineId === 'motrix'
    const direct = record.engineId === 'direct' && !!job?.request
    const supports = action => declared ? declared[action] === true : motrix
    return {
      pause: supports('pause') && (direct ? ['starting','downloading'].includes(state) && !job.verifying : native && motrix && ACTIVE.has(state)),
      resume: (direct || native && motrix) && supports('resume') && state === 'paused',
      cancel: !TERMINAL.has(state) && !['interrupted', 'submission_unknown'].includes(state) && Boolean(job) && (state === 'queued' || !motrix || native),
      purge: native && motrix && supports('purge'),
      resume_from_break: Boolean(declared?.resumeFromBreak),
    }
  }
  function view(record) {
    const task = record.task || {}
    const caps = capabilities(record)
    return {
      task_ref: registry.publish(record.ref), engine: record.engineId, status: canonical(task.status),
      name: task.name || '', progress: record.engineId === 'direct' && !TERMINAL.has(task.status) && !(measured(record, 'bytesTotal') > 0) ? null : measured(record, 'progress'), bytes_done: measured(record, 'bytesDone'), bytes_total: measured(record, 'bytesTotal'),
      speed_bps: ACTIVE.has(task.status) ? measured(record, 'speedBps') : 0, eta_sec: ACTIVE.has(task.status) ? measured(record, 'etaSec') : null,
      save_dir: task.saveDir || record.saveDir, final_path: task.finalPath || '', files: task.files || (task.finalPath ? [task.finalPath] : []),
      error: task.error || '', error_code: task.errorCode || '', hint: task.hint || '',
      recovery: { needs_confirmation: record.recovery?.needsConfirmation === true, reason: record.recovery?.reason || '' },
      created_at: record.createdAt, updated_at: record.updatedAt || record.createdAt, finished_at: task.finishedAt || null,
      capabilities: caps, allowed_actions: Object.entries(caps).filter(([action, yes]) => action !== 'resume_from_break' && yes).map(([action]) => action),
    }
  }
  function result(record, timedOut = false) {
    const task = view(record)
    return { ok: true, task_ref: task.task_ref, engine: record.engineId, timed_out: timedOut, task, final_path: task.final_path, saved_to: task.save_dir }
  }
  function monitor(record) {
    const job = jobFor(record)
    if (!job?.lease || !record.nativeId || closed) return
    const ref = registry.publish(record.ref)
    watchdog.track({ ref, nativeId: record.nativeId, maxBytes: cfg.maxBytes, lease: { release() {
      if (TERMINAL.has(record.task?.status) || record.task?.status === 'paused') release(job)
    } } })
  }
  function restartDirect(job) {
    const record = job.record
    Object.assign(job, { controller: new AbortController(), intent: '', verifying: false, settled: false, outer: null, autorun: false })
    record.submission.phase = 'prepared'
    record.recovery = { needsConfirmation: false, reason: 'direct_resuming' }
    transition(record, 'queued', { error: '', errorCode: '', hint: '' })
    job.promise = execute(job,job.request)
  }
  async function execute(job, request) {
    const { record, controller } = job
    try {
      await commit()
      healthy()
      if (job.request) {
        if (assertSafeDir(request.input.saveDir, cfg).dir !== request.input.saveDir)
          throw new ConductorError('E_SAVE_DIR', '保存路径发生变化，已停止恢复')
        await job.checkpoint.prepare(request.input)
      }
      job.lease = await queue.acquire(record.engineId, { signal: controller.signal })
      if (controller.signal.aborted) throw cancelled()
      transition(record, 'starting')
      if (job.request) {
        if ((job.recovered || record.recovery?.reason === 'direct_resuming') && restoreDirect) {
          request.input = await restoreDirect(request.input)
          job.recovered = false
        }
        if (assertSafeDir(request.input.saveDir, cfg).dir !== request.input.saveDir) throw new ConductorError('E_SAVE_DIR', '下载目录已变化')
      }
      const extra = request.prepare ? await request.prepare(controller.signal) : {}
      if (controller.signal.aborted) throw cancelled()
      record.submission.phase = 'dispatching'
      markDirty()
      // An uncertain write here never admits the first engine side effect.
      await commit()
      healthy()
      if (controller.signal.aborted) throw cancelled()
      job.submitting = true
      job.dispatched = true
      const submitted = await engines[record.engineId].submit({ ...request.input, ...extra, checkpoint: job.checkpoint, signal: controller.signal,
        onProgress(progress) {
          if (closed || job.verifying || TERMINAL.has(record.task?.status)) return
          const bytesDone = number(progress?.bytesDone) ?? number(progress?.bytes)
          const bytesTotal = number(progress?.bytesTotal) ?? number(progress?.total)
          const patch = {}
          if (bytesDone !== null) patch.bytesDone = bytesDone
          if (bytesTotal !== null) patch.bytesTotal = bytesTotal
          if (!['direct', 'hf'].includes(record.engineId) && number(progress?.progress) !== null) patch.progress = progress.progress
          else if (bytesTotal > 0 && bytesDone !== null) patch.progress = Math.min(100, bytesDone / bytesTotal * 100)
          if (number(progress?.speedBps) !== null) patch.speedBps = progress.speedBps
          if (number(progress?.etaSec) !== null) patch.etaSec = progress.etaSec
          captureMetrics(record, patch)
          transition(record, 'downloading', patch)
        },
        async onPhase(state) {
          if (!['downloading', 'verifying'].includes(state)) return
          healthy()
          if (controller.signal.aborted) throw cancelled()
          if (job.verifying && state === 'downloading') return
          if (state === 'verifying') {
            job.verifying = true
            // Disarm before publication: a crash after linking must never republish.
            await job.checkpoint?.disarm()
          }
          transition(record, state)
          await commit()
          healthy()
          if (controller.signal.aborted) throw cancelled()
        },
        onSpawn(child) { job.pid = child.pid },
      })
      registry.bindNative(record.ref, submitted.nativeId)
      record.submission.phase = 'acknowledged'
      markDirty()
      await commit()
      if (record.engineId !== 'motrix' && (job.intent === 'cancel' || controller.signal.aborted)) {
        transition(record, closed ? 'interrupted' : 'cancelled', submitted.task || {})
        release(job)
        await commit()
        return
      }
      await ingest(record, submitted.task || { status: 'downloading' })
      if (record.engineId === 'motrix' && !TERMINAL.has(record.task.status) && record.task.status !== 'paused') monitor(record)
      await commit()
    } catch (error) {
      const unknown = record.engineId === 'motrix' && job.submitting && (error.code === 'E_SUBMISSION_UNKNOWN' || error.info?.submission === 'unknown' || error.info?.submission_unknown === true || error.info?.result_unknown === true)
      const uncertainWrite = record.engineId === 'motrix' && job.dispatched && String(error.code).startsWith('E_STORAGE')
      if (job.intent === 'pause' && job.request && !job.verifying) {
        transition(record, 'paused')
        release(job)
      } else if (unknown || uncertainWrite) {
        if (record.nativeId) {
          transition(record, 'interrupted', { error: error.message, errorCode: error.code || 'E_IO' })
          monitor(record)
        } else {
          record.submission.phase = 'unknown'
          record.recovery = { needsConfirmation: true, reason: 'submission_unconfirmed' }
          transition(record, 'submission_unknown', { error: error.message, errorCode: error.code, hint: error.hint || '' })
        }
      } else {
        if (record.submission.phase !== 'acknowledged') record.submission.phase = 'not_sent'
        transition(record, closed ? 'interrupted' : controller.signal.aborted ? 'cancelled' : 'failed', { error: error.message, errorCode: error.code || 'E_IO', hint: error.hint || '' })
        release(job)
      }
      await commit().catch(() => {})
    } finally {
      if (job.request && (TERMINAL.has(record.task?.status) ||
          (closed && Object.keys(request.input.headers || {}).length))) {
        await job.checkpoint?.clear().catch(() => {})
        job.request = null
      }
      job.submitting = false
      job.settled = true
      job.outer?.removeEventListener?.('abort', job.onAbort)
    }
  }
  async function submit(request, { owner, waitSeconds = 0, signal } = {}) {
    await ready
    healthy()
    if (signal?.aborted) throw cancelled()
    const record = registry.reserve(request.engineId, { ...request.meta, task: { status: 'queued', name: request.input.filename || request.input.target?.filename || '', saveDir: request.input.saveDir, progress: 0, bytesDone: 0, bytesTotal: null, speedBps: 0 } }, owner)
    record.history = [{ status: 'queued', at: record.createdAt }]
    record.submission = { idempotencyKey: request.input.idempotencyKey || 'runtime-' + record.ref.replace(':', '-'), phase: 'prepared' }
    if (taskStore) registry.publish(record.ref)
    markDirty()
    const controller = new AbortController()
    const job = { record, controller, lease: null, outer: signal, onAbort: () => controller.abort(), settled: false }
    if (checkpoints && record.engineId === 'direct' && engines.direct?.capabilities?.pause) {
      job.request = request
      job.checkpoint = checkpoints?.(record)
    }
    jobs.set(record.ref, job)
    signal?.addEventListener?.('abort', job.onAbort, { once: true })
    job.promise = execute(job, request)
    // Yield once to already-resolved adapters, without awaiting transfer I/O.
    await new Promise(resolve => setImmediate(resolve))
    await commit()
    registry.publish(record.ref)
    return observe(record, { waitSeconds, signal })
  }
  async function readNative(record) {
    if (closed || record.engineId !== 'motrix' || !record.nativeId || TERMINAL.has(record.task?.status)) return record
    if (jobFor(record)?.recovered && record.recovery?.needsConfirmation === true && record.recovery.reason === 'native_gone') return record
    try {
      const task = await engines.motrix.status(record.nativeId)
      if (closed) return record
      if (task) await ingest(record, task)
      else { transition(record, 'cancelled'); release(jobFor(record)); watchdog.stop(record.publicRef || record.ref, 'gone') }
    } catch (error) {
      if (closed) return record
      transition(record, 'interrupted', { error: error.message, errorCode: error.code || 'E_ENGINE_UNAVAILABLE' })
    }
    return record
  }
  function refresh(record) {
    const job = jobFor(record)
    if (job?.refreshPromise) return job.refreshPromise
    const pending = readNative(record).finally(() => { if (job?.refreshPromise === pending) job.refreshPromise = null })
    if (job) job.refreshPromise = pending
    return pending
  }
  async function observe(record, { waitSeconds = 0, signal, refreshFirst = false } = {}) {
    const deadline = Date.now() + Math.max(0, waitSeconds) * 1000
    if (refreshFirst || waitSeconds > 0) {
      void refresh(record).catch(() => {})
      await new Promise(resolve => setImmediate(resolve))
    }
    while (waitSeconds > 0 && !OBSERVABLE_STOP.has(record.task?.status)) {
      void refresh(record).catch(() => {})
      if (OBSERVABLE_STOP.has(record.task?.status)) break
      const remaining = deadline - Date.now()
      if (remaining <= 0) return result(record, true)
      await pause(Math.min(cfg.pollMs || 100, remaining), signal)
    }
    await commit()
    return result(record)
  }
  async function status(ref, { owner, waitSeconds = 0, signal } = {}) {
    await ready
    const record = registry.mustGetOwned(ref, owner)
    if (closed) return result(record)
    healthy()
    return observe(record, { waitSeconds, signal, refreshFirst: true })
  }
  async function confirmStopped(record, action, signal) {
    const engine = engines[record.engineId]
    if (action === 'pause' && typeof engine.waitForPaused === 'function') {
      const task = await engine.waitForPaused(record.nativeId, { signal })
      applyTask(record, task)
      return
    }
    const deadline = Date.now() + 5000
    for (;;) {
      const task = await engine.status(record.nativeId)
      if (!task) { transition(record, 'cancelled'); release(jobFor(record)); return }
      const state = canonical(task.status)
      if (TERMINAL.has(state) || state === 'paused') {
        applyTask(record, action === 'pause' || state === 'completed' ? task : { ...task, status: 'cancelled' })
        return
      }
      if (Date.now() >= deadline) throw new ConductorError('E_ENGINE_REJECTED', '停止确认超时：任务仍在运行')
      await pause(Math.min(cfg.pollMs || 250, 250), signal)
    }
  }
  async function performControl(record, action, { confirm, signal } = {}) {
    healthy()
    if (!['pause', 'resume', 'cancel', 'purge'].includes(action)) throw new ConductorError('E_UNSUPPORTED', '未知任务操作')
    if (action === 'purge' && confirm !== true) throw new ConductorError('E_NEED_INPUT', 'purge 会删除文件，需要 confirm:true')
    const job = jobFor(record)
    const state = record.task?.status
    if (action === 'cancel' && state === 'cancelled') return result(record)
    if (!capabilities(record)[action]) throw new ConductorError('E_UNSUPPORTED', '当前任务不支持此操作')
    if (record.engineId === 'direct' && job.request) {
      if (action === 'resume') {
        restartDirect(job)
      } else if (action === 'cancel' && state === 'paused') {
        await job.checkpoint?.disarm()
        transition(record, 'cancelled')
        await job.checkpoint?.clear().catch(() => {})
        job.request = null
      } else {
        job.intent = action
        job.controller.abort()
        await job.promise
      }
      return result(record)
    }
    if (action === 'cancel' && ((state === 'queued' && !record.nativeId) || record.engineId !== 'motrix')) {
      job.intent = 'cancel'
      job.controller.abort()
      await job.promise
    } else if (action === 'resume') {
      job.lease = await queue.acquire(record.engineId, { signal, timeoutMs: 0 })
      let invoked = false
      try {
        healthy()
        const previousMetricVersions = { ...record.metricVersions }
        invoked = true
        await engines[record.engineId].control(record.nativeId, action, { deleteFiles: false })
        // A resumed transfer starts a new speed epoch; preserve any real event
        // captured during this acknowledgement, even within the same millisecond.
        for (const key of ['speedBps', 'etaSec']) {
          if (record.metricVersions?.[key] === previousMetricVersions[key]) delete record.metricSamples?.[key]
        }
        transition(record, 'downloading', { error: '', errorCode: '' })
        monitor(record)
      } catch (error) {
        if (!invoked || error.code === 'E_ENGINE_REJECTED' || error.code === 'E_UNSUPPORTED') release(job)
        else {
          transition(record, 'interrupted', { error: error.message, errorCode: error.code || 'E_IO' })
          monitor(record)
        }
        throw error
      }
    } else {
      try {
        await engines[record.engineId].control(record.nativeId, action, { deleteFiles: action === 'purge' })
        await confirmStopped(record, action, signal)
        watchdog.stop(record.publicRef || record.ref, 'confirmed')
      } catch (error) {
        transition(record, 'interrupted', { error: error.message, errorCode: error.code || 'E_IO' })
        throw error
      }
    }
    return result(record)
  }
  async function control(ref, action, options = {}) {
    await ready
    healthy()
    const record = registry.mustGetOwned(ref, options.owner)
    const job = jobFor(record)
    if (!job) throw new ConductorError('E_UNSUPPORTED', '此任务没有活动运行句柄')
    const next = (job.controlPromise || Promise.resolve()).catch(() => {}).then(() => performControl(record, String(action || '').toLowerCase(), options))
    job.controlPromise = next
    const answer = await next
    await commit()
    return { ...answer, action: String(action || '').toLowerCase() }
  }
  function selection({ owner, engine, status: wanted, from, until, q = '', status_group = '', sort = 'created_desc' } = {}) {
    healthy()
    if (!initialized) throw new ConductorError('E_STORAGE_NOT_READY', '任务账本尚未完成加载恢复')
    if (!owner) throw new ConductorError('E_AUTH', '缺少任务所属会话')
    if (engine && !Object.hasOwn(engines, engine)) throw new ConductorError('E_TARGET', '无效引擎筛选')
    const states = wanted === undefined || wanted === '' ? [] : Array.isArray(wanted) ? [...new Set(wanted)] : [wanted]
    if (states.some(value => !TASK_STATES.includes(value))) throw new ConductorError('E_TARGET', '无效状态筛选')
    const time = value => value === undefined || value === '' ? null : typeof value === 'number' ? value : Date.parse(value)
    const after = time(from); const before = time(until)
    if ((after !== null && !Number.isFinite(after)) || (before !== null && !Number.isFinite(before)) || (after !== null && before !== null && after > before)) throw new ConductorError('E_TARGET', '无效时间筛选')
    if (typeof q !== 'string' || q.length > 256 || !['', 'active', 'history', 'attention'].includes(status_group) || !['created_desc', 'name_asc', 'size_desc'].includes(sort)) throw new ConductorError('E_TARGET', '无效搜索、分组或排序条件')
    const query = q.trim().toLocaleLowerCase()
    const groups = { active: ['queued', 'starting', 'downloading', 'verifying', 'paused'], history: ['completed', 'failed', 'cancelled'], attention: ['failed', 'interrupted', 'submission_unknown'] }
    const signature = createHash('sha256').update(JSON.stringify([owner, engine || '', [...states].sort(), after, before, query, status_group, sort])).digest('hex')
    const records = registry.list().filter(record => (!query || String(record.task?.name || '').toLocaleLowerCase().includes(query)) && (!status_group || groups[status_group].includes(record.task?.status)) && (owner === '*' || record.owner === owner) && (!engine || record.engineId === engine) && (!states.length || states.includes(record.task?.status)) && (after === null || record.createdAt >= after) && (before === null || record.createdAt <= before))
    return { records, signature }
  }
  function list({ cursor, limit = 50, ...filters } = {}) {
    const { records, signature } = selection(filters)
    const size = Math.min(100, Math.max(1, Math.floor(Number(limit) || 50)))
    let marker
    if (cursor) {
      try { if (String(cursor).length > 2048) throw new Error(); marker = JSON.parse(Buffer.from(cursor, 'base64url')); if (marker.signature !== signature || !Number.isFinite(marker.at) || typeof marker.ref !== 'string') throw new Error() }
      catch { throw new ConductorError('E_TARGET', '分页游标不匹配筛选条件') }
    }
    const sort = filters.sort || 'created_desc'
    const value = task => sort === 'name_asc' ? String(task.name || '').toLocaleLowerCase() : sort === 'size_desc' ? task.bytes_total ?? -1 : task.created_at
    const compare = (a, b) => (sort === 'name_asc' ? value(a).localeCompare(value(b)) : value(b) - value(a)) || b.task_ref.localeCompare(a.task_ref)
    const tasks = records.map(view).sort(compare)
    const stats = { by_status: Object.fromEntries(TASK_STATES.map(state => [state, 0])), by_engine: Object.fromEntries(Object.keys(engines).map(id => [id, 0])), speed_bps: 0 }
    for (const task of tasks) { stats.by_status[task.status]++; stats.by_engine[task.engine]++; if (ACTIVE.has(task.status)) stats.speed_bps += task.speed_bps || 0 }
    stats.recent_failures = tasks.filter(task => task.status === 'failed').sort((a, b) => (b.finished_at || b.updated_at) - (a.finished_at || a.updated_at)).slice(0, 5)
    if (marker && ((sort === 'name_asc' && typeof marker.value !== 'string') || (sort !== 'name_asc' && !Number.isFinite(marker.value ?? marker.at)))) throw new ConductorError('E_TARGET', '分页游标无效')
    const eligible = marker ? tasks.filter(task => {
      const order = sort === 'name_asc' ? value(task).localeCompare(marker.value) : (marker.value ?? marker.at) - value(task)
      return order > 0 || (order === 0 && task.task_ref.localeCompare(marker.ref) < 0)
    }) : tasks
    const page = eligible.slice(0, size)
    const last = page.at(-1)
    return { ok: true, tasks: page, total: tasks.length, stats, next_cursor: eligible.length > size ? Buffer.from(JSON.stringify({ signature, at: last.created_at, value: value(last), ref: last.task_ref })).toString('base64url') : null }
  }
  function overview(filters = {}) {
    const { records } = selection(filters)
    const tasks = records.map(view)
    const counts = { total: records.length, active: 0, queued: 0, completed: 0, by_status: Object.fromEntries(TASK_STATES.map(state => [state, 0])), by_engine: Object.fromEntries(Object.keys(engines).map(id => [id, 0])) }
    let sampled = 0; let speed = 0; let oldest = null; let stale = 0
    const at = now()
    for (let index = 0; index < tasks.length; index++) {
      const task = tasks[index]; const record = records[index]
      counts.by_status[task.status]++; counts.by_engine[task.engine]++
      if (task.status === 'queued') counts.queued++
      if (task.status === 'completed') counts.completed++
      if (!ACTIVE.has(task.status)) continue
      counts.active++
      const sampledAt = record.metricSamples?.speedBps
      if (task.speed_bps === null || !Number.isFinite(sampledAt)) continue
      sampled++; speed += task.speed_bps; oldest = oldest === null ? sampledAt : Math.min(oldest, sampledAt)
      if (at - sampledAt > 5000) stale++
    }
    return {
      counts,
      transfer: { scope: 'filtered_tasks', source: 'task_cache', speed_bps: !counts.active || sampled ? speed : null, availability: !counts.active ? 'not_applicable' : !sampled ? 'not_collected' : sampled === counts.active ? 'complete' : 'partial', as_of: oldest, active_tasks: counts.active, sampled_tasks: sampled, unknown_tasks: counts.active - sampled, stale_tasks: stale },
      recent_failures: tasks.filter(task => task.status === 'failed').sort((a, b) => (b.finished_at || b.updated_at) - (a.finished_at || a.updated_at)).slice(0, 5),
    }
  }
  function dispose() {
    if (disposal) return disposal
    closed = true
    const observing = closeObservers?.()
    let engineClosing
    try { engineClosing = engines.direct?.close?.() } catch (error) { engineClosing = Promise.reject(error) }
    const engineClosed = Promise.resolve(engineClosing).then(() => null, error => error)
    for (const job of jobs.values()) {
      if (!job.settled) job.controller.abort()
      if (!TERMINAL.has(job.record.task?.status) && !['paused', 'submission_unknown'].includes(job.record.task?.status)) transition(job.record, 'interrupted')
    }
    const watching = watchdog.closeAll()
    queue.dispose?.()
    disposal = (async () => {
      let failure
      try { await ready } catch (error) { failure = error }
      failure ||= await engineClosed
      // Join workers and destructive cleanups, but never an unbounded pure read.
      // Read results arriving after close are ignored before they can mutate.
      await Promise.allSettled([...jobs.values()].flatMap(job => [job.promise, job.controlPromise].filter(Boolean)))
      await Promise.allSettled([watching, observing, ...cleanups].filter(Boolean))
      if (taskStore && loaded && !initializing) {
        markDirty()
        try { await commit() } catch (error) { failure ||= error }
      }
      await writes
      if (taskStore) { try { await taskStore.close() } catch (error) { failure ||= storageError(error) } }
      if (storageFailure || failure) throw storageFailure || failure
    })()
    return disposal
  }
  const ready = initialize()
  void ready.catch(() => {})
  return { ready, submit, status, list, overview, control, dispose, watchdog, view }
}
