import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { setTimeout as delay } from 'node:timers/promises'
import { createDownloadRuntime } from '../lib/runtime.mjs'
import { createTaskRegistry } from '../registry/tasks.mjs'
import { createEngineQueue } from '../lib/engine-queue.mjs'
import { createTaskSnapshot, emptyTaskSnapshot } from '../lib/task-snapshot.mjs'
import { openTaskStore } from '../lib/task-store.mjs'
import { ConductorError } from '../lib/errors.mjs'

const ids = ['motrix', 'direct', 'ytdlp', 'hf']
const owner = 's:recover-owner'
const roots = []
function temp() { const root = fs.mkdtempSync(path.join(os.tmpdir(), 'nexus-recovery-')); roots.push(root); return root }
function gate() { let resolve; const promise = new Promise(r => { resolve = r }); return { promise, resolve } }
async function until(predicate, ms = 1500) { const end = Date.now() + ms; while (!predicate() && Date.now() < end) await delay(5); assert.ok(predicate(), 'condition must become true') }
function record(engine, status, { nativeId = null, phase = 'prepared', id = 'saved', at = Date.now(), finishedAt = null } = {}) {
  return { ref: engine + ':' + id, publicRef: engine + ':' + id, engineId: engine, nativeId, owner, createdAt: at, updatedAt: at, sequence: 1, saveDir: 'C:/Downloads', task: { status, progress: 25, bytesDone: 5, bytesTotal: 20, speedBps: 2, etaSec: 5, name: 'owned.bin', files: [], finishedAt }, history: [{ status, at }], submission: { idempotencyKey: 'intent-' + id, phase } }
}
function memory(value = emptyTaskSnapshot(), hooks = {}) {
  const store = { backend: 'host', value: structuredClone(value), saves: [], closes: 0,
    async load() { return hooks.load ? hooks.load() : structuredClone(store.value) },
    async save(next) { store.saves.push(structuredClone(next)); await hooks.save?.(next); store.value = structuredClone(next) },
    async close() { store.closes++; await hooks.close?.() },
  }
  return store
}
function fake(extra = {}) { return { capabilities: { pause: true, resume: true, cancel: true, purge: true, resumeFromBreak: false }, async status() { return { status: 'downloading', bytesDone: 5 } }, async list() { throw new Error('global adoption is forbidden') }, async control() { throw new Error('unexpected engine control') }, async submit() { throw new Error('unexpected engine submission') }, ...extra } }
function setup({ records = [], store, motrix, engines: supplied, cfg = {}, queue } = {}) {
  const engines = Object.fromEntries(ids.map(id => [id, fake()]))
  if (motrix) engines.motrix = motrix
  Object.assign(engines, supplied)
  const registry = createTaskRegistry()
  const q = queue || createEngineQueue({ limits: Object.fromEntries(ids.map(id => [id, { concurrency: 1, queue: 8, waitMs: 3000 }])) })
  const s = store || memory(createTaskSnapshot(records))
  const runtime = createDownloadRuntime({ registry, queue: q, engines, cfg: { maxBytes: 100, pollMs: 10000, ...cfg }, store: s })
  return { runtime, registry, queue: q, store: s, engines }
}
function ready(runtime) { assert.equal(typeof runtime.ready?.then, 'function', 'runtime must expose the persistent load/reconcile barrier'); return runtime.ready }
function request(engine = 'motrix') { return { engineId: engine, input: { target: { url: 'https://example.com/a.bin?token=RAW_URL_SECRET' }, headers: { authorization: 'Bearer RAW_HEADER_SECRET' }, saveDir: 'C:/Downloads', filename: 'a.bin', idempotencyKey: 'new-intent' }, meta: { saveDir: 'C:/Downloads', url: 'https://example.com/a.bin?token=RAW_URL_SECRET' } } }
async function close(runtime) { await runtime.dispose().catch(() => {}) }

for (const count of [1, 3]) test('recovered lease debt ' + count + ' blocks fresh FIFO work until actual capacity is available', async () => {
  const q = createEngineQueue({ limits: { motrix: { concurrency: 1, queue: 8, waitMs: 1000 } } })
  try {
    assert.equal(typeof q.adopt, 'function', 'recovery must count already-running owned tasks without awaiting free capacity')
    const held = Array.from({ length: count }, () => q.adopt('motrix'))
    let granted = false
    const pending = q.acquire('motrix').then(lease => { granted = true; return lease })
    assert.equal(q.stats().motrix.active, count)
    for (let index = 0; index < held.length; index++) {
      held[index].release(); held[index].release()
      await delay(0)
      assert.equal(granted, index === held.length - 1)
      assert.equal(q.stats().motrix.active, Math.max(1, count - index - 1))
    }
    const fresh = await pending
    fresh.release()
    assert.equal(q.stats().motrix.active, 0)
  } finally { q.dispose() }
})

test('load barrier blocks engine work and restores history before admitting a new request', async () => {
  const load = gate(); let calls = 0
  const store = memory(emptyTaskSnapshot(), { load: () => load.promise })
  const { runtime, registry } = setup({ store, motrix: fake({ async submit() { calls++; return { nativeId: 'new-native', task: { status: 'completed' } } } }) })
  let pending
  try {
    ready(runtime)
    pending = runtime.submit(request(), { owner })
    await delay(15)
    assert.equal(calls, 0)
    assert.equal(registry.size(), 0)
    load.resolve(createTaskSnapshot([record('direct', 'completed')]))
    await runtime.ready; const result = await pending
    assert.equal(calls, 1)
    assert.ok(registry.get('direct:saved'))
    assert.equal(result.task.status, 'completed')
  } finally { load.resolve(emptyTaskSnapshot()); await pending?.catch(() => {}); await close(runtime) }
})

test('restored completed history keeps canonical/public/native aliases and Session ownership', async () => {
  let calls = 0
  const saved = record('motrix', 'completed', { nativeId: 'native-old', phase: 'acknowledged' })
  saved.publicRef = 'motrix:native-old'
  const { runtime, registry } = setup({ records: [saved], motrix: fake({ async status() { calls++; throw new Error('terminal must not be queried') } }) })
  try {
    await ready(runtime)
    assert.equal((await runtime.status(saved.ref, { owner })).task_ref, saved.publicRef)
    assert.equal((await runtime.status(saved.publicRef, { owner })).task.status, 'completed')
    await assert.rejects(runtime.status(saved.ref, { owner: 's:foreign' }), error => error.code === 'E_NOT_FOUND')
    await assert.rejects(runtime.control(saved.publicRef, 'purge', { owner: 's:foreign', confirm: true }), error => error.code === 'E_NOT_FOUND')
    assert.equal(registry.get(saved.ref), registry.get(saved.publicRef))
    assert.equal(calls, 0)
  } finally { await close(runtime) }
})

for (const engine of ['direct', 'ytdlp', 'hf']) test(engine + ' lost process/HTTP handle becomes interrupted without a fresh side effect', async () => {
  let touched = 0
  const bad = async () => { touched++; throw new Error('old process must not be adopted') }
  const { runtime } = setup({ records: [record(engine, 'downloading', { nativeId: 'old-process', phase: 'acknowledged' })], engines: { [engine]: fake({ submit: bad, status: bad, control: bad, list: bad }) } })
  try {
    await ready(runtime)
    const result = await runtime.status(engine + ':saved', { owner })
    assert.equal(result.task.status, 'interrupted')
    assert.equal(result.task.capabilities.resume, false)
    assert.equal(result.task.capabilities.cancel, false)
    assert.equal(result.task.recovery.needs_confirmation, true)
    await assert.rejects(runtime.control(engine + ':saved', 'resume', { owner }), error => error.code === 'E_UNSUPPORTED')
    assert.equal(touched, 0)
  } finally { await close(runtime) }
})

for (const phase of ['prepared', 'not_sent', 'dispatching', 'unknown']) test('Motrix lost acknowledgement recovery preserves ' + phase + ' without global adoption or resubmission', async () => {
  let touched = 0
  const bad = async () => { touched++; throw new Error('no reliable native identity') }
  const { runtime, store } = setup({ records: [record('motrix', phase === 'unknown' ? 'submission_unknown' : 'starting', { phase })], motrix: fake({ submit: bad, status: bad, control: bad, list: bad }) })
  try {
    await ready(runtime)
    const result = await runtime.status('motrix:saved', { owner })
    assert.equal(result.task.status, ['dispatching', 'unknown'].includes(phase) ? 'submission_unknown' : 'interrupted')
    assert.equal(result.task.recovery.needs_confirmation, true)
    assert.equal(result.task.capabilities.resume, false)
    assert.equal(store.value.records[0].native_id, null)
    assert.equal(touched, 0)
  } finally { await close(runtime) }
})

test('owned Motrix native task reconnects, continues strict monitoring and releases only on confirmed completion', async () => {
  const queries = []; let native = { status: 'downloading', bytesDone: 5 }
  const { runtime, queue, store } = setup({ records: [record('motrix', 'downloading', { nativeId: 'owned-native', phase: 'acknowledged' })], motrix: fake({ async status(id) { queries.push(id); return native } }) })
  try {
    await ready(runtime)
    assert.deepEqual(queries, ['owned-native'])
    assert.equal(queue.stats().motrix.active, 1)
    assert.equal(runtime.watchdog.has('motrix:saved'), true)
    native = { status: 'completed', bytesDone: 20, finalPath: 'C:/Downloads/owned.bin' }
    assert.equal((await runtime.status('motrix:saved', { owner })).task.status, 'completed')
    assert.equal(queue.stats().motrix.active, 0)
    assert.equal(store.value.records[0].task.status, 'completed')
    assert.ok(queries.every(id => id === 'owned-native'))
  } finally { await close(runtime) }
})

test('restored paused Motrix task resumes only after one explicit request', async () => {
  let state = 'paused'; const controls = []
  const { runtime, queue } = setup({ records: [record('motrix', 'paused', { nativeId: 'owned-native', phase: 'acknowledged' })], motrix: fake({ async status() { return { status: state } }, async control(id, action) { controls.push([id, action]); state = 'downloading' } }) })
  try {
    await ready(runtime)
    assert.equal(queue.stats().motrix.active, 0)
    assert.deepEqual(controls, [])
    assert.equal((await runtime.control('motrix:saved', 'resume', { owner })).task.status, 'downloading')
    assert.deepEqual(controls, [['owned-native', 'resume']])
    assert.equal(queue.stats().motrix.active, 1)
    state = 'completed'; await runtime.status('motrix:saved', { owner })
    assert.equal(queue.stats().motrix.active, 0)
  } finally { await close(runtime) }
})

for (const absent of [true, false]) test('Motrix recovery ' + (absent ? 'proves native disappearance' : 'retains uncertainty and capacity after RPC failure'), async () => {
  let healthy = false, submissions = 0
  const { runtime, queue } = setup({ records: [record('motrix', 'downloading', { nativeId: 'owned-native', phase: 'acknowledged' })], motrix: fake({
    async status() { if (healthy) return { status: 'completed' }; if (absent) return null; throw new ConductorError('E_ENGINE_UNAVAILABLE', 'offline') },
    async submit() { submissions++; throw new Error('recovery must never resubmit') },
  }) })
  try {
    await ready(runtime)
    assert.equal(queue.stats().motrix.active, absent ? 0 : 1)
    const result = await runtime.status('motrix:saved', { owner })
    // The task requirement treats recovery-time disappearance as unconfirmed history, not a confirmed cancellation.
    assert.equal(result.task.status, 'interrupted')
    assert.deepEqual(result.task.recovery, { needs_confirmation: true, reason: absent ? 'native_gone' : 'native_status_unavailable' })
    if (!absent) {
      assert.equal(runtime.watchdog.has('motrix:saved'), true)
      healthy = true; await runtime.status('motrix:saved', { owner })
      assert.equal(queue.stats().motrix.active, 0)
    } else assert.equal(runtime.watchdog.has('motrix:saved'), false)
    assert.equal(submissions, 0)
  } finally { await close(runtime) }
})

test('confirmed missing recovered Motrix history stays pending confirmation across durable reloads without resubmission', async () => {
  const directory = temp(), saved = record('motrix', 'downloading', { nativeId: 'owned-missing-native', phase: 'acknowledged' })
  saved.publicRef = 'motrix:owned-missing-native'
  const initial = await openTaskStore({ directory })
  await initial.load(); await initial.save(createTaskSnapshot([saved], { revision: 5 })); await initial.close()
  const queries = []; let submissions = 0, controls = 0, globalLists = 0, adoptions = 0, releases = 0
  const motrix = fake({
    async status(id) { queries.push(id); return null },
    async submit() { submissions++; throw new Error('missing historical tasks must not be resubmitted') },
    async control() { controls++; throw new Error('missing historical tasks must not be mutated') },
    async list() { globalLists++; throw new Error('recovery must query only its recorded native ID') },
  })
  for (const reload of [1, 2]) {
    const store = await openTaskStore({ directory })
    const q = createEngineQueue({ limits: { motrix: { concurrency: 1, queue: 8, waitMs: 1000 } } })
    const adopt = q.adopt.bind(q)
    q.adopt = id => { adoptions++; const lease = adopt(id); return { release() { releases++; lease.release() } } }
    const { runtime, registry } = setup({ store, motrix, queue: q })
    try {
      await ready(runtime)
      const persisted = JSON.parse(fs.readFileSync(path.join(directory, 'tasks.v1.json'), 'utf8')).records[0]
      assert.equal(persisted.task.status, 'interrupted')
      assert.deepEqual(persisted.recovery, { needs_confirmation: true, reason: 'native_gone' })
      assert.equal(persisted.native_id, saved.nativeId); assert.equal(persisted.owner, owner)
      assert.equal(persisted.ref, saved.ref); assert.equal(persisted.task_ref, saved.publicRef)
      for (const ref of [saved.ref, saved.publicRef]) {
        const result = await runtime.status(ref, { owner })
        assert.equal(result.task_ref, saved.publicRef); assert.equal(result.task.status, 'interrupted')
        assert.deepEqual(result.task.recovery, { needs_confirmation: true, reason: 'native_gone' })
        assert.equal(result.task.capabilities.cancel, false); assert.equal(result.task.capabilities.resume, false)
        assert.equal(result.task.finished_at, null)
      }
      assert.equal(registry.get(saved.ref), registry.get(saved.publicRef))
      await assert.rejects(runtime.status(saved.publicRef, { owner: 's:foreign' }), error => error.code === 'E_NOT_FOUND')
      await assert.rejects(runtime.control(saved.ref, 'purge', { owner: 's:foreign', confirm: true }), error => error.code === 'E_NOT_FOUND')
      assert.equal(runtime.watchdog.has(saved.publicRef), false)
      assert.equal(q.stats().motrix.active, 0); assert.equal(adoptions, reload); assert.equal(releases, reload)
      const reusable = await q.acquire('motrix', { timeoutMs: 0 })
      assert.equal(q.stats().motrix.active, 1); reusable.release(); assert.equal(q.stats().motrix.active, 0)
      assert.deepEqual(queries, Array(reload).fill(saved.nativeId))
      assert.deepEqual({ submissions, controls, globalLists }, { submissions: 0, controls: 0, globalLists: 0 })
      const disposal = runtime.dispose(); assert.strictEqual(runtime.dispose(), disposal); await disposal
      assert.equal(releases, reload, 'disposal must not release the already-reconciled lease twice')
      const final = JSON.parse(fs.readFileSync(path.join(directory, 'tasks.v1.json'), 'utf8')).records[0]
      assert.equal(final.task.status, 'interrupted')
      assert.deepEqual(final.recovery, { needs_confirmation: true, reason: 'native_gone' })
    } finally { await close(runtime) }
  }
})

test('recovery checks byte limit even for an immediately completed native task and purges only the owned ID', async () => {
  const controls = []; let exists = true
  const { runtime, queue } = setup({ records: [record('motrix', 'downloading', { nativeId: 'owned-native', phase: 'acknowledged' })], cfg: { maxBytes: 10 }, motrix: fake({ async status() { return exists ? { status: 'completed', bytesDone: 20 } : null }, async control(id, action, options) { controls.push([id, action, options]); exists = false } }) })
  try {
    await ready(runtime)
    assert.equal((await runtime.status('motrix:saved', { owner })).task.status, 'failed')
    assert.deepEqual(controls, [['owned-native', 'purge', { deleteFiles: true }]])
    assert.equal(queue.stats().motrix.active, 0)
  } finally { await close(runtime) }
})

test('recovery above a reduced concurrency limit stays ready and keeps new submission queued', async () => {
  const states = new Map([['n1', 'downloading'], ['n2', 'downloading'], ['n3', 'downloading']]); let calls = 0
  const records = [...states.keys()].map((nativeId, index) => ({ ...record('motrix', 'downloading', { id: 'old' + index, nativeId, phase: 'acknowledged' }), sequence: index + 1 }))
  const { runtime, queue } = setup({ records, motrix: fake({ async status(id) { return { status: states.get(id) || 'completed' } }, async submit() { calls++; return { nativeId: 'new-native', task: { status: 'completed' } } } }) })
  try {
    await ready(runtime)
    assert.equal(queue.stats().motrix.active, 3)
    const pending = await runtime.submit(request(), { owner })
    assert.equal(pending.task.status, 'queued')
    for (let index = 0; index < 3; index++) {
      states.set('n' + (index + 1), 'completed')
      await runtime.status('motrix:old' + index, { owner })
      if (index < 2) { assert.equal(calls, 0); assert.equal(queue.stats().motrix.active, 2 - index) }
    }
    await until(() => calls === 1)
    assert.equal((await runtime.status(pending.task_ref, { owner })).task.status, 'completed')
    assert.equal(queue.stats().motrix.active, 0)
  } finally { await close(runtime) }
})

test('durable dispatch intent is acknowledged before the first MDXP side effect and secrets stay in memory', async () => {
  const ack = gate(); let attempted = false; let calls = 0
  const store = memory(emptyTaskSnapshot(), { async save(snapshot) { if (snapshot.records[0]?.intent?.phase === 'dispatching') { attempted = true; await ack.promise } } })
  const { runtime } = setup({ store, motrix: fake({ async submit() {
    calls++
    assert.equal(store.value.records[0].intent.phase, 'dispatching')
    assert.match(store.value.records[0].task_ref, /^motrix:/)
    throw new ConductorError('E_ENGINE_UNAVAILABLE', 'RAW_ERROR_SECRET', { info: { submission: 'unknown' } })
  } }) })
  let pending
  try {
    await ready(runtime); pending = runtime.submit(request(), { owner })
    await until(() => attempted)
    assert.equal(calls, 0)
    ack.resolve(); const result = await pending
    await until(() => store.value.records[0]?.task.status === 'submission_unknown')
    assert.equal((await runtime.status(result.task_ref, { owner })).task.status, 'submission_unknown')
    assert.equal(calls, 1)
    assert.equal(store.value.records[0].intent.phase, 'unknown')
    assert.doesNotMatch(JSON.stringify(store.value), /RAW_URL_SECRET|RAW_HEADER_SECRET|RAW_ERROR_SECRET|https:\/\//)
  } finally { ack.resolve(); await pending?.catch(() => {}); await close(runtime) }
})

for (const failPhase of ['dispatching', 'acknowledged']) test('unknown durable ' + failPhase + ' result quarantines admission without resubmitting', async () => {
  let calls = 0
  const store = memory(emptyTaskSnapshot(), { async save(snapshot) { if (snapshot.records[0]?.intent?.phase === failPhase) throw new ConductorError('E_STORAGE', 'lost durable acknowledgement') } })
  const { runtime, queue } = setup({ store, motrix: fake({ async submit() { calls++; return { nativeId: 'owned-native', task: { status: 'downloading' } } } }) })
  try {
    await ready(runtime)
    await assert.rejects(runtime.submit(request(), { owner }), error => error.code === 'E_STORAGE')
    assert.equal(calls, failPhase === 'dispatching' ? 0 : 1)
    await assert.rejects(runtime.submit(request(), { owner }), error => error.code === 'E_STORAGE')
    assert.equal(calls, failPhase === 'dispatching' ? 0 : 1)
    assert.equal(queue.stats().motrix?.active || 0, failPhase === 'dispatching' ? 0 : 1)
    await assert.rejects(runtime.dispose(), error => error.code === 'E_STORAGE')
    assert.equal(store.closes, 1)
  } finally { await close(runtime) }
})

test('dispose during a pending load joins close and never overwrites or publishes an empty registry', async () => {
  const load = gate(); const original = createTaskSnapshot([record('direct', 'completed')])
  const store = memory(original, { load: () => load.promise })
  const { runtime, registry } = setup({ store })
  try {
    ready(runtime)
    const disposing = runtime.dispose()
    assert.equal(runtime.dispose(), disposing)
    load.resolve(original)
    await disposing
    assert.equal(registry.size(), 0)
    assert.equal(store.saves.length, 0)
    assert.deepEqual(store.value, original)
    assert.equal(store.closes, 1)
    await assert.rejects(runtime.submit(request(), { owner }), error => error.code === 'E_CANCELLED')
  } finally { load.resolve(original); await close(runtime) }
})

test('dispose waits actual local worker settlement before the final interrupted snapshot and store close', async () => {
  const stopped = gate(); let aborted = false
  const { runtime, store } = setup({ engines: { direct: fake({ async submit({ signal }) {
    signal.addEventListener('abort', () => { aborted = true }, { once: true })
    await stopped.promise
    throw new ConductorError('E_CANCELLED', 'worker physically closed')
  } }) } })
  try {
    await ready(runtime); await runtime.submit(request('direct'), { owner })
    const disposing = runtime.dispose()
    assert.equal(runtime.dispose(), disposing)
    await delay(15)
    assert.equal(aborted, true)
    assert.equal(store.closes, 0)
    stopped.resolve(); await disposing
    assert.equal(store.value.records[0].task.status, 'interrupted')
    assert.equal(store.closes, 1)
  } finally { stopped.resolve(); await close(runtime) }
})

test('actual crashed process leaves durable unknown intent and a stale lock that needs explicit owned cleanup before reopen', async () => {
  const directory = temp()
  const script = [
    'import {openTaskStore} from ' + JSON.stringify(new URL('../lib/task-store.mjs', import.meta.url).href),
    'import {createTaskSnapshot} from ' + JSON.stringify(new URL('../lib/task-snapshot.mjs', import.meta.url).href),
    'const store=await openTaskStore({directory:' + JSON.stringify(directory) + '})',
    'await store.load()',
    'await store.save(createTaskSnapshot([' + JSON.stringify(record('motrix', 'submission_unknown', { phase: 'unknown' })) + '],{revision:7}))',
    'process.exit(0)',
  ].join('\n')
  const child = spawnSync(process.execPath, ['--input-type=module', '-e', script], { encoding: 'utf8', timeout: 10000, windowsHide: true })
  assert.equal(child.status, 0, child.stderr)
  assert.equal(child.stderr, '')
  await assert.rejects(openTaskStore({ directory }), error => error.code === 'E_STORAGE_BUSY')
  const file = path.join(directory, 'tasks.v1.json')
  const original = JSON.parse(fs.readFileSync(file, 'utf8'))
  assert.equal(original.revision, 7)
  // The fixture owns this exact lock and explicitly simulates operator cleanup.
  fs.unlinkSync(path.join(directory, '.writer.lock'))
  const store = await openTaskStore({ directory })
  const { runtime } = setup({ store })
  try {
    await ready(runtime)
    const result = await runtime.status('motrix:saved', { owner })
    assert.equal(result.task.status, 'submission_unknown')
    assert.equal(result.task_ref, 'motrix:saved')
    assert.equal(JSON.parse(fs.readFileSync(file, 'utf8')).records[0].intent.phase, 'unknown')
  } finally { await close(runtime) }
})

test('retention removes only expired terminal history and never old active, paused or uncertain tasks', async () => {
  const old = Date.now() - 10 * 24 * 60 * 60 * 1000
  const records = ['queued', 'downloading', 'paused', 'interrupted', 'submission_unknown', 'completed', 'failed', 'cancelled'].map((status, index) => ({ ...record('motrix', status, { id: status, at: old, phase: status === 'submission_unknown' ? 'unknown' : 'prepared' }), sequence: index + 1 }))
  const { runtime, registry } = setup({ records })
  try {
    await ready(runtime)
    for (const state of ['queued', 'downloading', 'paused', 'interrupted', 'submission_unknown']) assert.ok(registry.get('motrix:' + state), state + ' is retained')
    for (const state of ['completed', 'failed', 'cancelled']) assert.equal(registry.get('motrix:' + state), null, state + ' is pruned')
  } finally { await close(runtime) }
})

test('post-dispose status reads only the retained owned snapshot without new engine or store work', async () => {
  let calls = 0
  const { runtime, store } = setup({ records: [record('motrix', 'submission_unknown', { phase: 'unknown' })], motrix: fake({ async status() { calls++; throw new Error('no native identity') } }) })
  try {
    await ready(runtime); await runtime.dispose()
    const count = store.saves.length
    assert.equal((await runtime.status('motrix:saved', { owner, waitSeconds: 10 })).task.status, 'submission_unknown')
    await assert.rejects(runtime.status('motrix:saved', { owner: 's:foreign' }), error => error.code === 'E_NOT_FOUND')
    assert.equal(calls, 0)
    assert.equal(store.saves.length, count)
    assert.equal(store.closes, 1)
  } finally { await close(runtime) }
})

test('a control queued before dispose cannot start a new native purge after admission closes', async () => {
  const controls = []
  const { runtime } = setup({ records: [record('motrix', 'completed', { nativeId: 'owned-native', phase: 'acknowledged' })], motrix: fake({ async control(id, action) { controls.push([id, action]) }, async status() { return null } }) })
  try {
    await ready(runtime)
    const pending = runtime.control('motrix:saved', 'purge', { owner, confirm: true })
    await Promise.resolve()
    const disposing = runtime.dispose()
    await assert.rejects(pending, error => error.code === 'E_CANCELLED')
    await disposing
    assert.deepEqual(controls, [])
  } finally { await close(runtime) }
})

test('dispose joins status-triggered purge cleanup before closing its persistent store', async () => {
  const purging = gate(); const finish = gate(); const late = []; const unhandled = []
  let over = false; let gone = false; let purges = 0; let reads = 0; let releases = 0; let closed = false
  const onUnhandled = error => unhandled.push(error)
  const store = memory(emptyTaskSnapshot(), { save() { if (closed) late.push('save') }, close() { closed = true } })
  const q = createEngineQueue({ limits: { motrix: { concurrency: 1, queue: 8, waitMs: 1000 } } })
  const acquire = q.acquire
  q.acquire = async (...args) => { const lease = await acquire(...args); return { release() { releases++; lease.release() } } }
  const { runtime } = setup({ store, queue: q, cfg: { maxBytes: 1 }, motrix: fake({
    async submit() { return { nativeId: 'status-cleanup', task: { status: 'downloading', bytesDone: 0 } } },
    async status() { reads++; if (closed) late.push('status'); return gone ? null : { status: 'downloading', bytesDone: over ? 2 : 0 } },
    async control(id, action) { assert.equal(id, 'status-cleanup'); assert.equal(action, 'purge'); purges++; if (closed) late.push('control'); purging.resolve(); await finish.promise; gone = true },
  }) })
  process.on('unhandledRejection', onUnhandled)
  let disposing
  try {
    await ready(runtime)
    const task = await runtime.submit(request(), { owner, waitSeconds: 0 })
    over = true
    await runtime.status(task.task_ref, { owner, waitSeconds: 0 })
    await purging.promise
    disposing = runtime.dispose()
    assert.strictEqual(runtime.dispose(), disposing)
    await delay(15)
    assert.equal(store.closes, 0, 'a started destructive cleanup owns lifecycle until it settles')
    finish.resolve()
    await disposing
    await delay(10)
    assert.equal(purges, 1)
    assert.equal(releases, 1, 'confirmed cleanup releases the real queue lease only once')
    assert.equal(reads, 2, 'one observed size and one owned cleanup confirmation')
    assert.equal(store.closes, 1)
    assert.deepEqual(late, [])
    assert.deepEqual(unhandled, [])
    assert.equal(store.value.records[0].task.status, 'failed')
    assert.equal(store.value.records[0].task.error_code, 'E_IO')
  } finally {
    finish.resolve(); await (disposing || close(runtime)).catch(() => {}); await delay(10)
    process.removeListener('unhandledRejection', onUnhandled)
  }
})

test('dispose joins watchdog purge before closing the store and sends no late confirmation', async () => {
  const purging = gate(); const finish = gate(); const late = []; let closed = false; let over = false; let purges = 0; let reads = 0
  const store = memory(emptyTaskSnapshot(), { save() { if (closed) late.push('save') }, close() { closed = true } })
  const { runtime } = setup({ store, cfg: { maxBytes: 1 }, motrix: fake({
    async submit() { return { nativeId: 'watchdog-cleanup', task: { status: 'downloading', bytesDone: 0 } } },
    async status() { reads++; if (closed) late.push('status'); return { status: 'downloading', bytesDone: over ? 2 : 0 } },
    async control(id, action) { assert.equal(id, 'watchdog-cleanup'); assert.equal(action, 'purge'); purges++; if (closed) late.push('control'); purging.resolve(); await finish.promise },
  }) })
  let tick; let disposing
  try {
    await ready(runtime)
    const task = await runtime.submit(request(), { owner, waitSeconds: 0 })
    over = true; tick = runtime.watchdog.tickNow(task.task_ref)
    await purging.promise
    disposing = runtime.dispose()
    await delay(15)
    assert.equal(store.closes, 0, 'watchdog mutation must finish before its owner closes storage')
    finish.resolve(); await tick; await disposing; await delay(10)
    assert.equal(purges, 1)
    assert.equal(reads, 1, 'a closed watcher never starts a confirmation RPC')
    assert.deepEqual(late, [])
    assert.equal(store.closes, 1)
    assert.equal(store.value.records[0].task.status, 'interrupted')
  } finally { finish.resolve(); await tick?.catch(() => {}); await (disposing || close(runtime)).catch(() => {}) }
})

for (const reason of ['limit', 'lifetime']) test('watchdog close drains started ' + reason + ' mutation and skips late native confirmation', async () => {
  const { createWatchdog } = await import('../lib/watchdog.mjs')
  const started = gate(); const finish = gate(); let clock = 0; let calls = 0; let reads = 0; let releases = 0; let updates = 0; let drained = false
  const wd = createWatchdog({ retainUncertain: true, pollMs: 10000, maxLifetimeMs: 1, now: () => clock,
    async status() { reads++; return { status: 'downloading', bytesDone: reason === 'limit' ? 2 : 0 } },
    async control(id, action) { assert.equal(id, 'owned-native'); assert.equal(action, reason === 'limit' ? 'purge' : 'pause'); calls++; started.resolve(); await finish.promise },
    update() { updates++ },
  })
  wd.track({ ref: 'motrix:owned-native', nativeId: 'owned-native', maxBytes: 1, lease: { release() { releases++ } } })
  clock = 10
  const tick = wd.tickNow('motrix:owned-native')
  let closing
  try {
    await started.promise
    const before = updates
    closing = wd.closeAll()
    assert.equal(typeof closing?.then, 'function', 'close exposes the started-mutation drain')
    assert.strictEqual(wd.closeAll(), closing)
    closing.then(() => { drained = true })
    await delay(15)
    assert.equal(drained, false)
    finish.resolve(); await closing; await tick
    assert.equal(reads, 1)
    assert.equal(calls, 1)
    assert.equal(updates, before)
    assert.equal(releases, 0, 'closing does not turn an unconfirmed native stop into a free slot')
    assert.equal(wd.size(), 0)
  } finally { finish.resolve(); await tick; await closing }
})

for (const outcome of ['value', 'failure']) test('dispose ignores an outstanding pure status read and discards its late ' + outcome, async () => {
  const reading = gate(); const finish = gate(); const late = []; let closed = false; let purges = 0
  const store = memory(emptyTaskSnapshot(), { save() { if (closed) late.push('save') }, close() { closed = true } })
  const { runtime } = setup({ store, cfg: { maxBytes: 1 }, motrix: fake({
    async submit() { return { nativeId: 'read-only-late', task: { status: 'downloading', bytesDone: 0 } } },
    async status() { reading.resolve(); await finish.promise; if (outcome === 'failure') throw new ConductorError('E_ENGINE_UNAVAILABLE', 'late read failed'); return { status: 'downloading', bytesDone: 2 } },
    async control() { purges++; if (closed) late.push('control') },
  }) })
  let disposing
  try {
    await ready(runtime)
    const task = await runtime.submit(request(), { owner, waitSeconds: 0 })
    await runtime.status(task.task_ref, { owner, waitSeconds: 0 }); await reading.promise
    disposing = runtime.dispose()
    assert.equal(await Promise.race([disposing.then(() => true), delay(100).then(() => false)]), true, 'pure read RPC is not worker ownership')
    assert.equal(store.closes, 1)
    finish.resolve(); await delay(15)
    assert.equal(purges, 0)
    assert.deepEqual(late, [])
    assert.equal(store.value.records[0].task.status, 'interrupted')
  } finally { finish.resolve(); await (disposing || close(runtime)).catch(() => {}) }
})

test.after(() => { for (const root of roots) fs.rmSync(root, { recursive: true, force: true }) })
