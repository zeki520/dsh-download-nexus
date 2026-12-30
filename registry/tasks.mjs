import { randomUUID } from 'node:crypto'
import { ConductorError } from '../lib/errors.mjs'
import { parseTaskSnapshot } from '../lib/task-snapshot.mjs'

const REF_PATTERN = /^(motrix|direct|ytdlp|hf|aria2):([A-Za-z0-9][A-Za-z0-9._-]{0,127})$/

/**
 * In-memory task registry. download_control accepts only refs issued by this
 * process; there is no global task id access, so a model cannot pause, delete
 * or purge an unrelated Motrix task.
 */
export function createTaskRegistry() {
  const records = new Map()
  const aliases = new Map()
  let sequence = 0

  function key(engineId, nativeId) {
    return `${engineId}:${nativeId}`
  }

  function parse(ref) {
    const match = REF_PATTERN.exec(String(ref || '').trim())
    if (!match) {
      throw new ConductorError('E_TARGET', `任务句柄不合法：${ref}`, {
        hint: '请使用 download 返回的 task_ref；不要直接传 Motrix/aria2 的原始 ID。',
      })
    }
    return { engineId: match[1], nativeId: match[2], ref: `${match[1]}:${match[2]}` }
  }

  function get(ref) {
    const parsed = parse(ref)
    return records.get(aliases.get(parsed.ref) || parsed.ref) || null
  }

  function issue(engineId, nativeId, meta = {}, owner = '') {
    if (!/^[a-z][a-z0-9]*$/.test(engineId) || !nativeId) {
      throw new ConductorError('E_IO', '无法签发任务句柄')
    }
    if (!owner) throw new ConductorError('E_AUTH', '无法确定任务所属会话')
    const ref = key(engineId, nativeId)
    parse(ref)
    const existing = get(ref)
    if (existing) {
      if (existing.owner !== owner) {
        throw new ConductorError('E_TASK_CONFLICT', '该任务已由另一个会话创建', {
          hint: '请换一个 save_dir 或文件名重试；不要试图接管别的会话的任务。',
        })
      }
      existing.url = meta.url || existing.url
      existing.saveDir = meta.saveDir || existing.saveDir
      existing.task = meta.task || existing.task
      return existing
    }
    sequence += 1
    const record = {
      ref,
      engineId,
      nativeId,
      owner,
      url: meta.url || '',
      downloadUrl: meta.downloadUrl || '',
      updatedAt: Date.now(),
      saveDir: meta.saveDir || '',
      createdAt: Date.now(),
      sequence,
      task: meta.task || null,
    }
    records.set(ref, record)
    return record
  }

  // Reserve before waiting for capacity or invoking an engine.
  function reserve(engineId, meta = {}, owner = '') {
    const record = issue(engineId, randomUUID(), meta, owner)
    record.nativeId = null
    return record
  }

  function bindNative(ref, nativeId) {
    const record = mustGet(ref)
    const alias = parse(key(record.engineId, nativeId)).ref
    const existing = get(alias)
    if (existing && existing !== record) throw new ConductorError('E_TASK_CONFLICT', '原生任务已绑定另一个任务句柄')
    if (record.nativeId && record.nativeId !== nativeId) throw new ConductorError('E_TASK_CONFLICT', '任务的原生 ID 已确认')
    record.nativeId = String(nativeId)
    aliases.set(alias, record.ref)
    return record
  }

  // A public ref is chosen once. Fast acknowledgments retain their legacy
  // alias; a queued ref remains stable after its native ID becomes known.
  function publish(ref) {
    const record = mustGet(ref)
    if (!record.publicRef) record.publicRef = record.nativeId ? key(record.engineId, record.nativeId) : record.ref
    return record.publicRef
  }

  function getOwned(ref, owner) {
    const record = get(ref)
    if (!record || !owner || record.owner !== owner) return null
    return record
  }

  function mustGetOwned(ref, owner) {
    const record = getOwned(ref, owner)
    if (!record) {
      throw new ConductorError('E_NOT_FOUND', `找不到当前会话的任务：${ref}`, {
        hint: '任务句柄可能来自旧会话或别的会话；请重新调用 download 或 download_status 查当前会话。',
      })
    }
    return record
  }

  function listFor(owner, limit = 20) {
    if (!owner) return []
    return [...records.values()]
      .filter((record) => record.owner === owner)
      .sort((a, b) => b.sequence - a.sequence)
      .slice(0, limit)
  }

  function mustGet(ref) {
    const record = get(ref)
    if (!record) {
      throw new ConductorError('E_NOT_FOUND', `找不到本插件签发的任务：${ref}`, {
        hint: '任务句柄可能来自旧会话或别的插件；请重新调用 download 或 download_status 查当前会话。',
      })
    }
    return record
  }

  function update(ref, task, extra = {}) {
    const record = get(ref)
    if (!record) return null
    record.task = task || record.task
    record.updatedAt = Date.now()
    Object.assign(record, extra)
    records.set(record.ref, record)
    return record
  }

  function list() {
    return [...records.values()].sort((a, b) => b.sequence - a.sequence)
  }

  // Rehydrate one fully validated authoritative snapshot, including stable aliases.
  function restore(snapshot) {
    const value = parseTaskSnapshot(snapshot)
    if (records.size) throw new ConductorError('E_STORAGE', '恢复前任务注册表必须为空')
    for (const saved of value.records) {
      const task = saved.task
      const record = {
        ref: saved.ref, publicRef: saved.task_ref, engineId: saved.engine, nativeId: saved.native_id, owner: saved.owner,
        url: '', downloadUrl: '', saveDir: saved.save_dir, createdAt: saved.created_at, updatedAt: saved.updated_at, sequence: saved.sequence,
        task: { status: task.status, progress: task.progress, bytesDone: task.bytes_done, bytesTotal: task.bytes_total, speedBps: task.speed_bps, etaSec: task.eta_sec, name: task.name, saveDir: saved.save_dir, finalPath: task.final_path, files: task.files, errorCode: task.error_code, finishedAt: task.finished_at },
        history: saved.history, submission: saved.intent ? { idempotencyKey: saved.intent.idempotency_key, phase: saved.intent.phase } : null,
        recovery: { needsConfirmation: saved.recovery.needs_confirmation, reason: saved.recovery.reason },
      }
      records.set(record.ref, record)
      if (record.nativeId) aliases.set(key(record.engineId, record.nativeId), record.ref)
      sequence = Math.max(sequence, record.sequence)
    }
    return value
  }

  function remove(ref) {
    const record = get(ref)
    if (!record) return false
    for (const [alias, canonical] of aliases) if (canonical === record.ref) aliases.delete(alias)
    return records.delete(record.ref)
  }

  function size() {
    return records.size
  }

  /**
   * Drop terminal records only. Active downloads are never evicted: a caller
   * must still be able to poll/control them. TTL is intentionally longer than
   * maxWaitSeconds so a waited task cannot disappear mid-poll.
   */
  function prune({ now = Date.now(), maxRecords = 500, staleMs = 7 * 24 * 60 * 60 * 1000 } = {}) {
    const terminal = (record) => {
      const status = String(record?.task?.status || '').toLowerCase()
      return ['completed', 'error', 'cancelled', 'failed'].includes(status)
    }
    const candidates = [...records.values()].filter(terminal).sort((a, b) => a.sequence - b.sequence)
    let removed = 0
    for (const record of candidates) {
      if (removed > 0 && now - record.createdAt <= staleMs && records.size <= maxRecords) break
      if (now - record.createdAt > staleMs || records.size > maxRecords) {
        remove(record.ref)
        removed += 1
      }
    }
    return { removed, size: records.size }
  }

  return { issue, reserve, bindNative, publish, restore, parse, get, getOwned, mustGet, mustGetOwned, update, list, listFor, remove, size, prune }
}
