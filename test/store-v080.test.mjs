import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { openTaskStore } from '../lib/task-store.mjs'

const snapshot = revision => ({ schema_version: 1, revision, updated_at: revision, records: [] })
async function setup(t) {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'nexus-store-080-'))
  t.after(() => fs.rm(directory, { recursive: true, force: true }))
  return { directory, ledger: path.join(directory, 'tasks.v1.json'), backup: path.join(directory, 'tasks.v1.pre-0.8.0.json') }
}
async function close(store) { await store?.close().catch(() => {}) }

test('fallback rejects an in-place ledger edit after load and preserves the externally edited bytes', async t => {
  const { directory, ledger } = await setup(t)
  await fs.writeFile(ledger, JSON.stringify(snapshot(1)))
  const store = await openTaskStore({ directory })
  t.after(() => close(store))
  await store.load()
  const changed = JSON.stringify({ ...snapshot(9), updated_at: 123456789 })
  await fs.writeFile(ledger, changed)
  await assert.rejects(store.save(snapshot(2)), error => error.code === 'E_STORAGE_PATH')
  assert.equal(await fs.readFile(ledger, 'utf8'), changed)
})

test('fallback detects in-place edits even when the replacement has the same byte length', async t => {
  const { directory, ledger } = await setup(t)
  await fs.writeFile(ledger, JSON.stringify(snapshot(1)))
  let changed = false
  let originalStat
  const fsImpl = { ...fs, async lstat(file, options) {
    const stat = await fs.lstat(file, options)
    if (file !== ledger) return stat
    originalStat ||= stat
    if (!changed) return stat
    return new Proxy(stat, { get(target, key) {
      if (key === 'mtimeNs') return originalStat.mtimeNs
      if (key === 'ctimeNs') return originalStat.ctimeNs + 1n
      return typeof target[key] === 'function' ? target[key].bind(target) : target[key]
    } })
  } }
  const store = await openTaskStore({ directory, fsImpl })
  try {
    await store.load()
    const foreign = JSON.stringify(snapshot(9))
    assert.equal(Buffer.byteLength(foreign), Buffer.byteLength(JSON.stringify(snapshot(1))))
    await fs.writeFile(ledger, foreign)
    changed = true
    await assert.rejects(store.save(snapshot(2)), error => error.code === 'E_STORAGE_PATH')
    assert.equal(await fs.readFile(ledger, 'utf8'), foreign)
  } finally { changed = false; await close(store) }
})

test('first fallback replacement preserves the exact pre-upgrade v1 document without altering its schema', async t => {
  const { directory, ledger, backup } = await setup(t)
  const original = JSON.stringify(snapshot(7), null, 2) + '\n'
  await fs.writeFile(ledger, original)
  let store = await openTaskStore({ directory })
  try {
    assert.deepEqual(await store.load(), snapshot(7))
    await store.save(snapshot(8))
    assert.equal(await fs.readFile(backup, 'utf8'), original)
    assert.deepEqual(JSON.parse(await fs.readFile(ledger, 'utf8')), snapshot(8))
    await store.save(snapshot(9))
    assert.equal(await fs.readFile(backup, 'utf8'), original)
    await store.close()
    store = await openTaskStore({ directory })
    await store.load()
    await store.save(snapshot(10))
    assert.equal(await fs.readFile(backup, 'utf8'), original)
  } finally { await close(store) }
})

test('new fallback ledger does not create a misleading pre-upgrade backup during its first session', async t => {
  const { directory, backup } = await setup(t)
  const store = await openTaskStore({ directory })
  try {
    await store.load()
    await store.save(snapshot(1))
    await store.save(snapshot(2))
    await assert.rejects(fs.stat(backup), error => error.code === 'ENOENT')
  } finally { await close(store) }
})

test('a pre-existing damaged backup is preserved and cannot be silently overwritten', async t => {
  const { directory, ledger, backup } = await setup(t)
  const original = JSON.stringify(snapshot(1))
  await fs.writeFile(ledger, original)
  await fs.writeFile(backup, 'keep-damaged-backup')
  const store = await openTaskStore({ directory })
  try {
    await store.load()
    await assert.rejects(store.save(snapshot(2)), error => error.code === 'E_STORAGE_CORRUPT')
    assert.equal(await fs.readFile(ledger, 'utf8'), original)
    assert.equal(await fs.readFile(backup, 'utf8'), 'keep-damaged-backup')
  } finally { await close(store) }
})

test('replacement of a newly created backup is detected before the current ledger is changed', async t => {
  const { directory, ledger, backup } = await setup(t)
  const original = JSON.stringify(snapshot(1))
  await fs.writeFile(ledger, original)
  const fsImpl = { ...fs, async open(file, ...args) {
    const handle = await fs.open(file, ...args)
    if (file !== backup || args[0] !== 'wx') return handle
    return new Proxy(handle, { get(target, key) {
      if (key === 'sync') return async () => {
        await target.sync()
        // In-place modification is possible even when Windows disallows
        // unlinking an open file. It must invalidate the checkpoint as well.
        await fs.writeFile(backup, 'FOREIGN-BACKUP-KEEP')
      }
      const member = target[key]
      return typeof member === 'function' ? member.bind(target) : member
    } })
  } }
  const store = await openTaskStore({ directory, fsImpl })
  try {
    await store.load()
    await assert.rejects(store.save(snapshot(2)), error => error.code === 'E_STORAGE_PATH')
    assert.equal(await fs.readFile(ledger, 'utf8'), original)
    assert.equal(await fs.readFile(backup, 'utf8'), 'FOREIGN-BACKUP-KEEP')
  } finally { await close(store) }
})

test('host store retains schema version 1 and writes neither local backups nor fallback files', async t => {
  const { directory } = await setup(t)
  let saved = snapshot(3), closed = 0
  const specs = []
  const store = await openTaskStore({ directory, storageDomain: { async open(spec) { specs.push(spec); return { global: { get: () => saved, set: async value => { saved = value } }, close: async () => { closed++ } } } } })
  assert.deepEqual(await store.load(), snapshot(3))
  await store.save(snapshot(4))
  await store.close()
  assert.equal(specs[0].name, 'download_nexus')
  assert.equal(specs[0].version, 1)
  assert.deepEqual(saved, snapshot(4))
  assert.equal(closed, 1)
  assert.deepEqual(await fs.readdir(directory), [])
})
