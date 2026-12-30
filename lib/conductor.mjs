import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { createHash, randomUUID } from 'node:crypto'
import { ConductorError } from './errors.mjs'
import { normalizeExpectedSha256 } from './integrity.mjs'
import { assertSafeDir, assertSafeFilename, ensureDir } from './paths.mjs'
import { createNetPolicy } from './net-policy.mjs'
import { sessionKeyFor } from './session-key.mjs'
import { normalizeHeaders, downloadDirect, stripSensitive, probeContentLength } from './http.mjs'
import { detectAccel } from './accel.mjs'
import { classifyTarget } from './classify.mjs'
import { planExplicit, planRoute } from './router.mjs'
import { applyGithubMirror, GITHUB_MIRROR_HOSTS } from './mirror.mjs'
import { diagnosePackageManagers } from './package-managers.mjs'
import { createTaskRegistry } from '../registry/tasks.mjs'
import { createMotrixEngine } from '../engines/motrix.mjs'
import { createAria2Engine } from '../engines/aria2.mjs'
import { createDirectEngine } from '../engines/direct.mjs'
import { createYtdlpEngine } from '../engines/ytdlp.mjs'
import { createHfEngine } from '../engines/hf.mjs'
import { sweepStaging } from './staging.mjs'
import { createEngineQueue } from './engine-queue.mjs'
import { createResumeStore } from './resume-store.mjs'
import { createDownloadRuntime } from './runtime.mjs'
import { probeHfMetadata } from './hf-metadata.mjs'

const PROBE_CACHE_MS = 5_000

async function packageVersion() {
  try {
    const raw = await fs.readFile(new URL('../package.json', import.meta.url), 'utf8')
    return JSON.parse(raw).version || '0.0.0'
  } catch {
    return '0.0.0'
  }
}

function clampWait(value, cfg) {
  const n = Number(value)
  if (!Number.isFinite(n) || n <= 0) return 0
  return Math.min(Math.floor(n), cfg.maxWaitSeconds)
}

function idempotencyKey(target, saveDir, filename) {
  return `dsh-download-nexus-${createHash('sha256')
    .update(`${target.url}\n${saveDir}\n${filename || ''}`)
    .digest('hex')
    .slice(0, 16)}-${randomUUID()}`
}

export function createConductor({
  cfg,
  env = process.env,
  platform,
  homeDir = os.homedir(),
  engines: providedEngines,
  startMotrix,
  netPolicy: providedNetPolicy,
  registry: providedRegistry,
  queue: providedQueue,
  watchdog: providedWatchdog,
  store,
  observability = {},
  probeContentLength: probeContentLengthImpl = probeContentLength,
  probeHfMetadata: probeHfMetadataImpl = probeHfMetadata,
} = {}) {
  const netPolicy = providedNetPolicy || createNetPolicy({ allowLoopback: false })
  const registry = providedRegistry || createTaskRegistry()
  const engines = providedEngines || {
    motrix: createMotrixEngine({ cfg, env }),
    aria2: createAria2Engine({ cfg, env, netPolicy }),
    direct: createDirectEngine({ cfg, netPolicy }),
    ytdlp: createYtdlpEngine({ cfg }),
    hf: createHfEngine({ cfg, env }),
  }
  const probeCache = new Map()
  const queue = providedQueue || createEngineQueue()
  const { now: observationNow = Date.now, memoryUsage = () => process.memoryUsage(), healthTtlMs = 30_000, healthTimeoutMs = 2_000 } = observability
  const engineIds = Object.keys(engines)
  const healthCache = new Map()
  const healthFlights = new Map()
  const probeChildren = new Set()
  let observationsClosed = false
  const checkpoints = !providedEngines && createResumeStore(path.join(homeDir, '.dsh', 'data', 'nexus-parts-v1'), cfg)
  async function restoreDirect(input) {
    const accel = await detectAccel({ cfg, env })
    const proxy = accel.proxy || null
    await netPolicy.assertRemoteTargetAllowed(input.target.url, { proxy: !!proxy, allowFakeIp: !!proxy })
    return { ...input, proxy }
  }
  const runtime = createDownloadRuntime({ checkpoints, restoreDirect, registry, queue, engines, cfg, watchdog: providedWatchdog, store, now: observationNow, closeObservers: closeObservations })
  const ready = runtime.ready
  function dispose() { return runtime.dispose() }

  function observationsOpen(signal) {
    if (observationsClosed || signal?.aborted) throw new ConductorError('E_CANCELLED', '运行时观测已关闭或取消')
  }
  function closeObservations() {
    observationsClosed = true
    for (const flight of healthFlights.values()) {
      flight.finish()
      flight.controller.abort()
    }
    // Only actual spawned processes are joined. A noncooperative pure read is ignored.
    return Promise.allSettled([...probeChildren])
  }
  function ownProbeChild(child) {
    const closed = new Promise(resolve => child.once('close', resolve))
    probeChildren.add(closed)
    void closed.then(() => probeChildren.delete(closed))
  }
  function startHealth(id) {
    const existing = healthFlights.get(id)
    if (existing) return existing
    observationsOpen()
    const controller = new AbortController()
    let resolveObservation
    let observed = false
    const flight = { controller, observed: new Promise(resolve => { resolveObservation = resolve }), timer: null, finish }
    function finish(row, errorCode = '') {
      if (observed) return
      observed = true
      clearTimeout(flight.timer)
      if (!observationsClosed) {
        const at = observationNow()
        const valid = typeof row?.available === 'boolean'
        healthCache.set(id, { availability: valid ? 'observed' : 'unavailable', available: valid ? row.available : null, as_of: at, expires_at: at + healthTtlMs, error_code: errorCode || (valid && row.available ? '' : 'E_ENGINE_UNAVAILABLE') })
      }
      resolveObservation()
    }
    healthFlights.set(id, flight)
    flight.timer = setTimeout(() => { finish(null, 'E_TIMEOUT'); controller.abort() }, healthTimeoutMs)
    flight.timer.unref?.()
    void Promise.resolve().then(() => {
      observationsOpen(controller.signal)
      return engines[id].probe({ signal: controller.signal, onSpawn: ownProbeChild, force: true })
    }).then(row => finish(row), error => {
      const code = ['E_ENGINE_UNAVAILABLE', 'E_ENGINE_REJECTED', 'E_UNSUPPORTED', 'E_CANCELLED', 'E_IO', 'E_TIMEOUT'].includes(error?.code) ? error.code : 'E_ENGINE_UNAVAILABLE'
      finish(null, code)
    }).finally(() => {
      clearTimeout(flight.timer)
      if (healthFlights.get(id) === flight) healthFlights.delete(id)
    }).catch(() => {})
    return flight
  }
  function refreshHealth(force) {
    const at = observationNow()
    return engineIds.flatMap(id => {
      const cached = healthCache.get(id)
      const flight = healthFlights.get(id) || ((force || !cached || at >= cached.expires_at) ? startHealth(id) : null)
      return flight ? [flight.observed] : []
    })
  }
  function waitForHealth(promises, signal) {
    if (!signal) return Promise.all(promises)
    return new Promise((resolve, reject) => {
      let settled = false
      function finish(error) {
        if (settled) return
        settled = true
        signal.removeEventListener('abort', abort)
        if (error) reject(error); else resolve()
      }
      const abort = () => finish(new ConductorError('E_CANCELLED', '观测等待已取消'))
      signal.addEventListener('abort', abort, { once: true })
      if (signal.aborted) abort()
      Promise.all(promises).then(() => finish(), finish)
    })
  }
  function engineObservations(at) {
    let queues = {}
    try { queues = queue.stats?.({ includeIdle: true }) || {} } catch {}
    const count = value => typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : null
    return Object.fromEntries(engineIds.map(id => {
      const cached = healthCache.get(id)
      const raw = queues[id]
      const active = count(raw?.active); const limit = count(raw?.limit); const queued = count(raw?.queued); const queueLimit = count(raw?.queue)
      const available = [active, limit, queued, queueLimit].every(value => value !== null)
      return [id, {
        health: cached ? { ...cached, stale: at >= cached.expires_at, refreshing: healthFlights.has(id) } : { availability: 'not_collected', available: null, as_of: null, expires_at: null, stale: false, refreshing: healthFlights.has(id), error_code: '' },
        queue: { scope: 'runtime_all_tasks', availability: available ? 'available' : 'unavailable', as_of: raw ? at : null, active, limit, queued, queue_limit: queueLimit, recovery_debt: active === null || limit === null ? null : Math.max(0, active - limit) },
      }]
    }))
  }
  function resourceObservation(at) {
    let memory
    try {
      const sample = memoryUsage()
      memory = { rss: sample.rss, heap_total: sample.heapTotal, heap_used: sample.heapUsed, external: sample.external, array_buffers: sample.arrayBuffers }
      if (Object.values(memory).some(value => typeof value !== 'number' || !Number.isFinite(value) || value < 0)) memory = null
    } catch {}
    return { scope: 'host_process', availability: memory ? 'available' : 'unavailable', as_of: memory ? at : null, memory_bytes: memory || { rss: null, heap_total: null, heap_used: null, external: null, array_buffers: null }, cpu_percent: null, cpu_availability: 'not_collected' }
  }

  async function probeEngine(id, { force = false } = {}) {
    if (id === 'direct') return { available: true, detail: '内置直连' }
    const cached = probeCache.get(id)
    if (!force && cached && Date.now() - cached.at < PROBE_CACHE_MS) return cached.result
    let result
    try {
      result = await engines[id].probe({ force })
    } catch (error) {
      result = { available: false, detail: error.message }
    }
    probeCache.set(id, { at: Date.now(), result })
    return result
  }

  let waking
  async function ensureMotrix() {
    if (waking) return waking
    waking = (async () => {
      observationsOpen()
      if ((await probeEngine('motrix', { force: true })).available) return
      observationsOpen()
      await startMotrix()
      observationsOpen()
      // Bridge detection alone is insufficient: the engine must authenticate.
      const result = await probeEngine('motrix', { force: true })
      healthCache.delete('motrix')
      if (!result.available) throw new ConductorError('E_ENGINE_UNAVAILABLE', 'Motrix 连接未就绪，请检查浏览器桥接')
    })().finally(() => { waking = null })
    return waking
  }

  async function probeFor(target, explicit, signal) {
    const required = explicit === 'motrix' && ['url','magnet','torrent'].includes(target.kind) ||
      !explicit && (['magnet','torrent'].includes(target.kind) || ['ftp:', 'ftps:'].includes(target.protocol))
    if (required && startMotrix && platform === 'win32' && ['on-demand', 'startup'].includes(cfg.motrixStartMode)) {
      observationsOpen(signal)
      try { await ensureMotrix() }
      catch (error) {
        observationsOpen(signal)
        throw new ConductorError('E_ENGINE_UNAVAILABLE', 'Motrix 未就绪：' +
          (error instanceof ConductorError ? error.message : '启动失败，请手动启动并检查浏览器桥接'),
          { hint: error.hint || '请确认已安装兼容版本的 Motrix 并启用浏览器桥接。' })
      }
      observationsOpen(signal)
      return { motrix: true, direct: true }
    }
    const ids = new Set(['direct'])
    if (explicit && explicit !== 'auto') {
      ids.add(explicit)
    } else if (target.kind === 'url') {
      ids.add('motrix')
    } else if (target.kind === 'magnet' || target.kind === 'torrent') {
      ids.add('motrix')
    } else if (target.kind === 'hf') {
      ids.add('hf')
    } else if (target.kind === 'video') {
      ids.add('ytdlp')
    }
    const rows = await Promise.all([...ids].map(async (id) => [id, await probeEngine(id)]))
    return Object.fromEntries(rows.map(([id, row]) => [id, row.available]))
  }

  async function probeAll({ force = true } = {}) {
    const rows = await Promise.all(
      engineIds.map(async (id) => [id, await probeEngine(id, { force })]),
    )
    return Object.fromEntries(rows)
  }

  async function fetchTorrentBase64(target, saveDir, accel, signal) {
    const tempDir = ensureDir(path.join(saveDir, '.download-nexus'))
    const nativeName = assertSafeFilename(`torrent-${randomUUID()}.torrent`, { allowExecutable: cfg.allowExecutable })
    const result = await downloadDirect({
      url: target.url,
      saveDir: tempDir,
      filename: nativeName,
      maxBytes: Math.min(8 * 1024 * 1024, cfg.maxBytes),
      netPolicy,
      proxy: accel.proxy || null,
      timeoutMs: cfg.requestTimeoutMs,
      signal,
      allowExecutable: cfg.allowExecutable,
    })
    try {
      const bytes = await fs.readFile(result.path)
      return { base64: bytes.toString('base64'), displayName: target.filename.replace(/\.torrent$/i, '') || 'download' }
    } finally {
      await fs.unlink(result.path).catch(() => {})
    }
  }

  async function submitDownload(args = {}, { owner, signal, background = false } = {}) {
    await ready
    if (signal?.aborted) throw new ConductorError('E_CANCELLED', '下载创建已取消')
    const hasExpectedSha256 = Object.hasOwn(args, 'expected_sha256')
    const expectedSha256 = hasExpectedSha256 ? normalizeExpectedSha256(args.expected_sha256) : undefined
    if (hasExpectedSha256 && !expectedSha256) throw new ConductorError('E_TARGET', 'expected_sha256 必须是完整的 64 位十六进制 SHA-256')
    const requestedEngine = args.engine && args.engine !== 'auto' ? String(args.engine) : null
    const maxSpeedBps = args.max_speed_bps === undefined ? 0 : args.max_speed_bps
    if (!Number.isSafeInteger(maxSpeedBps) || maxSpeedBps < 0 || maxSpeedBps > 1073741824) throw new ConductorError('E_TARGET', 'max_speed_bps 必须为 0 至 1073741824 的整数字节数，0 表示不限速')
    const sourceUrls = args.sources === undefined ? [] : args.sources
    if (!Array.isArray(sourceUrls) || sourceUrls.length > 3 || sourceUrls.some(raw => {
      if (typeof raw !== 'string' || raw.length > 8192) return true
      try { const source = new URL(raw); return source.protocol !== 'https:' || Boolean(source.username || source.password || source.hash) } catch { return true }
    })) throw new ConductorError('E_TARGET', '备用源最多 3 个 HTTPS 地址，不能包含凭据或片段')
    if (sourceUrls.length && !expectedSha256) throw new ConductorError('E_TARGET', '备用源需要预期 SHA-256，避免下载到不同文件')

    if (expectedSha256 && (typeof args.url !== 'string' || !/^https?:\/\//i.test(args.url))) throw new ConductorError('E_UNSUPPORTED', '用户 SHA-256 校验仅支持普通 HTTP(S) Direct 下载')
    const target = classifyTarget(args.url)
    if (maxSpeedBps && (target.kind !== 'url' || (requestedEngine && requestedEngine !== 'direct'))) throw new ConductorError('E_UNSUPPORTED', '任务限速仅支持普通 HTTP(S) Direct 下载')
    if (expectedSha256 && (target.kind !== 'url' || (requestedEngine && requestedEngine !== 'direct'))) throw new ConductorError('E_UNSUPPORTED', '所选目标或引擎尚未实现发布前用户 SHA-256 校验')
    const mirror = applyGithubMirror(target, {
      enabled: args.github_mirror === true || cfg.githubMirrorDefault === true,
      base: cfg.githubMirrorBase,
    })
    const effectiveTarget = mirror.target
    let headers = normalizeHeaders(args.headers)
    if (mirror.applied) headers = stripSensitive(headers)
    const { dir: saveDir } = assertSafeDir(args.save_dir ?? cfg.defaultSaveDir, cfg)
    ensureDir(saveDir)
    registry.prune?.()
    try {
      sweepStaging(saveDir)
    } catch {
      // Best effort; stale staging must never block a new download.
    }
    const filename = args.filename
      ? assertSafeFilename(args.filename, { allowExecutable: cfg.allowExecutable })
      : undefined
    const accel = await detectAccel({ cfg, env })
    let policy = null
    if (effectiveTarget.kind !== 'magnet') {
      const remoteUrl = effectiveTarget.kind === 'torrent' ? effectiveTarget.torrentUrl : effectiveTarget.url
      const proxy = Boolean(accel.proxy)
      const policyOpts = { proxy, allowFakeIp: proxy }
      policy = await netPolicy.assertRemoteTargetAllowed(remoteUrl, policyOpts)
      if (target.url !== remoteUrl) await netPolicy.assertRemoteTargetAllowed(target.url, policyOpts)
    }
    const explicit = expectedSha256 || maxSpeedBps ? 'direct' : requestedEngine
    const available = await probeFor(target, explicit, signal)
    const route = explicit
      ? planExplicit(explicit, target, { cfg, available, accel })
      : planRoute(target, { cfg, available, accel })
    const plan = !requestedEngine && (expectedSha256 || maxSpeedBps) ? { ...route, reason: [expectedSha256 ? '用户提供 SHA-256：选择支持发布前校验的 Direct' : '', maxSpeedBps ? '用户设置任务限速：选择 Direct' : ''].filter(Boolean).join('；') } : route
    const engine = engines[plan.engineId]
    if (!engine) throw new ConductorError('E_ENGINE_UNAVAILABLE', `没有引擎 ${plan.engineId}`)

    if (plan.engineId === 'hf') {
      const metadata = await probeHfMetadataImpl({
        repo: target.repo,
        repoType: args.repo_type || target.repoType,
        revision: args.revision || target.revision,
        include: args.include || target.include,
        cfg,
        env,
        netPolicy,
        proxy: plan.proxy,
        signal: signal,
      }).catch(() => ({ ok: false }))
      if (metadata.ok) {
        if (metadata.noMatch) {
          throw new ConductorError('E_TARGET', 'HF include 没有匹配到任何文件', {
            hint: '检查 include glob 或仓库 revision。',
          })
        }
        const largest = Number(metadata.maxFile) || 0
        const total = Number(metadata.bytes) || 0
        if (largest > cfg.maxBytes || total > cfg.maxBytes) {
          throw new ConductorError('E_IO', `HF 预检超过单文件/总量上限 ${cfg.maxBytes} 字节`, {
            info: {
              kind: 'limit',
              stage: 'hf-metadata',
              file_bytes: largest,
              total_bytes: total,
              max_bytes: cfg.maxBytes,
              file: metadata.maxFilePath || '',
            },
          })
        }
      }
    }

    if (plan.engineId === 'motrix' && effectiveTarget.kind === 'url') {
      const declared = await probeContentLengthImpl({
        url: effectiveTarget.url,
        proxy: plan.proxy,
        netPolicy,
        timeoutMs: Math.min(cfg.requestTimeoutMs, 5_000),
        signal: signal,
      })
      if (Number.isFinite(declared) && declared > cfg.maxBytes) {
        throw new ConductorError('E_IO', `预检 Content-Length ${declared} 字节超过上限 ${cfg.maxBytes} 字节`, {
          info: { kind: 'limit', bytes: declared, max_bytes: cfg.maxBytes, stage: 'preflight' },
        })
      }
    }

    if (signal?.aborted) throw new ConductorError('E_CANCELLED', '下载创建已取消')
    for (const sourceUrl of sourceUrls) await netPolicy.assertRemoteTargetAllowed(sourceUrl, { proxy: Boolean(plan.proxy), allowFakeIp: Boolean(plan.proxy) })
    if (signal?.aborted) throw new ConductorError('E_CANCELLED', '下载创建已取消')
    const result = await runtime.submit({
      engineId: plan.engineId,
      meta: { url: target.url, downloadUrl: effectiveTarget.url, saveDir },
      input: {
        target: effectiveTarget, saveDir, filename, headers, expectedSha256, sourceUrls, maxSpeedBps,
        quality: args.quality, format: args.format, subtitles: args.subtitles === true, playlist: args.playlist === true,
        cookiesFromBrowser: args.cookies_from_browser, repoType: args.repo_type, revision: args.revision, include: args.include,
        proxy: plan.proxy, connections: plan.connections, maxBytes: cfg.maxBytes,
        idempotencyKey: idempotencyKey(effectiveTarget, saveDir, filename),
      },
      prepare: effectiveTarget.kind === 'torrent' && effectiveTarget.torrentUrl
        ? async signal => {
          const torrent = await fetchTorrentBase64(effectiveTarget, saveDir, accel, signal)
          return { torrentBase64: torrent.base64, filename: filename || torrent.displayName }
        }
        : null,
    }, { owner, waitSeconds: clampWait(args.wait_seconds, cfg), signal: background ? undefined : signal })
    return {
      ...result,
      reason: mirror.applied ? plan.reason + '；GitHub 镜像 ' + mirror.base : plan.reason,
      target_kind: target.kind,
      limits: { max_bytes: cfg.maxBytes },
      ssrf: policy ? { binding: plan.engineId === 'direct' ? policy.binding : 'engine-managed', verifiable: plan.engineId === 'direct' ? policy.verifiable : false, fake_ip: Boolean(policy.fakeIp) } : null,
      mirror: mirror.applied ? { applied: true, base: mirror.base, original_url: target.url, download_url: effectiveTarget.url } : { applied: false },
    }
  }

  async function download(args = {}, exec = {}) {
    return submitDownload(args, { owner: sessionKeyFor(exec), signal: exec.signal })
  }

  async function status(args = {}, exec = {}) {
    await ready
    const owner = sessionKeyFor(exec)
    if (args.task_ref) return runtime.status(args.task_ref, { owner, waitSeconds: clampWait(args.wait_seconds, cfg), signal: exec.signal })
    const filters = { ...args, owner, limit: args.limit ?? 20 }
    const page = runtime.list(filters)
    await Promise.allSettled(page.tasks.map(task => runtime.status(task.task_ref, { owner, signal: exec.signal })))
    return runtime.list(filters)
  }

  async function list(args = {}, exec = {}) {
    await ready
    return runtime.list({ ...args, owner: sessionKeyFor(exec) })
  }

  async function control(args = {}, exec = {}) {
    await ready
    return runtime.control(args.task_ref, args.action, { owner: sessionKeyFor(exec), confirm: args.confirm, signal: exec.signal })
  }

  function requirePrincipal(principal) {
    if (principal?.scope !== 'owner' || typeof principal.peer_id !== 'string' || !principal.peer_id.trim()) {
      throw new ConductorError('E_AUTH', '管理操作缺少宿主所有者身份')
    }
  }
  const management = {
    async create(args = {}, { principal, signal } = {}) {
      await ready
      requirePrincipal(principal)
      observationsOpen(signal)
      return submitDownload(args, { owner: 'host:owner', signal, background: true })
    },
    async overview(filters = {}, { principal, refresh = false, signal } = {}) {
      await ready
      requirePrincipal(principal)
      observationsOpen(signal)
      const { engine, status, from, until, q, sort, status_group } = filters
      const selected = { q, sort, status_group, owner: '*', engine, status, from, until }
      let tasks = runtime.overview(selected)
      const waiting = refreshHealth(refresh === true)
      if (refresh === true) {
        await waitForHealth(waiting, signal)
        observationsOpen(signal)
        tasks = runtime.overview(selected)
      }
      const at = observationNow()
      return { ok: true, as_of: at, ...tasks, engines: engineObservations(at), resources: resourceObservation(at) }
    },
    async list(filters = {}, { principal } = {}) {
      await ready
      requirePrincipal(principal)
      const { engine, status, from, until, cursor, limit, q, sort, status_group } = filters
      return runtime.list({ q, sort, status_group, owner: '*', engine, status, from, until, cursor, limit })
    },
    async status(ref, { principal, signal, waitSeconds = 0 } = {}) {
      await ready
      requirePrincipal(principal)
      const record = registry.mustGet(ref)
      return runtime.status(ref, { owner: record.owner, signal, waitSeconds: clampWait(waitSeconds, cfg) })
    },
    async control(ref, action, { principal, confirm, signal } = {}) {
      await ready
      requirePrincipal(principal)
      const record = registry.mustGet(ref)
      return runtime.control(ref, action, { owner: record.owner, confirm, signal })
    },
  }

  async function doctor(args = {}) {
    const enginesReport = await probeAll({ force: true })
    const accel = await detectAccel({ cfg, env, force: true })
    const report = {
      ok: true,
      version: await packageVersion(),
      node: process.version,
      platform: platform || process.platform,
      default_save_dir: cfg.defaultSaveDir,
      allowed_roots: cfg.allowedRoots,
      tool_prefix: cfg.toolPrefix,
      allow_shell: cfg.allowShell,
      engines: Object.fromEntries(
        Object.entries(enginesReport).map(([id, row]) => [id, { available: row.available, detail: row.detail }]),
      ),
      accel,
      github_mirror: {
        base: cfg.githubMirrorBase,
        default_enabled: cfg.githubMirrorDefault,
        hosts: GITHUB_MIRROR_HOSTS,
      },
      package_managers: await diagnosePackageManagers({
        env,
        homeDir,
        platform: platform || process.platform,
      }).catch((error) => ({ error: error.message })),
      motrix: await engines.motrix.info().catch((error) => ({ connected: false, error: error.message })),
    }
    if (args.probe_url) {
      const target = classifyTarget(args.probe_url)
      const allowed = await netPolicy.assertRemoteTargetAllowed(target.url, {
        proxy: Boolean(accel.proxy),
        allowFakeIp: Boolean(accel.proxy),
      })
      report.probe_url = {
        url: target.url,
        kind: target.kind,
        host: target.host,
        allowed: true,
        binding: allowed.binding,
        verifiable: allowed.verifiable,
        addresses: allowed.addresses,
      }
    }
    if (args.verbose) {
      report.config = {
        connections: cfg.connections,
        max_bytes: cfg.maxBytes,
        request_timeout_ms: cfg.requestTimeoutMs,
        poll_ms: cfg.pollMs,
        max_wait_seconds: cfg.maxWaitSeconds,
        proxy_candidates: cfg.proxyCandidates,
        ytdlp_path: cfg.ytdlpPath,
        hf_path: cfg.hfPath,
        hf_mirror: cfg.useHfMirror ? cfg.hfMirror : '',
        github_mirror_base: cfg.githubMirrorBase,
        github_mirror_default: cfg.githubMirrorDefault,
      }
    }
    return report
  }

  return {
    cfg,
    netPolicy,
    engines,
    registry,
    download,
    status,
    list,
    control,
    management,
    runtime,
    ready,
    doctor,
    probeAll,
    probeEngine,
    ensureMotrix,
    queue,
    watchdog: runtime.watchdog,
    dispose,
  }
}

