import fs from 'node:fs'
import http from 'node:http'
import https from 'node:https'
import path from 'node:path'
import tls from 'node:tls'
import { copyFile, link, open, unlink } from 'node:fs/promises'
import { Transform } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { ConductorError } from './errors.mjs'
import {
  assertSafeFilename,
  chooseTargetPath,
  filenameFromDisposition,
  filenameFromUrl,
  randomPartPath,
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
        delivered = true; responseOwners.set(res, { closed, stop }); resolve(res)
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
async function stopResponse(res) {
  if (!res) return
  const owner = responseOwners.get(res), closed = afterClose(res), ignore = () => {}
  if (!res.closed) res.on('error', ignore)
  try {
    if (!res.closed) res.destroy()
    owner?.stop()
    await Promise.all([closed, owner?.closed])
  } finally { res.removeListener('error', ignore) }
}
function checkDirectCancelled(signal) {
  if (signal?.aborted) throw new ConductorError('E_CANCELLED', '下载已取消')
}
async function openResponse({ startUrl, headers, proxy, netPolicy, timeoutMs, signal, method = 'GET', requestOnceImpl = requestOnce, strictClose = false, acceptRangeFailure = false }) {
  let current = startUrl
  let currentHeaders = { ...headers }
  let redirects = MAX_REDIRECTS
  for (;;) {
    checkDirectCancelled(signal)
    const allowed = await netPolicy.assertUrlAllowed(current, { proxy: Boolean(proxy), allowFakeIp: Boolean(proxy) })
    checkDirectCancelled(signal)
    const res = await requestOnceImpl({ allowed, headers: currentHeaders, proxy, timeoutMs, signal, method })
    try { if (!proxy) assertRemoteAddress(allowed, res) }
    catch (error) { if (strictClose) await stopResponse(res); throw error }
    const status = res.statusCode || 0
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

function nextCandidate(dir, filename, ordinal) {
  const ext = filename.slice(filename.lastIndexOf('.')) || ''
  const stem = ext ? filename.slice(0, -ext.length) : filename
  return path.join(dir, `${stem} (${ordinal})${ext}`)
}

async function placeAtomically(partPath, target, dir, filename) {
  let finalPath = target
  for (let i = 0; i < 50; i += 1) {
    try {
      await link(partPath, finalPath)
      await unlink(partPath).catch(() => {})
      return finalPath
    } catch (error) {
      if (error.code === 'EEXIST') {
        finalPath = nextCandidate(dir, filename, i + 1)
        continue
      }
      if (error.code === 'EPERM' || error.code === 'ENOSYS' || error.code === 'EACCES') {
        // Filesystems without hard links: COPYFILE_EXCL still refuses to
        // overwrite an existing target, so the no-clobber guarantee holds.
        try {
          await copyFile(partPath, finalPath, fs.constants.COPYFILE_EXCL)
          await unlink(partPath).catch(() => {})
          return finalPath
        } catch (copyError) {
          if (copyError.code === 'EEXIST') {
            finalPath = nextCandidate(dir, filename, i + 1)
            continue
          }
          await unlink(partPath).catch(() => {})
          throw copyError
        }
      }
      await unlink(partPath).catch(() => {})
      throw error
    }
  }
  await unlink(partPath).catch(() => {})
  throw new ConductorError('E_IO', '无法为下载文件找到不冲突的目标名')
}

/**
 * Read Content-Length without writing a file. HEAD is tried first; some CDNs
 * reject HEAD, so a one-byte ranged GET is used as a fallback. Any network or
 * protocol failure is fail-open (null) except an SSRF-policy rejection, which
 * must remain a hard error.
 */
export async function requestJson({
  url,
  headers,
  proxy,
  netPolicy,
  timeoutMs = 8_000,
  signal,
  maxBytes = 4 * 1024 * 1024,
} = {}) {
  const res = await openResponse({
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
    throw new ConductorError('E_IO', 'JSON 响应无法解析', { cause: error, info: { url } })
  }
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
export async function downloadDirect({
  url, saveDir, filename, headers, proxy, maxBytes, netPolicy, timeoutMs = 60000, signal, onProgress,
  allowExecutable = false, expectedSha256, onPhase, requestOnceImpl = requestOnce, fsImpl,
  now = Date.now, random = Math.random, sleep = abortableSleep,
}) {
  const expectedHash = normalizeExpectedSha256(expectedSha256)
  checkDirectCancelled(signal)
  if (!netPolicy) throw new ConductorError('E_TARGET', '缺少出站策略')
  if (!Number.isSafeInteger(maxBytes) || maxBytes < 0) throw new ConductorError('E_TARGET', '下载大小上限必须为有效整数')
  const proxyInfo = proxy ? (typeof proxy === 'string' ? assertLocalProxy(proxy) : proxy) : null
  const cleanHeaders = { ...normalizeHeaders(headers), 'accept-encoding': 'identity' }
  const callerRange = Object.hasOwn(cleanHeaders, 'range') || Object.hasOwn(cleanHeaders, 'if-range')
  let part, entity, contentType = '', safeName, waitedMs = 0, wireBytes = 0
  const restart = async attempt => {
    await part.reset(); entity = null
    if (attempt === 3) throw new ConductorError('E_RANGE', '可靠续传条件已变化且重启预算已用尽')
  }
  try {
    if (typeof onPhase === 'function') await onPhase('downloading')
    for (let attempt = 1; attempt <= 3; attempt++) {
      checkDirectCancelled(signal)
      if (part) await part.verifyIdentity()
      const offset = !callerRange && part?.size > 0 && entity?.resumable && part.size < entity.total ? part.size : 0
      if (part?.size && !offset) await part.reset()
      const attemptHeaders = { ...cleanHeaders }
      if (offset) { attemptHeaders.range = 'bytes=' + offset + '-'; attemptHeaders['if-range'] = entity.validator.value }
      let res, onAbort
      try {
        const opened = await openResponse({ startUrl: url, headers: attemptHeaders, proxy: proxyInfo, netPolicy, timeoutMs, signal, requestOnceImpl, strictClose: true, acceptRangeFailure: true })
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
          await part.write(chunk); received += chunk.length
          if (typeof onProgress === 'function') onProgress({ bytes: part.size, total })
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
