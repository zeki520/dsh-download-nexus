import { createHash, randomUUID } from 'node:crypto'
import { ConductorError } from '../lib/errors.mjs'
import { downloadDirect, normalizeHeaders, stripSensitive } from '../lib/http.mjs'
import { createConnectionQuota } from '../lib/direct-quota.mjs'
import { normalizeExpectedSha256 } from '../lib/integrity.mjs'
import { createDirectRateLimiter } from '../lib/direct-rate-limit.mjs'

const TRANSIENT_NETWORK = new Set(['ECONNRESET', 'ECONNREFUSED', 'EPIPE', 'ETIMEDOUT', 'EAI_AGAIN', 'ERR_STREAM_PREMATURE_CLOSE'])
const SOURCE_HTTP = new Set([403, 404, 408, 410, 429, 500, 502, 503, 504])
function canSwitchSource(error) {
  if (error?.info?.submission === 'unknown' || error?.info?.submission_unknown || error?.info?.result_unknown) return false
  return TRANSIENT_NETWORK.has(error?.code) || ['E_RANGE', 'E_SOURCE_CHANGED'].includes(error?.code) || (error?.code === 'E_IO' && (TRANSIENT_NETWORK.has(error?.cause?.code) || SOURCE_HTTP.has(error?.info?.status)))
}

function now() {
  return Date.now()
}

function makeTask({ nativeId, url, saveDir, filename, bytes = 0, status, path = '', error = '', errorCode = '' }) {
  return {
    taskId: nativeId,
    type: 'direct',
    name: filename || url,
    status,
    progress: status === 'completed' ? 100 : 0,
    bytesDone: bytes,
    bytesTotal: status === 'completed' ? bytes : null,
    speedBps: 0,
    etaSec: null,
    saveDir,
    finalPath: path,
    error,
    errorCode: error ? errorCode || 'E_IO' : '',
    createdAt: now(),
    finishedAt: status === 'completed' || status === 'error' ? now() : null,
    infoHash: '',
  }
}

/**
 * Direct HTTP(S) engine. The transfer is synchronous inside submit(); the
 * registry keeps the resulting task so status/list still work. It is the
 * fallback when Motrix is unavailable or the user explicitly chooses it.
 */
export function createDirectEngine({ cfg, netPolicy, downloadDirectImpl = downloadDirect }) {
  const tasks = new Map()
  const lifetime = new AbortController()
  const connectionQuota = createConnectionQuota({ globalLimit: cfg.httpGlobalConnections, hostLimit: cfg.httpHostConnections })
  const rateLimiter = createDirectRateLimiter({ globalSpeedBps: cfg.directGlobalSpeedBps ?? 0 })
  const sourceHealth = new Map()
  const sourceKey = url => createHash('sha256').update(url).digest('hex')

  function remember(nativeId, task) {
    tasks.set(nativeId, task)
    while (tasks.size > 1000) tasks.delete(tasks.keys().next().value)
  }

  return {
    id: 'direct',
    label: '直连 HTTP(S)',
    capabilities: { pause: true, resume: true, purge: false, list: true, multipleFiles: false, resumeFromBreak: true },
    accepts(target) {
      return target.kind === 'url'
    },
    async probe({ signal } = {}) {
      if (signal?.aborted) throw new ConductorError('E_CANCELLED', '探测已取消')
      return { available: true, detail: '内置直连下载器' }
    },
    async submit({ checkpoint, target, saveDir, filename, headers, proxy, signal, onProgress, onPhase, expectedSha256, sourceUrls, maxSpeedBps = 0 }) {
      signal = signal ? AbortSignal.any([signal, lifetime.signal]) : lifetime.signal
      if (signal.aborted) throw new ConductorError('E_CANCELLED', '直连引擎已停止或下载已取消')
      if (target.kind !== 'url') {
        throw new ConductorError('E_ENGINE_REJECTED', `直连不接受 ${target.kind}`)
      }
      let candidates = [target.url]
      if (sourceUrls !== undefined) {
        if (!Array.isArray(sourceUrls) || sourceUrls.length > 3 || sourceUrls.some(value => typeof value !== 'string' || value.length > 8192)) throw new ConductorError('E_TARGET', '备用下载源需要至多三个 HTTPS 地址')
        if (sourceUrls.length) {
          if (!normalizeExpectedSha256(expectedSha256)) throw new ConductorError('E_TARGET', '使用备用下载源必须提供文件 SHA-256')
          const cleanHeaders = normalizeHeaders(headers)
          if (Object.hasOwn(cleanHeaders, 'range') || Object.hasOwn(cleanHeaders, 'if-range')) throw new ConductorError('E_TARGET', '备用下载源需要完整文件请求，不接受自定义 Range')
          for (const raw of sourceUrls) {
            let parsed
            try { parsed = new URL(raw) } catch { throw new ConductorError('E_TARGET', '备用下载源地址无效') }
            if (parsed.protocol !== 'https:' || parsed.username || parsed.password || parsed.hash) throw new ConductorError('E_TARGET', '备用下载源只接受不含凭据和片段的 HTTPS 地址')
            await netPolicy.assertUrlAllowed(parsed.href, { proxy: Boolean(proxy), allowFakeIp: Boolean(proxy) })
            candidates.push(parsed.href)
          }
          candidates = [...new Set(candidates)]
        }
      }
      const nativeId = randomUUID()
      const rateBudget = rateLimiter.createTask(maxSpeedBps)
      try {
        let result, lastError
        for (let index = 0; index < candidates.length; index++) {
          if (signal.aborted) throw new ConductorError('E_CANCELLED', '下载已取消')
          const source = candidates[index], key = sourceKey(source)
          if (candidates.length > 1 && sourceHealth.get(key)?.until > now()) continue
          try {
            result = await downloadDirectImpl({
              checkpoint, url: source,
              saveDir,
              filename,
              headers: index ? stripSensitive(normalizeHeaders(headers)) : headers,
              proxy,
              maxBytes: cfg.maxBytes,
              netPolicy,
              timeoutMs: cfg.requestTimeoutMs,
              signal,
              onProgress,
              onPhase,
              expectedSha256,
              allowExecutable: cfg.allowExecutable,
              connections: cfg.directConnections,
              parallelThresholdBytes: cfg.directParallelThresholdBytes,
              minSegmentBytes: cfg.directMinSegmentBytes,
              connectionQuota,
              rateBudget,
            })
            sourceHealth.delete(key)
            break
          } catch (error) {
            if (signal.aborted || !canSwitchSource(error) || candidates.length === 1) throw error
            sourceHealth.set(key, { host: new URL(source).hostname, until: now() + 30000 })
            while (sourceHealth.size > 256) sourceHealth.delete(sourceHealth.keys().next().value)
            lastError = error
          }
        }
        if (!result) throw lastError || new ConductorError('E_RATE_LIMIT', '所有下载源都在短期冷却，请稍后重试')
        const task = makeTask({
          nativeId,
          url: target.url,
          saveDir,
          filename: result.filename,
          bytes: result.bytes,
          status: 'completed',
          path: result.path,
        })
        remember(nativeId, task)
        return { nativeId, task }
      } catch (error) {
        const task = makeTask({
          nativeId,
          url: target.url,
          saveDir,
          filename: filename || '',
          status: 'error',
          error: error.message,
          errorCode: error.code || 'E_IO',
        })
        remember(nativeId, task)
        throw error
      } finally { rateBudget.close() }
    },
    async status(nativeId) {
      return tasks.get(nativeId) || null
    },
    async list({ limit = 10 } = {}) {
      const rows = [...tasks.values()].sort((a, b) => b.createdAt - a.createdAt).slice(0, limit)
      return { tasks: rows, total: tasks.size }
    },
    async stats() {
      return { downloadSpeed: 0, uploadSpeed: 0, activeTasks: 0, waitingTasks: 0, stoppedTasks: tasks.size }
    },
    async control() {
      throw new ConductorError('E_UNSUPPORTED', '请通过任务中心控制直连任务')
    },
    async waitFor(nativeId) {
      const task = tasks.get(nativeId) || null
      return { task, timedOut: false }
    },
    diagnostics() { return { ...connectionQuota.snapshot(), rate: rateLimiter.snapshot(), sources: [...sourceHealth.values()].map(value => ({ host: value.host, cooldownMs: Math.max(0, value.until - now()) })) } },
    close() { lifetime.abort(); connectionQuota.close(); rateLimiter.close() },
  }
}
