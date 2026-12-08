import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const api = await import('../lib/task-store.mjs').catch(() => ({}))
const roots = []
function temp() { const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nexus-store-')); roots.push(dir); return dir }
function snapshot(revision = 0) { return { schema_version: 1, revision, updated_at: 1000 + revision, records: [] } }
async function open(options) { assert.equal(typeof api.openTaskStore, 'function', 'persistent store factory must exist'); return api.openTaskStore(options) }

// Host API is an unavoidable external dependency. This fixture implements the
// published open(spec)/global.get()/await global.set()/await close() surface.
function host(value = snapshot(), { set, close } = {}) {
  const cell = { value, spec: null, closed: 0 }
  cell.provider = { async open(spec) {
    cell.spec = spec
    return { global: { get() { return cell.value }, async set(next) { if (set) await set(next); cell.value = structuredClone(next) } }, async close() { cell.closed++; if (close) await close() } }
  } }
  return cell
}

test('mounted host storage opens the official single/global domain and roundtrips its schema', async () => {
  const directory = path.join(temp(), 'unused-fallback')
  const h = host()
  const store = await open({ storageDomain: h.provider, directory })
  try {
    assert.equal(store.backend, 'host')
    assert.equal(h.spec.name, 'download_nexus')
    assert.equal(h.spec.version, 1)
    assert.equal(h.spec.layout, 'single')
    assert.deepEqual(h.spec.tables, {})
    assert.deepEqual(h.spec.global.initial, { schema_version: 1, revision: 0, updated_at: 0, records: [] })
    assert.equal(h.spec.global.schema.safeParse(null).success, false)
    assert.deepEqual(h.spec.global.schema.parse(snapshot()), snapshot())
    assert.deepEqual(await store.load(), snapshot())
    await store.save(snapshot(1))
    assert.deepEqual(await store.load(), snapshot(1))
    assert.equal(fs.existsSync(directory), false, 'a mounted host never creates a fallback ledger')
  } finally { await store.close() }
  assert.equal(h.closed, 1)
})

test('host durability barriers serialize writes and close drains the last committed snapshot', async () => {
  let allowFirst
  const gate = new Promise(resolve => { allowFirst = resolve })
  let active = 0
  const h = host(snapshot(), { async set(next) { assert.equal(active++, 0, 'host writes must not overlap'); if (next.revision === 1) await gate; active-- } })
  const store = await open({ storageDomain: h.provider })
  let committed = false
  const first = store.save(snapshot(1)).then(() => { committed = true })
  const second = store.save(snapshot(2))
  const closing = store.close()
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(committed, false, 'save must await the host durability acknowledgement')
  assert.equal(h.closed, 0)
  allowFirst()
  await Promise.all([first, second, closing])
  assert.equal(committed, true)
  assert.equal(h.value.revision, 2)
  assert.equal(h.closed, 1)
  await store.close()
  assert.equal(h.closed, 1, 'close is idempotent')
  await assert.rejects(store.save(snapshot(3)), error => error.code === 'E_STORAGE_CLOSED')
})

for (const code of ['backend-not-found', 'facet-unsupported', 'malformed-medium', 'version-mismatch', 'unknown-state']) test('host open error ' + code + ' never silently changes ledgers', async () => {
  const directory = path.join(temp(), 'unused-fallback')
  const storageDomain = { async open() { throw Object.assign(new Error('host rejected open'), { code }) } }
  await assert.rejects(open({ storageDomain, directory }), error => error.code === code || error.code === 'E_STORAGE')
  assert.equal(fs.existsSync(directory), false)
})

test('a present but malformed host provider is an error rather than missing-service fallback', async () => {
  const directory = path.join(temp(), 'unused-fallback')
  await assert.rejects(open({ storageDomain: {}, directory }), error => error.code === 'E_STORAGE')
  assert.equal(fs.existsSync(directory), false)
})

for (const value of [null, { ...snapshot(), schema_version: 2 }, { ...snapshot(), records: [{}] }, { ...snapshot(), headers: { authorization: 'secret' } }]) test('host load rejects invalid or future snapshots without overwriting the original', async () => {
  const h = host(value)
  const store = await open({ storageDomain: h.provider })
  try {
    await assert.rejects(store.load(), error => error.code === 'E_STORAGE_CORRUPT' || error.code === 'E_STORAGE_VERSION')
    assert.deepEqual(h.value, value)
    await assert.rejects(store.save(snapshot(1)))
  } finally { await store.close().catch(() => {}) }
  assert.equal(h.closed, 1)
})

test('a failed host durability acknowledgement quarantines the store until a controlled reopen', async () => {
  const h = host(snapshot(), { async set() { throw Object.assign(new Error('unknown write outcome'), { code: 'unknown-state' }) } })
  const store = await open({ storageDomain: h.provider })
  await assert.rejects(store.save(snapshot(1)))
  await assert.rejects(store.load())
  await assert.rejects(store.save(snapshot(2)))
  await store.close().catch(() => {})
  assert.equal(h.closed, 1)
  assert.equal(h.value.revision, 0)
})

test('store validates before host set even when the formal host setter itself accepts invalid data', async () => {
  const h = host()
  const store = await open({ storageDomain: h.provider })
  try {
    await assert.rejects(store.save({ ...snapshot(1), authorization: 'MUST_NOT_REACH_HOST' }), error => error.code === 'E_STORAGE_CORRUPT')
    assert.deepEqual(h.value, snapshot())
  } finally { await store.close().catch(() => {}) }
})

test.after(() => { for (const dir of roots) fs.rmSync(dir, { recursive: true, force: true }) })
