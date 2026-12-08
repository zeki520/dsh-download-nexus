import test from 'node:test'
import assert from 'node:assert/strict'
import { Readable } from 'node:stream'
import { createTasksRoute } from '../lib/status-route.mjs'
import { createStatusService } from '../lib/status.mjs'

// HTTP/Peer fixtures: these exercise production handlers, not a signed-in DSH GUI.
const ORIGIN = 'http://127.0.0.1:56141'
const peer = () => ({ id: 'host-owner', principal: { kind: 'owner' }, signal: new AbortController().signal })
function fixture(options = {}) {
  const calls = []
  const controller = new AbortController()
  const hostPeer = options.peer === undefined ? peer() : options.peer
  const status = {
    async listTasks(filters, context) { calls.push(['list', filters, context]); return { ok: true, tasks: [], total: 0, stats: {}, next_cursor: null } },
    async taskStatus(ref, context) { calls.push(['detail', ref, context]); return { ok: true, task_ref: ref, task: { task_ref: ref } } },
    async controlTask(ref, action, context) { calls.push(['control', ref, action, context]); if (options.error) throw options.error; return { ok: true, task_ref: ref, action } },
    async operationsOverview(filters, context) { calls.push(['overview', filters, context]); return { ok: true } },
  }
  const handler = createTasksRoute({
    status,
    authenticate: options.authenticate || (() => ({ ok: true, peer: hostPeer })),
    getOrigin: options.noOrigin ? undefined : (() => ORIGIN),
  })
  async function request({ method = 'GET', query = '', body, chunks, headers = {} } = {}) {
    const content = body === undefined ? [] : [typeof body === 'string' ? body : JSON.stringify(body)]
    const req = Readable.from(chunks || content)
    req.method = method
    req.url = '/api/dsh-download-nexus/tasks' + query
    req.headers = { host: '127.0.0.1:56141', ...(method === 'POST' ? { origin: ORIGIN, 'sec-fetch-site': 'same-origin', 'content-type': 'application/json' } : {}), ...headers }
    req.signal = controller.signal
    const res = { headers: {}, statusCode: 0, setHeader(k, v) { this.headers[k] = v }, end(value) { this.body = JSON.parse(value) } }
    await handler(req, res)
    return res
  }
  return { request, calls, controller }
}

test('tasks owner reads use server principal and exact GET filters without a write', async () => {
  const f = fixture()
  const res = await f.request({ query: '?op=list&engine=motrix&status=queued&status=paused&from=1700000000000&until=2026-12-07T00:00:00Z&limit=20&cursor=opaque' })
  assert.equal(res.statusCode, 200)
  assert.equal(res.headers['cache-control'], 'no-store')
  assert.deepEqual(f.calls[0][1], { engine: 'motrix', status: ['queued', 'paused'], from: 1700000000000, until: '2026-12-07T00:00:00Z', limit: 20, cursor: 'opaque' })
  assert.deepEqual(f.calls[0][2].principal, { scope: 'owner', peer_id: 'host-owner' })
  assert.equal(f.calls.length, 1)
  await f.request({ query: '?op=detail&task_ref=stable-ref' })
  assert.equal(f.calls[1][0], 'detail')
  assert.equal(f.calls[1][1], 'stable-ref')
  assert.ok(f.calls[1][2].signal)
  await f.request({ query: '?op=overview' })
  assert.equal(f.calls[2][0], 'overview')
})

test('tasks rejects absent/non-owner/aborted peers even with claimed browser credentials', async (t) => {
  const aborted = new AbortController(); aborted.abort()
  for (const [label, options, code] of [
    ['absent', { authenticate: () => ({ ok: true }) }, 401],
    ['denied', { authenticate: () => ({ ok: false, status: 403 }) }, 403],
    ['session', { peer: { id: 'other', principal: { kind: 'session' } } }, 403],
    ['blank id', { peer: { id: '', principal: { kind: 'owner' } } }, 403],
    ['closed', { peer: { id: 'owner', principal: { kind: 'owner' }, signal: aborted.signal } }, 401],
  ]) await t.test(label, async () => {
    const f = fixture(options)
    const result = await f.request({ query: '?owner=owner&session=other&principal=owner' })
    assert.equal(result.statusCode, code)
    assert.equal(f.calls.length, 0)
  })
})

test('tasks writes require complete same Origin and same-origin Fetch Metadata', async (t) => {
  for (const headers of [
    { origin: undefined }, { origin: 'null' }, { origin: 'https://127.0.0.1:56141' },
    { origin: 'http://127.0.0.1:56142' }, { origin: 'http://localhost:56141' },
    { origin: ORIGIN + '/path' }, { origin: ORIGIN + ', https://evil.test' },
    { 'sec-fetch-site': 'same-site' }, { 'sec-fetch-site': 'cross-site' },
    { 'sec-fetch-site': undefined }, { 'sec-fetch-site': 'none' },
  ]) await t.test(JSON.stringify(headers), async () => {
    const f = fixture()
    const result = await f.request({ method: 'POST', body: { task_ref: 'r', action: 'cancel' }, headers })
    assert.equal(result.statusCode, 403)
    assert.equal(f.calls.length, 0)
  })
  const missing = fixture({ noOrigin: true })
  assert.equal((await missing.request({ method: 'POST', body: { task_ref: 'r', action: 'cancel' } })).statusCode, 503)
})

test('tasks POST validates JSON shape, action allowlist, strict purge consent and body identity fields', async (t) => {
  for (const body of ['{', null, [], '42', { task_ref: 'r', action: 'recover' }, { task_ref: '', action: 'cancel' },
    { task_ref: 'r', action: 'purge' }, { task_ref: 'r', action: 'purge', confirm: 'true' },
    { task_ref: 'r', action: 'cancel', owner: 'other' }, { task_ref: 'r', action: 'cancel', session: 'other' },
    { task_ref: 'r', action: 'cancel', principal: { scope: 'owner' } }, { task_ref: 'r', action: 'cancel', peer_id: 'other' },
  ]) await t.test(JSON.stringify(body), async () => {
    const f = fixture()
    const result = await f.request({ method: 'POST', body })
    assert.ok([400, 409].includes(result.statusCode))
    assert.equal(f.calls.length, 0)
  })
  const f = fixture()
  const result = await f.request({ method: 'POST', body: { task_ref: 'r', action: 'purge', confirm: true } })
  assert.equal(result.statusCode, 200)
  assert.equal(f.calls[0][2], 'purge')
  assert.equal(f.calls[0][3].confirm, true)
  assert.deepEqual(f.calls[0][3].principal, { scope: 'owner', peer_id: 'host-owner' })
})

test('tasks enforces actual UTF8 16KiB limit independent of Content-Length and chunking', async () => {
  const f = fixture()
  const oversized = JSON.stringify({ task_ref: '文'.repeat(5500), action: 'cancel' })
  assert.ok(Buffer.byteLength(oversized) > 16384)
  const lied = await f.request({ method: 'POST', chunks: [oversized.slice(0, 100), oversized.slice(100)], headers: { 'content-length': '1' } })
  assert.equal(lied.statusCode, 413)
  const declared = await f.request({ method: 'POST', body: '{}', headers: { 'content-length': '16385' } })
  assert.equal(declared.statusCode, 413)
  const type = await f.request({ method: 'POST', body: '{}', headers: { 'content-type': 'text/plain' } })
  assert.equal(type.statusCode, 415)
  assert.equal(f.calls.length, 0)
})

test('tasks rejects unsupported methods, write query pollution and invalid GET operations', async () => {
  const f = fixture()
  for (const request of [{ method: 'DELETE' }, { query: '?op=cancel' }, { query: '?op=detail' }, { query: '?owner=other' }, { query: '?principal=owner' }, { method: 'POST', query: '?action=purge', body: { task_ref: 'r', action: 'cancel' } }]) {
    const response = await f.request(request)
    assert.ok([400, 405].includes(response.statusCode))
  }
  assert.equal(f.calls.length, 0)
})

test('tasks errors expose stable code without raw URL, cookie, token or internal info', async () => {
  const error = Object.assign(new Error('Authorization: Bearer TOP_SECRET https://host.test/file?token=SECRET cookie=COOKIE'), { code: 'E_IO', info: { headers: { authorization: 'OTHER_SECRET' } } })
  const f = fixture({ error })
  const result = await f.request({ method: 'POST', body: { task_ref: 'r', action: 'cancel' } })
  assert.equal(result.statusCode, 500)
  assert.equal(result.body.error.code, 'E_IO')
  assert.doesNotMatch(JSON.stringify(result.body), /TOP_SECRET|OTHER_SECRET|COOKIE|host.test|SECRET/)
})

test('operations status adapter calls only management and projects task DTO fields safely', async () => {
  const calls = []
  const task = { task_ref: 'ref', engine: 'hf', status: 'failed', progress: null, speed_bps: null, eta_sec: null, recovery: { needs_confirmation: true, reason: 'process_handle_lost' }, error_code: 'E_IO', error: 'GET https://host.test/path?token=SECRET Cookie: COOKIE', hint: 'Authorization: Bearer PRIVATE', owner: 'session-secret', nativeId: 'native-secret', url: 'source-secret' }
  const conductor = {
    management: {
      async list(filters, context) { calls.push(['list', filters, context]); return { ok: true, tasks: [task], total: 1, stats: { by_status: { failed: 1 }, recent_failures: [task] }, next_cursor: null } },
      async status(ref, context) { calls.push(['status', ref, context]); return { ok: true, task_ref: ref, task } },
      async control(ref, action, context) { calls.push(['control', ref, action, context]); return { ok: true, task_ref: ref, action, task } },
    },
    async status() { assert.fail('Agent Session facade must never serve browser owner management') },
  }
  const service = createStatusService({ cfg: {}, conductor })
  const context = { principal: { scope: 'owner', peer_id: 'trusted' } }
  const result = await service.listTasks({ engine: 'hf' }, context)
  await service.taskStatus('ref', context)
  await service.controlTask('ref', 'cancel', context)
  assert.equal(calls.length, 3)
  assert.equal(calls[0][2], context)
  assert.equal(result.tasks[0].progress, null)
  assert.equal(result.tasks[0].recovery.needs_confirmation, true)
  assert.doesNotMatch(JSON.stringify(result), /session-secret|native-secret|source-secret|SECRET|COOKIE|PRIVATE|host.test/)
  assert.equal(Object.keys(result.tasks[0]).length, 21)
})

test('overview forwards only filters plus explicit health refresh and trusted context', async () => {
  const f = fixture()
  const result = await f.request({ query: '?op=overview&engine=hf&status=failed&from=1700000000000&refresh=1' })
  assert.equal(result.statusCode, 200)
  assert.deepEqual(f.calls[0][1], { engine: 'hf', status: 'failed', from: 1700000000000 })
  assert.equal(f.calls[0][2].refresh, true)
  assert.deepEqual(f.calls[0][2].principal, { scope: 'owner', peer_id: 'host-owner' })
})

