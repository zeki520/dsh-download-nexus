import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { openTaskStore } from '../lib/task-store.mjs'
const roots = []
function temp() { const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nexus-file-store-')); roots.push(dir); return dir }
function value(revision = 0) { return { schema_version: 1, revision, updated_at: 100 + revision, records: [] } }
const fileOf = dir => path.join(dir, 'tasks.v1.json')
async function close(store) { if (store) await store.close().catch(() => {}) }

test('missing host uses an explicit private directory and atomic persisted snapshots survive reopen', async () => {
  const directory = path.join(temp(), 'private')
  let store = await openTaskStore({ directory })
  try {
    assert.equal(store.backend, 'file')
    assert.deepEqual(await store.load(), { schema_version: 1, revision: 0, updated_at: 0, records: [] })
    await Promise.all([store.save(value(1)), store.save(value(2))])
    await store.close()
    assert.deepEqual(JSON.parse(fs.readFileSync(fileOf(directory), 'utf8')), value(2))
    assert.equal(fs.readdirSync(directory).some(name => name.includes('.tmp-')), false)
    store = await openTaskStore({ directory })
    assert.deepEqual(await store.load(), value(2))
  } finally { await close(store) }
})

test('default fallback path is under the supplied home private data rather than process cwd', async () => {
  const homeDir = temp()
  const directory = path.join(homeDir, '.dsh', 'data', 'download-nexus')
  const store = await openTaskStore({ homeDir })
  try { await store.load(); await store.save(value(1)); assert.deepEqual(JSON.parse(fs.readFileSync(fileOf(directory), 'utf8')), value(1)) } finally { await close(store) }
})

test('fallback admits only one live writer and closing releases its own lock', async () => {
  const directory = temp()
  const first = await openTaskStore({ directory })
  try {
    await assert.rejects(openTaskStore({ directory }), error => error.code === 'E_STORAGE_BUSY')
    await first.close()
    const next = await openTaskStore({ directory })
    await next.close()
  } finally { await close(first) }
})

for (const source of ['{broken', '{"schema_version":1,"records":', JSON.stringify({ ...value(), schema_version: 2 })]) test('malformed/versioned fallback preserves the original bytes and stops writes: ' + source.slice(0, 28), async () => {
  const directory = temp()
  fs.writeFileSync(fileOf(directory), source)
  const store = await openTaskStore({ directory })
  try {
    await assert.rejects(store.load(), error => ['E_STORAGE_CORRUPT', 'E_STORAGE_VERSION'].includes(error.code))
    await assert.rejects(store.save(value(1)))
    assert.equal(fs.readFileSync(fileOf(directory), 'utf8'), source)
  } finally { await close(store) }
})

test('fallback rejects a junction in its directory chain without writing into its target', async () => {
  const root = temp()
  const target = path.join(root, 'foreign')
  const linked = path.join(root, 'linked')
  fs.mkdirSync(target)
  fs.symlinkSync(target, linked, process.platform === 'win32' ? 'junction' : 'dir')
  await assert.rejects(openTaskStore({ directory: path.join(linked, 'ledger') }), error => error.code === 'E_STORAGE_PATH')
  assert.deepEqual(fs.readdirSync(target), [])
})

test('fallback rejects a hard-linked ledger rather than treating it as a private owned file', async () => {
  const root = temp()
  const directory = path.join(root, 'private')
  fs.mkdirSync(directory)
  const source = path.join(root, 'foreign.json')
  fs.writeFileSync(source, JSON.stringify(value(7)))
  fs.linkSync(source, fileOf(directory))
  const store = await openTaskStore({ directory })
  try { await assert.rejects(store.load(), error => error.code === 'E_STORAGE_PATH'); assert.deepEqual(JSON.parse(fs.readFileSync(source, 'utf8')), value(7)) } finally { await close(store) }
})

test('atomic save syncs the new temporary before replacing the previous complete document', async () => {
  const directory = temp()
  fs.writeFileSync(fileOf(directory), JSON.stringify(value(1)))
  const trace = []
  const fsImpl = { ...fs.promises,
    async open(file, ...args) {
      const handle = await fs.promises.open(file, ...args)
      if (!String(file).includes('.tmp-')) return handle
      return new Proxy(handle, { get(target, key) {
        if (key === 'sync') return async () => { trace.push('sync-temp'); await target.sync() }
        const member = target[key]; return typeof member === 'function' ? member.bind(target) : member
      } })
    },
    async rename(from, to) { assert.deepEqual(JSON.parse(fs.readFileSync(to, 'utf8')), value(1)); trace.push('rename'); await fs.promises.rename(from, to) },
  }
  const store = await openTaskStore({ directory, fsImpl })
  try {
    await store.load(); await store.save(value(2))
    assert.ok(trace.indexOf('sync-temp') >= 0 && trace.indexOf('sync-temp') < trace.indexOf('rename'))
    assert.deepEqual(JSON.parse(fs.readFileSync(fileOf(directory), 'utf8')), value(2))
  } finally { await close(store) }
})

for (const applied of [false, true]) test('rename ' + (applied ? 'commits then loses acknowledgement' : 'fails before applying') + ' quarantines the instance and retains a readable original or committed file', async () => {
  const directory = temp()
  fs.writeFileSync(fileOf(directory), JSON.stringify(value(1)))
  const fsImpl = { ...fs.promises, async rename(from, to) { if (applied) await fs.promises.rename(from, to); throw Object.assign(new Error('rename result unknown'), { code: 'EIO' }) } }
  const store = await openTaskStore({ directory, fsImpl })
  try {
    await store.load()
    await assert.rejects(store.save(value(2)))
    await assert.rejects(store.save(value(3)))
    await assert.rejects(store.load())
    assert.deepEqual(JSON.parse(fs.readFileSync(fileOf(directory), 'utf8')), value(applied ? 2 : 1))
  } finally { await close(store) }
  const reopened = await openTaskStore({ directory })
  try { assert.deepEqual(await reopened.load(), value(applied ? 2 : 1)) } finally { await close(reopened) }
})

test('changed directory identity rejects saving before overwriting a foreign replacement document', async () => {
  const directory = temp()
  let identityChanged = false
  // Windows denies renaming a directory with the live lock handle (EPERM).
  // Inject only the changed lstat identity; actual ledger bytes remain on disk.
  const fsImpl = { ...fs.promises, async lstat(file, options) {
    const stat = await fs.promises.lstat(file, options)
    const delta = typeof stat.ino === 'bigint' ? 1n : Math.max(1, Math.abs(stat.ino) * Number.EPSILON * 4)
    const changedInode = stat.ino + delta
    assert.notEqual(changedInode, stat.ino, 'identity fixture must make an observable change even for large native inode values')
    return identityChanged && file === directory ? new Proxy(stat, { get(target, key) { return key === 'ino' ? changedInode : typeof target[key] === 'function' ? target[key].bind(target) : target[key] } }) : stat
  } }
  const store = await openTaskStore({ directory, fsImpl })
  try {
    await store.load(); await store.save(value(1))
    identityChanged = true
    fs.writeFileSync(fileOf(directory), 'FOREIGN-KEEP')
    await assert.rejects(store.save(value(2)), error => error.code === 'E_STORAGE_PATH')
    assert.equal(fs.readFileSync(fileOf(directory), 'utf8'), 'FOREIGN-KEEP')
  } finally { identityChanged = false; await close(store) }
})

for (const [label, glyph, count] of [['ASCII', 'a', 1025], ['UTF8', '路', 350]]) test(label + ' encoded budget rejects before changing a healthy ledger and permits a later valid save', async () => {
  const directory = temp()
  let store = await openTaskStore({ directory })
  try {
    await store.load(); await store.save(value(1))
    const original = fs.readFileSync(fileOf(directory))
    const oversized = { ...value(2), records: [{ ref: 'hf:large', task_ref: 'hf:large', engine: 'hf', native_id: null, owner: 's:large', created_at: 1, updated_at: 1, sequence: 1, save_dir: 'C:/Downloads', task: { status: 'completed', progress: 100, bytes_done: 1, bytes_total: 1, speed_bps: 0, eta_sec: null, name: 'large', final_path: '', files: Array(count).fill(glyph.repeat(8192)), error_code: '', finished_at: 1 }, history: [], intent: null, recovery: { needs_confirmation: false, reason: '' } }] }
    const encoded = JSON.stringify(oversized)
    assert.ok(Buffer.byteLength(encoded, 'utf8') > 8 * 1024 * 1024)
    if (label === 'UTF8') assert.ok(encoded.length < 8 * 1024 * 1024, 'character count alone must not admit this document')
    await assert.rejects(store.save(oversized), error => error.code === 'E_STORAGE_LIMIT')
    assert.deepEqual(fs.readFileSync(fileOf(directory)), original)
    assert.equal(fs.readdirSync(directory).some(name => name.includes('.tmp-')), false)
    await store.save(value(3)); await store.close()
    store = await openTaskStore({ directory })
    assert.deepEqual(await store.load(), value(3))
  } finally { await close(store) }
})



for (const subject of ['directory', 'ledger']) test('exact ' + subject + ' identity above Number precision rejects a distinct adjacent inode without overwriting foreign bytes', async () => {
  const directory = temp(); const ledger = fileOf(directory); let replaced = false
  const first = 1n << 60n; const next = first + 1n
  assert.notEqual(first, next); assert.equal(Number(first), Number(next), 'the fixture must prove a real Number precision collision')
  const selected = subject === 'directory' ? directory : ledger
  function project(stat, file, options) {
    if (file !== selected) return stat
    const exact = replaced ? next : first
    return new Proxy(stat, { get(target, key) { return key === 'ino' ? options?.bigint ? exact : Number(exact) : typeof target[key] === 'function' ? target[key].bind(target) : target[key] } })
  }
  const fsImpl = { ...fs.promises,
    async lstat(file, options) { return project(await fs.promises.lstat(file, options), file, options) },
    async open(file, ...args) {
      const handle = await fs.promises.open(file, ...args)
      return new Proxy(handle, { get(target, key) {
        if (key === 'stat') return async options => project(await target.stat(options), file, options)
        const member = target[key]; return typeof member === 'function' ? member.bind(target) : member
      } })
    },
  }
  const store = await openTaskStore({ directory, fsImpl })
  try {
    await store.load(); await store.save(value(1)); replaced = true
    fs.writeFileSync(ledger, 'FOREIGN-EXACT-KEEP')
    await assert.rejects(store.save(value(2)), error => error.code === 'E_STORAGE_PATH')
    assert.equal(fs.readFileSync(ledger, 'utf8'), 'FOREIGN-EXACT-KEEP')
    assert.equal(fs.readdirSync(directory).some(name => name.includes('.tmp-')), false)
  } finally { replaced = false; await close(store) }
})

test.after(() => { for (const root of roots) fs.rmSync(root, { recursive: true, force: true }) })
