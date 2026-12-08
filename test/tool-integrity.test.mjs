import test from 'node:test'
import assert from 'node:assert/strict'
import { createTools } from '../tools/index.mjs'
import { ConductorError } from '../lib/errors.mjs'

const cfg = { toolPrefix: '', maxWaitSeconds: 60, defaultSaveDir: 'C:/fixture-downloads' }
const hash = '0123456789ABCDEF0123456789abcdef0123456789ABCDEF0123456789abcdef'
const downloadTool = (conductor) => createTools({ conductor, cfg })[0]

// These are tool-adapter contracts. Core routing, validation, digest comparison,
// and zero-submit guarantees are covered by the core owner's real-conductor tests.
test('download schema exposes an optional strict 64-hex expected_sha256 string', () => {
  const tool = downloadTool({})
  const field = tool.parameters.properties.expected_sha256
  assert.ok(field, 'expected_sha256 must be accepted by the published download schema')
  assert.equal(field.type, 'string')
  assert.equal(field.minLength, 64)
  assert.equal(field.maxLength, 64)
  assert.equal(Object.hasOwn(field, 'default'), false)
  assert.deepEqual(tool.parameters.required, ['url', 'save_dir'])
  assert.equal(tool.parameters.additionalProperties, false)
  const pattern = new RegExp(field.pattern)
  for (const value of [hash, 'a'.repeat(64), 'F'.repeat(64)]) assert.equal(pattern.test(value), true)
  for (const value of ['g'.repeat(64), ' '.repeat(64), ' '+ 'a'.repeat(63), 'a'.repeat(63)+'\n']) assert.equal(pattern.test(value), false)
})

test('download forwards the original mixed-case digest and exact Session exec to core once', async () => {
  const args = Object.freeze({ url: 'https://example.test/fixture.bin', save_dir: cfg.defaultSaveDir, engine: 'auto', expected_sha256: hash })
  const exec = Object.freeze({ sessionId: 'integrity-owner-fixture', signal: new AbortController().signal })
  const expected = { ok: true, engine: 'direct', task_ref: 'fixture-stable-ref', task: { status: 'queued' } }
  let calls = 0
  const tool = downloadTool({ async download(received, context) {
    calls++
    assert.equal(received, args)
    assert.equal(context, exec)
    assert.equal(received.expected_sha256, hash)
    return expected
  } })
  assert.equal(await tool.execute(args, exec), expected)
  assert.equal(calls, 1)
  assert.equal(args.expected_sha256, hash)
})

test('omitting expected_sha256 forwards the unchanged legacy arguments without a default', async () => {
  const args = Object.freeze({ url: 'https://example.test/legacy.bin', save_dir: cfg.defaultSaveDir })
  const exec = Object.freeze({ sessionId: 'legacy-owner-fixture' })
  const expected = { ok: true, engine: 'motrix', task_ref: 'legacy-stable-ref' }
  const tool = downloadTool({ async download(received, context) {
    assert.equal(received, args)
    assert.equal(context, exec)
    assert.equal(Object.hasOwn(received, 'expected_sha256'), false)
    return expected
  } })
  assert.equal(await tool.execute(args, exec), expected)
})

for (const [code, value, engine] of [
  ['E_TARGET', ' '+hash, 'auto'],
  ['E_UNSUPPORTED', hash, 'motrix'],
]) test('download preserves core '+code+' without trimming, retrying, or changing Session exec', async () => {
  const args = Object.freeze({ url: 'https://example.test/fixture.bin', save_dir: cfg.defaultSaveDir, engine, expected_sha256: value })
  const exec = Object.freeze({ sessionId: 'error-owner-fixture' })
  let calls = 0
  const tool = downloadTool({ async download(received, context) {
    calls++
    assert.equal(received, args)
    assert.equal(context, exec)
    assert.equal(received.expected_sha256, value)
    throw new ConductorError(code, 'Core integrity fixture', { hint: 'Fixture hint', info: { field: 'expected_sha256' } })
  } })
  assert.deepEqual(await tool.execute(args, exec), { ok: false, code, message: 'Core integrity fixture', hint: 'Fixture hint', info: { field: 'expected_sha256' } })
  assert.equal(calls, 1)
})
