function sendJson(res, statusCode, payload) {
  const body = JSON.stringify(payload)
  res.statusCode = statusCode
  res.setHeader('content-type', 'application/json; charset=utf-8')
  res.setHeader('cache-control', 'no-store')
  res.setHeader('x-content-type-options', 'nosniff')
  res.end(body)
}

/**
 * Host-only status endpoint for the bundle config page.
 *
 * Authorization is delegated to the DSH connection service (`admit`) so the
 * route uses the same launch-token/browser-session cookie as every other Host
 * API. sec-fetch-site is only a second browser-side signal, never the gate.
 */
export function createStatusRoute({ status, authenticate }) {
  return async function handleStatusRoute(req, res) {
    try {
      const auth = typeof authenticate === 'function'
        ? authenticate(req)
        : { ok: false, status: 503, code: 'E_AUTH_UNAVAILABLE', message: 'Host 认证服务不可用' }
      if (!auth?.ok) {
        sendJson(res, auth?.status || 401, {
          ok: false,
          error: {
            code: auth?.code || 'E_AUTH',
            message: auth?.message || '未授权：缺少 DSH 会话凭据',
          },
        })
        return
      }
      if (req.method !== 'GET') {
        sendJson(res, 405, { ok: false, error: { code: 'E_METHOD', message: '只支持 GET' } })
        return
      }
      const site = String(req.headers?.['sec-fetch-site'] || '')
      if (site && site !== 'same-origin' && site !== 'same-site' && site !== 'none') {
        sendJson(res, 403, { ok: false, error: { code: 'E_ORIGIN', message: '跨站请求被拒绝' } })
        return
      }

      const url = new URL(req.url || '/', 'http://127.0.0.1')
      const op = url.searchParams.get('op') || 'snapshot'
      let data
      if (op === 'snapshot') {
        data = await status.snapshot()
      } else if (op === 'probe') {
        const ids = (url.searchParams.get('ids') || 'all').split(',').map((id) => id.trim()).filter(Boolean)
        const force = url.searchParams.get('force') === '1'
        data = await status.probe(ids, { force })
      } else if (op === 'diagnose') {
        data = await status.diagnose({ verbose: url.searchParams.get('verbose') === '1' })
      } else if (op === 'validateRoot') {
        data = await status.validateRoot(url.searchParams.get('path') || '')
      } else {
        sendJson(res, 400, { ok: false, error: { code: 'E_OP', message: `未知操作：${op}` } })
        return
      }
      sendJson(res, 200, { ok: true, data })
    } catch (error) {
      sendJson(res, 500, {
        ok: false,
        error: { code: error?.code || 'E_STATUS', message: error?.message || String(error) },
      })
    }
  }
}

const TASK_ACTIONS = new Set(['pause', 'resume', 'cancel', 'purge'])
const TASK_QUERY = new Set(['op', 'engine', 'status', 'from', 'until', 'cursor', 'limit', 'task_ref', 'refresh', 'q', 'sort', 'status_group'])
const BODY_LIMIT = 16 * 1024
function operationError(code, status = 400) {
  return Object.assign(new Error(code), { code, httpStatus: status })
}
const OP_MESSAGES = {
  E_AUTH: '请用宿主所有者身份重新连接', E_OWNER: '任务中心需要宿主所有者身份',
  E_ORIGIN: '请求来源与当前宿主不一致，请刷新页面', E_ORIGIN_UNAVAILABLE: '宿主来源信息尚未就绪',
  E_BODY_TOO_LARGE: '操作请求超过 16 KiB', E_JSON: '操作请求需要有效的 JSON 对象',
  E_CONTENT_TYPE: '操作请求需要 application/json', E_TARGET: '任务或筛选条件无效，请重新选择',
  E_METHOD: '任务接口只支持 GET 和 POST', E_CONFIRM: '删除任务和文件需要明确确认',
  E_UNSUPPORTED: '当前任务不支持此操作，请刷新状态', E_NOT_FOUND: '任务已不存在，请刷新列表',
  E_STORAGE_CLOSED: '下载服务正在停止，请稍后重试', E_STORAGE_NOT_READY: '任务账本尚未就绪',
}
function requireWriteOrigin(req, getOrigin) {
  let expected
  try { expected = getOrigin?.(req) } catch {}
  if (typeof expected !== 'string' || !/^https?:\/\//.test(expected)) throw operationError('E_ORIGIN_UNAVAILABLE', 503)
  const origin = req.headers?.origin
  let parsed
  try { parsed = new URL(origin) } catch {}
  if (typeof origin !== 'string' || !parsed || parsed.origin !== origin || origin !== expected || req.headers?.['sec-fetch-site'] !== 'same-origin') {
    throw operationError('E_ORIGIN', 403)
  }
}
async function readOperation(req) {
  if (String(req.headers?.['content-type'] || '').split(';')[0].trim().toLowerCase() !== 'application/json') throw operationError('E_CONTENT_TYPE', 415)
  const declared = req.headers?.['content-length']
  if (declared !== undefined && (!/^\d+$/.test(String(declared)) || Number(declared) > BODY_LIMIT)) throw operationError('E_BODY_TOO_LARGE', 413)
  const chunks = []
  let bytes = 0
  for await (const chunk of req) {
    const value = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
    bytes += value.byteLength
    if (bytes > BODY_LIMIT) throw operationError('E_BODY_TOO_LARGE', 413)
    chunks.push(value)
  }
  let body
  try { body = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks))) }
  catch { throw operationError('E_JSON') }
  if (!body || Array.isArray(body) || typeof body !== 'object' || Object.getPrototypeOf(body) !== Object.prototype) throw operationError('E_JSON')
  if (body.op === 'create') {
    const keys = ['op', 'url', 'save_dir', 'filename', 'engine', 'sha256', 'sources', 'max_speed_bps']
    if (Object.keys(body).some(key => !keys.includes(key)) || typeof body.url !== 'string' || !body.url.trim() || body.url.length > 8192) throw operationError('E_TARGET')
    for (const key of ['save_dir', 'filename']) if (body[key] !== undefined && (typeof body[key] !== 'string' || body[key].length > 4096)) throw operationError('E_TARGET')
    if (body.engine !== undefined && !['auto', 'motrix', 'direct', 'ytdlp', 'hf', 'aria2'].includes(body.engine)) throw operationError('E_TARGET')
    if (body.sha256 !== undefined && (typeof body.sha256 !== 'string' || !/^[a-fA-F0-9]{64}$/.test(body.sha256))) throw operationError('E_TARGET')
    if (body.max_speed_bps !== undefined && (!Number.isSafeInteger(body.max_speed_bps) || body.max_speed_bps < 0 || body.max_speed_bps > 1073741824)) throw operationError('E_TARGET')
    if (body.sources !== undefined && (!Array.isArray(body.sources) || body.sources.length > 3 || body.sources.some(raw => typeof raw !== 'string' || raw.length > 8192))) throw operationError('E_TARGET')
    return body
  }
  if (Object.keys(body).some(key => !['task_ref', 'action', 'confirm'].includes(key)) || typeof body.task_ref !== 'string' || !body.task_ref.trim() || body.task_ref.length > 2048 || !TASK_ACTIONS.has(body.action)) throw operationError('E_TARGET')
  if (body.confirm !== undefined && typeof body.confirm !== 'boolean') throw operationError('E_CONFIRM', 409)
  if (body.action === 'purge' && body.confirm !== true) throw operationError('E_CONFIRM', 409)
  return body
}

/** A separate owner management endpoint; the legacy configuration GET is unchanged. */
export function createTasksRoute({ status, authenticate, getOrigin }) {
  return async function handleTasksRoute(req, res) {
    const controller = new AbortController()
    let creating = false
    const abort = () => controller.abort()
    req.on?.('aborted', abort)
    res.on?.('close', abort)
    try {
      const auth = await authenticate?.(req)
      if (!auth?.ok || !auth.peer) throw operationError('E_AUTH', auth?.status === 403 ? 403 : 401)
      const peer = auth.peer
      if (peer.signal?.aborted) throw operationError('E_AUTH', 401)
      if (peer.principal?.kind !== 'owner' || typeof peer.id !== 'string' || !peer.id.trim()) throw operationError('E_OWNER', 403)
      const context = { principal: { scope: 'owner', peer_id: peer.id }, signal: AbortSignal.any([controller.signal, peer.signal, req.signal].filter(Boolean)) }
      if (!['GET', 'POST'].includes(req.method)) throw operationError('E_METHOD', 405)
      const url = new URL(req.url || '/', 'http://127.0.0.1')
      let data
      if (req.method === 'POST') {
        requireWriteOrigin(req, getOrigin)
        if (url.search) throw operationError('E_TARGET')
        const body = await readOperation(req)
        if (context.signal.aborted) throw operationError('E_AUTH', 401)
        if (body.op === 'create') {
          const { op, sha256, ...args } = body
          creating = true
          data = await status.createTask({ ...args, ...(sha256 ? { expected_sha256: sha256 } : {}) }, context)
        } else data = await status.controlTask(body.task_ref, body.action, { ...context, confirm: body.confirm })
      } else {
        if ([...url.searchParams.keys()].some(key => !TASK_QUERY.has(key))) throw operationError('E_TARGET')
        for (const key of TASK_QUERY) if (key !== 'status' && url.searchParams.getAll(key).length > 1) throw operationError('E_TARGET')
        const site = req.headers?.['sec-fetch-site']
        if (site && site !== 'same-origin' && site !== 'none') throw operationError('E_ORIGIN', 403)
        const op = url.searchParams.get('op') || 'list'
        if (op === 'detail') {
          const ref = url.searchParams.get('task_ref')
          if (!ref || ref.length > 2048) throw operationError('E_TARGET')
          data = await status.taskStatus(ref, context)
        } else if (op === 'overview') {
          const filters = {}
          for (const key of ['engine', 'status', 'from', 'until', 'q', 'sort', 'status_group']) if (url.searchParams.has(key)) {
            const values = url.searchParams.getAll(key).flatMap(value => key === 'status' ? value.split(',') : [value])
            const value = values.length > 1 ? values : values[0]
            filters[key] = ['from', 'until'].includes(key) && /^\d+$/.test(value) ? Number(value) : value
          }
          data = await status.operationsOverview(filters, { ...context, refresh: url.searchParams.get('refresh') === '1' })
        } else if (op === 'list') {
          const filters = {}
          for (const key of ['engine', 'cursor', 'q', 'sort', 'status_group']) if (url.searchParams.has(key)) filters[key] = url.searchParams.get(key)
          const states = url.searchParams.getAll('status').flatMap(value => value.split(',')).filter(Boolean)
          if (states.length) filters.status = states.length === 1 ? states[0] : states
          for (const key of ['from', 'until']) if (url.searchParams.has(key)) {
            const value = url.searchParams.get(key)
            filters[key] = /^\d+$/.test(value) ? Number(value) : value
          }
          if (url.searchParams.has('limit')) filters.limit = Number(url.searchParams.get('limit'))
          data = await status.listTasks(filters, context)
        } else throw operationError('E_TARGET')
      }
      sendJson(res, 200, { ok: true, data })
    } catch (error) {
      const code = /^E_[A-Z0-9_]+$/.test(error?.code || '') ? error.code : 'E_OPERATIONS'
      const httpStatus = error?.httpStatus || ({ E_AUTH: 401, E_TARGET: 400, E_NOT_FOUND: 404, E_UNSUPPORTED: 409, E_CANCELLED: 409, E_NEED_INPUT: 400, E_PATH: 400, E_CONFIRM: 409, E_STORAGE_CLOSED: 503, E_STORAGE_NOT_READY: 503 }[code]) || 500
      const definite = ['E_AUTH', 'E_OWNER', 'E_TARGET', 'E_UNSUPPORTED', 'E_PATH', 'E_NEED_INPUT', 'E_FILE_EXISTS', 'E_ENGINE_UNAVAILABLE', 'E_STORAGE_NOT_READY', 'E_STORAGE_CLOSED']
      const resultUnknown = creating && (!definite.includes(code) || error?.info?.result_unknown === true)
      sendJson(res, httpStatus, { ok: false, error: { code, message: OP_MESSAGES[code] || '任务操作失败，请按错误码检查引擎与任务状态', ...(resultUnknown ? { result_unknown: true } : {}) } })
    } finally {
      req.removeListener?.('aborted', abort)
      res.removeListener?.('close', abort)
    }
  }
}
