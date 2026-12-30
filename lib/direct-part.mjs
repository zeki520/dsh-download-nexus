import fs from 'node:fs'
import fsp from 'node:fs/promises'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import { ConductorError } from './errors.mjs'
import { verifySha256 } from './integrity.mjs'

const EXACT = Object.freeze({ bigint: true })
const sameIdentity = (a, b) => typeof a?.dev === 'bigint' && typeof a?.ino === 'bigint' && a.dev === b?.dev && a.ino === b?.ino
const fileIdentityError = () => new ConductorError('E_FILE_IDENTITY', '下载暂存文件或目录身份已变化；未复用该文件')
const cancelled = signal => { if (signal?.aborted) throw new ConductorError('E_CANCELLED', '下载已取消') }
function regular(value) { return value?.isFile() && !value.isSymbolicLink() && value.nlink === 1n }
function unchanged(a, b) { return sameIdentity(a, b) && a.size === b.size && a.mtimeNs === b.mtimeNs && a.ctimeNs === b.ctimeNs }

export async function openDirectPart({ saveDir, filename, fsImpl = fsp } = {}) {
  if (typeof saveDir !== 'string' || !path.isAbsolute(saveDir) || typeof filename !== 'string' || !filename || filename !== path.basename(filename) || ['.', '..'].includes(filename) || filename.includes('\0')) throw fileIdentityError()
  const dir = path.resolve(saveDir), names = []
  for (let current = dir;; current = path.dirname(current)) {
    names.unshift(current)
    if (path.dirname(current) === current) break
  }
  const chain = []
  for (const name of names) {
    const stat = await fsImpl.lstat(name, EXACT)
    if (!stat.isDirectory() || stat.isSymbolicLink() || typeof stat.dev !== 'bigint' || typeof stat.ino !== 'bigint') throw fileIdentityError()
    chain.push({ name, stat })
  }
  async function directoryGuard() {
    for (const entry of chain) {
      const stat = await fsImpl.lstat(entry.name, EXACT)
      if (!stat.isDirectory() || stat.isSymbolicLink() || !sameIdentity(entry.stat, stat)) throw fileIdentityError()
    }
  }
  await directoryGuard()
  const partPath = path.join(dir, '.' + filename + '.download-nexus-' + randomUUID() + '.part')
  const flags = fs.constants.O_CREAT | fs.constants.O_EXCL | fs.constants.O_RDWR | (fs.constants.O_NOFOLLOW || 0)
  const handle = await fsImpl.open(partPath, flags, 0o600)
  let last
  try { last = await handle.stat(EXACT) }
  catch (error) { await handle.close().catch(() => {}); throw error }
  let size = 0, closed = false, closing, published = false
  const owned = last
  async function removeOwned(name) {
    try {
      await directoryGuard()
      const current = await fsImpl.lstat(name, EXACT)
      if (current.isFile() && !current.isSymbolicLink() && sameIdentity(current, owned) && unchanged(last, current) && current.nlink === last.nlink) await fsImpl.unlink(name)
    } catch {}
  }
  async function verifyIdentity() {
    if (closed) throw fileIdentityError()
    await directoryGuard()
    const [named, opened] = await Promise.all([fsImpl.lstat(partPath, EXACT), handle.stat(EXACT)])
    if (!regular(named) || !regular(opened) || !sameIdentity(named, opened) || !unchanged(last, opened) || !unchanged(named, opened) || opened.size !== BigInt(size)) throw fileIdentityError()
    return opened
  }
  async function close() {
    if (!closing) closing = (async () => {
      closed = true
      try { await handle.close() } finally { if (!published) await removeOwned(partPath) }
    })()
    return closing
  }
  try { await verifyIdentity() } catch (error) { await close(); throw error }
  return {
    path: partPath,
    get size() { return size },
    verifyIdentity,
    async ensureSpace(bytes) {
      await verifyIdentity()
      if (!Number.isSafeInteger(bytes) || bytes < 0 || typeof fsImpl.statfs !== 'function') return
      let stats
      try { stats = await fsImpl.statfs(dir, { bigint: true }) }
      catch (error) { if (['ENOSYS', 'ENOTSUP', 'EINVAL'].includes(error.code)) return; throw error }
      if (typeof stats.bavail === 'bigint' && typeof stats.bsize === 'bigint' && stats.bavail * stats.bsize < BigInt(bytes)) {
        throw new ConductorError('E_DISK_FULL', '可用磁盘空间不足以保存并校验下载文件')
      }
    },
    async write(input) {
      await verifyIdentity()
      const buffer = Buffer.isBuffer(input) ? input : Buffer.from(input)
      let offset = 0
      while (offset < buffer.length) {
        const { bytesWritten } = await handle.write(buffer, offset, buffer.length - offset, size)
        if (!Number.isSafeInteger(bytesWritten) || bytesWritten <= 0 || bytesWritten > buffer.length - offset || !Number.isSafeInteger(size + bytesWritten)) throw new ConductorError('E_IO', '下载暂存文件写入长度异常')
        offset += bytesWritten; size += bytesWritten
      }
      last = await handle.stat(EXACT)
      if (!regular(last) || !sameIdentity(last, owned) || last.size !== BigInt(size)) throw fileIdentityError()
    },
    async reset() {
      await verifyIdentity()
      await handle.truncate(0); size = 0; last = await handle.stat(EXACT)
      await verifyIdentity()
    },
    async hash({ expectedSha256, signal } = {}) {
      await verifyIdentity()
      const result = await verifySha256({ fileHandle: handle, expectedSha256, signal })
      await verifyIdentity()
      if (result.bytes !== size) throw fileIdentityError()
      return result
    },
    async copyTo(destination, { signal } = {}) {
      await verifyIdentity(); cancelled(signal)
      const buffer = Buffer.allocUnsafe(256 * 1024)
      let position = 0
      while (position < size) {
        await verifyIdentity(); cancelled(signal)
        const length = Math.min(buffer.length, size - position)
        const { bytesRead } = await handle.read(buffer, 0, length, position)
        if (bytesRead !== length) throw fileIdentityError()
        await destination.write(buffer.subarray(0, bytesRead)); position += bytesRead
      }
      await verifyIdentity(); cancelled(signal)
    },
    async publish({ signal } = {}) {
      await verifyIdentity(); cancelled(signal)
      await handle.sync(); cancelled(signal)
      const ext = path.extname(filename), stem = ext ? filename.slice(0, -ext.length) : filename
      for (let ordinal = 0; ordinal < 1000; ordinal++) {
        await verifyIdentity(); cancelled(signal)
        const target = path.join(dir, ordinal ? stem + ' (' + ordinal + ')' + ext : filename)
        try { await fsImpl.link(partPath, target) }
        catch (error) {
          if (error.code === 'EEXIST') continue
          throw new ConductorError('E_ATOMIC_COMMIT', '目标文件系统未提供可用的原子无覆盖发布操作', { cause: error })
        }
        try {
          const [final, actual] = await Promise.all([fsImpl.lstat(target, EXACT), handle.stat(EXACT)])
          if (!final.isFile() || final.isSymbolicLink() || !sameIdentity(final, owned) || !sameIdentity(actual, owned) || final.size !== BigInt(size) || actual.size !== BigInt(size) || actual.mtimeNs !== last.mtimeNs) throw fileIdentityError()
          // The successful atomic link is the commit point; late cancellation keeps its real path.
          last = actual
          await removeOwned(partPath)
          published = true
          return target
        } catch (error) { throw error }
      }
      throw new ConductorError('E_ATOMIC_COMMIT', '目标文件名持续冲突；未覆盖既有文件')
    },
    close,
  }
}
