import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import fsp from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import http from 'node:http'
import https from 'node:https'
import { Readable } from 'node:stream'
import { createHash } from 'node:crypto'
import { downloadDirect } from '../lib/http.mjs'
import { createDirectEngine } from '../engines/direct.mjs'
import { createConductor } from '../lib/conductor.mjs'
import { loadConfig } from '../lib/config.mjs'
import { createEngineQueue } from '../lib/engine-queue.mjs'
import { emptyTaskSnapshot } from '../lib/task-snapshot.mjs'

// A missing injection hook must fail RED without ever opening a network socket.
const actualHttp = http.request, actualHttps = https.request
const noNetwork = () => { throw Object.assign(new Error('Real network is forbidden in this fixture'), { code: 'FIXTURE_EXTERNAL_REQUEST' }) }
test.before(() => { http.request = noNetwork; https.request = noNetwork })
test.after(() => { http.request = actualHttp; https.request = actualHttps })
const HELLO = '2cf24dba5fb0a30e26e83b2ac5b9e29e1b161e5c1fa7425e73043362938b9824'
const EMPTY = 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855'
const digest = text => createHash('sha256').update(text).digest('hex')
function deferred() { let resolve; const promise = new Promise(r => { resolve = r }); return { promise, resolve } }
function failed(code = 'ECONNRESET') { return Object.assign(new Error('controlled stream failure'), { code }) }
function full(body = 'hello', headers = {}) { return { status: 200, headers: { 'content-length': String(Buffer.byteLength(body)), ...headers }, chunks: [body] } }
function partial(headers = {}) { return { status: 200, headers: { 'content-length': '11', 'accept-ranges': 'bytes', etag: '"v1"', ...headers }, chunks: ['hello '], error: failed() } }
function suffix(headers = {}) { return { status: 206, headers: { 'content-range': 'bytes 6-10/11', 'content-length': '5', etag: '"v1"', ...headers }, chunks: ['world'] } }
function fixture(t, steps) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nexus-direct-reliability-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  const requests = [], policies = [], sleeps = [], responses = []
  const netPolicy = { async assertUrlAllowed(raw) { policies.push(raw); return { url: new URL(raw), addresses: [{ address: '203.0.113.10', family: 4 }] } } }
  const requestOnceImpl = async args => {
    requests.push({ url: args.allowed.url.toString(), headers: { ...args.headers }, method: args.method })
    assert.ok(steps.length, 'one worker exceeded its explicit transport response budget')
    const step = steps.shift()
    if (step.throw) throw step.throw
    const response = Readable.from((async function* () {
      for (const chunk of step.chunks || []) yield Buffer.from(chunk)
      if (step.error) throw step.error
    })())
    response.statusCode = step.status ?? 200
    response.statusMessage = 'fixture'
    response.headers = step.headers || {}
    response.socket = { remoteAddress: step.remoteAddress || '203.0.113.10' }
    responses.push(response)
    return response
  }
  const run = options => downloadDirect({ url: 'https://assets.example/file.bin', saveDir: dir, filename: 'file.bin', netPolicy, maxBytes: 100, timeoutMs: 1000, requestOnceImpl, now: () => Date.UTC(2026, 0, 1), random: () => 0, sleep: async (ms, { signal } = {}) => { if (signal?.aborted) throw Object.assign(new Error('cancelled'), { code: 'E_CANCELLED' }); sleeps.push(ms) }, ...options })
  return { dir, requests, policies, sleeps, responses, run, netPolicy }
}
function noProducts(f) { assert.deepEqual(fs.readdirSync(f.dir), []) }

test('Direct validates SHA-256 and awaits verifying before exposing the actual final file', async t => {
  const f = fixture(t, [full()]), entered = deferred(), release = deferred(), phases = []
  const pending = f.run({ expectedSha256: HELLO, onPhase: async phase => { phases.push(phase); if (phase === 'verifying') { entered.resolve(); await release.promise } } })
  try {
    await Promise.race([entered.promise, pending.then(() => { throw new Error('published before verification barrier') })])
    assert.equal(fs.existsSync(path.join(f.dir, 'file.bin')), false)
    assert.equal(fs.readdirSync(f.dir).length, 1)
  } finally { release.resolve() }
  const result = await pending
  assert.equal(fs.readFileSync(result.path, 'utf8'), 'hello')
  assert.equal(result.bytes, 5)
  assert.equal(phases.at(-1), 'verifying')
  assert.equal(f.requests[0].headers['accept-encoding'], 'identity')
})
test('a wrong user checksum never publishes or retries the completed body', async t => {
  const f = fixture(t, [full(), full()])
  await assert.rejects(f.run({ expectedSha256: EMPTY }), error => error.code === 'E_HASH_MISMATCH')
  assert.equal(f.requests.length, 1); assert.deepEqual(f.sleeps, []); noProducts(f)
})
test('a zero-byte body is verified using its real SHA-256', async t => {
  const f = fixture(t, [full('')]), result = await f.run({ expectedSha256: EMPTY })
  assert.equal(result.bytes, 0); assert.equal(fs.statSync(result.path).size, 0)
})
test('declared length mismatch is permanent and leaves no published or partial file', async t => {
  const f = fixture(t, [full('hello', { 'content-length': '6' }), full()])
  await assert.rejects(f.run(), error => error.code === 'E_IO')
  assert.equal(f.requests.length, 1); noProducts(f)
})
test('a confirmed partial resumes with exact Range If-Range length and complete-file hash', async t => {
  const f = fixture(t, [partial(), suffix()]), progress = []
  const result = await f.run({ expectedSha256: digest('hello world'), onProgress: value => progress.push(value.bytes) })
  assert.equal(fs.readFileSync(result.path, 'utf8'), 'hello world')
  assert.equal(result.bytes, 11)
  assert.equal(f.requests[1].headers.range, 'bytes=6-')
  assert.equal(f.requests[1].headers['if-range'], '"v1"')
  assert.deepEqual(f.policies, ['https://assets.example/file.bin', 'https://assets.example/file.bin'])
  assert.deepEqual(progress, [6, 11]); assert.deepEqual(f.sleeps, [250])
})
for (const [name, headers] of [
  ['absent Accept-Ranges', { 'accept-ranges': '' }],
  ['weak ETag even with an old Last-Modified', { etag: 'W/"v1"', 'last-modified': 'Wed, 31 Dec 2025 23:58:00 GMT', date: 'Thu, 01 Jan 2026 00:00:00 GMT' }],
  ['malformed ETag even with an old Last-Modified', { etag: 'not-quoted', 'last-modified': 'Wed, 31 Dec 2025 23:58:00 GMT', date: 'Thu, 01 Jan 2026 00:00:00 GMT' }],
  ['encoded initial representation', { 'content-encoding': 'gzip' }],
]) test('an unprovable partial restarts from zero: ' + name, async t => {
  const f = fixture(t, [partial(headers), full('hello world')]), result = await f.run()
  assert.equal(f.requests[1].headers.range, undefined)
  assert.equal(fs.readFileSync(result.path, 'utf8'), 'hello world')
})
test('Last-Modified is usable only without any ETag and with same-response Date at least 60 seconds later', async t => {
  const headers = { etag: undefined, 'last-modified': 'Wed, 31 Dec 2025 23:58:00 GMT', date: 'Thu, 01 Jan 2026 00:00:00 GMT' }
  const f = fixture(t, [partial(headers), suffix({ etag: undefined, 'last-modified': headers['last-modified'] })]), result = await f.run()
  assert.equal(f.requests[1].headers['if-range'], headers['last-modified'])
  assert.equal(fs.readFileSync(result.path, 'utf8'), 'hello world')
})
for (const [name, lastModified, date] of [
  ['too recent', 'Wed, 31 Dec 2025 23:59:01 GMT', 'Thu, 01 Jan 2026 00:00:00 GMT'],
  ['future modification', 'Thu, 01 Jan 2026 00:01:00 GMT', 'Thu, 01 Jan 2026 00:00:00 GMT'],
  ['invalid modified date', 'yesterday', 'Thu, 01 Jan 2026 00:00:00 GMT'],
  ['invalid response date', 'Wed, 31 Dec 2025 23:58:00 GMT', 'today'],
  ['wrong weekday', 'Thu, 31 Dec 2025 23:58:00 GMT', 'Thu, 01 Jan 2026 00:00:00 GMT'],
]) test('Last-Modified is not promoted to a strong validator: ' + name, async t => {
  const f = fixture(t, [partial({ etag: undefined, 'last-modified': lastModified, date }), full('hello world')]), result = await f.run()
  assert.equal(f.requests[1].headers.range, undefined)
  assert.equal(fs.readFileSync(result.path, 'utf8'), 'hello world')
})
test('a 200 response ignoring Range resets old bytes and hashes its entire new representation', async t => {
  const f = fixture(t, [partial(), full('new content', { etag: '"v2"' })]), result = await f.run({ expectedSha256: digest('new content') })
  assert.equal(f.requests[1].headers.range, 'bytes=6-')
  assert.equal(f.requests.length, 2)
  assert.equal(fs.readFileSync(result.path, 'utf8'), 'new content')
})
test('416 never promotes the old partial to completed and uses a counted full restart', async t => {
  const f = fixture(t, [partial(), { status: 416, headers: { 'content-range': 'bytes */11', etag: '"v1"' } }, full('replacement')])
  const result = await f.run({ expectedSha256: digest('replacement') })
  assert.equal(f.requests.length, 3); assert.equal(f.requests[2].headers.range, undefined)
  assert.equal(fs.readFileSync(result.path, 'utf8'), 'replacement')
})
for (const [name, headers] of [['changed validator', { etag: '"v2"' }], ['missing validator', { etag: undefined }], ['changed total', { 'content-range': 'bytes 6-10/12' }]]) {
  test('a changed entity is never appended and uses the remaining full attempt: ' + name, async t => {
    const f = fixture(t, [partial(), suffix(headers), full('replacement')]), result = await f.run({ expectedSha256: digest('replacement') })
    assert.equal(f.requests.length, 3); assert.equal(f.requests[2].headers.range, undefined)
    assert.equal(fs.readFileSync(result.path, 'utf8'), 'replacement')
  })
}
for (const [name, headers, chunks] of [
  ['wrong offset', { 'content-range': 'bytes 5-10/11' }, ['world']],
  ['unknown total', { 'content-range': 'bytes 6-10/*' }, ['world']],
  ['unsafe integer', { 'content-range': 'bytes 9007199254740992-9007199254740993/9007199254740994' }, ['world']],
  ['range end exceeds total', { 'content-range': 'bytes 6-11/11' }, ['world']],
  ['total exceeds file cap', { 'content-range': 'bytes 6-10/101' }, ['world']],
  ['content-length differs from range', { 'content-length': '4' }, ['world']],
  ['encoded resumed representation', { 'content-encoding': 'gzip' }, ['world']],
  ['multipart response', { 'content-type': 'multipart/byteranges; boundary=fixture' }, ['world']],
  ['short chunked body', { 'content-length': undefined }, ['worl']],
  ['overlong chunked body', { 'content-length': undefined }, ['world!']],
]) test('invalid resumed protocol is permanent and never publishes: ' + name, async t => {
  const second = suffix(headers); second.chunks = chunks
  const f = fixture(t, [partial(), second, full()])
  await assert.rejects(f.run(), error => ['E_RANGE', 'E_IO'].includes(error.code))
  assert.equal(f.requests.length, 2); noProducts(f)
})
test('effective redirected URL including query is part of entity identity even when ETag and length match', async t => {
  const redirectA = { status: 302, headers: { location: 'https://cdn.example/object?key=A' } }
  const redirectB = { status: 302, headers: { location: 'https://cdn.example/object?key=B' } }
  const f = fixture(t, [redirectA, partial(), redirectB, suffix(), redirectB, full('new content')])
  const result = await f.run({ expectedSha256: digest('new content'), headers: { authorization: 'Bearer secret', cookie: 'session=secret' } })
  assert.equal(f.requests.length, 6)
  assert.equal(f.requests[3].headers.authorization, undefined)
  assert.equal(f.requests[3].headers.cookie, undefined)
  assert.equal(f.requests[5].headers.range, undefined)
  assert.equal(fs.readFileSync(result.path, 'utf8'), 'new content')
  assert.deepEqual(f.policies, f.requests.map(value => value.url))
})
test('caller Range and If-Range keep their original semantics without automatic append', async t => {
  const f = fixture(t, [suffix({ 'content-range': 'bytes 6-10/11' }), suffix({ 'content-range': 'bytes 6-10/11' })])
  const result = await f.run({ headers: { range: 'bytes=6-10', 'if-range': '"caller"' }, expectedSha256: digest('world') })
  assert.equal(result.bytes, 5); assert.equal(f.requests.length, 1)
  assert.equal(f.requests[0].headers.range, 'bytes=6-10'); assert.equal(f.requests[0].headers['if-range'], '"caller"')
  assert.equal(fs.readFileSync(result.path, 'utf8'), 'world')
})
for (const [status, value, delay] of [[429, '2', 2000], [503, 'Thu, 01 Jan 2026 00:00:03 GMT', 3000]]) test('Direct respects Retry-After on HTTP ' + status, async t => {
  const f = fixture(t, [{ status, headers: { 'retry-after': value } }, full()]), result = await f.run()
  assert.equal(result.bytes, 5); assert.deepEqual(f.sleeps, [delay]); assert.equal(f.requests.length, 2)
})
test('one worker has at most three transient transfer attempts and two bounded waits', async t => {
  const f = fixture(t, [{ throw: failed() }, { throw: failed() }, { throw: failed() }, full()])
  await assert.rejects(f.run(), error => error.code === 'ECONNRESET')
  assert.equal(f.requests.length, 3); assert.deepEqual(f.sleeps, [250, 500]); noProducts(f)
})
for (const [name, step] of [['HTTP 401', { status: 401 }], ['HTTP 403', { status: 403 }], ['HTTP 404', { status: 404 }], ['TLS', { throw: failed('CERT_HAS_EXPIRED') }], ['permission', { throw: failed('EACCES') }], ['SSRF', { throw: failed('E_TARGET') }]]) test('Direct does not retry permanent ' + name, async t => {
  const f = fixture(t, [step, full()])
  await assert.rejects(f.run())
  assert.equal(f.requests.length, 1); assert.deepEqual(f.sleeps, []); noProducts(f)
})
test('a server-required wait beyond budget ends without another GET', async t => {
  const f = fixture(t, [{ status: 429, headers: { 'retry-after': '6' } }, full()])
  await assert.rejects(f.run(), error => error.code === 'E_IO')
  assert.equal(f.requests.length, 1); assert.deepEqual(f.sleeps, []); noProducts(f)
})
test('cancellation during backoff and immediately after it never dispatches another GET', async t => {
  for (const rejectWait of [true, false]) {
    const f = fixture(t, [{ throw: failed() }, full()]), controller = new AbortController()
    await assert.rejects(f.run({ signal: controller.signal, sleep: async () => { controller.abort(); if (rejectWait) throw Object.assign(new Error('cancelled'), { code: 'E_CANCELLED' }) } }), error => error.code === 'E_CANCELLED')
    assert.equal(f.requests.length, 1); noProducts(f)
  }
})
test('cancellation accepted at the verifying barrier prevents hash and publication', async t => {
  const f = fixture(t, [full()]), controller = new AbortController(), entered = deferred(), release = deferred()
  const pending = f.run({ signal: controller.signal, expectedSha256: HELLO, onPhase: async phase => { if (phase === 'verifying') { entered.resolve(); await release.promise } } })
  try {
    await Promise.race([entered.promise, pending.then(() => { throw new Error('published before verifying') })])
    controller.abort()
  } finally { release.resolve() }
  await assert.rejects(pending, error => error.code === 'E_CANCELLED'); noProducts(f)
})
test('a failed verifying persistence barrier prevents every hash read and final publication', async t => {
  const f = fixture(t, [full()]); let reads = 0
  const fsImpl = { ...fsp, async open(...args) {
    const handle = await fsp.open(...args)
    return new Proxy(handle, { get(target, name) { if (name === 'read') return async (...values) => { reads++; return target.read(...values) }; const value = target[name]; return typeof value === 'function' ? value.bind(target) : value } })
  } }
  await assert.rejects(f.run({ fsImpl, onPhase: async phase => { if (phase === 'verifying') throw Object.assign(new Error('known storage failure'), { code: 'E_STORAGE' }) } }), error => error.code === 'E_STORAGE')
  assert.equal(reads, 0); noProducts(f)
})
test('a final name established during verification is preserved by actual atomic publication', async t => {
  const f = fixture(t, [full()]), foreign = path.join(f.dir, 'file.bin')
  const result = await f.run({ expectedSha256: HELLO, onPhase: async phase => { if (phase === 'verifying') fs.writeFileSync(foreign, 'FOREIGN-KEEP') } })
  assert.equal(fs.readFileSync(foreign, 'utf8'), 'FOREIGN-KEEP')
  assert.equal(path.basename(result.path), 'file (1).bin'); assert.equal(fs.readFileSync(result.path, 'utf8'), 'hello')
})
test('an actual atomic publish wins over a late cancellation without losing its file or metadata', async t => {
  const f = fixture(t, [full()]), controller = new AbortController()
  const fsImpl = { ...fsp, async link(...args) { await fsp.link(...args); controller.abort() } }
  const result = await f.run({ expectedSha256: HELLO, signal: controller.signal, fsImpl })
  assert.equal(result.path, path.join(f.dir, 'file.bin')); assert.equal(result.bytes, 5)
  assert.equal(fs.readFileSync(result.path, 'utf8'), 'hello')
})
test('a part replaced during a retry wait is never written or removed by this worker', async t => {
  const f = fixture(t, [partial(), suffix()]); let replacement, saved
  await assert.rejects(f.run({ sleep: async () => {
    replacement = path.join(f.dir, fs.readdirSync(f.dir).find(name => name.endsWith('.part')))
    saved = path.join(f.dir, 'detached'); fs.renameSync(replacement, saved); fs.writeFileSync(replacement, 'FOREIGN-KEEP')
  } }), error => error.code === 'E_FILE_IDENTITY')
  assert.equal(f.requests.length, 1)
  assert.equal(fs.readFileSync(replacement, 'utf8'), 'FOREIGN-KEEP'); assert.equal(fs.readFileSync(saved, 'utf8'), 'hello ')
})

const execA = { agent: { id: 'integrity-owner' } }, execB = { agent: { id: 'foreign-owner' } }
async function until(predicate, label = 'observable task condition') {
  const end = Date.now() + 1500
  while (!predicate() && Date.now() < end) await new Promise(resolve => setImmediate(resolve))
  assert.ok(predicate(), label)
}
function integration(t, { steps = [full()], fsImpl, save, close, transfer } = {}) {
  const f = fixture(t, steps), calls = { motrix: 0, direct: 0, ytdlp: 0, hf: 0 }, events = []
  const cfg = loadConfig({ defaultSaveDir: f.dir, allowedRoots: [f.dir], proxyCandidates: [], pollMs: 5 }, { cwd: f.dir, env: {} })
  const netPolicy = { ...f.netPolicy, async assertRemoteTargetAllowed() { return { binding: 'pinned-direct', verifiable: true, fakeIp: false } } }
  // The actual Direct engine receives the real HTTP transfer with only the transport and filesystem dependencies controlled.
  let submitSignal, lateProgress
  const direct = createDirectEngine({ cfg, netPolicy, downloadDirectImpl: options => {
    submitSignal = options.signal; lateProgress = options.onProgress
    return transfer ? transfer(options, f) : f.run({ ...options, fsImpl })
  } })
  const engines = Object.fromEntries(Object.keys(calls).map(id => [id, {
    capabilities: { pause: false, resume: false, purge: false },
    async probe() { return { available: true } },
    async submit() { calls[id]++; return { nativeId: 'fixture-' + id, task: { status: 'completed', bytesDone: 5, bytesTotal: 5 } } },
    async status() { return null }, async control() { throw new Error('unexpected native control') },
  }]))
  const submit = direct.submit.bind(direct)
  engines.direct = { ...direct, async submit(options) { calls.direct++; return submit(options) } }
  const queue = createEngineQueue({ limits: Object.fromEntries(Object.keys(calls).map(id => [id, { concurrency: 1, queue: 8, waitMs: 1000 }])) })
  let releases = 0
  const acquire = queue.acquire.bind(queue)
  queue.acquire = async (...args) => {
    const lease = await acquire(...args)
    return new Proxy(lease, { get(target, key) { if (key === 'release') return () => { releases++; return target.release() }; const value = target[key]; return typeof value === 'function' ? value.bind(target) : value } })
  }
  const store = { backend: 'host', value: emptyTaskSnapshot(), saves: [], closes: 0,
    async load() { return structuredClone(store.value) },
    async save(next) { store.saves.push(structuredClone(next)); await save?.(next); store.value = structuredClone(next) },
    async close() { events.push('store.close'); store.closes++; await close?.() },
  }
  const c = createConductor({ cfg, env: {}, homeDir: f.dir, engines, netPolicy, queue, store, probeContentLength: async () => null })
  t.after(() => c.dispose().catch(() => {}))
  return { ...f, c, calls, queue, store, events, get signal() { return submitSignal }, get progress() { return lateProgress }, get releases() { return releases }, args: { url: 'https://assets.example/file.bin?token=URL_SECRET_P4', save_dir: f.dir, filename: 'file.bin', expected_sha256: HELLO } }
}
for (const [name, value] of [['empty', ''], ['null', null], ['numeric', 1], ['undefined', undefined], ['space', ' ' + HELLO], ['newline', HELLO + '\n'], ['short', HELLO.slice(1)], ['nonhex', 'g'.repeat(64)]]) {
  test('conductor rejects explicit malformed hash before all adapter submits: ' + name, async t => {
    const x = integration(t)
    try {
      await assert.rejects(x.c.download({ ...x.args, expected_sha256: value }, execA), error => error.code === 'E_TARGET')
      assert.deepEqual(x.calls, { motrix: 0, direct: 0, ytdlp: 0, hf: 0 }); assert.equal(x.requests.length, 0)
    } finally { await x.c.dispose() }
  })
}
for (const [name, patch] of [['Motrix', { engine: 'motrix' }], ['HF engine', { engine: 'hf' }], ['video engine', { engine: 'ytdlp' }], ['video URL', { url: 'https://www.youtube.com/watch?v=fixture' }], ['HF URL', { url: 'https://huggingface.co/org/model' }], ['torrent', { url: 'https://assets.example/file.torrent' }], ['magnet', { url: 'magnet:?xt=urn:btih:0123456789012345678901234567890123456789' }], ['non-HTTP', { url: 'ftp://assets.example/file.bin' }]]) {
  test('conductor refuses unsupported user checksum before all adapter submits: ' + name, async t => {
    const x = integration(t)
    try {
      await assert.rejects(x.c.download({ ...x.args, ...patch }, execA), error => error.code === 'E_UNSUPPORTED')
      assert.deepEqual(x.calls, { motrix: 0, direct: 0, ytdlp: 0, hf: 0 }); assert.equal(x.requests.length, 0)
    } finally { await x.c.dispose() }
  })
}
test('auto plus uppercase SHA selects real Direct before its first submission and keeps the owned stable task shape', async t => {
  const x = integration(t)
  try {
    const result = await x.c.download({ ...x.args, engine: 'auto', expected_sha256: HELLO.toUpperCase(), headers: { authorization: 'Bearer HEADER_SECRET_P4' }, wait_seconds: 1 }, execA)
    assert.equal(result.engine, 'direct'); assert.equal(result.task.status, 'completed')
    assert.equal(fs.readFileSync(result.final_path, 'utf8'), 'hello')
    assert.deepEqual(x.calls, { motrix: 0, direct: 1, ytdlp: 0, hf: 0 }); assert.equal(x.requests.length, 1)
    assert.match(result.reason, /SHA-256/)
    assert.equal(Object.keys(result.task).length, 21)
    assert.equal(result.task.capabilities.pause, false); assert.equal(result.task.capabilities.resume, false)
    assert.equal(result.task.capabilities.resume_from_break, true)
    await assert.rejects(x.c.status({ task_ref: result.task_ref }, execB), error => error.code === 'E_NOT_FOUND')
    const serialized = JSON.stringify(x.store.saves)
    for (const secret of [HELLO, 'URL_SECRET_P4', 'HEADER_SECRET_P4', 'expected_sha256', 'authorization', 'etag']) assert.equal(serialized.includes(secret), false, secret)
    assert.equal(x.releases, 1)
  } finally { await x.c.dispose() }
})
test('runtime awaits durable verifying before the real adapter performs any hash read or final publication', async t => {
  const entered = deferred(), release = deferred(); let hashReads = 0
  const fsImpl = { ...fsp, async open(...args) {
    const handle = await fsp.open(...args)
    return new Proxy(handle, { get(target, key) { if (key === 'read') return async (...values) => { hashReads++; return target.read(...values) }; const value = target[key]; return typeof value === 'function' ? value.bind(target) : value } })
  } }
  const x = integration(t, { fsImpl, async save(next) { if (next.records.some(row => row.task.status === 'verifying')) { entered.resolve(); await release.promise } } })
  try {
    const submitted = await x.c.download(x.args, execA)
    await until(() => x.store.saves.some(next => next.records.some(row => row.task.status === 'verifying')) || x.c.registry.list().some(row => ['completed', 'failed'].includes(row.task.status)), 'actual adapter must enter verifying')
    assert.ok(x.store.saves.some(next => next.records.some(row => row.task.status === 'verifying')))
    await new Promise(resolve => setImmediate(resolve))
    assert.equal(hashReads, 0); assert.equal(fs.existsSync(path.join(x.dir, 'file.bin')), false)
    assert.equal(x.queue.stats().direct.active, 1); assert.equal(x.releases, 0)
    x.progress({ bytes: 1, total: 5 })
    assert.equal(x.c.registry.mustGet(submitted.task_ref).task.status, 'verifying', 'late progress cannot return a verifying task to downloading')
    release.resolve()
    const done = await x.c.status({ task_ref: submitted.task_ref, wait_seconds: 1 }, execA)
    assert.equal(done.task.status, 'completed'); assert.ok(hashReads >= 1); assert.equal(x.releases, 1)
  } finally { release.resolve(); await x.c.dispose() }
})
test('real adapter checksum failure is classified independently in both runtime and engine history', async t => {
  const x = integration(t)
  try {
    const result = await x.c.download({ ...x.args, expected_sha256: EMPTY, wait_seconds: 1 }, execA)
    assert.equal(result.task.status, 'failed'); assert.equal(result.task.error_code, 'E_HASH_MISMATCH')
    assert.equal((await x.c.engines.direct.list()).tasks[0].errorCode, 'E_HASH_MISMATCH')
    assert.equal(x.requests.length, 1); assert.equal(x.releases, 1); noProducts(x)
  } finally { await x.c.dispose() }
})
for (const action of ['cancel', 'dispose']) test('real hash IO keeps its lease and store open until actual handle close during ' + action, async t => {
  const entered = deferred(), release = deferred(); let reading = false, fdCloses = 0
  const fsImpl = { ...fsp, async open(...args) {
    const handle = await fsp.open(...args)
    return new Proxy(handle, { get(target, key) {
      if (key === 'read') return async (...values) => { reading = true; entered.resolve(); await release.promise; return target.read(...values) }
      if (key === 'close') return async () => { fdCloses++; return target.close() }
      const value = target[key]; return typeof value === 'function' ? value.bind(target) : value
    } })
  } }
  const x = integration(t, { fsImpl })
  let operation
  try {
    const submitted = await x.c.download(x.args, execA)
    await until(() => reading || x.c.registry.list().some(row => ['completed', 'failed'].includes(row.task.status)), 'actual file hash must start')
    assert.equal(reading, true)
    operation = action === 'cancel' ? x.c.control({ task_ref: submitted.task_ref, action: 'cancel' }, execA) : x.c.dispose()
    let settled = false; operation.then(() => { settled = true }, () => { settled = true })
    await until(() => x.signal.aborted)
    assert.equal(settled, false); assert.equal(fdCloses, 0); assert.equal(x.store.closes, 0); assert.equal(x.releases, 0)
    release.resolve(); await operation
    assert.equal(fdCloses, 1); assert.equal(x.releases, 1); noProducts(x)
    if (action === 'cancel') assert.equal((await x.c.status({ task_ref: submitted.task_ref }, execA)).task.status, 'cancelled')
    else assert.equal(x.store.closes, 1)
  } finally { release.resolve(); await operation?.catch(() => {}); await x.c.dispose() }
})
test('a real committed Direct file and metadata survive cancellation accepted after atomic link', async t => {
  let x, cancellation, linked = false
  const fsImpl = { ...fsp, async link(...args) {
    await fsp.link(...args); linked = true
    const ref = x.c.registry.list()[0].ref
    cancellation = x.c.control({ task_ref: ref, action: 'cancel' }, execA)
    await until(() => x.signal.aborted)
  } }
  x = integration(t, { fsImpl })
  try {
    const submitted = await x.c.download(x.args, execA)
    await until(() => linked || x.c.registry.list().some(row => row.task.status === 'failed'), 'actual atomic link must be reached')
    assert.equal(linked, true)
    await cancellation
    const done = await x.c.status({ task_ref: submitted.task_ref }, execA)
    assert.equal(done.task.status, 'cancelled'); assert.equal(done.final_path, path.join(x.dir, 'file.bin'))
    assert.equal(done.task.bytes_done, 5); assert.deepEqual(done.task.files, [done.final_path])
    assert.equal(fs.readFileSync(done.final_path, 'utf8'), 'hello'); assert.equal(x.releases, 1)
    assert.equal(x.store.value.records[0].task.final_path, done.final_path)
  } finally { await cancellation?.catch(() => {}); await x.c.dispose() }
})

test('a same-inode partial mutated during retry is preserved and never appended', async t => {
  const f = fixture(t, [partial(), suffix()]); let modified
  await assert.rejects(f.run({ sleep: async () => {
    modified = path.join(f.dir, fs.readdirSync(f.dir).find(name => name.endsWith('.part')))
    fs.writeFileSync(modified, 'FOREIGN-KEEP')
    fs.utimesSync(modified, new Date('2025-01-01T00:00:00Z'), new Date('2025-01-01T00:00:00Z'))
  } }), error => error.code === 'E_FILE_IDENTITY')
  assert.equal(f.requests.length, 1)
  assert.equal(fs.readFileSync(modified, 'utf8'), 'FOREIGN-KEEP')
  const foreign = fs.statSync(modified, { bigint: true })
  assert.equal(foreign.size, 12n); assert.equal(foreign.mtimeNs, 1735689600000000000n)
})
for (const mode of ['direct', 'proxy-http', 'proxy-connect']) test('a native pre-header request error stays owned until actual ClientRequest close: ' + mode, async t => {
  const f = fixture(t, []), entered = deferred(), released = deferred()
  const { EventEmitter } = await import('node:events')
  const previousHttp = http.request, previousHttps = https.request
  let owned
  const request = () => {
    owned = new EventEmitter(); owned.closed = false
    owned.setTimeout = () => owned
    owned.destroy = () => owned
    owned.end = () => queueMicrotask(() => { owned.emit('error', failed('EACCES')); entered.resolve() })
    released.promise.then(() => { owned.closed = true; owned.emit('close') })
    return owned
  }
  if (mode === 'direct') https.request = request; else http.request = request
  let pending
  try {
    pending = f.run({ requestOnceImpl: undefined, url: (mode === 'proxy-http' ? 'http:' : 'https:') + '//assets.example/file.bin', proxy: mode === 'direct' ? undefined : 'http://127.0.0.1:17890' })
    let settled = false; pending.then(() => { settled = true }, () => { settled = true })
    await entered.promise; await new Promise(resolve => setImmediate(resolve))
    assert.equal(settled, false, 'request error is not proof of request close')
  } finally {
    released.resolve()
    if (pending) await assert.rejects(pending, error => error.code === 'EACCES')
    http.request = previousHttp; https.request = previousHttps
  }
  noProducts(f)
})
test('a resumed Last-Modified representation gaining any ETag uses a full restart', async t => {
  const modified = 'Wed, 31 Dec 2025 23:58:00 GMT', dated = 'Thu, 01 Jan 2026 00:00:00 GMT'
  const f = fixture(t, [partial({ etag: undefined, 'last-modified': modified, date: dated }), suffix({ etag: 'W/"v2"', 'last-modified': modified, date: dated }), full('replacement')])
  const result = await f.run({ expectedSha256: digest('replacement') })
  assert.equal(f.requests.length, 3); assert.equal(f.requests[2].headers.range, undefined)
  assert.equal(fs.readFileSync(result.path, 'utf8'), 'replacement')
})
test('the native idle timeout is transient after request close and can retry within the same worker', async t => {
  const f = fixture(t, []), previous = https.request
  const { EventEmitter } = await import('node:events')
  let attempts = 0
  https.request = (_options, respond) => {
    const req = new EventEmitter(); req.closed = false
    let timeout
    const ordinal = ++attempts
    req.setTimeout = (_ms, callback) => { timeout = callback; return req }
    req.destroy = error => { queueMicrotask(() => { if (error) req.emit('error', error); req.closed = true; req.emit('close') }); return req }
    req.end = () => queueMicrotask(() => {
      if (ordinal === 1) { timeout(); return }
      const res = Readable.from([Buffer.from('hello')]); res.headers = { 'content-length': '5' }; res.statusCode = 200; res.socket = { remoteAddress: '203.0.113.10' }
      res.once('close', () => { req.closed = true; req.emit('close') }); respond(res)
    })
    return req
  }
  try {
    const result = await f.run({ requestOnceImpl: undefined })
    assert.equal(attempts, 2); assert.equal(result.bytes, 5); assert.deepEqual(f.sleeps, [250])
    assert.equal(fs.readFileSync(result.path, 'utf8'), 'hello')
  } finally { https.request = previous }
})
test('a proxy TLS handshake failure remains owned until the TLS socket closes and receives the worker signal', async t => {
  const f = fixture(t, []), entered = deferred(), release = deferred(), controller = new AbortController()
  const { EventEmitter } = await import('node:events'), tls = (await import('node:tls')).default
  const previousHttp = http.request, previousTls = tls.connect
  let seenSignal
  http.request = () => {
    const req = new EventEmitter(); req.closed = false; req.destroy = () => req
    req.end = () => queueMicrotask(() => { req.emit('connect', { statusCode: 200 }, new EventEmitter()); req.closed = true; req.emit('close') })
    return req
  }
  tls.connect = options => {
    seenSignal = options.signal
    const socket = new EventEmitter(); socket.closed = false; socket.destroy = () => socket
    queueMicrotask(() => { socket.emit('error', failed('EACCES')); entered.resolve() })
    release.promise.then(() => { socket.closed = true; socket.emit('close') })
    return socket
  }
  let pending
  try {
    pending = f.run({ requestOnceImpl: undefined, proxy: 'http://127.0.0.1:17890', signal: controller.signal })
    let settled = false; pending.then(() => { settled = true }, () => { settled = true })
    await entered.promise; await new Promise(resolve => setImmediate(resolve))
    assert.equal(settled, false)
    assert.equal(seenSignal, controller.signal)
  } finally {
    release.resolve()
    if (pending) await assert.rejects(pending, error => error.code === 'EACCES')
    http.request = previousHttp; tls.connect = previousTls
  }
  noProducts(f)
})

for (const etag of ['"v2"', 'not-quoted']) test('a Last-Modified resume restarts when a new ETag appears: ' + etag, async t => {
  const modified = 'Wed, 31 Dec 2025 23:58:00 GMT', date = 'Thu, 01 Jan 2026 00:00:00 GMT'
  const f = fixture(t, [partial({ etag: undefined, 'last-modified': modified, date }), suffix({ etag, 'last-modified': modified }), full('replacement')])
  const result = await f.run({ expectedSha256: digest('replacement') })
  assert.equal(f.requests.length, 3); assert.equal(f.requests[2].headers.range, undefined)
  assert.equal(fs.readFileSync(result.path, 'utf8'), 'replacement')
})
for (const action of ['retry', 'cancel']) test('native response close alone cannot release worker ownership before request close during ' + action, async t => {
  const f = fixture(t, []), responseClosed = deferred(), release = deferred(), controller = new AbortController()
  const { EventEmitter } = await import('node:events'), previous = https.request
  let attempts = 0, request
  https.request = (_options, respond) => {
    const req = new EventEmitter(); req.closed = false; req.setTimeout = () => req; req.destroy = () => req
    const ordinal = ++attempts
    req.end = () => queueMicrotask(() => {
      const res = Readable.from((async function* () {
        if (ordinal === 1) { if (action === 'cancel') controller.abort(); else yield Buffer.from('he'); throw failed() }
        yield Buffer.from('hello')
      })())
      res.headers = { 'content-length': '5' }; res.statusCode = 200; res.socket = { remoteAddress: '203.0.113.10' }
      res.once('close', () => { if (ordinal === 1) responseClosed.resolve(); else { req.closed = true; req.emit('close') } })
      respond(res)
    })
    if (ordinal === 1) { request = req; release.promise.then(() => { req.closed = true; req.emit('close') }) }
    return req
  }
  let pending
  try {
    pending = f.run({ requestOnceImpl: undefined, signal: controller.signal })
    let settled = false; pending.then(() => { settled = true }, () => { settled = true })
    await responseClosed.promise
    await Promise.race([pending.catch(() => {}), new Promise(resolve => setTimeout(resolve, 50))])
    assert.equal(request.closed, false); assert.equal(settled, false)
    assert.equal(attempts, 1); assert.deepEqual(f.sleeps, [])
  } finally {
    release.resolve()
    if (pending) {
      if (action === 'cancel') await assert.rejects(pending, error => error.code === 'E_CANCELLED')
      else { const result = await pending; assert.equal(result.bytes, 5); assert.equal(attempts, 2) }
    }
    https.request = previous
  }
  if (action === 'cancel') noProducts(f)
})
