import fs from 'node:fs/promises'
import path from 'node:path'
import { createCipheriv, createDecipheriv, randomBytes, createHash } from 'node:crypto'
import { ConductorError } from './errors.mjs'
import { assertSafeDir, assertSafeFilename } from './paths.mjs'

const invalid = () => new ConductorError('E_CHECKPOINT', '续传数据已变化，未复用或发布文件')
const hash = s => createHash('sha256').update(s).digest('hex')
async function privateDir(dir) {
  await fs.mkdir(dir, { recursive: true, mode: 0o700 })
  const st = await fs.lstat(dir)
  if (!st.isDirectory() || st.isSymbolicLink() || path.resolve(await fs.realpath(dir)) !== path.resolve(dir)) throw invalid()
}
async function read(file, limit) {
  const st = await fs.lstat(file)
  if (!st.isFile() || st.nlink !== 1 || st.size > limit) throw invalid()
  return fs.readFile(file)
}
async function atomic(file, data) {
  const temp = file + '.' + randomBytes(10).toString('hex') + '.tmp'
  const fd = await fs.open(temp, 'wx', 0o600)
  try {
    try { await fd.writeFile(data); await fd.sync() } finally { await fd.close() }
    await fs.rename(temp, file)
  } catch (e) { await fs.unlink(temp).catch(() => {}); throw e }
}

// Credentials never enter the task ledger. The local key is account-private,
// not a boundary against another process already running under that account.
export function createResumeStore(root, cfg) {
  let keyPromise
  async function loadKey() {
    await privateDir(root)
    const file = path.join(root, 'key')
    try { await fs.writeFile(file, randomBytes(32), { flag: 'wx', mode: 0o600, flush: true }) }
    catch (e) { if (e.code !== 'EEXIST') throw e }
    const key = await read(file, 32)
    if (key.length !== 32) throw invalid()
    return key
  }
  return function checkpoint(record) {
    const id = hash(JSON.stringify([record.ref, record.owner, record.createdAt]))
    const dir = path.join(root, id)
    const key = () => keyPromise ||= loadKey()
    async function save(name, plain) {
      const iv = randomBytes(12), cipher = createCipheriv('aes-256-gcm', await key(), iv)
      cipher.setAAD(Buffer.from(id + '/' + name))
      const body = Buffer.concat([cipher.update(plain), cipher.final()])
      await atomic(path.join(dir, name), Buffer.concat([iv, cipher.getAuthTag(), body]))
    }
    async function load(name) {
      const data = await read(path.join(dir, name), 3 * 1024 * 1024)
      const decipher = createDecipheriv('aes-256-gcm', await key(), data.subarray(0,12))
      decipher.setAAD(Buffer.from(id + '/' + name))
      decipher.setAuthTag(data.subarray(12,28))
      try { return Buffer.concat([decipher.update(data.subarray(28)), decipher.final()]) }
      catch { throw invalid() }
    }
    async function guard() {
      const stat = await fs.lstat(dir)
      if (!stat.isDirectory() || stat.isSymbolicLink() || await fs.realpath(dir) !== dir) throw invalid()
    }
    return {
      async restore() {
        await guard()
        const data = JSON.parse((await load('request')).toString())
        if (data.saveDir !== record.saveDir || data.target.kind !== 'url') throw invalid()
        const { dir: allowed } = assertSafeDir(data.saveDir, cfg)
        if (allowed !== data.saveDir) throw invalid()
        if (data.filename) assertSafeFilename(data.filename, { allowExecutable: cfg.allowExecutable })
        return data
      },
      async prepare(input) {
        await key()
        await privateDir(dir)
        // Requests with per-call credentials can resume in memory only.
        if (Object.keys(input.headers || {}).length) return
        const { target, saveDir, filename, expectedSha256, sourceUrls, maxSpeedBps, idempotencyKey } = input
        await save('request', Buffer.from(JSON.stringify({ target, saveDir, filename, expectedSha256, sourceUrls, maxSpeedBps, idempotencyKey })))
      },
      async blocks(entity) {
        await guard()
        const prefix = hash(JSON.stringify([entity.url,entity.validator,entity.total]))
        const names = new Set(await fs.readdir(dir))
        // A changed resource starts with an empty cache; never mix validators.
        const volume = await fs.statfs(dir, { bigint:true })
        const free = volume.bavail * volume.bsize
        let cached = 0n
        for (const name of names) {
          if (!name.startsWith(prefix + '-')) continue
          const stat = await fs.lstat(path.join(dir,name), { bigint:true })
          if (stat.isFile() && stat.nlink === 1n) cached += stat.size
        }
        const destination = await fs.stat(record.saveDir, { bigint:true })
        const local = await fs.stat(dir, { bigint:true })
        const peak = BigInt(entity.total) * (destination.dev === local.dev ? 2n : 1n)
        if (free + cached < peak) throw new ConductorError('E_DISK_FULL','磁盘空间不足以缓存分段并合并文件')
        const file = i => prefix + '-' + i
        return {
          has: i => names.has(file(i)),
          load: i => load(file(i)),
          async save(i, data) { await guard(); await save(file(i), data); names.add(file(i)) },
        }
      },
      async disarm() {
        await guard()
        await fs.unlink(path.join(dir, 'request')).catch(e => { if (e.code !== 'ENOENT') throw e })
      },
      async clear() {
        try { await guard() } catch (e) { if (e.code === 'ENOENT') return; throw e }
        for (const name of await fs.readdir(dir)) {
          if (/^(request|[0-9a-f]{64}-[0-9]+)(\.[0-9a-f]{20}\.tmp)?$/.test(name)) await fs.unlink(path.join(dir,name))
        }
        await fs.rmdir(dir)
      },
    }
  }
}
