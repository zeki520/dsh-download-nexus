import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import http from 'node:http'
import { setTimeout as delay } from 'node:timers/promises'
import { createConductor } from '../lib/conductor.mjs'
import { createEngineQueue } from '../lib/engine-queue.mjs'
import { createNetPolicy } from '../lib/net-policy.mjs'
import { createDirectEngine } from '../engines/direct.mjs'
import { createHfEngine } from '../engines/hf.mjs'
import { createYtdlpEngine } from '../engines/ytdlp.mjs'
import { loadConfig } from '../lib/config.mjs'
import { ConductorError } from '../lib/errors.mjs'

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'nexus-runtime-'))
const cfg = { ...loadConfig({ defaultSaveDir: root, allowedRoots: [root], proxyCandidates: [] }, { cwd: root, env: {} }), proxyCandidates: [], pollMs: 10, requestTimeoutMs: 5000 }
const owner = { agent: { id: 'runtime-a' } }
const foreign = { agent: { id: 'runtime-b' } }
const policy = { async assertRemoteTargetAllowed() { return { binding: 'pinned-direct', verifiable: true } } }
const ids = ['motrix', 'direct', 'ytdlp', 'hf']
const urls = { motrix: 'https://example.com/a.bin', direct: 'https://example.com/a.bin', ytdlp: 'https://www.youtube.com/watch?v=fixture', hf: 'https://huggingface.co/owner/model' }
function gate() { let resolve; const promise = new Promise(r => { resolve = r }); return { promise, resolve } }
function fakeEngine(extra = {}) { return { async probe() { return { available: true } }, capabilities: { pause: false, resume: false, cancel: false, purge: false }, async info() { return { connected: true } }, async status() { return null }, async waitFor() { return { task: null, timedOut: false } }, ...extra } }
function setup(engineId, engine, queue) {
  const engines = Object.fromEntries(ids.map(id => [id, fakeEngine()]))
  engines[engineId] = engine
  const q = queue || createEngineQueue({ limits: Object.fromEntries(ids.map(id => [id, { concurrency: 1, queue: 8, waitMs: 3000 }])) })
  return createConductor({ cfg, env: {}, engines, queue: q, netPolicy: policy, probeContentLength: async () => null, probeHfMetadata: async () => ({ ok: false }) })
}
async function soon(promise, timeout = 250) { let timer; try { return await Promise.race([promise, new Promise(resolve => { timer = setTimeout(() => resolve(null), timeout) })]) } finally { clearTimeout(timer) } }
async function until(predicate, timeout = 1000) { const end = Date.now() + timeout; while (!predicate() && Date.now() < end) await delay(5); assert.ok(predicate(), 'condition must become true') }
const args = engine => ({ url: urls[engine], save_dir: root, engine, wait_seconds: 0 })

for (const id of ids) test(id + ' zero wait exposes a live handle before blocking submit finishes', async () => {
  const finish = gate()
  let started = false
  const c = setup(id, fakeEngine({ async submit({ signal, onProgress }) {
    started = true
    onProgress?.({ bytesDone: 5, bytesTotal: 20, progress: 25 })
    await Promise.race([finish.promise, new Promise((_, reject) => signal.addEventListener('abort', () => reject(new ConductorError('E_CANCELLED', 'cancel')), { once: true }))])
    return { nativeId: id + '-native', task: { status: 'completed', bytesDone: 20, bytesTotal: 20, saveDir: root } }
  } }))
  const pending = c.download(args(id), owner)
  try {
    const result = await soon(pending)
    assert.ok(result, 'wait_seconds=0 must not wait for transfer completion')
    assert.ok(started)
    assert.match(result.task_ref, /^(motrix|direct|ytdlp|hf):/)
    const live = await c.status({ task_ref: result.task_ref }, owner)
    assert.equal(live.task.status, 'downloading')
    assert.equal(live.task.bytes_done, 5)
    await assert.rejects(c.status({ task_ref: result.task_ref }, foreign), e => e.code === 'E_NOT_FOUND')
    finish.resolve()
    const done = await c.status({ task_ref: result.task_ref, wait_seconds: 1 }, owner)
    assert.equal(done.task_ref, result.task_ref)
    assert.equal(done.task.status, 'completed')
    assert.equal(c.queue.stats()[id].active, 0)
    const alias = await c.status({ task_ref: id + ':' + id + '-native' }, owner)
    assert.equal(alias.task.status, 'completed')
  } finally { finish.resolve(); await pending.catch(() => {}); await c.dispose() }
})

test('queued handles remain visible and cancellation prevents their engine from starting', async () => {
  const finish = gate()
  let starts = 0
  const c = setup('direct', fakeEngine({ async submit({ signal }) {
    const number = ++starts
    await Promise.race([finish.promise, new Promise((_, reject) => signal.addEventListener('abort', () => reject(new ConductorError('E_CANCELLED', 'cancel')), { once: true }))])
    return { nativeId: 'direct-' + number, task: { status: 'completed', saveDir: root } }
  } }))
  const firstPromise = c.download(args('direct'), owner)
  try {
    const first = await soon(firstPromise)
    assert.ok(first, 'first task must be nonblocking')
    const second = await soon(c.download(args('direct'), owner))
    assert.ok(second, 'queued task must receive a handle immediately')
    assert.equal(second.task.status, 'queued')
    assert.equal((await c.status({}, owner)).tasks.length, 2)
    const cancelled = await c.control({ task_ref: second.task_ref, action: 'cancel' }, owner)
    assert.equal(cancelled.task.status, 'cancelled')
    assert.equal((await c.status({ task_ref: second.task_ref }, owner)).task.status, 'cancelled')
    assert.equal(c.queue.stats().direct.queued, 0)
    finish.resolve()
    await c.status({ task_ref: first.task_ref, wait_seconds: 1 }, owner)
    assert.equal(starts, 1)
    assert.equal(c.queue.stats().direct.active, 0)
  } finally { finish.resolve(); await firstPromise.catch(() => {}); await c.dispose() }
})

test('observation timeout preserves the transfer and lease until actual termination', async () => {
  const finish = gate()
  const c = setup('direct', fakeEngine({ async submit({ signal }) {
    await Promise.race([finish.promise, new Promise((_, reject) => signal.addEventListener('abort', () => reject(new ConductorError('E_CANCELLED', 'cancel')), { once: true }))])
    return { nativeId: 'wait-native', task: { status: 'completed', saveDir: root } }
  } }))
  const pending = c.download({ ...args('direct'), wait_seconds: 1 }, owner)
  try {
    const result = await soon(pending, 1600)
    assert.ok(result, 'one-second observer must finish while transfer still waits')
    assert.equal(result.timed_out, true)
    assert.equal(c.queue.stats().direct.active, 1)
    finish.resolve()
    assert.equal((await c.status({ task_ref: result.task_ref, wait_seconds: 1 }, owner)).task.status, 'completed')
    assert.equal(c.queue.stats().direct.active, 0)
  } finally { finish.resolve(); await pending.catch(() => {}); await c.dispose() }
})

test('unknown Motrix acceptance retains its slot and never submits again', async () => {
  let submissions = 0
  const c = setup('motrix', fakeEngine({ async submit() { submissions += 1; throw new ConductorError('E_SUBMISSION_UNKNOWN', 'response lost') } }))
  try {
    const result = await c.download(args('motrix'), owner)
    assert.equal(result.task.status, 'submission_unknown')
    assert.equal(c.queue.stats().motrix.active, 1)
    assert.equal((await c.status({ task_ref: result.task_ref }, owner)).task.status, 'submission_unknown')
    await assert.rejects(c.control({ task_ref: result.task_ref, action: 'resume' }, owner), e => e.code === 'E_UNSUPPORTED')
    assert.equal(submissions, 1)
  } finally { await c.dispose() }
})

test('actual Direct cancellation aborts the HTTP stream and retains a cancelled record', async () => {
  const began = gate()
  const closed = gate()
  const server = http.createServer((_req, res) => {
    res.writeHead(200, { 'content-type': 'application/octet-stream' })
    res.write(Buffer.alloc(10))
    began.resolve()
    res.on('close', () => closed.resolve())
  })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  const netPolicy = createNetPolicy({ allowLoopback: true })
  const direct = createDirectEngine({ cfg, netPolicy })
  const c = createConductor({ cfg, env: {}, engines: { direct }, netPolicy })
  const pending = c.download({ ...args('direct'), url: 'http://127.0.0.1:' + server.address().port + '/live.bin' }, owner)
  try {
    const result = await soon(pending)
    assert.ok(result, 'actual HTTP download must return its running handle')
    await began.promise
    await until(() => fs.readdirSync(root).some(name => name.includes('.part')))
    const cancelled = await c.control({ task_ref: result.task_ref, action: 'cancel' }, owner)
    assert.equal(cancelled.task.status, 'cancelled')
    assert.ok(await soon(closed.promise.then(() => true)), 'HTTP socket must close')
    assert.equal(c.queue.stats().direct.active, 0)
    assert.equal(fs.readdirSync(root).some(name => name.includes('.part')), false)
    assert.equal(fs.existsSync(path.join(root, 'live.bin')), false)
    assert.equal((await c.status({ task_ref: result.task_ref }, owner)).task.status, 'cancelled')
  } finally { server.closeAllConnections(); await pending.catch(() => {}); await c.dispose(); await new Promise(resolve => server.close(resolve)) }
})

test('HF and yt-dlp do not advertise task pause or resume through CLI continuation support', () => {
  for (const engine of [createHfEngine({ cfg }), createYtdlpEngine({ cfg })]) {
    assert.equal(engine.capabilities.pause, false)
    assert.equal(engine.capabilities.resume, false)
  }
})

test.after(() => fs.rmSync(root, { recursive: true, force: true }))
