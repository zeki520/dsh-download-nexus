import test from 'node:test'
import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'

// Contract fixtures exercise the real entry without opening a user's ledger,
// calling a download engine, or claiming a real Cordis/DSH integration run.
let serial = 0
function deferred() {
  let resolve, reject
  const promise = new Promise((yes, no) => { resolve = yes; reject = no })
  return { promise, resolve, reject }
}
const tick = () => new Promise((resolve) => setImmediate(resolve))
const resolved = () => ({ promise: Promise.resolve() })

function fixture(options = {}) {
  const state = {
    provider: options.provider,
    opens: [], conductors: [], injections: [], events: [], fibers: [],
    tools: new Set(), routes: new Set(), hooks: new Set(), services: new Set(), sections: new Set(),
    openGate: options.openGate || resolved(),
    readyGate: options.readyGate || resolved(),
    stopGate: options.stopGate || resolved(),
    store: {
      backend: options.provider == null ? 'file' : 'host',
      async load() { state.events.push('load') },
      async save() { state.events.push('save') },
      async close() { state.events.push('close') },
    },
    async openTaskStore(args) {
      state.opens.push(args)
      await state.openGate.promise
      if (options.openError) throw options.openError
      return state.store
    },
    createConductor(args) {
      state.conductors.push(args)
      const ready = (async () => {
        const store = await args.store
        await store?.load()
        await state.readyGate.promise
        if (options.readyError) throw options.readyError
        state.events.push('ready')
      })()
      // Runtime owns its store and resource shutdown; this fixture exposes
      // a pending shutdown so the entry must join it rather than return early.
      ready.catch(() => {})
      let disposal
      const conductor = {
        ready, engines: {},
        dispose() {
          if (disposal) return disposal
          state.events.push('stop-admission')
          disposal = (async () => {
            let store
            try { store = await args.store } catch {}
            await ready.catch(() => {})
            await state.stopGate.promise
            await store?.save()
            await store?.close()
            if (options.disposeError) throw options.disposeError
          })()
          return disposal
        },
        async download() { return { ok: true } },
        async status() { return { ok: true, tasks: [] } },
        async control() { throw new Error('unexpected control or purge') },
        async doctor() { return { ok: true } },
        async probeAll() { return {} },
      }
      state.conductor = conductor
      return conductor
    },
  }
  const remember = (set, value) => {
    set.add(value)
    return () => { set.delete(value) }
  }
  function makeScope(deps = []) {
    const effects = []
    let disposal
    const scope = {
      effect(factory) {
        const result = factory()
        let task
        const dispose = () => {
          if (task) return task
          task = Promise.resolve().then(() => typeof result === 'function' ? result() : result?.dispose?.())
          return task
        }
        effects.push(dispose)
        return dispose
      },
      on(event, handler, config) { return remember(state.hooks, { event, handler, config }) },
      tools: {
        register(tool) {
          if (options.failRegistration && state.tools.size === 2) throw options.failRegistration
          return remember(state.tools, tool)
        },
      },
      provide(name, value) { return remember(state.services, { name, value }) },
      get(name) {
        if (name === 'storageDomain') {
          if (options.discoveryError) throw options.discoveryError
          return state.provider
        }
        if (name === 'webServer') return { protocol: 'http', register(spec) { return remember(state.routes, spec) } }
        if (name === 'connection') return { admit(request) { state.admissions ??= []; state.admissions.push(request); return options.admission || { peer: { id: 'browser-owner', principal: { kind: 'owner' } } } } }
        if (name === 'systemPrompt') return { section(value) { return remember(state.sections, value) } }
      },
      inject(required, callback) {
        state.injections.push(required)
        assert.ok(Array.isArray(required), 'fixture expects the formal required-key array')
        const child = makeScope(required)
        // Cordis startup collects a callback's returned disposer, including
        // an async result (rc.5 fiber.ts _execute / safeCollect).
        const loading = Promise.resolve().then(() => callback(child)).then((result) => {
          if (typeof result === 'function') child.effect(() => result)
        })
        loading.catch(() => {})
        const fiber = { then: loading.then.bind(loading), dispose: () => child.dispose(), child, callback }
        state.fibers.push(fiber)
        effects.push(() => fiber.dispose())
        return fiber
      },
      dispose() {
        if (disposal) return disposal
        const jobs = effects.slice().reverse().map((dispose) => dispose())
        disposal = Promise.all(jobs).then(() => {})
        return disposal
      },
    }
    Object.defineProperty(scope, 'storageDomain', {
      get() {
        assert.ok(deps.includes('storageDomain'), 'direct storage access requires the injected scope')
        return state.provider
      },
    })
    return scope
  }
  state.ctx = makeScope()
  return state
}

async function loadEntry(state) {
  const key = '__download_nexus_entry_' + (++serial)
  globalThis[key] = state
  const entry = new URL('../index.js?entry-wiring=' + serial, import.meta.url)
  const source = (body) => 'data:text/javascript;base64,' + Buffer.from('const state = globalThis[' + JSON.stringify(key) + '];\n' + body).toString('base64')
  const overrides = {
    './lib/conductor.mjs': source('export const createConductor = (args) => state.createConductor(args)'),
    './lib/task-store.mjs': source('export const openTaskStore = (args) => state.openTaskStore(args)'),
  }
  const hooks = registerHooks({
    resolve(specifier, context, next) {
      if (context.parentURL === entry.href && overrides[specifier]) return { url: overrides[specifier], shortCircuit: true }
      return next(specifier, context)
    },
  })
  try { return await import(entry.href) }
  finally { hooks.deregister(); delete globalThis[key] }
}
const config = { defaultSaveDir: process.cwd(), allowedRoots: [process.cwd()] }
function admissionCount(state) { return state.tools.size + state.routes.size + state.services.size + state.hooks.size + state.sections.size }

test('entry selects an already-mounted host provider inside a required injection', async (t) => {
  const state = fixture({ provider: { open() {} } })
  const entry = await loadEntry(state)
  t.after(() => state.ctx.dispose())
  await entry.apply(state.ctx, config)
  assert.equal(state.opens.length, 1)
  assert.equal(state.opens[0].storageDomain, state.provider)
  assert.ok(state.injections.some((keys) => keys.length === 1 && keys[0] === 'storageDomain'))
  assert.equal(await state.conductors[0].store, state.store)
  assert.equal(state.tools.size, 6)
  assert.equal(state.routes.size, 2)
})

test('entry uses file fallback only when discovery is absent and does not hot-switch on late service', async (t) => {
  const state = fixture()
  const entry = await loadEntry(state)
  t.after(() => state.ctx.dispose())
  await entry.apply(state.ctx, config)
  state.provider = { open() {} }
  await tick()
  assert.equal(state.opens.length, 1)
  assert.equal(state.opens[0].storageDomain, undefined)
  assert.equal('directory' in state.opens[0], false, 'entry must not guess a profile path')
  assert.equal(state.injections.some((keys) => keys.includes('storageDomain')), false)
  assert.equal(state.tools.size, 6)
})

test('provider open error propagates with no fallback ledger and no admission', async (t) => {
  const error = Object.assign(new Error('host medium is corrupt'), { code: 'malformed-medium' })
  const state = fixture({ provider: { open() {} }, openError: error })
  const entry = await loadEntry(state)
  t.after(() => state.ctx.dispose())
  await assert.rejects(async () => entry.apply(state.ctx, config), (actual) => actual === error)
  assert.equal(state.opens.length, 1)
  assert.equal(state.opens[0].storageDomain, state.provider)
  assert.equal(admissionCount(state), 0)
})

test('entry publishes no tools, route, hook or facade until recovery readiness resolves', async (t) => {
  const readyGate = deferred()
  const state = fixture({ provider: {}, readyGate })
  const entry = await loadEntry(state)
  t.after(() => { readyGate.resolve(); return state.ctx.dispose() })
  const applying = entry.apply(state.ctx, config)
  await tick()
  assert.equal(admissionCount(state), 0)
  readyGate.resolve()
  await applying
  assert.equal(state.tools.size, 6)
  assert.equal(state.routes.size, 2)
  assert.equal(state.hooks.size, 1)
  assert.equal(state.services.size, 1)
  assert.equal(state.sections.size, 1)
})

test('readiness failure closes the selected store without hiding the startup error', async (t) => {
  const error = new Error('restore failed')
  const state = fixture({ provider: {}, readyError: error, disposeError: new Error('cleanup also failed') })
  const entry = await loadEntry(state)
  t.after(() => state.ctx.dispose().catch(() => {}))
  await assert.rejects(async () => entry.apply(state.ctx, config), (actual) => actual === error)
  assert.equal(state.opens.length, 1)
  assert.equal(admissionCount(state), 0)
  assert.ok(state.events.includes('close'))
})

test('dispose during pending open waits for late store closure and never publishes admission', async () => {
  const openGate = deferred()
  const state = fixture({ provider: {}, openGate })
  const entry = await loadEntry(state)
  const applying = entry.apply(state.ctx, config)
  await tick()
  let finished = false
  const disposing = state.ctx.dispose().then(() => { finished = true })
  await tick()
  assert.equal(finished, false)
  openGate.resolve()
  await Promise.all([applying, disposing])
  assert.equal(admissionCount(state), 0)
  assert.ok(state.events.includes('close'))
})

test('dispose during pending recovery prevents registration after the ready promise settles', async () => {
  const readyGate = deferred()
  const state = fixture({ provider: {}, readyGate })
  const entry = await loadEntry(state)
  const applying = entry.apply(state.ctx, config)
  await tick()
  const disposing = state.ctx.dispose()
  readyGate.resolve()
  await Promise.all([applying, disposing])
  assert.equal(admissionCount(state), 0)
  assert.equal(state.events.filter((event) => event === 'close').length, 1)
})

test('active teardown removes admission and joins the runtime final save and close exactly once', async () => {
  const stopGate = deferred()
  const state = fixture({ provider: {}, stopGate })
  const entry = await loadEntry(state)
  await entry.apply(state.ctx, config)
  let finished = false
  const disposing = state.ctx.dispose().then(() => { finished = true })
  await tick()
  assert.equal(admissionCount(state), 0)
  assert.ok(state.events.includes('stop-admission'))
  assert.equal(state.events.includes('close'), false)
  assert.equal(finished, false)
  stopGate.resolve()
  await disposing
  await state.ctx.dispose()
  assert.equal(state.events.filter((event) => event === 'close').length, 1)
})

test('provider disappearance closes the selected store and replacement cannot reopen a second ledger', async (t) => {
  const state = fixture({ provider: {} })
  const entry = await loadEntry(state)
  t.after(() => state.ctx.dispose())
  await entry.apply(state.ctx, config)
  const storageFiber = state.fibers.find((fiber, i) => state.injections[i].includes('storageDomain'))
  assert.ok(storageFiber)
  await storageFiber.dispose()
  assert.equal(admissionCount(state), 0)
  state.provider = {}
  await storageFiber.callback(state.ctx)
  assert.equal(state.opens.length, 1)
  assert.equal(admissionCount(state), 0)
})

test('partially failed registration rolls back admission and closes its store', async (t) => {
  const error = new Error('tool registry unavailable')
  const state = fixture({ provider: {}, failRegistration: error })
  const entry = await loadEntry(state)
  t.after(() => state.ctx.dispose())
  await assert.rejects(async () => entry.apply(state.ctx, config), (actual) => actual === error)
  assert.equal(admissionCount(state), 0)
  assert.equal(state.events.filter((event) => event === 'close').length, 1)
})

test('service discovery errors propagate rather than opening a fallback ledger', async (t) => {
  const error = new Error('service registry failed')
  const state = fixture({ discoveryError: error })
  const entry = await loadEntry(state)
  t.after(() => state.ctx.dispose())
  await assert.rejects(async () => entry.apply(state.ctx, config), (actual) => actual === error)
  assert.equal(state.opens.length, 0)
  assert.equal(admissionCount(state), 0)
})

test('owner tasks route retains formal Peer and builds origin from Host protocol only', async (t) => {
  const state = fixture({ provider: {} })
  const entry = await loadEntry(state)
  t.after(() => state.ctx.dispose())
  await entry.apply(state.ctx, config)
  await tick()
  const route = [...state.routes].find(row => row.path === '/api/dsh-download-nexus/tasks')
  assert.ok(route, 'independent tasks route must be registered')
  let seen
  state.conductor.management = { async control(ref, action, context) { seen = { ref, action, context }; return { ok: true, task_ref: ref, engine: 'direct', action, task: {} } } }
  const req = {
    method: 'POST', url: '/api/dsh-download-nexus/tasks',
    headers: { host: '127.0.0.1:56141', origin: 'https://127.0.0.1:56141', 'sec-fetch-site': 'same-origin', 'content-type': 'application/json', forwarded: 'proto=https', 'x-forwarded-proto': 'https' },
    async *[Symbol.asyncIterator]() { yield Buffer.from(JSON.stringify({ task_ref: 'stable', action: 'cancel' })) },
  }
  const response = () => ({ statusCode: 0, setHeader() {}, end(body) { this.body = JSON.parse(body) } })
  const bad = response()
  await route.handler(req, bad)
  assert.equal(bad.statusCode, 403)
  assert.equal(seen, undefined)
  req.headers.origin = 'http://127.0.0.1:56141'
  const good = response()
  await route.handler(req, good)
  assert.equal(good.statusCode, 200)
  assert.equal(state.admissions.length, 2)
  assert.equal(state.admissions[1].headers, req.headers)
  assert.deepEqual(seen.context.principal, { scope: 'owner', peer_id: 'browser-owner' })
})

