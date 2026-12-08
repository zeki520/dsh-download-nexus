import test from 'node:test'
import assert from 'node:assert/strict'
import http from 'node:http'
import { Readable } from 'node:stream'
import { createTasksRoute } from '../lib/status-route.mjs'

// Real Node HTTP transport around production route; host/peer is simulated.
test('oversized streamed HTTP body returns structured 413 without executing control', async t => {
  let controls = 0
  const owner = { id: 'http-owner', principal: { kind: 'owner' }, signal: new AbortController().signal }
  const server = http.createServer(createTasksRoute({ status: { async controlTask() { controls++; return { ok: true } } }, authenticate: () => ({ ok: true, peer: owner }), getOrigin: req => 'http://' + req.headers.host }))
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  t.after(() => new Promise(resolve => server.close(resolve)))
  const port = server.address().port
  const result = await new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, path: '/api/dsh-download-nexus/tasks', method: 'POST', headers: { origin: 'http://127.0.0.1:' + port, 'sec-fetch-site': 'same-origin', 'content-type': 'application/json' } }, res => {
      const parts = []; res.on('data', chunk => parts.push(chunk)); res.on('end', () => resolve({ status: res.statusCode, body: JSON.parse(Buffer.concat(parts).toString()) }))
    })
    req.on('error', reject)
    req.write('{"task_ref":"'); req.write('a'.repeat(10000)); req.write('b'.repeat(10000)); req.end('","action":"cancel"}')
  })
  assert.equal(result.status, 413); assert.equal(result.body.error.code, 'E_BODY_TOO_LARGE'); assert.equal(controls, 0)
})

test('retained owner peer revocation while reading JSON prevents action admission', async () => {
  let controls = 0
  const peerAbort = new AbortController()
  const req = Readable.from((async function* () { yield '{"task_ref":"r",'; peerAbort.abort(); yield '"action":"cancel"}' })())
  req.method = 'POST'; req.url = '/api/dsh-download-nexus/tasks'
  req.headers = { origin: 'http://127.0.0.1:56141', 'sec-fetch-site': 'same-origin', 'content-type': 'application/json' }
  const res = { setHeader() {}, end(s) { this.body = JSON.parse(s) } }
  await createTasksRoute({ status: { async controlTask() { controls++; return { ok: true } } }, authenticate: () => ({ ok: true, peer: { id: 'owner', principal: { kind: 'owner' }, signal: peerAbort.signal } }), getOrigin: () => 'http://127.0.0.1:56141' })(req, res)
  assert.equal(res.statusCode, 401); assert.equal(controls, 0)
})
