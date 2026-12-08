import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createWatchdog } from '../lib/watchdog.mjs'
import { createMotrixEngine } from '../engines/motrix.mjs'
import { createConductor } from '../lib/conductor.mjs'
import { createYtdlpEngine } from '../engines/ytdlp.mjs'
import { createHfEngine } from '../engines/hf.mjs'
import { runProc } from '../engines/proc.mjs'
import { loadConfig } from '../lib/config.mjs'

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'nexus-reliability-'))
const endpoint = path.join(root, 'endpoint.json')
fs.writeFileSync(endpoint, JSON.stringify({ port: 16802, localToken: 'do-not-expose' }))
const env = { DSH_MOTRIX_ENDPOINT: endpoint }
const owner = { agent: { id: 'reliability-owner' } }
const cfg = { ...loadConfig({ defaultSaveDir: root, allowedRoots: [root], ytdlpPath: process.execPath, hfPath: process.execPath }, { cwd: root, env: {} }), proxyCandidates: [], pollMs: 10 }
const policy = { async assertRemoteTargetAllowed() { return { binding: 'pinned-direct', verifiable: true } } }
function lease() { let releases = 0; return { release() { releases++ }, get releases() { return releases } } }

test('strict watchdog retains its lease through RPC loss and releases once after reconciliation', async () => {
  let recovered = false
  const slot = lease()
  const wd = createWatchdog({ retainUncertain: true, maxFailures: 2, status: async () => { if (!recovered) throw new Error('rpc offline'); return { status: 'completed' } } })
  try {
    wd.track({ ref: 'motrix:known', nativeId: 'known', lease: slot })
    await wd.tickNow('motrix:known'); await wd.tickNow('motrix:known')
    assert.equal(slot.releases, 0, 'lost observations do not stop native downloads')
    assert.equal(wd.has('motrix:known'), true)
    recovered = true
    await wd.tickNow('motrix:known')
    assert.equal(slot.releases, 1)
    assert.equal(wd.has('motrix:known'), false)
  } finally { wd.closeAll() }
})

test('strict watchdog does not free a live task when purge fails after a byte limit breach', async () => {
  const slot = lease()
  const wd = createWatchdog({ retainUncertain: true, status: async () => ({ status: 'downloading', bytesDone: 20 }), control: async () => { throw new Error('bridge offline') } })
  try {
    wd.track({ ref: 'motrix:large', nativeId: 'large', maxBytes: 10, lease: slot })
    await wd.tickNow('motrix:large')
    assert.equal(slot.releases, 0)
    assert.equal(wd.has('motrix:large'), true)
  } finally { wd.closeAll() }
})

test('strict lifetime expiry keeps a lease when native pause is unconfirmed', async () => {
  let clock = 100
  const slot = lease()
  const wd = createWatchdog({ retainUncertain: true, maxLifetimeMs: 1, now: () => clock, status: async () => ({ status: 'downloading' }), control: async () => { throw new Error('pause failed') } })
  try {
    wd.track({ ref: 'motrix:long', nativeId: 'long', lease: slot })
    clock = 200
    await wd.tickNow('motrix:long')
    assert.equal(slot.releases, 0)
    assert.equal(wd.has('motrix:long'), true)
  } finally { wd.closeAll() }
})

const ambiguous = [
  ['lost response', async () => { throw new Error('connection reset') }],
  ['non-JSON', async () => ({ ok: true, status: 200, async json() { throw new Error('broken JSON') } })],
  ['null envelope', async () => ({ ok: true, status: 200, async json() { return null } })],
  ['missing ID', async () => ({ ok: true, status: 200, async json() { return { result: {} } } })],
  ['object ID', async () => ({ ok: true, status: 200, async json() { return { result: { id: {} } } } })],
  ['boolean ID', async () => ({ ok: true, status: 200, async json() { return { result: { id: true } } } })],
  ['blank ID', async () => ({ ok: true, status: 200, async json() { return { result: { id: '  ' } } } })],
  ['HTTP 503', async () => ({ ok: false, status: 503, async json() { return {} } })],
]
for (const [name, respond] of ambiguous) test('Motrix ambiguous acknowledgement: ' + name, async () => {
  const methods = []
  const engine = createMotrixEngine({ cfg, env, fetchImpl: async (_url, options) => { methods.push(JSON.parse(options.body).method); return respond() } })
  await assert.rejects(engine.submit({ target: { kind: 'url', url: 'https://example.com/a.bin' }, saveDir: root }), error => {
    assert.equal(error.info?.submission, 'unknown')
    assert.match(error.hint, /Motrix 任务列表/)
    assert.match(error.hint, /重试/)
    return true
  })
  assert.deepEqual(methods, ['download/add'])
})

test('missing bridge and explicit RPC rejection are not ambiguous acknowledgements', async () => {
  let calls = 0
  const absent = createMotrixEngine({ cfg, env: {}, fetchImpl: async () => { calls++ } })
  await assert.rejects(absent.submit({ target: { kind: 'url', url: 'https://example.com/a.bin' }, saveDir: root }), error => error.code === 'E_ENGINE_UNAVAILABLE' && !error.info?.submission)
  assert.equal(calls, 0)
  const explicit = createMotrixEngine({ cfg, env, fetchImpl: async () => ({ ok: true, status: 200, async json() { return { error: { code: -1, message: 'invalid destination' } } } }) })
  await assert.rejects(explicit.submit({ target: { kind: 'url', url: 'https://example.com/a.bin' }, saveDir: root }), error => error.code === 'E_ENGINE_REJECTED' && error.info.code === -1 && !error.info.submission)
})

for (const id of ['ytdlp', 'hf']) test('actual ' + id + ' cancellation waits for child close before releasing its runtime lease', async () => {
  let child
  let closed = false
  let startedResolve
  const started = new Promise(resolve => { startedResolve = resolve })
  const run = options => runProc({ ...options, command: process.execPath,
    args: ['-e', 'console.error("[download] 50.0% of 20B at 1B/s");setInterval(() => {},1000)'],
    onSpawn(proc) { child = proc; proc.once('close', () => { closed = true }); options.onSpawn?.(proc); startedResolve() },
  })
  const engine = id === 'ytdlp' ? createYtdlpEngine({ cfg, runProcImpl: run }) : createHfEngine({ cfg, env: {}, runProcImpl: run })
  const c = createConductor({ cfg, env: {}, netPolicy: policy, engines: { [id]: engine }, probeHfMetadata: async () => ({ ok: false }) })
  try {
    const result = await c.download({ url: id === 'hf' ? 'https://huggingface.co/owner/model' : 'https://www.youtube.com/watch?v=fixture', save_dir: root, engine: id, wait_seconds: 0 }, owner)
    await started
    assert.equal(c.queue.stats()[id].active, 1)
    const answer = await c.control({ task_ref: result.task_ref, action: 'cancel' }, owner)
    assert.equal(answer.task.status, 'cancelled')
    assert.equal(closed, true)
    assert.ok(child.exitCode !== null || child.signalCode !== null)
    assert.equal(c.queue.stats()[id].active, 0)
  } finally { await c.dispose() }
})

test('real Motrix ambiguity reaches runtime submission_unknown and retains its queue slot', async () => {
  const methods = []
  const motrix = createMotrixEngine({ cfg, env, fetchImpl: async (_url, options) => {
    const method = JSON.parse(options.body).method
    methods.push(method)
    if (method === 'download/add') throw new Error('reply lost after acceptance')
    return { ok: true, status: 200, async json() { return { result: {} } } }
  } })
  const c = createConductor({ cfg, env: {}, netPolicy: policy, engines: { motrix }, probeContentLength: async () => null })
  try {
    const result = await c.download({ url: 'https://example.com/a.bin', save_dir: root, engine: 'motrix', wait_seconds: 0 }, owner)
    assert.equal(result.task.status, 'submission_unknown')
    assert.equal(c.queue.stats().motrix.active, 1)
    assert.match(result.task.hint, /Motrix 任务列表/)
    assert.equal((await c.status({ task_ref: result.task_ref }, owner)).task.status, 'submission_unknown')
    assert.equal(methods.filter(method => method === 'download/add').length, 1)
    await c.dispose()
    assert.equal((await c.status({ task_ref: result.task_ref }, owner)).task.status, 'submission_unknown')
  } finally { await c.dispose() }
})

test('observation deadline does not wait for a stalled native status RPC', async () => {
  let finish
  const stalled = new Promise(resolve => { finish = resolve })
  const native = { async probe() { return { available: true } }, async submit() { return { nativeId: 'slow-status', task: { status: 'downloading' } } }, async status() { return stalled } }
  const c = createConductor({ cfg, env: {}, netPolicy: policy, engines: { motrix: native }, probeContentLength: async () => null })
  let timer
  try {
    const pending = c.download({ url: 'https://example.com/a.bin', save_dir: root, engine: 'motrix', wait_seconds: 1 }, owner)
    const result = await Promise.race([pending, new Promise(resolve => { timer = setTimeout(() => resolve(null), 1500) })])
    assert.ok(result, 'wait_seconds must also bound observations during RPC loss')
    assert.equal(result.timed_out, true)
    assert.equal(c.queue.stats().motrix.active, 1)
  } finally { clearTimeout(timer); finish({ status: 'completed' }); await c.dispose() }
})

test('production runtime uses strict watchdog ownership during native RPC failures', async () => {
  let recovered = false
  const native = { async probe() { return { available: true } }, async submit() { return { nativeId: 'strict-native', task: { status: 'downloading' } } }, async status() { if (!recovered) throw new Error('RPC lost'); return { status: 'completed' } } }
  const c = createConductor({ cfg, env: {}, netPolicy: policy, engines: { motrix: native }, probeContentLength: async () => null })
  try {
    const result = await c.download({ url: 'https://example.com/a.bin', save_dir: root, engine: 'motrix', wait_seconds: 0 }, owner)
    for (let i = 0; i < 6; i++) await c.watchdog.tickNow(result.task_ref)
    assert.equal(c.queue.stats().motrix.active, 1)
    assert.equal(c.watchdog.has(result.task_ref), true)
    recovered = true
    await c.watchdog.tickNow(result.task_ref)
    assert.equal(c.queue.stats().motrix.active, 0)
    assert.equal((await c.status({ task_ref: result.task_ref }, owner)).task.status, 'completed')
  } finally { await c.dispose() }
})

test('native disappearance observed by production watchdog frees exactly its own slot', async () => {
  const native = { async probe() { return { available: true } }, async submit() { return { nativeId: 'gone-native', task: { status: 'downloading' } } }, async status() { return null } }
  const c = createConductor({ cfg, env: {}, netPolicy: policy, engines: { motrix: native }, probeContentLength: async () => null })
  try {
    const result = await c.download({ url: 'https://example.com/a.bin', save_dir: root, engine: 'motrix', wait_seconds: 0 }, owner)
    await c.watchdog.tickNow(result.task_ref)
    assert.equal(c.queue.stats().motrix.active, 0)
    assert.equal((await c.status({ task_ref: result.task_ref }, owner)).task.status, 'cancelled')
  } finally { await c.dispose() }
})

test('Motrix immediate terminal acknowledgement still enforces the transfer byte cap', async () => {
  let removed = false
  const small = { ...cfg, maxBytes: 10 }
  const native = { async probe() { return { available: true } }, async submit() { return { nativeId: 'oversize-native', task: { status: 'completed', bytesDone: 20, bytesTotal: 20 } } }, async status() { return removed ? null : { status: 'completed', bytesDone: 20, bytesTotal: 20 } }, async control(_id, action, options) { assert.equal(action, 'purge'); assert.equal(options.deleteFiles, true); removed = true } }
  const c = createConductor({ cfg: small, env: {}, netPolicy: policy, engines: { motrix: native }, probeContentLength: async () => null })
  try {
    const result = await c.download({ url: 'https://example.com/a.bin', save_dir: root, engine: 'motrix', wait_seconds: 1 }, owner)
    assert.equal(result.task.status, 'failed')
    assert.equal(result.task.error_code, 'E_IO')
    assert.equal(removed, true)
    assert.equal(c.queue.stats().motrix.active, 0)
  } finally { await c.dispose() }
})

test('Motrix pause retains its slot until the native engine confirms the task stopped', async () => {
  let answerPause
  let pauseStarted
  const ready = new Promise(resolve => { pauseStarted = resolve })
  const confirmation = new Promise(resolve => { answerPause = resolve })
  let state = 'downloading'
  const native = { capabilities: { pause: true, resume: true, cancel: true, purge: true }, async probe() { return { available: true } }, async submit() { return { nativeId: 'pause-native', task: { status: state } } }, async status() { return { status: state } }, async control() {}, async waitForPaused() { pauseStarted(); await confirmation; state = 'paused'; return { status: state } } }
  const c = createConductor({ cfg, env: {}, netPolicy: policy, engines: { motrix: native }, probeContentLength: async () => null })
  try {
    const result = await c.download({ url: 'https://example.com/a.bin', save_dir: root, engine: 'motrix', wait_seconds: 0 }, owner)
    const pausing = c.control({ task_ref: result.task_ref, action: 'pause' }, owner)
    await ready
    assert.equal(c.queue.stats().motrix.active, 1)
    answerPause()
    const paused = await pausing
    assert.equal(paused.task.status, 'paused')
    assert.equal(paused.task.capabilities.resume, true)
    assert.equal(c.queue.stats().motrix.active, 0)
  } finally { answerPause(); await c.dispose() }
})

test('native Motrix waiting state cancels the native task rather than only a settled submit', async () => {
  let removed = false
  let controls = 0
  const native = { async probe() { return { available: true } }, async submit() { return { nativeId: 'waiting-native', task: { status: 'waiting' } } }, async status() { return removed ? null : { status: 'waiting' } }, async control(_id, action) { assert.equal(action, 'cancel'); controls++; removed = true } }
  const c = createConductor({ cfg, env: {}, netPolicy: policy, engines: { motrix: native }, probeContentLength: async () => null })
  try {
    const result = await c.download({ url: 'https://example.com/a.bin', save_dir: root, engine: 'motrix', wait_seconds: 0 }, owner)
    assert.equal(result.task.status, 'queued')
    const stopped = await c.control({ task_ref: result.task_ref, action: 'cancel' }, owner)
    assert.equal(stopped.task.status, 'cancelled')
    assert.equal(controls, 1)
    assert.equal(c.queue.stats().motrix.active, 0)
  } finally { await c.dispose() }
})

test('cancellation accepted before a local submit settles wins the completion race', async () => {
  let finish
  const completion = new Promise(resolve => { finish = resolve })
  const direct = { async submit() { await completion; return { nativeId: 'late-complete', task: { status: 'completed' } } } }
  const c = createConductor({ cfg, env: {}, netPolicy: policy, engines: { direct } })
  try {
    const result = await c.download({ url: 'https://example.com/a.bin', save_dir: root, engine: 'direct', wait_seconds: 0 }, owner)
    const cancelling = c.control({ task_ref: result.task_ref, action: 'cancel' }, owner)
    await new Promise(resolve => setImmediate(resolve))
    finish()
    assert.equal((await cancelling).task.status, 'cancelled')
    assert.equal(c.queue.stats().direct.active, 0)
  } finally { finish(); await c.dispose() }
})

for (const initialPaused of [true, false]) for (const outcome of ['completed', 'over-limit']) test('uncertain resume keeps strict monitoring from ' + (initialPaused ? 'initial pause' : 'explicit pause') + ' through ' + outcome, async () => {
  let state = initialPaused ? 'paused' : 'downloading'
  let offline = false
  let removed = false
  let bytesDone = 1
  const actions = []
  const native = {
    capabilities: { pause: true, resume: true, cancel: true, purge: true },
    async probe() { return { available: true } },
    async submit() { return { nativeId: 'resume-' + initialPaused + '-' + outcome, task: { status: state, bytesDone } } },
    async status() { if (offline) throw Object.assign(new Error('RPC unavailable'), { code: 'E_ENGINE_UNAVAILABLE' }); return removed ? null : { status: state, bytesDone } },
    async control(_id, action, options) {
      actions.push(action)
      if (action === 'pause') state = 'paused'
      if (action === 'resume') { state = 'downloading'; offline = true; throw Object.assign(new Error('resume acknowledgement lost'), { code: 'E_ENGINE_UNAVAILABLE' }) }
      if (action === 'purge') { assert.equal(options.deleteFiles, true); removed = true }
    },
  }
  const c = createConductor({ cfg: { ...cfg, maxBytes: 10, pollMs: 60000 }, env: {}, netPolicy: policy, engines: { motrix: native }, probeContentLength: async () => null })
  try {
    const result = await c.download({ url: 'https://example.com/a.bin', save_dir: root, engine: 'motrix', wait_seconds: 0 }, owner)
    if (!initialPaused) await c.control({ task_ref: result.task_ref, action: 'pause' }, owner)
    assert.equal(c.queue.stats().motrix.active, 0)
    assert.equal(c.watchdog.has(result.task_ref), false)
    await assert.rejects(c.control({ task_ref: result.task_ref, action: 'resume' }, owner), error => error.code === 'E_ENGINE_UNAVAILABLE')
    assert.equal(c.watchdog.has(result.task_ref), true, 'uncertain native resume needs byte-cap enforcement and reconciliation')
    assert.equal(c.queue.stats().motrix.active, 1)
    for (let i = 0; i < 6; i++) await c.watchdog.tickNow(result.task_ref)
    assert.equal(c.watchdog.has(result.task_ref), true)
    assert.equal(c.queue.stats().motrix.active, 1, 'RPC observation failures do not stop a resumed native transfer')
    offline = false
    state = outcome === 'completed' ? 'completed' : 'downloading'
    bytesDone = outcome === 'completed' ? 5 : 20
    await c.watchdog.tickNow(result.task_ref)
    assert.equal(c.queue.stats().motrix.active, 0)
    assert.equal(c.watchdog.has(result.task_ref), false)
    assert.equal((await c.list({}, owner)).tasks[0].status, outcome === 'completed' ? 'completed' : 'failed')
    assert.equal(actions.filter(action => action === 'resume').length, 1, 'uncertainty never automatically repeats native resume')
    assert.equal(actions.filter(action => action === 'purge').length, outcome === 'completed' ? 0 : 1)
  } finally { await c.dispose() }
})

for (const code of ['E_ENGINE_REJECTED', 'E_UNSUPPORTED']) test('explicit resume refusal ' + code + ' releases its unused slot and stays paused', async () => {
  const native = { capabilities: { resume: true }, async probe() { return { available: true } }, async submit() { return { nativeId: 'reject-' + code, task: { status: 'paused' } } }, async control() { throw Object.assign(new Error('not accepted'), { code }) } }
  const c = createConductor({ cfg, env: {}, netPolicy: policy, engines: { motrix: native }, probeContentLength: async () => null })
  try {
    const result = await c.download({ url: 'https://example.com/a.bin', save_dir: root, engine: 'motrix', wait_seconds: 0 }, owner)
    await assert.rejects(c.control({ task_ref: result.task_ref, action: 'resume' }, owner), error => error.code === code)
    assert.equal(c.queue.stats().motrix.active, 0)
    assert.equal(c.watchdog.has(result.task_ref), false)
    assert.equal((await c.list({}, owner)).tasks[0].status, 'paused')
  } finally { await c.dispose() }
})

test.after(() => fs.rmSync(root, { recursive: true, force: true }))
