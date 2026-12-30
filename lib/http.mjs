import { adaptiveRanges } from './adaptive.mjs'
import http from 'node:http'
import https from 'node:https'
import tls from 'node:tls'
import { ConductorError } from './errors.mjs'
import {
  assertSafeFilename,
  filenameFromDisposition,
  filenameFromUrl,
} from './paths.mjs'
import { assertLocalProxy, createPinnedLookup } from './net-policy.mjs'
import { normalizeExpectedSha256 } from './integrity.mjs'
import { openDirectPart } from './direct-part.mjs'
import { nextRetryDelay, abortableSleep } from './retry-policy.mjs'

const MAX_REDIRECTS = 5
const ALLOWED_HEADERS = new Set([
  'authorization',
  'cookie',
  'user-agent',
  'accept',
  'accept-language',
  'referer',
  'range',
  'if-range',
  'cache-control',
])
const SENSITIVE_HEADERS = new Set(['authorization', 'cookie', 'proxy-authorization', 'host', 'referer'])

export function normalizeHeaders(headers) {
  if (!headers || typeof headers !== 'object' || Array.isArray(headers)) return {}
  const out = {}
  for (const [rawName, rawValue] of Object.entries(headers)) {
    const name = String(rawName || '').trim().toLowerCase()
    const value = typeof rawValue === 'string' ? rawValue : rawValue == null ? '' : String(rawValue)
    if (!name || !ALLOWED_HEADERS.has(name)) continue
    if (!value || /[\r\n]/.test(value)) continue
    out[name] = value
  }
  return out
}

export function stripSensitive(headers) {
  const out = {}
  for (const [name, value] of Object.entries(headers)) {
    if (!SENSITIVE_HEADERS.has(name)) out[name] = value
  }
  return out
}

function originOf(raw) {
  const url = new URL(raw)
  return `${url.protocol}//${url.host}`
}

export function normalizeAddress(value) {
  const raw = String(value || '').replace(/^\[|\]$/g, '').toLowerCase()
  return raw.startsWith('::ffff:') ? raw.slice(7) : raw
}

export function assertRemoteAddress(allowed, res) {
  const remote = res?.socket?.remoteAddress
  if (!remote) return
  const expected = (allowed?.addresses || []).map((entry) => normalizeAddress(entry.address))
  if (!expected.includes(normalizeAddress(remote))) {
    res.destroy()
    throw new ConductorError('E_TARGET', `实际连接地址与 DNS 解析结果不一致：${remote}`, {
      info: { remote, expected },
    })
  }
}

const responseOwners = new WeakMap()
function afterClose(stream) {
  if (!stream || stream.closed) return Promise.resolve()
  return new Promise(resolve => stream.once('close', resolve))
}
function idleTimeout(message) {
  return new ConductorError('E_IO', message, { cause: Object.assign(new Error(message), { code: 'ETIMEDOUT' }) })
}
function cancelledOr(error, signal) {
  return signal?.aborted ? new ConductorError('E_CANCELLED', '下载已取消') : error
}
function connectTunnel(proxy, targetUrl, { timeoutMs, signal } = {}) {
  return new Promise((resolve, reject) => {
    checkDirectCancelled(signal)
    const host = targetUrl.hostname.replace(/^\[|\]$/g, ''), port = Number(targetUrl.port) || 443
    const req = http.request({ host: proxy.host, port: proxy.port, method: 'CONNECT', path: host + ':' + port, headers: { Host: host + ':' + port }, timeout: timeoutMs, signal })
    const requestClosed = afterClose(req)
    let socket, socketClosed, accepted = false, failing = false
    const fail = error => {
      if (accepted || failing) return
      failing = true
      req.destroy(); socket?.destroy?.()
      void Promise.all([requestClosed, socketClosed]).then(() => reject(cancelledOr(error, signal)))
    }
    req.on('connect', (res, rawSocket) => {
      socket = rawSocket; socketClosed = afterClose(rawSocket)
      if (res.statusCode !== 200) { fail(new ConductorError('E_NEED_ACCEL', '代理 CONNECT 失败：HTTP ' + res.statusCode)); return }
      try { socket = tls.connect({ socket: rawSocket, servername: host, signal }); socketClosed = afterClose(socket) }
      catch (error) { fail(error); return }
      const onTimeout = () => socket.destroy(idleTimeout('代理 TLS 握手超时'))
      socket.setTimeout?.(timeoutMs); socket.once('timeout', onTimeout)
      socket.on('error', fail)
      socket.once('close', () => { if (!accepted) fail(new ConductorError('E_IO', '代理 TLS 握手连接已关闭')) })
      socket.once('secureConnect', () => {
        if (failing) return
        accepted = true; socket.removeListener('timeout', onTimeout); socket.setTimeout?.(0)
        resolve({ socket, closed: Promise.all([requestClosed, socketClosed]) })
      })
    })
    req.on('timeout', () => req.destroy(idleTimeout('代理连接超时')))
    req.on('error', fail)
    req.once('close', () => { if (!socket && !failing) fail(new ConductorError('E_IO', '代理请求在建立隧道前关闭')) })
    req.end()
  })
}
function nativeRequest(factory, { timeoutMs, signal, connection } = {}) {
  return new Promise((resolve, reject) => {
    let req, closed, delivered = false, failing = false
    const stop = () => { req.destroy(); connection?.socket.destroy() }
    const fail = error => {
      if (delivered || failing) return
      failing = true; stop()
      void closed.then(() => reject(cancelledOr(error, signal)))
    }
    try {
      req = factory(res => {
        if (failing) { res.destroy(); return }
        delivered = true
        responseOwners.set(res, { closed, stop, pacing(active) { req.setTimeout(active ? 0 : timeoutMs); connection?.socket.setTimeout?.(active ? 0 : timeoutMs) } })
        resolve(res)
      })
      closed = Promise.all([afterClose(req), connection?.closed])
      req.setTimeout(timeoutMs, () => req.destroy(idleTimeout('下载连接超时')))
      req.on('error', fail)
      req.once('close', () => {
        if (!delivered && !failing) fail(new ConductorError('E_IO', '下载响应在收到响应头前关闭', { cause: Object.assign(new Error('Premature request close'), { code: 'ERR_STREAM_PREMATURE_CLOSE' }) }))
      })
      req.end()
    } catch (error) { if (req && closed) fail(error); else reject(error) }
  })
}
async function requestOnce({ allowed, headers, proxy, timeoutMs, signal, method = 'GET' }) {
  checkDirectCancelled(signal)
  const { url, addresses } = allowed, targetHost = url.hostname.replace(/^\[|\]$/g, '')
  if (proxy && url.protocol === 'https:') {
    const connection = await connectTunnel(proxy, url, { timeoutMs, signal })
    try {
      checkDirectCancelled(signal)
      const agent = new https.Agent({ keepAlive: false, maxSockets: 1, createConnection: () => connection.socket })
      return await nativeRequest(respond => https.request({ host: targetHost, port: Number(url.port) || 443, path: url.pathname + url.search, method, headers, agent, signal }, respond), { timeoutMs, signal, connection })
    } catch (error) { connection.socket.destroy(); await connection.closed; throw error }
  }
  const transport = proxy || url.protocol === 'http:' ? http : https
  const options = proxy
    ? { host: proxy.host, port: proxy.port, path: url.toString(), method, headers: { ...headers, Host: url.host }, signal }
    : { host: targetHost, port: Number(url.port) || (url.protocol === 'https:' ? 443 : 80), path: url.pathname + url.search, method, headers, lookup: createPinnedLookup(addresses), signal }
  return nativeRequest(respond => transport.request(options, respond), { timeoutMs, signal })
}
export async function stopResponse(res) {
  if (!res) return
  const owner = responseOwners.get(res), closed = afterClose(res), ignore = () => {}
  if (!res.closed) res.on('error', ignore)
  try {
    if (!res.closed) res.destroy()
    owner?.stop?.()
    await Promise.all([closed, owner?.closed])
  } finally { res.removeListener('error', ignore); owner?.release?.() }
}
function checkDirectCancelled(signal) {
  if (signal?.aborted) throw new ConductorError('E_CANCELLED', '下载已取消')
}
async function* pacedChunks(res, raw, rateBudget, signal) {
  const chunk = Buffer.isBuffer(raw) ? raw : Buffer.from(raw)
  if (!rateBudget?.limited) { yield chunk; return }
  const owner = responseOwners.get(res)
  for (let offset = 0; offset < chunk.length; offset += rateBudget.chunkSize) {
    const slice = chunk.subarray(offset, offset + rateBudget.chunkSize)
    checkDirectCancelled(signal)
    owner?.pacing?.(true)
    try { await rateBudget.take(slice.length, { signal }) }
    finally { if (!res.destroyed) owner?.pacing?.(false) }
    checkDirectCancelled(signal)
    yield slice
  }
}
export async function openResponse({ startUrl, headers, proxy, netPolicy, timeoutMs, signal, method = 'GET', requestOnceImpl = requestOnce, strictClose = false, acceptRangeFailure = false, connectionQuota }) {
  let current = startUrl
  let currentHeaders = { ...headers }
  let redirects = MAX_REDIRECTS
  for (;;) {
    checkDirectCancelled(signal)
    const allowed = await netPolicy.assertUrlAllowed(current, { proxy: Boolean(proxy), allowFakeIp: Boolean(proxy) })
    checkDirectCancelled(signal)
    const release = connectionQuota ? await connectionQuota.acquire(current, { signal }) : undefined
    let res
    try { res = await requestOnceImpl({ allowed, headers: currentHeaders, proxy, timeoutMs, signal, method }) }
    catch (error) { release?.(); throw error }
    if (release) {
      const owner = responseOwners.get(res) || {}
      responseOwners.set(res, { ...owner, release })
      const quotaUrl = current
      res.once('close', () => { void Promise.resolve(owner.closed).then(release, release) })
      res.once('end', () => { if (res.statusCode >= 200 && res.statusCode < 300) connectionQuota.onSuccess?.(quotaUrl) })
    }
    try { if (!proxy) assertRemoteAddress(allowed, res) }
    catch (error) { if (strictClose) await stopResponse(res); throw error }
    const status = res.statusCode || 0
    if (status === 429) connectionQuota?.onLimited?.(current, res.headers['retry-after'])
    if (status >= 300 && status < 400 && res.headers.location) {
      if (strictClose) await stopResponse(res); else res.resume()
      if (redirects <= 0) throw new ConductorError('E_TARGET', '重定向次数过多')
      redirects -= 1
      const next = new URL(res.headers.location, current).toString()
      if (originOf(current) !== originOf(next)) currentHeaders = stripSensitive(currentHeaders)
      current = next
      continue
    }
    if ((status < 200 || status >= 300) && !(acceptRangeFailure && status === 416)) {
      if (strictClose) await stopResponse(res); else res.resume()
      throw new ConductorError('E_IO', 'HTTP ' + status + ' ' + (res.statusMessage || ''), {
        info: { status, retryAfter: res.headers['retry-after'] },
      })
    }
    return { res, finalUrl: current, allowed }
  }
}

/** Bounded JSON request using the same DNS pinning and redirect policy. */
export async function requestJson({
  url,
  headers,
  proxy,
  netPolicy,
  timeoutMs = 8_000,
  signal,
  maxBytes = 4 * 1024 * 1024,
} = {}) {
  const { res } = await openResponse({
    startUrl: url,
    headers: normalizeHeaders(headers),
    proxy,
    netPolicy,
    timeoutMs,
    signal,
    method: 'GET',
  })
  let total = 0
  const chunks = []
  try {
    for await (const chunk of res) {
      total += chunk.length
      if (total > maxBytes) {
        res.destroy()
        throw new ConductorError('E_IO', `JSON 响应超过 ${maxBytes} 字节`, {
          info: { kind: 'limit', bytes: total, max_bytes: maxBytes },
        })
      }
      chunks.push(chunk)
    }
    const text = Buffer.concat(chunks).toString('utf8')
    try {
      return { json: JSON.parse(text), headers: res.headers }
    } catch (error) {
      throw new ConductorError('E_IO', 'JSON 响应无法解析', { cause: error })
    }
  } finally { await stopResponse(res) }
}

export async function probeContentLength({ url, proxy, netPolicy, timeoutMs = 5_000, signal, headers } = {}) {
  if (!netPolicy) throw new ConductorError('E_TARGET', '缺少出站策略')
  const proxyInfo = proxy ? (typeof proxy === 'string' ? assertLocalProxy(proxy) : proxy) : null
  const cleanHeaders = normalizeHeaders(headers)
  try {
    const { res } = await openResponse({
      startUrl: url,
      headers: cleanHeaders,
      proxy: proxyInfo,
      netPolicy,
      timeoutMs,
      signal,
      method: 'HEAD',
    })
    const expected = Number(res.headers['content-length'])
    res.resume()
    if (Number.isFinite(expected) && expected > 0) return expected
  } catch (error) {
    if (error?.code === 'E_TARGET') throw error
  }

  try {
    const { res } = await openResponse({
      startUrl: url,
      headers: { ...cleanHeaders, range: 'bytes=0-0' },
      proxy: proxyInfo,
      netPolicy,
      timeoutMs,
      signal,
      method: 'GET',
    })
    const range = String(res.headers['content-range'] || '')
    res.destroy()
    const match = range.match(/\/(\d+)\s*$/)
    if (match) return Number(match[1])
  } catch (error) {
    if (error?.code === 'E_TARGET') throw error
  }
  return null
}

/**
 * Hardened direct HTTP(S) downloader.
 *
 * Differences from the reference fallback:
 *   - SSRF policy on every URL and every redirect (DNS resolved + pinned)
 *   - sensitive headers stripped on cross-origin redirects
 *   - header allow-list, no Host override
 *   - byte cap, `.part` with random suffix, atomic no-clobber placement
 *   - optional loopback HTTP proxy (CONNECT for HTTPS)
 */
function directLength(raw) {
  if (raw === undefined) return null
  if (typeof raw !== 'string' || !/^[0-9]+$/.test(raw) || !Number.isSafeInteger(Number(raw))) throw new ConductorError('E_RANGE', 'HTTP 长度字段无效')
  return Number(raw)
}
function directRange(headers, maxBytes) {
  const match = typeof headers['content-range'] === 'string' && /^bytes ([0-9]+)-([0-9]+)\/([0-9]+)$/.exec(headers['content-range'].trim())
  if (!match) throw new ConductorError('E_RANGE', 'HTTP Content-Range 无效或总长度未知')
  const [start, end, total] = match.slice(1).map(Number)
  if (![start, end, total].every(Number.isSafeInteger) || start < 0 || end < start || total <= end || total > maxBytes) throw new ConductorError('E_RANGE', 'HTTP Content-Range 超出允许边界')
  const length = end - start + 1, declared = directLength(headers['content-length'])
  if (!Number.isSafeInteger(length) || (declared !== null && declared !== length)) throw new ConductorError('E_RANGE', 'HTTP 范围长度与响应长度不一致')
  if (/^multipart\/byteranges(?:;|$)/i.test(String(headers['content-type'] || '').trim())) throw new ConductorError('E_RANGE', '不接受 multipart 范围响应')
  return { start, end, total, length }
}
function identityEncoding(headers) {
  return headers['content-encoding'] === undefined || (typeof headers['content-encoding'] === 'string' && headers['content-encoding'].trim().toLowerCase() === 'identity')
}
function directDate(value) {
  if (typeof value !== 'string' || !/^(Mon|Tue|Wed|Thu|Fri|Sat|Sun), [0-9]{2} (Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec) [0-9]{4} [0-9]{2}:[0-9]{2}:[0-9]{2} GMT$/.test(value)) return null
  const parsed = Date.parse(value)
  return Number.isFinite(parsed) && new Date(parsed).toUTCString() === value ? parsed : null
}
function directValidator(headers) {
  if (headers.etag !== undefined) {
    const value = typeof headers.etag === 'string' ? headers.etag.trim() : ''
    return /^"[\x21\x23-\x7e\x80-\xff]*"$/.test(value) ? { header: 'etag', value } : null
  }
  const modified = directDate(headers['last-modified']), dated = directDate(headers.date)
  return modified !== null && dated !== null && dated - modified >= 60000 ? { header: 'last-modified', value: headers['last-modified'] } : null
}
function entityMatches(entity, headers, finalUrl, total) {
  if (entity.url !== finalUrl || entity.total !== total) return false
  if (entity.validator.header === 'last-modified') return headers.etag === undefined && headers['last-modified'] === entity.validator.value
  const validator = directValidator(headers)
  return validator?.header === entity.validator.header && validator.value === entity.validator.value
}

async function probeDirectSegments(options) {
  const { url, headers, proxy, netPolicy, timeoutMs, signal, requestOnceImpl, connectionQuota, maxBytes, threshold, initialResponse } = options
  const open = (method, extra = {}) => openResponse({ startUrl: url, headers: { ...headers, ...extra }, proxy, netPolicy, timeoutMs, signal, method, requestOnceImpl, strictClose: true, acceptRangeFailure: true, connectionQuota })
  let head, probe
  try {
    try { head = initialResponse || await open('HEAD') }
    catch (error) { if (['E_TARGET', 'E_CANCELLED', 'E_RATE_LIMIT'].includes(error.code) || error.info?.status === 429) throw error; return null }
    const total = directLength(head.res.headers['content-length'])
    if (total !== null && total > maxBytes) throw new ConductorError('E_IO', '文件大小超过下载上限', { info: { kind: 'limit' } })
    const validator = directValidator(head.res.headers)
    if (head.res.statusCode !== 200 || total === null || total < threshold || !validator || !identityEncoding(head.res.headers)) return null
    const entity = { url: head.finalUrl, total, validator }
    await stopResponse(head.res)
    probe = await open('GET', { range: 'bytes=0-0', 'if-range': validator.value })
    if (probe.res.statusCode === 200 || probe.res.statusCode === 416) return null
    const range = directRange(probe.res.headers, maxBytes)
    if (range.start !== 0 || range.end !== 0 || !identityEncoding(probe.res.headers) || !entityMatches(entity, probe.res.headers, probe.finalUrl, range.total)) throw new ConductorError('E_RANGE', '范围探测未确认同一文件的第一个字节')
    let received = 0
    for await (const chunk of probe.res) {
      checkDirectCancelled(signal); received += chunk.length
      if (received > 1) throw new ConductorError('E_RANGE', '范围探测响应超过一个字节')
    }
    if (received !== 1) throw new ConductorError('E_RANGE', '范围探测响应长度不足')
    return { ...entity, contentType: String(probe.res.headers['content-type'] || head.res.headers['content-type'] || ''), filename: filenameFromDisposition(head.res.headers['content-disposition']) || filenameFromUrl(head.finalUrl) || 'download' }
  } finally { await stopResponse(head?.res); await stopResponse(probe?.res) }
}

async function transferDirectSegments({ entity, part, count, signal, onProgress, headers, url, proxy, netPolicy, timeoutMs, requestOnceImpl, connectionQuota, rateBudget, maxBytes, fsImpl, saveDir, filename, now, random, sleep }) {
  const controller = new AbortController(), merged = signal ? AbortSignal.any([signal, controller.signal]) : controller.signal
  const segments = Array.from({ length: count }, (_, index) => ({ start: Math.floor(index * entity.total / count), end: Math.floor((index + 1) * entity.total / count) - 1, part: null }))
  let firstError, wireBytes = 0
  const report = () => { if (typeof onProgress === 'function') onProgress({ bytes: segments.reduce((sum, segment) => sum + (segment.part?.size || 0), 0), total: entity.total, wireBytes }) }
  async function download(segment, index) {
    let waitedMs = 0
    segment.part = await openDirectPart({ saveDir, filename: filename + '.segment-' + index, fsImpl })
    for (let attempt = 1; attempt <= 3; attempt++) {
      checkDirectCancelled(merged)
      if (segment.part.size) { await segment.part.reset(); report() }
      let res
      try {
        const opened = await openResponse({ startUrl: url, headers: { ...headers, range: 'bytes=' + segment.start + '-' + segment.end, 'if-range': entity.validator.value }, proxy, netPolicy, timeoutMs, signal: merged, requestOnceImpl, strictClose: true, acceptRangeFailure: true, connectionQuota })
        res = opened.res
        if (res.statusCode === 200) throw new ConductorError('E_RANGE_UNSUPPORTED', '服务器忽略分段范围，改用完整单流')
        if (res.statusCode !== 206) throw new ConductorError('E_RANGE', '分段请求未返回有效 206 响应')
        const range = directRange(res.headers, maxBytes)
        if (range.start !== segment.start || range.end !== segment.end || !identityEncoding(res.headers)) throw new ConductorError('E_RANGE', '分段响应区间与请求不一致')
        if (!entityMatches(entity, res.headers, opened.finalUrl, range.total)) throw new ConductorError('E_SOURCE_CHANGED', '分段响应文件身份已变化，未拼接数据')
        for await (const raw of res) {
          checkDirectCancelled(merged)
          const chunk = Buffer.isBuffer(raw) ? raw : Buffer.from(raw)
          wireBytes += chunk.length
          if (!Number.isSafeInteger(wireBytes) || wireBytes > Math.min(Number.MAX_SAFE_INTEGER, maxBytes * 3)) throw new ConductorError('E_IO', '累计分段传输超过有界预算')
          if (segment.part.size + chunk.length > range.length) throw new ConductorError('E_RANGE', '分段正文超过声明范围')
          for await (const slice of pacedChunks(res, chunk, rateBudget, merged)) { await segment.part.write(slice); report() }
        }
        if (segment.part.size !== range.length) throw new ConductorError('E_RANGE', '分段正文长度不足')
        await stopResponse(res)
        return
      } catch (error) {
        await stopResponse(res); checkDirectCancelled(merged)
        const delay = nextRetryDelay({ error, attempt, waitedMs, now, random })
        if (delay === null) throw error
        await sleep(delay, { signal: merged }); waitedMs += delay
      } finally { await stopResponse(res) }
    }
  }
  try {
    const outcomes = await Promise.allSettled(segments.map((segment, index) => download(segment, index).catch(error => { if (!firstError) { firstError = error; controller.abort() } throw error })))
    checkDirectCancelled(signal)
    if (firstError) throw firstError
    if (outcomes.some(result => result.status !== 'fulfilled')) throw new ConductorError('E_IO', '分段下载未完成')
    for (const segment of segments) await segment.part.copyTo(part, { signal })
    if (part.size !== entity.total) throw new ConductorError('E_RANGE', '合并文件长度与总长度不一致')
    report()
  } finally { controller.abort(); await Promise.all(segments.map(segment => segment.part?.close())) }
}

export async function downloadDirect({
  url, saveDir, filename, headers, proxy, maxBytes, netPolicy, timeoutMs = 60000, signal, onProgress,
  allowExecutable = false, expectedSha256, onPhase, requestOnceImpl = requestOnce, fsImpl,
  now = Date.now, random = Math.random, sleep = abortableSleep,
  checkpoint, connections = 1, parallelThresholdBytes = 8 * 1024 * 1024, minSegmentBytes = 2 * 1024 * 1024, connectionQuota, rateBudget,
}) {
  const expectedHash = normalizeExpectedSha256(expectedSha256)
  checkDirectCancelled(signal)
  if (!netPolicy) throw new ConductorError('E_TARGET', '缺少出站策略')
  if (!Number.isSafeInteger(maxBytes) || maxBytes < 0) throw new ConductorError('E_TARGET', '下载大小上限必须为有效整数')
  const proxyInfo = proxy ? (typeof proxy === 'string' ? assertLocalProxy(proxy) : proxy) : null
  const cleanHeaders = { ...normalizeHeaders(headers), 'accept-encoding': 'identity' }
  const callerRange = Object.hasOwn(cleanHeaders, 'range') || Object.hasOwn(cleanHeaders, 'if-range')
  let part, entity, contentType = '', safeName, waitedMs = 0, wireBytes = 0
  let sampledAt = now(), sampledBytes = 0
  const emitProgress = ({ bytes, total, wireBytes: transferred = wireBytes }) => {
    if (typeof onProgress !== 'function') return
    const progress = { bytes, total }, at = now(), elapsed = at - sampledAt
    if (Number.isFinite(elapsed) && elapsed >= 250 && transferred >= sampledBytes) {
      const speedBps = (transferred - sampledBytes) * 1000 / elapsed
      progress.speedBps = speedBps
      progress.etaSec = total !== null && speedBps > 0 ? Math.max(0, (total - bytes) / speedBps) : null
      sampledAt = at; sampledBytes = transferred
    }
    onProgress(progress)
  }
  const restart = async attempt => {
    await part.reset(); entity = null
    if (attempt === 3) throw new ConductorError('E_RANGE', '可靠续传条件已变化且重启预算已用尽')
  }
  try {
    if (typeof onPhase === 'function') await onPhase('downloading')
    const parallel = Number.isSafeInteger(connections) ? Math.max(1, Math.min(8, connections)) : 1
    let parallelAttempted = false
    for (let attempt = 1; attempt <= 3; attempt++) {
      checkDirectCancelled(signal)
      if (part) await part.verifyIdentity()
      const offset = !callerRange && part?.size > 0 && entity?.resumable && part.size < entity.total ? part.size : 0
      if (part?.size && !offset) await part.reset()
      const attemptHeaders = { ...cleanHeaders }
      if (offset) { attemptHeaders.range = 'bytes=' + offset + '-'; attemptHeaders['if-range'] = entity.validator.value }
      let res, onAbort
      try {
        const opened = await openResponse({ startUrl: url, headers: attemptHeaders, proxy: proxyInfo, netPolicy, timeoutMs, signal, requestOnceImpl, strictClose: true, acceptRangeFailure: true, connectionQuota })
        res = opened.res
        checkDirectCancelled(signal)
        const status = res.statusCode
        if (status === 416) {
          await stopResponse(res)
          if (!offset) throw new ConductorError('E_IO', 'HTTP 416', { info: { status: 416 } })
          await restart(attempt); continue
        }
        let bodyLength, total, range
        if (status === 206) range = directRange(res.headers, maxBytes)
        if (offset && status === 206) {
          if (!identityEncoding(res.headers)) throw new ConductorError('E_RANGE', '续传响应不是 identity 表示')
          if (range.start !== offset) throw new ConductorError('E_RANGE', '续传偏移与已确认部分文件不一致')
          if (!entityMatches(entity, res.headers, opened.finalUrl, range.total)) {
            await stopResponse(res); await restart(attempt); continue
          }
          bodyLength = range.length; total = range.total
        } else {
          if (status === 206 && !callerRange) throw new ConductorError('E_RANGE', '完整请求收到了未请求的部分响应')
          if (part?.size) await part.reset()
          bodyLength = range ? range.length : directLength(res.headers['content-length'])
          if (bodyLength !== null && bodyLength > maxBytes) throw new ConductorError('E_IO', '文件大小超过下载上限', { info: { kind: 'limit' } })
          total = bodyLength
          contentType = String(res.headers['content-type'] || '')
          if (!part) {
            const suggested = filenameFromDisposition(res.headers['content-disposition']) || filenameFromUrl(opened.finalUrl) || 'download'
            safeName = assertSafeFilename(filename || suggested, { allowExecutable })
            part = await openDirectPart({ saveDir, filename: safeName, fsImpl })
          }
          const validator = directValidator(res.headers)
          entity = { url: opened.finalUrl, total, validator, resumable: !callerRange && status === 200 && total !== null && total > 0 && identityEncoding(res.headers) && String(res.headers['accept-ranges'] || '').trim().toLowerCase() === 'bytes' && Boolean(validator) }
          const count = Number.isSafeInteger(minSegmentBytes) && minSegmentBytes > 0 ? Math.min(parallel, Math.floor(total / minSegmentBytes)) : 1
          if (total !== null) await part.ensureSpace(total)
          if (checkpoint && !parallelAttempted && !callerRange && status === 200 && total > 0 &&
              validator && identityEncoding(res.headers) && (entity.resumable || total >= parallelThresholdBytes)) {
            parallelAttempted = true
            const candidate = await probeDirectSegments({ url, headers: cleanHeaders, proxy: proxyInfo, netPolicy,
              timeoutMs, signal, requestOnceImpl, connectionQuota, maxBytes, threshold: 1, initialResponse: opened })
            if (!candidate) continue
            try {
              await adaptiveRanges({
                entity: candidate, checkpoint, part, signal, count: total >= parallelThresholdBytes ? Math.max(1,count) : 1,
                minSegmentBytes, onProgress: emitProgress,
                async *open(start,end,stop) {
                  const openedRange = await openResponse({ startUrl: url, headers: { ...cleanHeaders,
                    range: 'bytes=' + start + '-' + end, 'if-range': candidate.validator.value },
                    proxy: proxyInfo, netPolicy, timeoutMs, signal: stop, requestOnceImpl, strictClose: true, connectionQuota })
                  const body = openedRange.res
                  try {
                    if (body.statusCode === 200) throw new ConductorError('E_RANGE_UNSUPPORTED','服务端忽略范围请求')
                    if (body.statusCode !== 206) throw new ConductorError('E_RANGE','分段响应状态错误')
                    const range = directRange(body.headers,maxBytes)
                    if (range.start !== start || range.end !== end || !identityEncoding(body.headers) ||
                        !entityMatches(candidate,body.headers,openedRange.finalUrl,range.total))
                      throw new ConductorError('E_SOURCE_CHANGED','远端文件或区间已变化，停止合并')
                    for await (const raw of body) yield* pacedChunks(body,raw,rateBudget,stop)
                  } finally { await stopResponse(body) }
                },
                async retry(error,attempt,waitedMs,stop) {
                  const delay = nextRetryDelay({ error, attempt, waitedMs, now, random })
                  if (delay === null) throw error
                  await sleep(delay,{ signal: stop })
                  return delay
                },
              })
              if (typeof onPhase === 'function') await onPhase('verifying')
              await part.hash({ expectedSha256: expectedHash || undefined, signal })
              checkDirectCancelled(signal)
              const finalPath = await part.publish({signal})
              return { path: finalPath, bytes: part.size, contentType, finalUrl: candidate.url, saveDir, filename: safeName }
            } catch (error) {
              if (!['E_DISK_FULL','E_RANGE_UNSUPPORTED'].includes(error.code)) throw error
              await part.reset(); entity = null
              continue
            }
          }
          if (!parallelAttempted && parallel > 1 && count >= 2 && !callerRange && status === 200 && Number.isSafeInteger(parallelThresholdBytes) && parallelThresholdBytes > 0 && total >= parallelThresholdBytes && validator && identityEncoding(res.headers)) {
            parallelAttempted = true
            const candidate = await probeDirectSegments({ url, headers: cleanHeaders, proxy: proxyInfo, netPolicy, timeoutMs, signal, requestOnceImpl, connectionQuota, maxBytes, threshold: parallelThresholdBytes, initialResponse: opened })
            if (candidate) {
              try {
                await part.ensureSpace(total <= Number.MAX_SAFE_INTEGER / 2 ? total * 2 : Number.MAX_SAFE_INTEGER)
                await transferDirectSegments({ entity: candidate, part, count, signal, onProgress: emitProgress, headers: cleanHeaders, url, proxy: proxyInfo, netPolicy, timeoutMs, requestOnceImpl, connectionQuota, rateBudget, maxBytes, fsImpl, saveDir, filename: safeName, now, random, sleep })
                if (typeof onPhase === 'function') await onPhase('verifying')
                await part.hash({ expectedSha256: expectedHash || undefined, signal }); checkDirectCancelled(signal)
                const finalPath = await part.publish({ signal })
                return { path: finalPath, bytes: part.size, contentType: candidate.contentType, finalUrl: candidate.url, saveDir, filename: safeName, connections: count }
              } catch (error) {
                if (!['E_RANGE_UNSUPPORTED', 'E_DISK_FULL'].includes(error.code)) throw error
                await part.reset(); entity = null
              }
            }
            // The initial body was closed before the verified probe. A single
            // full request uses the remaining bounded attempts after fallback.
            continue
          }
        }
        let received = 0
        onAbort = () => res.destroy()
        signal?.addEventListener('abort', onAbort, { once: true })
        if (signal?.aborted) { res.destroy(); checkDirectCancelled(signal) }
        for await (const raw of res) {
          checkDirectCancelled(signal)
          const chunk = Buffer.isBuffer(raw) ? raw : Buffer.from(raw)
          if (!Number.isSafeInteger(wireBytes + chunk.length) || wireBytes + chunk.length > Math.min(Number.MAX_SAFE_INTEGER, maxBytes * 3)) throw new ConductorError('E_IO', '累计传输字节超过有界预算')
          wireBytes += chunk.length
          if (part.size + chunk.length > maxBytes) throw new ConductorError('E_IO', '下载超过文件大小上限', { info: { kind: 'limit' } })
          if (bodyLength !== null && received + chunk.length > bodyLength) throw new ConductorError(range ? 'E_RANGE' : 'E_IO', '响应体超过声明长度')
          for await (const slice of pacedChunks(res, chunk, rateBudget, signal)) {
            await part.write(slice); received += slice.length
            emitProgress({ bytes: part.size, total })
          }
        }
        await stopResponse(res)
        checkDirectCancelled(signal)
        if (bodyLength !== null && received !== bodyLength) throw new ConductorError(range ? 'E_RANGE' : 'E_IO', '响应体长度与声明不一致')
        if (offset && part.size < total) {
          if (attempt === 3) throw new ConductorError('E_RANGE', '部分响应未覆盖完整实体且续传预算已用尽')
          continue
        }
        if (typeof onPhase === 'function') await onPhase('verifying')
        checkDirectCancelled(signal)
        await part.hash({ expectedSha256: expectedHash || undefined, signal })
        checkDirectCancelled(signal)
        const finalPath = await part.publish({ signal })
        return { path: finalPath, bytes: part.size, contentType, finalUrl: opened.finalUrl, saveDir, filename: safeName }
      } catch (error) {
        if (res) await stopResponse(res)
        checkDirectCancelled(signal)
        const delay = nextRetryDelay({ error, attempt, waitedMs, now, random })
        if (delay === null) throw error
        await sleep(delay, { signal }); waitedMs += delay
      } finally {
        signal?.removeEventListener('abort', onAbort)
        if (res) await stopResponse(res)
      }
    }
    throw new ConductorError('E_IO', '下载重试预算已用尽')
  } finally { if (part) await part.close() }
}
