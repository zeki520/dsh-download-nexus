import test from 'node:test'
import assert from 'node:assert/strict'
import { getEventListeners } from 'node:events'
const policy = await import('../lib/retry-policy.mjs').catch(error => {
  if (error.code === 'ERR_MODULE_NOT_FOUND') return {}
  throw error
})
function delay(error, options = {}) {
  assert.equal(typeof policy.nextRetryDelay, 'function', 'bounded transient-only retry policy must exist')
  return policy.nextRetryDelay({ error, attempt: 1, waitedMs: 0, now: () => 1000, random: () => 0, ...options })
}
const network = code => Object.assign(new Error('fixture'), { code })
const http = (status, retryAfter) => ({ code: 'E_IO', info: { status, retryAfter } })
test('transient connection failures use deterministic bounded exponential delays', () => {
  assert.equal(delay(network('ECONNRESET')), 250)
  assert.equal(delay(network('EPIPE'), { attempt: 2 }), 500)
  assert.equal(delay(network('ETIMEDOUT'), { attempt: 3 }), null)
  assert.equal(delay(network('EAI_AGAIN')), 250)
  assert.equal(delay(network('ERR_STREAM_PREMATURE_CLOSE')), 250)
  assert.equal(delay({ code: 'E_IO', cause: network('ECONNRESET') }), 250)
})
test('jitter remains bounded and deterministic without unbounded random multipliers', () => {
  assert.equal(delay(network('ECONNRESET'), { random: () => 1 }), 312)
  assert.equal(delay(network('ECONNRESET'), { random: () => -4 }), 250)
  assert.equal(delay(network('ECONNRESET'), { random: () => Infinity }), 250)
})
for (const code of ['E_HASH_MISMATCH', 'E_FILE_IDENTITY', 'E_RANGE', 'E_ATOMIC_COMMIT', 'E_TARGET', 'E_SAVE_DIR', 'E_CANCELLED', 'E_STORAGE', 'EACCES', 'EPERM', 'ENOSPC', 'ENOTFOUND', 'CERT_HAS_EXPIRED', 'ERR_TLS_CERT_ALTNAME_INVALID', 'E_SUBMISSION_UNKNOWN']) {
  test('does not retry permanent or unsafe failure ' + code, () => assert.equal(delay(network(code)), null))
}
for (const status of [401, 403, 404]) test('does not retry HTTP ' + status, () => assert.equal(delay(http(status)), null))
test('only explicitly transient HTTP statuses retry', () => {
  for (const status of [408, 429, 500, 502, 503, 504]) assert.equal(delay(http(status)), 250)
  for (const status of [200, 206, 400, 416, 501]) assert.equal(delay(http(status)), null)
  assert.equal(delay({ code: 'E_HASH_MISMATCH', info: { status: 503 } }), null)
})
test('unknown submission markers always suppress retry even with transient metadata', () => {
  assert.equal(delay({ code: 'E_IO', info: { status: 503, submission: 'unknown' } }), null)
  assert.equal(delay({ code: 'ECONNRESET', info: { submission_unknown: true } }), null)
  assert.equal(delay({ code: 'ECONNRESET', info: { result_unknown: true } }), null)
})
test('Retry-After delta-seconds is respected rather than replaced by backoff', () => {
  assert.equal(delay(http(429, '2')), 2000)
  assert.equal(delay(http(503, '0')), 250)
})
test('Retry-After HTTP-date is measured against the supplied current clock', () => {
  const now = Date.UTC(2026, 0, 1)
  assert.equal(delay(http(503, new Date(now + 3000).toUTCString()), { now: () => now }), 3000)
  assert.equal(delay(http(503, new Date(now - 3000).toUTCString()), { now: () => now }), 250)
})
test('Retry-After beyond the per-wait cap ends instead of violating the server delay', () => {
  assert.equal(delay(http(429, '6')), null)
  assert.equal(delay(http(503, '999999999999999999999999')), null)
})
test('cumulative wait budget ends without clamping an otherwise required delay', () => {
  assert.equal(delay(http(503, '2'), { waitedMs: 14000 }), null)
  assert.equal(delay(network('ECONNRESET'), { waitedMs: 14900 }), null)
  assert.equal(delay(network('ECONNRESET'), { waitedMs: 14750 }), 250)
})
test('malformed Retry-After falls back to bounded backoff rather than an unbounded timer', () => {
  for (const value of ['NaN', 'Infinity', '-1', '1.5', 'not-a-date']) assert.equal(delay(http(503, value)), 250)
})
test('invalid attempt or wait accounting does not admit another try', () => {
  for (const attempt of [0, -1, 1.5, NaN, Infinity, 4]) assert.equal(delay(network('ECONNRESET'), { attempt }), null)
  for (const waitedMs of [-1, NaN, Infinity]) assert.equal(delay(network('ECONNRESET'), { waitedMs }), null)
})
test('abortable backoff responds to cancellation and removes its observer', async () => {
  assert.equal(typeof policy.abortableSleep, 'function', 'backoff must have a cancellable real timer')
  const controller = new AbortController(), pending = policy.abortableSleep(5000, { signal: controller.signal })
  controller.abort()
  await assert.rejects(pending, error => error.code === 'E_CANCELLED')
  assert.equal(getEventListeners(controller.signal, 'abort').length, 0)
})
test('finished and pre-aborted backoffs leave no abort listeners', async () => {
  assert.equal(typeof policy.abortableSleep, 'function', 'backoff must have a cancellable real timer')
  const controller = new AbortController()
  await policy.abortableSleep(0, { signal: controller.signal })
  assert.equal(getEventListeners(controller.signal, 'abort').length, 0)
  controller.abort()
  await assert.rejects(policy.abortableSleep(0, { signal: controller.signal }), error => error.code === 'E_CANCELLED')
  assert.equal(getEventListeners(controller.signal, 'abort').length, 0)
})
