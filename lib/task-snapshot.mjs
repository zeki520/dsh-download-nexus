import { ConductorError } from './errors.mjs'
import { TASK_STATES } from './task-state.mjs'

const REF = /^(motrix|direct|ytdlp|hf|aria2):[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/
const NATIVE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/
const INTENT = new Set(['prepared', 'dispatching', 'acknowledged', 'unknown', 'not_sent'])
const SECRET_TEXT = /https?:\/\/|(?:authorization|cookie|bearer)\s*[:= ]|(?:token|signature|credential)\s*=/i
const RECORD_KEYS = ['ref', 'task_ref', 'engine', 'native_id', 'owner', 'created_at', 'updated_at', 'sequence', 'save_dir', 'task', 'history', 'intent', 'recovery']
const TASK_KEYS = ['status', 'progress', 'bytes_done', 'bytes_total', 'speed_bps', 'eta_sec', 'name', 'final_path', 'files', 'error_code', 'finished_at']
function corrupt() { return new ConductorError('E_STORAGE_CORRUPT', '下载任务账本格式无效，原件已保留', { hint: '请检查账本格式与版本；插件不会将其清空后重新提交下载。' }) }
function check(ok) { if (!ok) throw corrupt() }
function object(value, keys) { check(value && typeof value === 'object' && !Array.isArray(value)); check(Object.keys(value).every(key => keys.includes(key))) }
function text(value, max = 8192) { return typeof value === 'string' && value.length <= max && !/[\u0000-\u001f]/.test(value) }
function safeText(value) { return text(value) && !SECRET_TEXT.test(value) ? value : '' }
function integer(value) { return Number.isSafeInteger(value) && value >= 0 }
function metric(value) { return value === null || typeof value === 'number' && Number.isFinite(value) && value >= 0 }
function sample(value) { return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : null }

export function emptyTaskSnapshot() { return { schema_version: 1, revision: 0, updated_at: 0, records: [] } }

/** Reject the entire authoritative document on any invalid/unknown field. */
export function parseTaskSnapshot(value) {
  object(value, ['schema_version', 'revision', 'updated_at', 'records'])
  if (value.schema_version !== 1) throw new ConductorError('E_STORAGE_VERSION', '下载任务账本版本不受支持，原件已保留')
  check(integer(value.revision) && integer(value.updated_at) && Array.isArray(value.records) && value.records.length <= 10000)
  const refs = new Map()
  for (let index = 0; index < value.records.length; index++) {
    const r = value.records[index]
    object(r, RECORD_KEYS)
    check(REF.test(r.ref) && ['motrix', 'direct', 'ytdlp', 'hf', 'aria2'].includes(r.engine) && r.ref.startsWith(r.engine + ':'))
    check(r.native_id === null || typeof r.native_id === 'string' && NATIVE.test(r.native_id))
    check(r.task_ref === r.ref || r.native_id !== null && r.task_ref === r.engine + ':' + r.native_id)
    check(text(r.owner, 512) && r.owner.length > 0 && integer(r.created_at) && integer(r.updated_at) && integer(r.sequence))
    check(text(r.save_dir) && safeText(r.save_dir) === r.save_dir)
    for (const alias of new Set([r.ref, r.task_ref, ...(r.native_id === null ? [] : [r.engine + ':' + r.native_id])])) {
      check(!refs.has(alias) || refs.get(alias) === index)
      refs.set(alias, index)
    }
    const task = r.task
    object(task, TASK_KEYS)
    check(TASK_STATES.includes(task.status))
    for (const key of ['progress', 'bytes_done', 'bytes_total', 'speed_bps', 'eta_sec']) check(metric(task[key]))
    check(task.progress === null || task.progress <= 100)
    check(task.finished_at === null || integer(task.finished_at))
    check(text(task.error_code, 64) && /^(?:E_[A-Z0-9_]+)?$/.test(task.error_code))
    for (const key of ['name', 'final_path']) check(text(task[key]) && safeText(task[key]) === task[key])
    check(Array.isArray(task.files) && task.files.length <= 10000 && task.files.every(file => text(file) && safeText(file) === file))
    check(Array.isArray(r.history) && r.history.length <= 100)
    for (const entry of r.history) { object(entry, ['status', 'at']); check(TASK_STATES.includes(entry.status) && integer(entry.at)) }
    if (r.intent !== null) {
      object(r.intent, ['idempotency_key', 'phase'])
      check(typeof r.intent.idempotency_key === 'string' && /^[A-Za-z0-9_-]{1,128}$/.test(r.intent.idempotency_key) && INTENT.has(r.intent.phase))
    }
    object(r.recovery, ['needs_confirmation', 'reason'])
    check(typeof r.recovery.needs_confirmation === 'boolean' && typeof r.recovery.reason === 'string' && /^[a-z0-9_-]{0,80}$/.test(r.recovery.reason))
  }
  return JSON.parse(JSON.stringify(value))
}

/** Only explicit metadata crosses the durable boundary; raw errors never do. */
export function createTaskSnapshot(records, { revision = 0, now = Date.now } = {}) {
  const result = { schema_version: 1, revision, updated_at: now(), records: records.map(r => {
    const task = r.task || {}
    const errorCode = typeof task.errorCode === 'string' && /^E_[A-Z0-9_]+$/.test(task.errorCode) ? task.errorCode : ''
    return {
      ref: r.ref, task_ref: r.publicRef || r.ref, engine: r.engineId, native_id: r.nativeId === null || r.nativeId === undefined ? null : String(r.nativeId), owner: r.owner,
      created_at: r.createdAt, updated_at: r.updatedAt, sequence: r.sequence, save_dir: safeText(r.saveDir),
      task: { status: task.status || 'queued', progress: sample(task.progress), bytes_done: sample(task.bytesDone), bytes_total: sample(task.bytesTotal), speed_bps: sample(task.speedBps), eta_sec: sample(task.etaSec), name: safeText(task.name), final_path: safeText(task.finalPath), files: Array.isArray(task.files) ? task.files.map(safeText).filter(Boolean) : [], error_code: errorCode, finished_at: integer(task.finishedAt) ? task.finishedAt : null },
      history: (r.history || []).filter(entry => TASK_STATES.includes(entry.status) && integer(entry.at)).slice(-100).map(entry => ({ status: entry.status, at: entry.at })),
      intent: r.submission ? { idempotency_key: r.submission.idempotencyKey, phase: r.submission.phase } : null,
      recovery: { needs_confirmation: r.recovery?.needsConfirmation === true, reason: typeof r.recovery?.reason === 'string' && /^[a-z0-9_-]{0,80}$/.test(r.recovery.reason) ? r.recovery.reason : '' },
    }
  }) }
  return parseTaskSnapshot(result)
}

export const TASK_SNAPSHOT_SCHEMA = Object.freeze({
  parse: parseTaskSnapshot,
  safeParse(value) { try { return { success: true, data: parseTaskSnapshot(value) } } catch (error) { return { success: false, error } } },
})
