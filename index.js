import { loadConfig } from './lib/config.mjs'
import { createConductor } from './lib/conductor.mjs'
import { openTaskStore } from './lib/task-store.mjs'
import { createPreExecuteHook } from './guard/hook.mjs'
import { createPromptSection } from './prompt.mjs'
import { createStatusService } from './lib/status.mjs'
import { createStatusRoute, createTasksRoute } from './lib/status-route.mjs'
import { createProvisioningService } from './lib/provisioning/service.mjs'
import { createTools } from './tools/index.mjs'

export { Config } from './lib/schema.mjs'

export const name = 'dsh-download-nexus'
export const inject = ['tools']

function ownEffect(ctx, factory, disposers) {
  const release = ctx.effect(() => {
    const dispose = factory()
    if (typeof dispose === 'function') return dispose
    if (dispose && typeof dispose.dispose === 'function') return () => dispose.dispose()
    return () => {}
  })
  disposers?.push(release)
  return release
}

export async function apply(ctx, config = {}) {
  const cfg = loadConfig(config, { cwd: process.cwd(), env: process.env })
  let claimed = false
  let disposed = false
  let shutdown
  ownEffect(ctx, () => () => {
    disposed = true
    return shutdown?.()
  })

  async function start(scope, storageDomain) {
    if (claimed || disposed) return
    claimed = true
    let stopped = false
    let conductor
    let store
    let disposal
    const registrations = []
    const stop = () => {
      if (disposal) return disposal
      stopped = true
      const pending = []
      const collect = (callback) => {
        try { pending.push(Promise.resolve(callback())) }
        catch (error) { pending.push(Promise.reject(error)) }
      }
      // Runtime closes admission synchronously, then joins actual resources,
      // final persistence and store.close(). Never purge on plugin teardown.
      if (conductor) collect(() => conductor.dispose())
      else if (store) collect(async () => (await store).close())
      for (const release of registrations.splice(0).reverse()) collect(release)
      disposal = Promise.allSettled(pending).then((results) => {
        const failures = results.filter((result) => result.status === 'rejected').map((result) => result.reason)
        if (failures.length) throw new AggregateError(failures, 'Download Nexus teardown failed')
      })
      return disposal
    }
    shutdown = stop
    // Own teardown before opening or recovering, including an unload that
    // arrives while the store promise is still pending.
    ownEffect(scope, () => stop)
    try {
      store = openTaskStore({ storageDomain })
      let provisioning
      conductor = createConductor({ cfg, store, env: process.env, platform: process.platform,
        startMotrix: () => provisioning.start({ automatic: true }),
      })
      await conductor.ready
      if (disposed || stopped) {
        await stop()
        return
      }
      provisioning = registerServices(scope, cfg, conductor, registrations)
      // Never block unrelated tools or host initialization on desktop startup.
      if (cfg.motrixStartMode === 'startup' && process.platform === 'win32') {
        void conductor.ensureMotrix().catch(error => console.warn('[下载中心] Motrix 启动未完成', error.code || 'E_ENGINE_UNAVAILABLE'))
      }
    } catch (error) {
      try { await stop() }
      catch { console.warn('[dsh-download-nexus] 初始化失败后的清理未完成') }
      throw error
    }
  }

  const provider = typeof ctx.get === 'function' ? ctx.get('storageDomain') : undefined
  if (provider != null) {
    if (typeof ctx.inject !== 'function') {
      throw Object.assign(new Error('storageDomain requires a lifecycle injection'), { code: 'E_STORAGE_SERVICE' })
    }
    const fiber = ctx.inject(['storageDomain'], (scope) => {
      // Required-service replacement must not open another ledger in place.
      // A controlled plugin reload is the boundary for choosing a backend.
      if (claimed || disposed) return
      const storageDomain = scope.get('storageDomain')
      if (storageDomain == null) {
        throw Object.assign(new Error('storageDomain is no longer available'), { code: 'E_STORAGE_SERVICE' })
      }
      return start(scope, storageDomain)
    })
    ownEffect(ctx, () => fiber)
    await fiber
  } else {
    // The factory owns the private default directory and single-writer lock.
    // Existing-provider open/schema/IO failures never arrive in this branch.
    await start(ctx, undefined)
  }
}

function registerServices(ctx, cfg, conductor, registrations) {
  const own = (factory) => ownEffect(ctx, factory, registrations)
  const provisioning = createProvisioningService({
    cfg,
    conductor,
    env: process.env,
    platform: process.platform,
    arch: process.arch,
  })
  own(() => () => provisioning.dispose())

  // The guard runs before other pre-execute hooks so a shell download is
  // denied before another plugin can rewrite the call.
  own(() => ctx.on('tools/pre-execute', createPreExecuteHook({ cfg }), { prepend: true }))

  const tools = createTools({ conductor, cfg, provisioning })
  for (const tool of tools) {
    own(() => ctx.tools.register(tool))
  }

  const status = createStatusService({ cfg, conductor, tools })

  // Host-side facade for other plugins. The browser page uses the HTTP route
  // below because browser services cannot reach a Host-only cordis service.
  if (typeof ctx.provide === 'function') {
    own(() => ctx.provide('downloadNexusStatus', status))
  }

  try {
    // The browser page cannot read Host services, and a local port is not an
    // authorization boundary. Reuse the token DSH already issues for its web
    // connection, then require it on every status request. Keep the inject
    // disposer inside ctx.effect so a reload/uninstall removes the route.
    if (typeof ctx.inject === 'function') {
      own(() => ctx.inject(['webServer', 'connection'], (scope) => {
        try {
          const webServer = scope.get('webServer')
          const connection = scope.get('connection')
          if (!webServer || typeof webServer.register !== 'function') return
          if (!connection || typeof connection.admit !== 'function') {
            console.warn('[dsh-download-nexus] 配置页状态路由未注册：connection 服务不可用')
            return
          }
          const authenticate = (req) => {
            try {
              const admission = connection.admit({ headers: req.headers || {} })
              if (admission && admission.peer) return { ok: true, peer: admission.peer }
              return {
                ok: false,
                status: Number(admission?.rejection) || 401,
                code: 'E_AUTH',
                message: '未授权：缺少 DSH 会话凭据',
              }
            } catch (error) {
              return { ok: false, status: 401, code: 'E_AUTH', message: error?.message || '认证失败' }
            }
          }
          const getOrigin = (req) => {
            // admission has already validated Host. Never trust forwarded headers
            // or derive the scheme from the caller's Origin header.
            const protocol = String(webServer.protocol || '').replace(/:$/, '')
            const host = req.headers?.host
            if (!['http', 'https'].includes(protocol) || typeof host !== 'string' || !host || /[\s\\/@?#]/.test(host)) throw new Error('Host origin unavailable')
            return new URL(protocol + '://' + host).origin
          }
          const routes = []
          try {
            routes.push(webServer.register({
              kind: 'exact', path: '/api/dsh-download-nexus/tasks',
              handler: createTasksRoute({ status, authenticate, getOrigin }),
            }))
            routes.push(webServer.register({
              kind: 'exact', path: '/api/dsh-download-nexus/status',
              handler: createStatusRoute({ status, authenticate }),
            }))
          } catch (error) {
            for (const dispose of routes) dispose?.()
            throw error
          }
          return () => Promise.allSettled(routes.map(dispose => Promise.resolve().then(() => dispose?.())))
        } catch (error) {
          console.warn(`[dsh-download-nexus] 配置页状态路由注册失败：${error?.message ?? error}`)
        }
      }))
    }
  } catch (error) {
    console.warn(`[dsh-download-nexus] 配置页状态路由注册失败：${error?.message ?? error}`)
  }

  // Best-effort: a missing systemPrompt service must not break the tools.
  try {
    const systemPrompt = typeof ctx.get === 'function' ? ctx.get('systemPrompt') : undefined
    if (systemPrompt && typeof systemPrompt.section === 'function') {
      own(() => systemPrompt.section(createPromptSection({ cfg })))
    }
  } catch (error) {
    console.warn(`[dsh-download-nexus] 提示词片段注册失败：${error?.message ?? error}`)
  }
  return provisioning
}
