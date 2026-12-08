import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import fsp from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

const integrity = await import('../lib/integrity.mjs').catch(error => {
  if (error.code === 'ERR_MODULE_NOT_FOUND') return {}
  throw error
})
const partials = await import('../lib/direct-part.mjs').catch(error => {
  if (error.code === 'ERR_MODULE_NOT_FOUND') return {}
  throw error
})
const HELLO = '2cf24dba5fb0a30e26e83b2ac5b9e29e1b161e5c1fa7425e73043362938b9824'
const EMPTY = 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855'
function temporary(t) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'nexus-integrity-'))
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }))
  return directory
}
function requireIntegrity() {
  assert.equal(typeof integrity.normalizeExpectedSha256, 'function', 'strict SHA-256 input normalization must exist')
  assert.equal(typeof integrity.verifySha256, 'function', 'real file verification must exist')
  return integrity
}
function requirePart() {
  assert.equal(typeof partials.openDirectPart, 'function', 'owned identity-checked partial-file lifecycle must exist')
  return partials.openDirectPart
}
function wrappedFs(overrides = {}) { return { ...fsp, ...overrides } }

test('normalizes only a complete SHA-256 hex value and preserves an absent option', () => {
  const { normalizeExpectedSha256 } = requireIntegrity()
  assert.equal(normalizeExpectedSha256(HELLO.toUpperCase()), HELLO)
  assert.equal(normalizeExpectedSha256(undefined), '')
})
for (const [name, value] of [['empty', ''], ['space', ' ' + HELLO], ['short', HELLO.slice(1)], ['long', HELLO + '0'], ['nonhex', 'g'.repeat(64)], ['newline', HELLO + '\n'], ['null', null], ['numeric', 1], ['array', [HELLO]]]) {
  test('rejects malformed expected SHA-256: ' + name, () => {
    const { normalizeExpectedSha256 } = requireIntegrity()
    assert.throws(() => normalizeExpectedSha256(value), error => error.code === 'E_TARGET')
  })
}
test('hashes a real file before accepting the expected digest', async t => {
  const { verifySha256 } = requireIntegrity(), dir = temporary(t)
  const file = path.join(dir, 'hello.bin'); fs.writeFileSync(file, 'hello')
  const handle = await fsp.open(file, 'r')
  try { assert.deepEqual(await verifySha256({ fileHandle: handle, expectedSha256: HELLO }), { sha256: HELLO, bytes: 5 }) }
  finally { await handle.close() }
})
test('hashes an empty file as the actual zero-byte representation', async t => {
  const { verifySha256 } = requireIntegrity(), dir = temporary(t)
  const file = path.join(dir, 'empty.bin'); fs.writeFileSync(file, '')
  const handle = await fsp.open(file, 'r')
  try { assert.deepEqual(await verifySha256({ fileHandle: handle, expectedSha256: EMPTY }), { sha256: EMPTY, bytes: 0 }) }
  finally { await handle.close() }
})
test('hash mismatch has an independent non-retryable classification', async t => {
  const { verifySha256 } = requireIntegrity(), dir = temporary(t)
  const file = path.join(dir, 'bad.bin'); fs.writeFileSync(file, 'hello')
  const handle = await fsp.open(file, 'r')
  try { await assert.rejects(verifySha256({ fileHandle: handle, expectedSha256: EMPTY }), error => error.code === 'E_HASH_MISMATCH' && !String(error.message).includes(EMPTY)) }
  finally { await handle.close() }
})
test('pre-aborted verification stops before touching even a closed file handle', async t => {
  const { verifySha256 } = requireIntegrity(), dir = temporary(t)
  const file = path.join(dir, 'aborted.bin'); fs.writeFileSync(file, 'hello')
  const handle = await fsp.open(file, 'r'); await handle.close()
  const controller = new AbortController(); controller.abort()
  await assert.rejects(verifySha256({ fileHandle: handle, expectedSha256: HELLO, signal: controller.signal }), error => error.code === 'E_CANCELLED')
})
test('verification observes cancellation between real bounded reads', async t => {
  const { verifySha256 } = requireIntegrity(), dir = temporary(t)
  const file = path.join(dir, 'large.bin'); fs.writeFileSync(file, Buffer.alloc(200000, 1))
  const handle = await fsp.open(file, 'r'), controller = new AbortController()
  let reads = 0
  const controlled = { async read(...args) { reads++; const result = await handle.read(...args); controller.abort(); return result } }
  try {
    await assert.rejects(verifySha256({ fileHandle: controlled, signal: controller.signal }), error => error.code === 'E_CANCELLED')
    assert.equal(reads, 1)
  } finally { await handle.close() }
})
test('owned partial bytes are verified and atomically published without a half-written final path', async t => {
  const openDirectPart = requirePart(), dir = temporary(t)
  const part = await openDirectPart({ saveDir: dir, filename: 'result.bin' })
  try {
    await part.write(Buffer.from('hello'))
    assert.equal(fs.existsSync(path.join(dir, 'result.bin')), false)
    assert.equal(part.size, 5)
    assert.deepEqual(await part.hash({ expectedSha256: HELLO }), { sha256: HELLO, bytes: 5 })
    const result = await part.publish()
    assert.equal(result, path.join(dir, 'result.bin'))
    assert.equal(fs.readFileSync(result, 'utf8'), 'hello')
    assert.equal(fs.existsSync(part.path), false)
  } finally { await part.close() }
})
test('a final-name race preserves foreign bytes and publishes under a distinct name', async t => {
  const openDirectPart = requirePart(), dir = temporary(t)
  const part = await openDirectPart({ saveDir: dir, filename: 'result' })
  try {
    await part.write(Buffer.from('hello'))
    fs.writeFileSync(path.join(dir, 'result'), 'FOREIGN-KEEP')
    const result = await part.publish()
    assert.equal(result, path.join(dir, 'result (1)'))
    assert.equal(fs.readFileSync(path.join(dir, 'result'), 'utf8'), 'FOREIGN-KEEP')
    assert.equal(fs.readFileSync(result, 'utf8'), 'hello')
  } finally { await part.close() }
})
test('reset truncates only the currently held partial handle before a complete retry', async t => {
  const openDirectPart = requirePart(), dir = temporary(t)
  const part = await openDirectPart({ saveDir: dir, filename: 'reset.bin' })
  try {
    await part.write(Buffer.from('outdated'))
    await part.reset()
    assert.equal(part.size, 0)
    await part.write(Buffer.from('hello'))
    assert.deepEqual(await part.hash({ expectedSha256: HELLO }), { sha256: HELLO, bytes: 5 })
  } finally { await part.close() }
  assert.deepEqual(fs.readdirSync(dir), [])
})
test('part replacement is rejected and cleanup preserves the foreign replacement bytes', async t => {
  const openDirectPart = requirePart(), dir = temporary(t)
  const part = await openDirectPart({ saveDir: dir, filename: 'replace.bin' })
  await part.write(Buffer.from('hello'))
  fs.renameSync(part.path, path.join(dir, 'detached-original'))
  fs.writeFileSync(part.path, 'FOREIGN-KEEP')
  await assert.rejects(part.verifyIdentity(), error => error.code === 'E_FILE_IDENTITY')
  await assert.rejects(part.write(Buffer.from('bad')), error => error.code === 'E_FILE_IDENTITY')
  await assert.rejects(part.publish(), error => error.code === 'E_FILE_IDENTITY')
  await part.close()
  assert.equal(fs.readFileSync(part.path, 'utf8'), 'FOREIGN-KEEP')
  assert.equal(fs.readFileSync(path.join(dir, 'detached-original'), 'utf8'), 'hello')
})
test('a hard-linked partial is rejected without modifying its foreign link', async t => {
  const openDirectPart = requirePart(), dir = temporary(t)
  const part = await openDirectPart({ saveDir: dir, filename: 'hardlink.bin' })
  await part.write(Buffer.from('hello'))
  const other = path.join(dir, 'foreign-link'); fs.linkSync(part.path, other)
  await assert.rejects(part.write(Buffer.from('bad')), error => error.code === 'E_FILE_IDENTITY')
  await part.close()
  assert.equal(fs.readFileSync(other, 'utf8'), 'hello')
})
test('a directory junction is rejected before creating a partial in its destination', async t => {
  const openDirectPart = requirePart(), dir = temporary(t)
  const target = path.join(dir, 'target'); fs.mkdirSync(target)
  const alias = path.join(dir, 'alias'); fs.symlinkSync(target, alias, process.platform === 'win32' ? 'junction' : 'dir')
  await assert.rejects(openDirectPart({ saveDir: alias, filename: 'bad.bin' }), error => error.code === 'E_FILE_IDENTITY')
  assert.deepEqual(fs.readdirSync(target), [])
})
for (const victim of ['directory', 'part']) {
  test('exact BigInt ' + victim + ' identity detects replacement beyond Number precision', async t => {
    const openDirectPart = requirePart(), dir = temporary(t), huge = 2n ** 60n
    let changed = false, partialPath
    const customFs = wrappedFs({
      async lstat(file, options) {
        const value = await fsp.lstat(file, options)
        const selected = victim === 'directory' ? path.resolve(file) === path.resolve(dir) : file === partialPath
        if (!selected) return value
        const ino = huge + (changed ? 1n : 0n)
        return Object.assign(Object.create(value), { ino: options?.bigint ? ino : Number(ino) })
      },
      async open(file, flags, mode) {
        const handle = await fsp.open(file, flags, mode)
        if (victim !== 'part') return handle
        partialPath = file
        return new Proxy(handle, { get(target, name) {
          if (name === 'stat') return async options => {
            const value = await target.stat(options)
            return Object.assign(Object.create(value), { ino: options?.bigint ? huge : Number(huge) })
          }
          const value = target[name]; return typeof value === 'function' ? value.bind(target) : value
        } })
      },
    })
    const part = await openDirectPart({ saveDir: dir, filename: 'exact.bin', fsImpl: customFs })
    await part.write(Buffer.from('hello')); changed = true
    assert.equal(Number(huge), Number(huge + 1n))
    await assert.rejects(part.verifyIdentity(), error => error.code === 'E_FILE_IDENTITY')
    await part.close()
  })
}
test('an unavailable atomic no-clobber primitive fails without publishing or overwriting', async t => {
  const openDirectPart = requirePart(), dir = temporary(t)
  const customFs = wrappedFs({ async link() { throw Object.assign(new Error('not supported'), { code: 'EPERM' }) } })
  const part = await openDirectPart({ saveDir: dir, filename: 'unsupported.bin', fsImpl: customFs })
  await part.write(Buffer.from('hello'))
  await assert.rejects(part.publish(), error => error.code === 'E_ATOMIC_COMMIT')
  assert.equal(fs.existsSync(path.join(dir, 'unsupported.bin')), false)
  await part.close(); assert.deepEqual(fs.readdirSync(dir), [])
})
test('cancelled publication never exposes a final path and closes its owned part once', async t => {
  const openDirectPart = requirePart(), dir = temporary(t), controller = new AbortController()
  const part = await openDirectPart({ saveDir: dir, filename: 'cancelled.bin' })
  await part.write(Buffer.from('hello')); controller.abort()
  await assert.rejects(part.publish({ signal: controller.signal }), error => error.code === 'E_CANCELLED')
  await Promise.all([part.close(), part.close()]); assert.deepEqual(fs.readdirSync(dir), [])
})
test('an atomic publication that already won preserves the real final file after late cancellation', async t => {
  const openDirectPart = requirePart(), dir = temporary(t), controller = new AbortController()
  const customFs = wrappedFs({ async link(...args) { await fsp.link(...args); controller.abort() } })
  const part = await openDirectPart({ saveDir: dir, filename: 'committed.bin', fsImpl: customFs })
  await part.write(Buffer.from('hello'))
  try {
    const result = await part.publish({ signal: controller.signal })
    assert.equal(result, path.join(dir, 'committed.bin'))
    assert.equal(fs.readFileSync(result, 'utf8'), 'hello')
  } finally { await part.close() }
  assert.deepEqual(fs.readdirSync(dir), ['committed.bin'])
})
test('failure reading the initial file identity still closes the actual owned handle', async t => {
  const openDirectPart = requirePart(), dir = temporary(t)
  let closed = 0
  const customFs = wrappedFs({ async open(...args) {
    const handle = await fsp.open(...args)
    return new Proxy(handle, { get(target, name) {
      if (name === 'stat') return async () => { throw Object.assign(new Error('fixture metadata failure'), { code: 'EIO' }) }
      if (name === 'close') return async () => { closed++; return target.close() }
      const value = target[name]; return typeof value === 'function' ? value.bind(target) : value
    } })
  } })
  await assert.rejects(openDirectPart({ saveDir: dir, filename: 'metadata.bin', fsImpl: customFs }), error => error.code === 'EIO')
  assert.equal(closed, 1)
})
