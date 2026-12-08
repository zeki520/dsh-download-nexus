import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { createConductor } from '../lib/conductor.mjs'
import { createEngineQueue } from '../lib/engine-queue.mjs'
import { createTaskRegistry } from '../registry/tasks.mjs'
import { createTaskSnapshot } from '../lib/task-snapshot.mjs'
import { createMotrixEngine, projectTask } from '../engines/motrix.mjs'
import { createHfEngine } from '../engines/hf.mjs'
import { createYtdlpEngine, parseYtdlpProgress } from '../engines/ytdlp.mjs'
import { runProc } from '../engines/proc.mjs'
import { ConductorError } from '../lib/errors.mjs'

const ids = ['motrix', 'direct', 'ytdlp', 'hf']
const principal = { scope: 'owner', peer_id: 'owner-peer' }
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'nexus-overview-'))
test.after(() => fs.rmSync(root, { recursive: true, force: true }))
const cfg = { maxBytes: 10_000_000, pollMs: 60_000, maxWaitSeconds: 1, hfPath: 'fixture-hf', ytdlpPath: 'fixture-ytdlp' }
const limits = Object.fromEntries(ids.map((id, i) => [id, { concurrency: i + 1, queue: i + 5, waitMs: 30_000 }]))
const tick = () => new Promise(resolve => setImmediate(resolve))
function gate() { let resolve; let reject; const promise = new Promise((a, b) => { resolve = a; reject = b }); return { promise, resolve, reject } }
async function within(promise, ms = 500) { let timer; try { return await Promise.race([promise, new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('observation exceeded its bounded wait')), ms) })]) } finally { clearTimeout(timer) } }
function engine(extra = {}) { return { async probe() { return { available: true } }, async status() { return null }, capabilities: { pause: false, resume: false, purge: false }, ...extra } }
function fixture(options = {}) {
  const engines = options.engines || Object.fromEntries(ids.map(id => [id, engine()]))
  return createConductor({ cfg, env: {}, engines, queue: createEngineQueue({ limits }), ...options })
}
function overview(c, filters = {}, options = {}) {
  assert.equal(typeof c.management.overview, 'function', 'owner overview must exist behind the management seam')
  return c.management.overview(filters, { principal, ...options })
}
function seed(c, id, state, owner = 's:a', createdAt = 100, extra = {}) {
  const record = c.registry.issue(id, id + '-' + Math.random().toString(36).slice(2), { saveDir: root, task: { status: state, name: id, ...extra } }, owner)
  record.createdAt = createdAt; record.updatedAt = createdAt
  return record
}
function blockedEngine(id, initialProgress) {
  const finish = gate(); const started = gate(); let emit
  return { finish, started, emit(value) { assert.equal(typeof emit, 'function', 'adapter must have entered before emitting a metric'); emit(value) }, adapter: engine({ async submit({ signal, onProgress }) {
    emit = onProgress
    if (initialProgress) onProgress(initialProgress)
    started.resolve()
    await Promise.race([finish.promise, new Promise((_, reject) => { if (signal.aborted) reject(new ConductorError('E_CANCELLED', 'stopped')); else signal.addEventListener('abort', () => reject(new ConductorError('E_CANCELLED', 'stopped')), { once: true }) })])
    return { nativeId: id + '-done', task: { status: 'completed', name: id, progress: 100, bytesDone: 20, bytesTotal: 20, saveDir: root } }
  } }) }
}
const request = engineId => ({ engineId, input: { saveDir: root, filename: engineId }, meta: { saveDir: root } })
const motrixRequest = () => ({ ...request('motrix'), input: { ...request('motrix').input, target: { kind: 'url', url: 'https://example.com/metrics.bin' } } })
function motrixFixture(handler) {
  const endpoint = path.join(root, 'endpoint-' + Math.random().toString(36).slice(2) + '.json'); const entered = gate(); const calls = []
  fs.writeFileSync(endpoint, JSON.stringify({ port: 12345, localToken: 'synthetic-metrics-token' }))
  const adapter = createMotrixEngine({ cfg, env: { DSH_MOTRIX_ENDPOINT: endpoint }, fetchImpl: async (url, options) => {
    const req = JSON.parse(options.body); calls.push(req.method); const result = await handler(req.method, req.params)
    return { ok: true, status: 200, async json() { return { jsonrpc: '2.0', id: req.id, result } } }
  } })
  const submit = adapter.submit.bind(adapter)
  adapter.submit = async input => { const result = await submit(input); entered.resolve(); return result }
  return { adapter, entered, calls }
}

test('owner overview rejects missing or forged principal without probes or resource collection', async () => {
  let calls = 0
  const c = fixture({ engines: Object.fromEntries(ids.map(id => [id, engine({ async probe() { calls++; return { available: true } } })])), observability: { memoryUsage() { calls++; return process.memoryUsage() } } })
  try {
    for (const p of [undefined, {}, { scope: 'session', peer_id: 'a' }, { scope: 'owner', peer_id: ' ' }]) await assert.rejects(overview(c, {}, { principal: p }), e => e.code === 'E_AUTH')
    assert.equal(calls, 0)
  } finally { await c.dispose() }
})

test('overview validates the same task filters before health or memory side effects', async () => {
  let calls = 0
  const c = fixture({ engines: Object.fromEntries(ids.map(id => [id, engine({ async probe() { calls++; return { available: true } } })])), observability: { memoryUsage() { calls++; return process.memoryUsage() } } })
  try {
    for (const filters of [{ engine: 'other' }, { status: 'active' }, { from: 'bad-date' }, { from: 200, until: 100 }]) await assert.rejects(overview(c, filters), e => e.code === 'E_TARGET')
    assert.equal(calls, 0)
  } finally { await c.dispose() }
})

test('overview counts all filtered records and failure history while queue and engine scope stay global', async () => {
  const c = fixture()
  try {
    await c.ready
    for (let i = 0; i < 105; i++) seed(c, 'direct', 'completed', i % 2 ? 's:a' : 's:b', 200)
    seed(c, 'direct', 'failed', 's:b', 300, { finishedAt: 301, error: 'failure', errorCode: 'E_IO' })
    seed(c, 'hf', 'downloading', 's:b', 350)
    seed(c, 'direct', 'queued', 's:a', 400)
    seed(c, 'direct', 'completed', 's:a', 500)
    const out = await overview(c, { engine: 'direct', status: ['completed', 'failed'], from: 200, until: 300, cursor: 'ignored', limit: 1, owner: 's:nobody' })
    assert.equal(out.counts.total, 106); assert.equal(out.counts.completed, 105); assert.equal(out.counts.active, 0); assert.equal(out.counts.queued, 0)
    assert.equal(out.counts.by_engine.direct, 106); assert.equal(out.counts.by_engine.hf, 0)
    assert.equal(out.recent_failures.length, 1); assert.equal(out.recent_failures[0].error_code, 'E_IO')
    assert.equal(Object.keys(out.recent_failures[0]).length, 21)
    assert.equal(out.transfer.availability, 'not_applicable'); assert.equal(out.transfer.speed_bps, 0)
    assert.deepEqual(Object.keys(out.engines).sort(), [...ids].sort())
    assert.equal(out.engines.hf.queue.scope, 'runtime_all_tasks')
    assert.ok(Number.isFinite(out.as_of))
    const own = await c.list({ owner: '*' }, { agent: { id: 'a' } })
    assert.equal(own.total, 54)
    assert.ok(own.tasks.every(row => c.registry.get(row.task_ref).owner === 's:a'))
  } finally { await c.dispose() }
})

test('queue idle capacity is opt-in and uses actual configured limits without mutating legacy stats', () => {
  const q = createEngineQueue({ limits })
  try {
    assert.deepEqual(q.stats(), {})
    const rows = q.stats({ includeIdle: true })
    for (const id of ids) assert.deepEqual(rows[id], { active: 0, limit: limits[id].concurrency, queued: 0, queue: limits[id].queue })
    assert.deepEqual(q.stats(), {})
  } finally { q.dispose() }
})

test('overview reports actual recovery debt and waiters independently from task count', async () => {
  const c = fixture(); const held = [c.queue.adopt('motrix'), c.queue.adopt('motrix'), c.queue.adopt('motrix')]
  let waiting
  try {
    waiting = c.queue.acquire('motrix'); await tick()
    let out = await overview(c)
    assert.equal(out.counts.total, 0)
    assert.deepEqual(out.engines.motrix.queue, { scope: 'runtime_all_tasks', availability: 'available', as_of: out.as_of, active: 3, limit: 1, queued: 1, queue_limit: 5, recovery_debt: 2 })
    const excluded = await overview(c, { engine: 'hf' })
    for (const key of ['active', 'limit', 'queued', 'queue_limit', 'recovery_debt']) assert.equal(excluded.engines.motrix.queue[key], out.engines.motrix.queue[key])
    held.shift().release(); held.shift().release()
    out = await overview(c)
    assert.equal(out.engines.motrix.queue.active, 1); assert.equal(out.engines.motrix.queue.recovery_debt, 0); assert.equal(out.engines.motrix.queue.queued, 1)
    held.shift().release(); (await waiting).release(); waiting = null
  } finally { for (const lease of held) lease.release(); if (waiting) await waiting.catch(() => {}); await c.dispose() }
})

test('custom queue unknown capacity is null rather than guessed from default configuration', async () => {
  const q = { stats() { return { motrix: { active: 2, native_id: 'hidden' } } }, dispose() {} }
  const c = fixture({ queue: q })
  try {
    const out = await overview(c)
    assert.equal(out.engines.motrix.queue.availability, 'unavailable')
    assert.equal(out.engines.motrix.queue.active, 2); assert.equal(out.engines.motrix.queue.limit, null); assert.equal(out.engines.motrix.queue.recovery_debt, null)
    assert.equal(out.engines.hf.queue.queued, null)
    assert.ok(!JSON.stringify(out).includes('hidden'))
  } finally { await c.dispose() }
})

test('host process memory is real explicitly scoped data and CPU remains uncollected', async () => {
  const c = fixture()
  try {
    const out = await overview(c)
    assert.equal(out.resources.scope, 'host_process'); assert.equal(out.resources.availability, 'available')
    assert.ok(out.resources.memory_bytes.rss > 0); assert.ok(out.resources.memory_bytes.heap_total >= out.resources.memory_bytes.heap_used)
    assert.equal(out.resources.cpu_percent, null); assert.equal(out.resources.cpu_availability, 'not_collected')
    assert.equal(out.resources.as_of, out.as_of)
    assert.ok(!Object.hasOwn(out.resources, 'pid'))
  } finally { await c.dispose() }
})

for (const sampler of [() => { throw new Error('token=private-resource-error') }, () => ({ rss: Infinity, heapTotal: 1, heapUsed: -1 })]) test('unavailable host process memory emits null metrics without private errors', async () => {
  const c = fixture({ observability: { memoryUsage: sampler } })
  try {
    const out = await overview(c)
    assert.equal(out.resources.availability, 'unavailable'); assert.equal(out.resources.as_of, null)
    assert.deepEqual(Object.values(out.resources.memory_bytes), [null, null, null, null, null])
    assert.ok(!JSON.stringify(out).includes('private-resource-error'))
  } finally { await c.dispose() }
})

test('passive overview never waits for health probes and concurrent polling shares one flight per engine', async () => {
  const gates = Object.fromEntries(ids.map(id => [id, gate()])); const calls = {}
  const c = fixture({ engines: Object.fromEntries(ids.map(id => [id, engine({ async probe() { calls[id] = (calls[id] || 0) + 1; return gates[id].promise } })])) })
  try {
    const out = await within(overview(c))
    for (const id of ids) assert.deepEqual(out.engines[id].health, { availability: 'not_collected', available: null, as_of: null, expires_at: null, stale: false, refreshing: true, error_code: '' })
    await Promise.all(Array.from({ length: 10 }, () => overview(c)))
    for (const id of ids) assert.equal(calls[id], 1)
  } finally { for (const g of Object.values(gates)) g.resolve({ available: true }); await c.dispose() }
})

test('manual health refresh joins one shared flight and whitelists availability without probe details', async () => {
  const gates = Object.fromEntries(ids.map(id => [id, gate()])); const calls = {}
  const c = fixture({ engines: Object.fromEntries(ids.map(id => [id, engine({ async probe() { calls[id] = (calls[id] || 0) + 1; return gates[id].promise } })])), observability: { now: () => 10_000, memoryUsage: () => ({ rss: 1000, heapTotal: 800, heapUsed: 400, external: 100, arrayBuffers: 50 }) } })
  try {
    const a = overview(c, {}, { refresh: true }); const b = overview(c, {}, { refresh: true }); await tick()
    gates.motrix.resolve({ available: false, detail: 'https://host/?token=private-health' })
    gates.direct.resolve({ available: true, detail: 'C:/private-path' })
    gates.ytdlp.reject(new Error('Authorization: private-health'))
    gates.hf.resolve({ available: 'yes', token: 'private-health' })
    const [out, other] = await Promise.all([a, b])
    for (const id of ids) assert.equal(calls[id], 1)
    assert.deepEqual(out, other)
    assert.equal(out.engines.direct.health.available, true)
    assert.equal(out.engines.motrix.health.available, false); assert.equal(out.engines.motrix.health.availability, 'observed')
    assert.equal(out.engines.ytdlp.health.available, null); assert.equal(out.engines.ytdlp.health.availability, 'unavailable')
    assert.equal(out.engines.hf.health.available, null)
    for (const id of ids) { assert.equal(out.engines[id].health.as_of, 10_000); assert.equal(out.engines[id].health.expires_at, 40_000) }
    assert.ok(!JSON.stringify(out).includes('private-')); assert.ok(!JSON.stringify(out).includes('Authorization'))
  } finally { for (const g of Object.values(gates)) g.resolve({ available: true }); await c.dispose() }
})

test('health TTL returns stale cache without waiting and explicit refresh bypasses fresh cache', async () => {
  let time = 10_000; let calls = 0; const second = gate()
  const c = fixture({ engines: Object.fromEntries(ids.map(id => [id, engine({ async probe() { calls++; return calls > 4 && calls <= 8 ? second.promise : { available: true } } })])), observability: { now: () => time } })
  try {
    await overview(c, {}, { refresh: true }); assert.equal(calls, 4)
    time = 39_999; await overview(c); assert.equal(calls, 4)
    time = 40_000; const stale = await within(overview(c)); assert.equal(calls, 8)
    assert.equal(stale.engines.hf.health.stale, true); assert.equal(stale.engines.hf.health.refreshing, true); assert.equal(stale.engines.hf.health.as_of, 10_000)
    time = 41_000; second.resolve({ available: false }); await tick()
    const updated = await overview(c); assert.equal(updated.engines.hf.health.as_of, 41_000); assert.equal(updated.engines.hf.health.available, false)
    await overview(c, {}, { refresh: true }); assert.equal(calls, 12)
  } finally { second.resolve({ available: true }); await c.dispose() }
})

test('health observation deadline does not respawn an unconfirmed flight or accept its late result', async () => {
  const gates = Object.fromEntries(ids.map(id => [id, gate()])); let calls = 0
  const c = fixture({ engines: Object.fromEntries(ids.map(id => [id, engine({ async probe() { calls++; return gates[id].promise } })])), observability: { healthTimeoutMs: 20, now: () => 10_000 } })
  try {
    const out = await within(overview(c, {}, { refresh: true }))
    assert.equal(calls, 4)
    for (const id of ids) { assert.equal(out.engines[id].health.available, null); assert.equal(out.engines[id].health.error_code, 'E_TIMEOUT'); assert.equal(out.engines[id].health.refreshing, true) }
    await within(overview(c, {}, { refresh: true })); assert.equal(calls, 4)
    for (const g of Object.values(gates)) g.resolve({ available: true })
    await tick()
    const late = await overview(c)
    assert.equal(late.engines.hf.health.available, null); assert.equal(late.engines.hf.health.error_code, 'E_TIMEOUT'); assert.equal(calls, 4)
  } finally { for (const g of Object.values(gates)) g.resolve({ available: true }); await c.dispose() }
})

test('caller abort cancels only that health observer and leaves the shared refresh intact', async () => {
  const release = gate(); const signals = []; const abort = new AbortController()
  const c = fixture({ engines: Object.fromEntries(ids.map(id => [id, engine({ async probe({ signal }) { signals.push(signal); return release.promise } })])) })
  try {
    const own = overview(c, {}, { refresh: true, signal: abort.signal }); const ownRejected = assert.rejects(own, e => e.code === 'E_CANCELLED')
    const other = overview(c, {}, { refresh: true }); await tick(); abort.abort(); await ownRejected
    assert.equal(signals.length, 4); assert.ok(signals.every(s => !s.aborted))
    release.resolve({ available: true })
    const out = await within(other); assert.equal(out.engines.hf.health.available, true)
    assert.ok(signals.every(s => !s.aborted))
  } finally { release.resolve({ available: true }); await c.dispose() }
})

test('closed overview ignores late pure probes and starts no later sampling or probes', async () => {
  const release = gate(); let probes = 0; let samples = 0
  const c = fixture({ engines: Object.fromEntries(ids.map(id => [id, engine({ async probe() { probes++; return release.promise } })])), observability: { memoryUsage() { samples++; return process.memoryUsage() } } })
  try {
    await overview(c); assert.equal(probes, 4)
    const closing = c.dispose(); assert.equal(c.dispose(), closing); await within(closing)
    const atClose = samples; release.resolve({ available: true }); await tick()
    await assert.rejects(overview(c, {}, { refresh: true }), e => e.code === 'E_CANCELLED')
    assert.equal(probes, 4); assert.equal(samples, atClose)
  } finally { release.resolve({ available: true }); await c.dispose() }
})

for (const id of ['hf', 'ytdlp']) test('dispose aborts actual ' + id + ' probe child and joins its real close', async () => {
  const events = []; const spawned = gate()
  const runProcImpl = options => runProc({ ...options, command: process.execPath, args: ['-e', 'setInterval(() => {}, 1000)'], onSpawn(child) { events.push('spawn'); child.once('close', () => events.push('close')); options.onSpawn?.(child); spawned.resolve() } })
  const adapter = id === 'hf' ? createHfEngine({ cfg, env: {}, runProcImpl }) : createYtdlpEngine({ cfg, runProcImpl })
  let storeClosedAfterChild = false
  const store = { async load() { return { schema_version: 1, revision: 0, updated_at: 0, records: [] } }, async save() {}, async close() { storeClosedAfterChild = events.includes('close') } }
  const c = fixture({ store, engines: Object.fromEntries(ids.map(name => [name, name === id ? adapter : engine()])) })
  let pending
  try {
    pending = overview(c, {}, { refresh: true }).then(value => ({ value }), error => ({ error }))
    await within(spawned.promise, 1000)
    const closing = c.dispose(); assert.equal(c.dispose(), closing); await within(closing, 5000); events.push('disposed')
    assert.deepEqual(events, ['spawn', 'close', 'disposed'])
    assert.equal(storeClosedAfterChild, true, 'persistent store close must follow the real probe child close')
    const answer = await within(pending); assert.equal(answer.error?.code, 'E_CANCELLED')
  } finally { await c.dispose(); await pending }
})

test('Direct unknown size and HF log lines stay unknown while real byte events remain measurable', async () => {
  const direct = blockedEngine('direct'); const hf = blockedEngine('hf', { progress: 0, line: 'Downloading fixture' })
  const c = fixture({ engines: { motrix: engine(), direct: direct.adapter, ytdlp: engine(), hf: hf.adapter } })
  try {
    const a = await c.runtime.submit(request('direct'), { owner: 's:a' }); const b = await c.runtime.submit(request('hf'), { owner: 's:a' })
    assert.equal(a.task.progress, null); assert.equal(a.task.speed_bps, null)
    assert.equal(b.task.progress, null); assert.equal(b.task.bytes_done, null); assert.equal(b.task.speed_bps, null)
    await within(Promise.all([direct.started.promise, hf.started.promise]))
    const postLog = (await c.management.list({}, { principal })).tasks.find(t => t.engine === 'hf')
    assert.equal(postLog.progress, null); assert.equal(postLog.bytes_done, null); assert.equal(postLog.speed_bps, null)
    direct.emit({ bytes: 5, total: null })
    let rows = await c.management.list({}, { principal })
    assert.equal(rows.tasks.find(t => t.engine === 'direct').progress, null); assert.equal(rows.tasks.find(t => t.engine === 'direct').bytes_done, 5)
    direct.emit({ bytesDone: 5, bytesTotal: 20 }); hf.emit({ bytesDone: 4, bytesTotal: 20 })
    rows = await c.management.list({}, { principal })
    assert.equal(rows.tasks.find(t => t.engine === 'direct').progress, 25); assert.equal(rows.tasks.find(t => t.engine === 'hf').progress, 20)
    assert.ok(rows.tasks.every(t => Object.keys(t).length === 21))
  } finally { direct.finish.resolve(); hf.finish.resolve(); await c.dispose() }
})

test('transfer coverage reflects real cached speed events with oldest timestamp stale samples and filters', async () => {
  let now = 1000; const direct = blockedEngine('direct'); const hf = blockedEngine('hf', { progress: 0, line: 'log only' })
  const c = fixture({ engines: { motrix: engine(), direct: direct.adapter, ytdlp: engine(), hf: hf.adapter }, observability: { now: () => now } })
  try {
    await c.runtime.submit(request('direct'), { owner: 's:a' }); await c.runtime.submit(request('hf'), { owner: 's:b' })
    await within(Promise.all([direct.started.promise, hf.started.promise]))
    let out = await overview(c)
    assert.deepEqual(out.transfer, { scope: 'filtered_tasks', source: 'task_cache', speed_bps: null, availability: 'not_collected', as_of: null, active_tasks: 2, sampled_tasks: 0, unknown_tasks: 2, stale_tasks: 0 })
    direct.emit({ bytesDone: 10, bytesTotal: 20, speedBps: 12 })
    now = 1500
    out = await overview(c)
    assert.equal(out.transfer.availability, 'partial'); assert.equal(out.transfer.speed_bps, 12); assert.equal(out.transfer.as_of, 1000); assert.equal(out.transfer.sampled_tasks, 1)
    now = 2000; hf.emit({ bytesDone: 5, bytesTotal: 20, speedBps: 0 })
    out = await overview(c)
    assert.equal(out.transfer.availability, 'complete'); assert.equal(out.transfer.speed_bps, 12); assert.equal(out.transfer.as_of, 1000); assert.equal(out.transfer.unknown_tasks, 0)
    now = 6001; out = await overview(c)
    assert.equal(out.transfer.stale_tasks, 1)
    const filtered = await overview(c, { engine: 'hf' })
    assert.equal(filtered.counts.active, 1); assert.equal(filtered.transfer.speed_bps, 0); assert.equal(filtered.transfer.as_of, 2000); assert.equal(filtered.transfer.stale_tasks, 0)
  } finally { direct.finish.resolve(); hf.finish.resolve(); await c.dispose() }
})

test('recovery does not advertise an old disk speed as a fresh native sample', async () => {
  const registry = createTaskRegistry()
  const record = registry.issue('motrix', 'recovered', { saveDir: root, task: { status: 'downloading', progress: 50, bytesDone: 10, bytesTotal: 20, speedBps: 8192 } }, 's:old')
  const snapshot = createTaskSnapshot([record])
  const store = { async load() { return snapshot }, async save() {}, async close() {} }
  const c = fixture({ store, engines: { motrix: engine({ async status() { return { status: 'downloading' } } }), direct: engine(), ytdlp: engine(), hf: engine() } })
  try {
    const out = await overview(c)
    assert.equal(out.counts.active, 1); assert.equal(out.transfer.speed_bps, null); assert.equal(out.transfer.sampled_tasks, 0); assert.equal(out.transfer.availability, 'not_collected')
    const rows = await c.management.list({}, { principal }); assert.equal(rows.tasks[0].speed_bps, null)
  } finally { await c.dispose() }
})

test('forced cancelled yt-dlp health probe leaves its previous legacy probe cache intact', async () => {
  let calls = 0
  const adapter = createYtdlpEngine({ cfg, runProcImpl: async ({ signal }) => {
    calls++
    if (calls === 1) return { stdout: 'fixture-version' }
    return new Promise((_, reject) => { if (signal.aborted) reject(new ConductorError('E_CANCELLED', 'stopped')); else signal.addEventListener('abort', () => reject(new ConductorError('E_CANCELLED', 'stopped')), { once: true }) })
  } })
  const first = await adapter.probe(); assert.equal(first.available, true)
  const abort = new AbortController()
  const pending = adapter.probe({ force: true, signal: abort.signal }).then(value => ({ value }), error => ({ error }))
  await tick(); abort.abort()
  const answer = await pending
  assert.equal(answer.error?.code, 'E_CANCELLED')
  assert.deepEqual(await adapter.probe(), first); assert.equal(calls, 2)
})


test('default health refresh has the real two-second observation budget', async () => {
  const pending = gate()
  const c = fixture({ engines: Object.fromEntries(ids.map(id => [id, engine({ async probe() { return pending.promise } })])) })
  try {
    const started = Date.now()
    const out = await within(overview(c, {}, { refresh: true }), 3500)
    const elapsed = Date.now() - started
    assert.ok(elapsed >= 1900 && elapsed < 3000, 'default deadline must be approximately two seconds, got ' + elapsed)
    for (const id of ids) { assert.equal(out.engines[id].health.error_code, 'E_TIMEOUT'); assert.equal(out.engines[id].health.available, null) }
  } finally { pending.resolve({ available: true }); await c.dispose() }
})

test('an unconfirmed health flight survives TTL expiry without respawn and can refresh after true settlement', async () => {
  let now = 10_000; let calls = 0; const pending = gate()
  const c = fixture({ engines: Object.fromEntries(ids.map(id => [id, engine({ async probe() { calls++; return pending.promise } })])), observability: { healthTimeoutMs: 20, now: () => now } })
  try {
    await overview(c, {}, { refresh: true }); assert.equal(calls, 4)
    now = 40_001
    const stale = await overview(c); assert.equal(stale.engines.hf.health.stale, true)
    await within(overview(c, {}, { refresh: true })); assert.equal(calls, 4)
    pending.resolve({ available: true }); await tick()
    const retry = await overview(c, {}, { refresh: true })
    assert.equal(calls, 8); assert.equal(retry.engines.hf.health.available, true); assert.equal(retry.engines.hf.health.as_of, 40_001)
  } finally { pending.resolve({ available: true }); await c.dispose() }
})

test('dispose joins a registered real probe child while its outer probe promise remains forever pending', async () => {
  const started = gate(); const events = []; let storeClosedAfterChild = false
  const adapter = engine({ probe({ signal, onSpawn }) {
    void runProc({ command: process.execPath, args: ['-e', 'setInterval(() => {}, 1000)'], signal, onSpawn(child) { child.once('close', () => events.push('close')); onSpawn(child); started.resolve() } }).catch(() => {})
    return new Promise(() => {})
  } })
  const store = { async load() { return { schema_version: 1, revision: 0, updated_at: 0, records: [] } }, async save() {}, async close() { storeClosedAfterChild = events.includes('close') } }
  const c = fixture({ store, engines: { motrix: engine(), direct: engine(), ytdlp: engine(), hf: adapter } })
  let pending
  try {
    pending = overview(c, {}, { refresh: true }).then(value => ({ value }), error => ({ error }))
    await within(started.promise, 1000)
    await within(c.dispose(), 5000)
    assert.deepEqual(events, ['close']); assert.equal(storeClosedAfterChild, true)
    assert.equal((await pending).error?.code, 'E_CANCELLED')
  } finally { await c.dispose(); await pending }
})

test('all ten task states and five most recent filtered failures use the complete task set', async () => {
  const c = fixture()
  const states = ['queued', 'starting', 'downloading', 'verifying', 'paused', 'completed', 'failed', 'cancelled', 'interrupted', 'submission_unknown']
  try {
    await c.ready
    for (const state of states) seed(c, 'direct', state, 's:a', 100, { finishedAt: state === 'failed' ? 100 : null })
    let out = await overview(c)
    assert.deepEqual(out.counts.by_status, Object.fromEntries(states.map(state => [state, 1])))
    assert.equal(out.counts.active, 3); assert.equal(out.counts.queued, 1); assert.equal(out.counts.completed, 1)
    for (let i = 0; i < 7; i++) {
      const record = seed(c, 'direct', 'failed', 's:a', 600 + i, { name: 'failure-' + i, finishedAt: i % 2 ? null : 2000 + i, errorCode: 'E_IO' })
      record.updatedAt = 2000 + i
    }
    seed(c, 'hf', 'failed', 's:b', 603, { name: 'filtered-out', finishedAt: 9999 })
    out = await overview(c, { engine: 'direct', status: 'failed', from: 600, until: 606 })
    assert.equal(out.counts.total, 7); assert.equal(out.counts.by_status.failed, 7)
    assert.deepEqual(out.recent_failures.map(row => row.name), ['failure-6', 'failure-5', 'failure-4', 'failure-3', 'failure-2'])
  } finally { await c.dispose() }
})

test('engine health queue debt and host resources remain global when task filters exclude that engine', async () => {
  const c = fixture({ observability: { now: () => 10_000, memoryUsage: () => ({ rss: 1000, heapTotal: 800, heapUsed: 400, external: 100, arrayBuffers: 50 }) } })
  const leases = [c.queue.adopt('motrix'), c.queue.adopt('motrix'), c.queue.adopt('motrix')]
  try {
    await c.ready; seed(c, 'motrix', 'downloading'); seed(c, 'hf', 'completed')
    const all = await overview(c, {}, { refresh: true }); const filtered = await overview(c, { engine: 'hf' })
    assert.equal(all.counts.total, 2); assert.equal(filtered.counts.total, 1)
    assert.equal(all.transfer.active_tasks, 1); assert.equal(filtered.transfer.active_tasks, 0)
    assert.equal(all.engines.motrix.queue.recovery_debt, 2)
    assert.deepEqual(all.engines, filtered.engines); assert.deepEqual(all.resources, filtered.resources)
  } finally { for (const lease of leases) lease.release(); await c.dispose() }
})

test('rejected overview calls leave an existing native task untouched and cause no engine effects', async () => {
  let effects = 0; let samples = 0
  const adapter = engine({ async probe() { effects++; return { available: true } }, async status() { effects++; return { status: 'completed' } }, async submit() { effects++ }, async control() { effects++ } })
  const c = fixture({ engines: Object.fromEntries(ids.map(id => [id, adapter])), observability: { memoryUsage() { samples++; return process.memoryUsage() } } })
  try {
    await c.ready; const native = seed(c, 'motrix', 'downloading', 's:other', 100, { bytesDone: 5 }); const before = JSON.stringify(native)
    await assert.rejects(overview(c, {}, { principal: null, refresh: true }), e => e.code === 'E_AUTH')
    await assert.rejects(overview(c, { status: 'invented' }, { refresh: true }), e => e.code === 'E_TARGET')
    await assert.rejects(overview(c, {}, { refresh: true, signal: AbortSignal.abort() }), e => e.code === 'E_CANCELLED')
    assert.equal(effects, 0); assert.equal(samples, 0); assert.equal(JSON.stringify(native), before)
    assert.equal(Object.hasOwn(c, 'overview'), false)
  } finally { await c.dispose() }
})

test('native zero speed is a real sample while invalid numbers never become fresh speed observations', async () => {
  let now = 1000; let native = { status: 'downloading', speedBps: 0, bytesDone: 0, bytesTotal: 20, progress: 0 }
  const c = fixture({ engines: { motrix: engine({ async submit() { return { nativeId: 'native-sample', task: native } }, async status() { return native } }), direct: engine(), ytdlp: engine(), hf: engine() }, observability: { now: () => now } })
  try {
    const task = await c.runtime.submit(request('motrix'), { owner: 's:a' })
    now = 6001
    let out = await overview(c)
    assert.equal(out.transfer.speed_bps, 0); assert.equal(out.transfer.availability, 'complete'); assert.equal(out.transfer.as_of, 1000); assert.equal(out.transfer.stale_tasks, 1)
    for (const speedBps of [NaN, Infinity, -1]) {
      now++ ; native = { ...native, speedBps }
      await c.management.status(task.task_ref, { principal })
      out = await overview(c)
      assert.equal(out.transfer.speed_bps, null); assert.equal(out.transfer.sampled_tasks, 0); assert.equal(out.transfer.as_of, null)
    }
    now = 9000; native = { ...native, speedBps: 23 }; await c.management.status(task.task_ref, { principal })
    now = 10_001; out = await overview(c)
    assert.equal(out.transfer.speed_bps, 23); assert.equal(out.transfer.as_of, 9000); assert.equal(out.transfer.stale_tasks, 0)
  } finally { await c.dispose() }
})

test('real HF adapter staging scan retains final measured bytes and completion progress', async () => {
  const runProcImpl = options => {
    const staging = options.args[options.args.indexOf('--local-dir') + 1]
    return runProc({ ...options, command: process.execPath, args: ['-e', 'const fs=require("node:fs");fs.mkdirSync(process.argv[1],{recursive:true});fs.writeFileSync(process.argv[1]+"/weights.bin",Buffer.alloc(7))', staging] })
  }
  const hf = createHfEngine({ cfg, env: {}, runProcImpl })
  const c = fixture({ engines: { motrix: engine(), direct: engine(), ytdlp: engine(), hf } })
  try {
    const submitted = await c.runtime.submit({ engineId: 'hf', input: { target: { kind: 'hf', repo: 'fixture/model' }, saveDir: root, repo: 'fixture/model' }, meta: { saveDir: root } }, { owner: 's:a' })
    const done = await c.runtime.status(submitted.task_ref, { owner: 's:a', waitSeconds: 1 })
    assert.equal(done.task.status, 'completed'); assert.equal(done.task.progress, 100)
    assert.equal(done.task.bytes_done, 7); assert.equal(done.task.bytes_total, 7)
    assert.ok(done.task.files.includes(done.task.final_path))
    assert.equal(fs.statSync(path.join(done.task.final_path, 'weights.bin')).size, 7)
  } finally { await c.dispose() }
})

test('real Motrix projection never manufactures a native sample from missing or invalid metrics', async () => {
  for (const value of [undefined, null, '', ' ', false, true, NaN, Infinity, -1, [], {}, 'invalid']) {
    const task = projectTask({ bytesDone: value, bytesTotal: value, progress: value, speedBps: value, etaSec: value })
    for (const key of ['bytesDone', 'bytesTotal', 'progress', 'speedBps', 'etaSec']) assert.equal(task[key], null, key + ' must remain unknown for ' + String(value))
  }
})

test('actual Motrix adapter preserves absent metrics and distinguishes a native zero sample', async () => {
  let numeric = false
  const raw = () => ({ id: 'actual-projection', status: 'downloading', ...(numeric ? { bytesDone: 0, bytesTotal: 0, progress: 0, speedBps: 0, etaSec: 0 } : {}) })
  const native = motrixFixture(async method => method === 'download/add' ? raw() : method === 'task/get' ? { task: raw() } : {})
  const c = fixture({ engines: { motrix: native.adapter, direct: engine(), ytdlp: engine(), hf: engine() }, observability: { now: () => 1000 } })
  try {
    const issued = await c.runtime.submit(motrixRequest(), { owner: 's:a' })
    await within(native.entered.promise); await tick()
    issued.task = (await c.runtime.status(issued.task_ref, { owner: 's:a' })).task
    assert.equal(issued.task.status, 'downloading'); assert.ok(native.calls.includes('download/add')); assert.ok(native.calls.includes('task/get'))
    for (const key of ['bytes_done', 'bytes_total', 'progress', 'speed_bps', 'eta_sec']) assert.equal(issued.task[key], null)
    let out = await overview(c); assert.equal(out.transfer.availability, 'not_collected'); assert.equal(out.transfer.speed_bps, null)
    numeric = true; const observed = await c.runtime.status(issued.task_ref, { owner: 's:a' })
    for (const key of ['bytes_done', 'bytes_total', 'progress', 'speed_bps', 'eta_sec']) assert.equal(observed.task[key], 0)
    out = await overview(c); assert.equal(out.transfer.availability, 'complete'); assert.equal(out.transfer.speed_bps, 0); assert.equal(out.transfer.as_of, 1000)
  } finally { await c.dispose() }
})

test('explicit resume waits for a new native speed sample instead of counting its paused cache', async () => {
  let current = { status: 'downloading', speedBps: 25, etaSec: 10 }; let now = 1000
  const native = motrixFixture(async method => {
    if (method === 'download/add') return { id: 'resume-metrics', ...current }
    if (method === 'task/get') return { task: { id: 'resume-metrics', ...current } }
    if (method === 'task/pause') current = { status: 'paused' }
    return {}
  })
  const c = fixture({ engines: { motrix: native.adapter, direct: engine(), ytdlp: engine(), hf: engine() }, observability: { now: () => now } })
  try {
    const issued = await c.runtime.submit(motrixRequest(), { owner: 's:a' }); await within(native.entered.promise); await tick()
    let out = await overview(c); assert.equal(out.transfer.speed_bps, 25); assert.equal(out.transfer.availability, 'complete')
    await c.runtime.control(issued.task_ref, 'pause', { owner: 's:a' }); now = 2000
    const resumed = await c.runtime.control(issued.task_ref, 'resume', { owner: 's:a' })
    assert.equal(resumed.task.status, 'downloading'); assert.equal(resumed.task.speed_bps, null); assert.equal(resumed.task.eta_sec, null)
    out = await overview(c); assert.equal(out.transfer.availability, 'not_collected'); assert.equal(out.transfer.speed_bps, null); assert.equal(out.transfer.as_of, null)
    now = 2500; current = { status: 'downloading', speedBps: 0, etaSec: 0 }; await c.runtime.status(issued.task_ref, { owner: 's:a' })
    out = await overview(c); assert.equal(out.transfer.availability, 'complete'); assert.equal(out.transfer.speed_bps, 0); assert.equal(out.transfer.as_of, 2500); assert.equal(out.transfer.stale_tasks, 0); assert.equal(out.transfer.unknown_tasks, 0)
    now = 7501; out = await overview(c); assert.equal(out.transfer.stale_tasks, 1); assert.equal(out.transfer.as_of, 2500)
    assert.equal(native.calls.filter(method => method === 'task/resume').length, 1)
  } finally { await c.dispose() }
})

test('resume retains a genuinely fresh native speed observed during acknowledgement even at the same timestamp', async () => {
  let current = { status: 'downloading', speedBps: 25, etaSec: 10 }; const entered = gate(); const answer = gate(); let now = 1000
  const native = motrixFixture(async method => {
    if (method === 'download/add') return { id: 'resume-fresh', ...current }
    if (method === 'task/get') return { task: { id: 'resume-fresh', ...current } }
    if (method === 'task/pause') current = { status: 'paused' }
    if (method === 'task/resume') { current = { status: 'downloading', speedBps: 40, etaSec: 5 }; entered.resolve(); await answer.promise }
    return {}
  })
  const c = fixture({ engines: { motrix: native.adapter, direct: engine(), ytdlp: engine(), hf: engine() }, observability: { now: () => now } })
  let pending
  try {
    const issued = await c.runtime.submit(motrixRequest(), { owner: 's:a' }); await within(native.entered.promise); await tick()
    await c.runtime.control(issued.task_ref, 'pause', { owner: 's:a' })
    pending = c.runtime.control(issued.task_ref, 'resume', { owner: 's:a' }); await within(entered.promise)
    await c.runtime.status(issued.task_ref, { owner: 's:a' }); answer.resolve(); const resumed = await within(pending)
    assert.equal(resumed.task.speed_bps, 40); assert.equal(resumed.task.eta_sec, 5)
    let out = await overview(c); assert.equal(out.transfer.availability, 'complete'); assert.equal(out.transfer.speed_bps, 40); assert.equal(out.transfer.as_of, 1000); assert.equal(out.transfer.unknown_tasks, 0)
    now = 6001; out = await overview(c); assert.equal(out.transfer.stale_tasks, 1); assert.equal(native.calls.filter(method => method === 'task/resume').length, 1)
  } finally { answer.resolve(); await pending; await c.dispose() }
})

for (const [label, suffix, expected] of [['missing', '', null], ['zero', ' at 0 B/s', 0], ['positive', ' at 2.00 KiB/s', 2048]]) test('actual yt-dlp parser and adapter preserve ' + label + ' speed through runtime coverage', async () => {
  const line = '[download] 10.0% of 1.00MiB' + suffix; const entered = gate(); const finish = gate()
  const adapter = createYtdlpEngine({ cfg, runProcImpl: async options => {
    if (options.args.includes('--version')) return { code: 0, stdout: '2026.fixture', stderr: '' }
    options.onStderrLine(line); entered.resolve(); return finish.promise
  } })
  const c = fixture({ engines: { motrix: engine(), direct: engine(), ytdlp: adapter, hf: engine() }, observability: { now: () => 1000 } })
  try {
    const req = request('ytdlp'); req.input.target = { kind: 'video', url: 'https://example.com/video' }
    const issued = await c.runtime.submit(req, { owner: 's:a' }); await within(entered.promise)
    const task = (await c.management.list({}, { principal })).tasks.find(task => task.task_ref === issued.task_ref)
    const out = await overview(c)
    assert.deepEqual({ parsed: parseYtdlpProgress(line).speedBps, task: task.speed_bps, speed: out.transfer.speed_bps, availability: out.transfer.availability, sampled: out.transfer.sampled_tasks, unknown: out.transfer.unknown_tasks, as_of: out.transfer.as_of }, { parsed: expected, task: expected, speed: expected, availability: expected === null ? 'not_collected' : 'complete', sampled: expected === null ? 0 : 1, unknown: expected === null ? 1 : 0, as_of: expected === null ? null : 1000 })
    assert.equal(task.progress, 10); assert.equal(Object.keys(task).length, 21)
  } finally { finish.reject(new ConductorError('E_CANCELLED', 'fixture end')); await c.dispose() }
})



