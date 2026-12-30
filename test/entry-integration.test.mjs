import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { apply } from '../index.js'
import { openTaskStore } from '../lib/task-store.mjs'

// Real entry, conductor and both store layers. Only the Host boundary is a
// contract fixture; this is not an actual DSH profile/browser integration.
function deferred() {
  let resolve
  const promise = new Promise((done) => { resolve = done })
  return { promise, resolve }
}
const tick = () => new Promise((resolve) => setImmediate(resolve))

function hostFixture(provider) {
  const active = { tools: new Set(), routes: new Set(), hooks: new Set(), services: new Set(), sections: new Set() }
  const keep = (set, value) => { set.add(value); return () => { set.delete(value) } }
  function scope() {
    const effects = []
    let disposal
    const ctx = {
      effect(factory) {
        const cleanup = factory()
        let pending
        const release = () => {
          if (pending) return pending
          try { pending = Promise.resolve(typeof cleanup === 'function' ? cleanup() : cleanup?.dispose?.()) }
          catch (error) { pending = Promise.reject(error) }
          return pending
        }
        effects.push(release)
        return release
      },
      on(event, handler, options) { return keep(active.hooks, { event, handler, options }) },
      tools: { register(tool) { return keep(active.tools, tool) } },
      provide(name, value) { return keep(active.services, { name, value }) },
      get(name) {
        if (name === 'storageDomain') return provider
        if (name === 'systemPrompt') return { section(value) { return keep(active.sections, value) } }
        if (name === 'webServer') return { register(value) { return keep(active.routes, value) } }
        if (name === 'connection') return { admit() { return { peer: { id: 'integration-owner', principal: { kind: 'owner' } } } } }
      },
      inject(required, callback) {
        assert.ok(Array.isArray(required), 'Host fixture accepts formal required-key injections')
        const child = scope()
        const loading = Promise.resolve().then(() => callback(child)).then((cleanup) => {
          // Official Cordis startup collects sync/async returned disposers.
          if (typeof cleanup === 'function') child.effect(() => cleanup)
        })
        loading.catch(() => {})
        const fiber = { then: loading.then.bind(loading), dispose: () => child.dispose() }
        effects.push(() => fiber.dispose())
        return fiber
      },
      dispose() {
        if (disposal) return disposal
        disposal = Promise.allSettled(effects.map((release) => release())).then((results) => {
          const failed = results.filter((item) => item.status === 'rejected')
          if (failed.length) throw new AggregateError(failed.map((item) => item.reason), 'fixture cleanup failed')
        })
        return disposal
      },
    }
    return ctx
  }
  return { ctx: scope(), active, count: () => Object.values(active).reduce((sum, items) => sum + items.size, 0) }
}

async function fixture(t, { pendingLoad = false, pendingClose = false, corrupt, openError } = {}) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'nexus-entry-integration-'))
  // Isolate even an accidental fallback regression from the user's home.
  // Node resolves os.homedir() from this process's platform home variable.
  const home = path.join(root, 'fixture-home')
  await fs.mkdir(home)
  const priorHome = { HOME: process.env.HOME, USERPROFILE: process.env.USERPROFILE }
  process.env.HOME = home
  process.env.USERPROFILE = home
  assert.equal(path.resolve(os.homedir()), path.resolve(home))
  const directory = path.join(root, 'ledger')
  const ledger = path.join(directory, 'tasks.v1.json')
  await fs.mkdir(directory)
  if (corrupt !== undefined) await fs.writeFile(ledger, corrupt)
  const loadGate = deferred(), closeGate = deferred()
  if (!pendingLoad) loadGate.resolve()
  if (!pendingClose) closeGate.resolve()
  const state = { opens: 0, closeCalls: 0, closed: false, events: [], backing: null, backingPromise: null, starting: null }
  const provider = {
    async open() {
      state.opens++
      if (openError) throw openError
      state.backingPromise = openTaskStore({ directory })
      state.backing = await state.backingPromise
      return {
        global: {
          async get() { state.events.push('load-start'); await loadGate.promise; return state.backing.load() },
          async set(value) { state.events.push('save'); return state.backing.save(value) },
        },
        async close() {
          state.closeCalls++
          state.events.push('close-start')
          await closeGate.promise
          try { await state.backing.close() }
          finally { state.closed = true; state.events.push('close-end') }
        },
      }
    },
  }
  const host = hostFixture(provider)
  t.after(async () => {
    loadGate.resolve(); closeGate.resolve()
    await host.ctx.dispose().catch(() => {})
    await state.starting?.catch(() => {})
    const backing = await state.backingPromise?.catch(() => null)
    await backing?.close().catch(() => {})
    try { await fs.rm(root, { recursive: true, force: true }) }
    finally {
      for (const [key, value] of Object.entries(priorHome)) {
        if (value === undefined) delete process.env[key]
        else process.env[key] = value
      }
    }
  })
  return {
    ...host, state, root, home, directory, ledger, loadGate, closeGate,
    start() {
      state.starting = apply(host.ctx, { defaultSaveDir: root, allowedRoots: [root] })
      state.starting.catch(() => {})
      return state.starting
    },
  }
}

test('production entry keeps all Host registrations closed until real store load settles', async (t) => {
  const h = await fixture(t, { pendingLoad: true })
  let ready = false
  const starting = h.start().then(() => { ready = true })
  await tick()
  assert.equal(h.count(), 0, 'a pending durable load must expose no tools, routes, hooks or facade')
  assert.equal(ready, false)
  h.loadGate.resolve()
  await starting
  assert.ok(h.state.events.includes('load-start'), 'the real store load was awaited')
  assert.equal(h.active.tools.size, 6)
  assert.equal(h.active.routes.size, 2)
  const closing = h.ctx.dispose()
  await closing
  assert.equal(h.state.closed, true)
  assert.equal(h.count(), 0)
})


test('production entry preserves a corrupt ledger and publishes no Host admission', async (t) => {
  const original = '{"schema_version":1,"records":['
  const h = await fixture(t, { corrupt: original })
  await assert.rejects(() => h.start(), (error) => error.code === 'E_STORAGE_CORRUPT')
  assert.equal(h.count(), 0)
  assert.equal(await fs.readFile(h.ledger, 'utf8'), original)
  assert.equal(h.state.closeCalls, 1)
  assert.equal(h.state.closed, true)
  assert.equal(h.state.events.includes('save'), false, 'startup failure never replaces the broken original')
})

test('production entry propagates provider open failure without changing its original ledger', async (t) => {
  const original = 'original provider data must remain untouched'
  const failure = Object.assign(new Error('provider medium unavailable'), { code: 'backend-not-found' })
  const h = await fixture(t, { corrupt: original, openError: failure })
  await assert.rejects(() => h.start(), (error) => error.code === 'E_STORAGE' || error.code === 'backend-not-found')
  assert.equal(h.count(), 0)
  assert.equal(h.state.opens, 1)
  assert.equal(h.state.backingPromise, null, 'a failed mounted provider does not open another ledger')
  await assert.rejects(fs.stat(path.join(h.home, '.dsh')), (error) => error.code === 'ENOENT')
  assert.equal(await fs.readFile(h.ledger, 'utf8'), original)
})

test('production entry unload joins real store close and releases the exclusive ledger once', async (t) => {
  const h = await fixture(t, { pendingClose: true })
  await h.start()
  assert.equal(h.active.tools.size, 6)
  let finished = false
  const closing = Promise.all([h.ctx.dispose(), h.ctx.dispose()]).then(() => { finished = true })
  await tick()
  assert.equal(h.count(), 0, 'all Host admission is removed while close is pending')
  assert.equal(finished, false, 'unload waits for the selected provider close acknowledgement')
  assert.equal(h.state.closed, false)
  h.closeGate.resolve()
  await closing
  assert.equal(h.state.closed, true)
  assert.equal(h.state.closeCalls, 1)
  await h.ctx.dispose()
  assert.equal(h.state.closeCalls, 1)
  const reopened = await openTaskStore({ directory: h.directory })
  try { assert.equal((await reopened.load()).schema_version, 1) }
  finally { await reopened.close() }
})

test('production entry unloaded during durable load never registers late or closes twice', async (t) => {
  const h = await fixture(t, { pendingLoad: true })
  const starting = h.start()
  await tick()
  assert.equal(h.count(), 0)
  let stopped = false
  const closing = h.ctx.dispose().then(() => { stopped = true })
  await tick()
  assert.equal(stopped, false, 'unload must join the already-started load and close')
  h.loadGate.resolve()
  await Promise.all([starting, closing])
  assert.equal(h.count(), 0)
  assert.equal(h.state.closed, true)
  assert.equal(h.state.closeCalls, 1)
  await h.ctx.dispose()
  assert.equal(h.state.closeCalls, 1)
})
