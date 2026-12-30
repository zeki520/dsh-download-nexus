import fs from 'node:fs/promises'
import { constants } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import { ConductorError } from './errors.mjs'
import { emptyTaskSnapshot, parseTaskSnapshot, TASK_SNAPSHOT_SCHEMA } from './task-snapshot.mjs'

function storageError(cause) {
  if (cause instanceof ConductorError) return cause
  return new ConductorError('E_STORAGE', '下载任务账本操作失败，已停止使用此实例', { cause, hint: '请保留账本并检查持久化后端；不会切换到另一账本或重新提交下载。', info: { state: 'unknown' } })
}

/** One admitted operation chain. Any backend/format failure quarantines it. */
function serializeStore(backend, { read, write, close }) {
  let chain = Promise.resolve()
  let failure
  let closed = false
  let closing
  function admit(operation) {
    if (closed) return Promise.reject(new ConductorError('E_STORAGE_CLOSED', '下载任务账本已关闭'))
    const pending = chain.then(() => { if (failure) throw failure; return operation() }).catch(error => { failure ||= storageError(error); throw failure })
    chain = pending.catch(() => {})
    return pending
  }
  return Object.freeze({
    backend,
    load() { return admit(async () => parseTaskSnapshot(await read())) },
    save(snapshot) {
      let value
      try { value = parseTaskSnapshot(snapshot) } catch (error) { return admit(() => { throw error }) }
      const encoded = JSON.stringify(value)
      if (Buffer.byteLength(encoded, 'utf8') > MAX_LEDGER_BYTES) return Promise.reject(new ConductorError('E_STORAGE_LIMIT', '任务账本超过 8 MiB 持久化预算，健康原件保持不变'))
      return admit(() => write(value, encoded))
    },
    close() {
      if (closing) return closing
      closed = true
      closing = (async () => {
        await chain
        try { await close() } catch (error) { failure ||= storageError(error) }
        if (failure) throw failure
      })()
      return closing
    },
  })
}

const MAX_LEDGER_BYTES = 8 * 1024 * 1024
const EXACT_STAT = Object.freeze({ bigint: true })
function pathError() { return new ConductorError('E_STORAGE_PATH', '任务账本路径身份发生变化或不是私有普通文件') }
function sameIdentity(a, b) { return !!a && !!b && typeof a.dev === 'bigint' && typeof a.ino === 'bigint' && a.dev === b.dev && a.ino === b.ino }
function unchanged(a, b) { return sameIdentity(a, b) && a.size === b.size && a.mtimeNs === b.mtimeNs && a.ctimeNs === b.ctimeNs }

async function fileBackend({ directory, homeDir = os.homedir(), fsImpl = fs, now = Date.now } = {}) {
  const base = path.resolve(directory || path.join(homeDir, '.dsh', 'data', 'download-nexus'))
  const chain = []
  let current = path.parse(base).root
  for (const part of [null, ...base.slice(current.length).split(path.sep).filter(Boolean)]) {
    if (part !== null) current = path.join(current, part)
    let stat
    try { stat = await fsImpl.lstat(current, EXACT_STAT) } catch (error) {
      if (error.code !== 'ENOENT') throw error
      try { await fsImpl.mkdir(current, { mode: 0o700 }) } catch (mkdirError) { if (mkdirError.code !== 'EEXIST') throw mkdirError }
      stat = await fsImpl.lstat(current, EXACT_STAT)
    }
    if (!stat.isDirectory() || stat.isSymbolicLink()) throw pathError()
    chain.push({ path: current, stat })
  }
  const verifyDirectory = async () => {
    for (const item of chain) {
      const stat = await fsImpl.lstat(item.path, EXACT_STAT)
      if (!stat.isDirectory() || stat.isSymbolicLink() || !sameIdentity(item.stat, stat)) throw pathError()
    }
  }
  const ledger = path.join(base, 'tasks.v1.json')
  const lock = path.join(base, '.writer.lock')
  let lockHandle
  try { lockHandle = await fsImpl.open(lock, 'wx', 0o600) } catch (error) {
    if (error.code === 'EEXIST') throw new ConductorError('E_STORAGE_BUSY', '任务账本已有写入者或未清理的排他锁', { hint: '请关闭另一写入者；异常退出留下的锁需要在核对后显式处理，插件不会按 PID 自动删除。' })
    throw error
  }
  const lockIdentity = await lockHandle.stat(EXACT_STAT)
  let loaded = false
  let ledgerIdentity = null
  let checkpointSelected = false
  let checkpointContent = null
  async function ownUnlink(target, identity) {
    await verifyDirectory()
    try {
      const stat = await fsImpl.lstat(target, EXACT_STAT)
      if (!sameIdentity(stat, identity) || !stat.isFile() || stat.isSymbolicLink() || stat.nlink !== 1n) throw pathError()
      await fsImpl.unlink(target)
    } catch (error) { if (error.code !== 'ENOENT') throw error }
  }
  async function close() {
    try { await lockHandle.close() } finally { await ownUnlink(lock, lockIdentity) }
  }
  try {
    await lockHandle.writeFile(JSON.stringify({ pid: process.pid, nonce: randomUUID(), created_at: now() }), 'utf8')
    await lockHandle.sync()
    await verifyDirectory()
  } catch (error) { await close().catch(() => {}); throw error }
  function regular(stat) {
    if (!stat.isFile() || stat.isSymbolicLink() || stat.nlink !== 1n || stat.size > MAX_LEDGER_BYTES) throw pathError()
  }
  async function statLedger() {
    try { const stat = await fsImpl.lstat(ledger, EXACT_STAT); regular(stat); return stat } catch (error) { if (error.code === 'ENOENT') return null; throw error }
  }
  async function verifyLedger() {
    const stat = await statLedger()
    if (ledgerIdentity === null ? stat !== null : !unchanged(stat, ledgerIdentity)) throw pathError()
  }
  async function read() {
    await verifyDirectory()
    const before = await statLedger()
    if (!before) { ledgerIdentity = null; loaded = true; checkpointSelected = true; return emptyTaskSnapshot() }
    const handle = await fsImpl.open(ledger, constants.O_RDONLY | (constants.O_NOFOLLOW || 0))
    let content
    try {
      const opened = await handle.stat(EXACT_STAT)
      regular(opened)
      if (!unchanged(before, opened)) throw pathError()
      content = await handle.readFile('utf8')
      const after = await handle.stat(EXACT_STAT)
      if (!unchanged(opened, after)) throw pathError()
    } finally { await handle.close() }
    await verifyDirectory()
    let value
    try { value = JSON.parse(content) } catch (cause) { throw new ConductorError('E_STORAGE_CORRUPT', '任务账本 JSON 已损坏，原件已保留', { cause }) }
    value = parseTaskSnapshot(value)
    if (!unchanged(before, await statLedger())) throw pathError()
    if (!checkpointSelected) { checkpointSelected = true; checkpointContent = content }
    ledgerIdentity = before
    loaded = true
    return value
  }
  async function checkpoint() {
    if (checkpointContent === null) return
    const backup = path.join(base, 'tasks.v1.pre-0.8.0.json')
    await verifyDirectory()
    let handle
    try {
      try { handle = await fsImpl.open(backup, 'wx', 0o600) } catch (error) {
        if (error.code !== 'EEXIST') throw error
        // A prior upgrade checkpoint is authoritative. Validate it without
        // following links or replacing even a damaged original.
        const before = await fsImpl.lstat(backup, EXACT_STAT)
        regular(before)
        handle = await fsImpl.open(backup, constants.O_RDONLY | (constants.O_NOFOLLOW || 0))
        const opened = await handle.stat(EXACT_STAT)
        regular(opened)
        if (!unchanged(before, opened)) throw pathError()
        let existing
        try { existing = JSON.parse(await handle.readFile('utf8')) } catch (cause) { throw new ConductorError('E_STORAGE_CORRUPT', '升级前账本备份已损坏，备份及当前账本均已保留', { cause }) }
        parseTaskSnapshot(existing)
        if (!unchanged(opened, await handle.stat(EXACT_STAT)) || !unchanged(opened, await fsImpl.lstat(backup, EXACT_STAT))) throw pathError()
        checkpointContent = null
        return
      }
      const created = await handle.stat(EXACT_STAT)
      regular(created)
      await handle.writeFile(checkpointContent, 'utf8')
      const written = await handle.stat(EXACT_STAT)
      regular(written)
      if (!sameIdentity(created, written) || written.size !== BigInt(Buffer.byteLength(checkpointContent, 'utf8'))) throw pathError()
      await handle.sync()
      await verifyDirectory()
      const named = await fsImpl.lstat(backup, EXACT_STAT)
      regular(named)
      if (!unchanged(written, await handle.stat(EXACT_STAT)) || !unchanged(written, named)) throw pathError()
      checkpointContent = null
    } finally { if (handle) await handle.close() }
  }
  async function write(snapshot, encoded) {
    if (!loaded) await read()
    await verifyDirectory()
    await verifyLedger()
    await checkpoint()
    await verifyLedger()
    const temporary = path.join(base, '.tasks.v1.json.tmp-' + randomUUID())
    let handle
    let temporaryIdentity
    try {
      handle = await fsImpl.open(temporary, 'wx', 0o600)
      temporaryIdentity = await handle.stat(EXACT_STAT)
      await handle.writeFile(encoded, 'utf8')
      await handle.sync()
      await handle.close(); handle = null
      await verifyDirectory()
      await verifyLedger()
      await fsImpl.rename(temporary, ledger)
      ledgerIdentity = await statLedger()
      await verifyDirectory()
      // Node does not expose Windows write-through rename. POSIX also syncs the directory.
      if (process.platform !== 'win32') {
        const directoryHandle = await fsImpl.open(base, 'r')
        try { await directoryHandle.sync() } finally { await directoryHandle.close() }
      }
    } finally {
      if (handle) await handle.close().catch(() => {})
      if (temporaryIdentity) await ownUnlink(temporary, temporaryIdentity).catch(() => {})
    }
  }
  return { read, write, close }
}

/** The provider is selected once by the entry; real provider errors never fall back. */
export async function openTaskStore({ storageDomain, directory, homeDir, fsImpl, now } = {}) {
  if (storageDomain === undefined || storageDomain === null) {
    try { return serializeStore('file', await fileBackend({ directory, homeDir, fsImpl, now })) } catch (error) { throw storageError(error) }
  }
  if (typeof storageDomain.open !== 'function') throw new ConductorError('E_STORAGE', '已挂载的 storageDomain 缺少正式 open 接口')
  let domain
  try {
    domain = await storageDomain.open({ name: 'download_nexus', version: 1, layout: 'single', tables: {}, global: { schema: TASK_SNAPSHOT_SCHEMA, initial: emptyTaskSnapshot() } })
    if (!domain || typeof domain.global?.get !== 'function' || typeof domain.global?.set !== 'function' || typeof domain.close !== 'function') throw new ConductorError('E_STORAGE', 'storageDomain 返回的 Domain 接口无效')
  } catch (error) {
    if (domain?.close) await domain.close().catch(() => {})
    throw storageError(error)
  }
  return serializeStore('host', { read: () => domain.global.get(), write: value => domain.global.set(value), close: () => domain.close() })
}
