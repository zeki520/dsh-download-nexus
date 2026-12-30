import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import vm from 'node:vm'

// Simulated DOM/hooks only: no browser automation, no real DSH profile or download.
export function harness({ tasks, responder, configPage = false, dark = false, badControlJson = false } = {}) {
  const hooks = new Map(), listeners = new Map(), timers = new Map(), mediaListeners = new Set()
  const calls = [], nodes = [], effects = [], frames = []
  let dirty = true, timerId = 0, component, latest, alive = true, renderEpoch = 0
  const doc = {
    hidden: false, visibilityState: 'visible', activeElement: null,
    head: { appendChild() {} }, documentElement: { dataset: {} },
    createElement: () => ({ dataset: {}, remove() {} }), querySelectorAll: () => [],
    addEventListener(name, fn) { if (!listeners.has(name)) listeners.set(name, new Set()); listeners.get(name).add(fn) },
    removeEventListener(name, fn) { listeners.get(name)?.delete(fn) },
    getElementById(id) { return nodes.find(node => node.props.id === id) },
  }
  const match = { matches: dark, addEventListener(_name, fn) { mediaListeners.add(fn) }, removeEventListener(_name, fn) { mediaListeners.delete(fn) } }
  const storage = new Map()
  const current = () => frames.at(-1)
  const slot = init => { const frame = current(); const key = frame.path + '#' + frame.cursor++; if (!hooks.has(key)) hooks.set(key, { value: init?.(), key }); const hook = hooks.get(key); hook.epoch = renderEpoch; return hook }
  const same = (a, b) => Array.isArray(a) && Array.isArray(b) && a.length === b.length && a.every((v, i) => Object.is(v, b[i]))
  function effect(fn, deps) { const s = slot(() => null); if (!same(s.deps, deps)) { effects.push(() => { s.cleanup?.(); s.cleanup = fn() }); s.deps = deps } }
  const React = {
    Fragment: Symbol.for('fragment'), createElement: (type, props, ...children) => ({ type, props: props || {}, children }),
    useState(init) { const s = slot(() => typeof init === 'function' ? init() : init); return [s.value, v => { if (!alive) return; const next = typeof v === 'function' ? v(s.value) : v; if (!Object.is(next, s.value)) { s.value = next; dirty = true } }] },
    useRef(init) { return slot(() => ({ current: init })).value },
    useMemo(fn, deps) { const s = slot(() => null); if (!same(s.deps, deps)) { s.value = fn(); s.deps = deps } return s.value },
    useCallback(fn, deps) { return this.useMemo(fn, deps) }, useEffect: effect, useLayoutEffect: effect,
  }
  // Destructured React hooks cannot rely on a receiver.
  React.useCallback = (fn, deps) => React.useMemo(() => fn, deps)
  function render(node, path = 'root') {
    if (node == null || typeof node === 'boolean') return null
    if (Array.isArray(node)) return node.map((n, i) => render(n, path + ':' + i))
    if (typeof node !== 'object') return node
    if (node.type === React.Fragment) return render(node.children, path + ':fragment')
    if (typeof node.type === 'function') {
      frames.push({ path: path + ':' + node.type.name, cursor: 0 })
      const out = node.type({ ...node.props, children: node.children })
      frames.pop()
      return render(out, path + ':' + node.type.name)
    }
    const out = { ...node, focus() { doc.activeElement = out }, contains(target) { return out === target || descendants(out).includes(target) }, querySelectorAll() { return descendants(out).filter(n => ['button', 'input', 'select', 'textarea', 'a'].includes(n.type) && !n.props.disabled && n.props.tabIndex !== -1) } }
    nodes.push(out)
    out.children = render(node.children, path + ':' + node.type)
    if (node.props.ref && typeof node.props.ref === 'object') node.props.ref.current = out
    return out
  }
  const descendants = node => (Array.isArray(node?.children) ? node.children.flat(Infinity) : [node?.children]).flatMap(n => n && typeof n === 'object' ? [n, ...descendants(n)] : [])
  const text = node => node == null ? '' : Array.isArray(node) ? node.map(text).join(' ') : typeof node === 'object' ? node.props?.['aria-hidden'] === true || node.props?.['aria-hidden'] === 'true' ? '' : text(node.children) : String(node)
  const defaultTask = { task_ref: 'stable-1', engine: 'motrix', status: 'downloading', name: 'asset.bin', progress: null, bytes_done: null, bytes_total: null, speed_bps: null, eta_sec: null, save_dir: 'C:/downloads', final_path: '', files: [], error: '', error_code: '', hint: '', recovery: { needs_confirmation: false, reason: '' }, created_at: 1796640000000, updated_at: 1796640000000, finished_at: null, capabilities: { cancel: true, purge: true }, allowed_actions: ['cancel', 'purge'] }
  const rows = tasks || [defaultTask]
  const overview = { ok: true, as_of: 1796640000000, counts: { total: rows.length, active: 1, queued: 0, completed: 0, by_status: {}, by_engine: {} }, transfer: { scope: 'filtered_tasks', source: 'task_cache', speed_bps: null, availability: 'not_collected', active_tasks: 1, sampled_tasks: 0, unknown_tasks: 1, stale_tasks: 0, as_of: null }, engines: {}, recent_failures: [], resources: { scope: 'host_process', availability: 'available', memory_bytes: { rss: 1000000 }, cpu_percent: null, cpu_availability: 'not_collected' } }
  const fetch = async (url, init = {}) => {
    const parsed = new URL(url, 'http://127.0.0.1:56141')
    const call = { url: parsed, init }; calls.push(call)
    let data
    if (responder) data = await responder(call, calls.length)
    if (data === undefined) {
      if (parsed.pathname.endsWith('/status')) data = parsed.searchParams.get('op') === 'probe' ? { engines: {} } : { plugin: { version: '0.7.0' }, config: { allowedRoots: [], proxyCandidates: [] } }
      else if (init.method === 'POST') data = { ok: true, task_ref: 'stable-1', task: { ...rows[0], status: 'cancelled' } }
      else if (parsed.searchParams.get('op') === 'overview') data = overview
      else if (parsed.searchParams.get('op') === 'detail') data = { ok: true, task: rows.find(t => t.task_ref === parsed.searchParams.get('task_ref')) || rows[0] }
      else data = { ok: true, tasks: rows, total: rows.length, stats: { by_status: {}, by_engine: {}, recent_failures: [] }, next_cursor: !rows.length || parsed.searchParams.get('cursor') ? null : 'page-2' }
    }
    if (data instanceof Error) throw data
    if (badControlJson && init.method === 'POST') return { ok: false, status: 502, json: async () => { throw new SyntaxError('invalid upstream JSON') } }
    return { ok: true, status: 200, json: async () => ({ ok: true, data }) }
  }
  const window = { __ModuleLoader__: { load(mod) { latest = mod } }, matchMedia: () => match, location: { origin: 'http://127.0.0.1:56141' } }
  const context = { window, document: doc, localStorage: { getItem: k => storage.get(k) || null, setItem: (k, v) => storage.set(k, v) }, fetch, URL, URLSearchParams, AbortController, console, setTimeout(fn) { const id = ++timerId; timers.set(id, fn); return id }, clearTimeout(id) { timers.delete(id) }, requestAnimationFrame: fn => { fn(); return 0 } }
  vm.runInNewContext(readFileSync(new URL('../lib/client.js', import.meta.url), 'utf8'), context)
  const mod = latest.factory(name => { assert.equal(name, 'react'); return React })
  const registered = new Map()
  const controller = { getSnapshot: () => ({ status: 'ready', value: {}, revision: 1 }), subscribe: () => () => {}, mutate: () => true }
  mod.apply({ slots: { inject: (_n, f) => f(), register(meta, view) { registered.set(meta.name, view); return () => {} } }, configForms: { get: () => controller }, effect: fn => fn() })
  component = registered.get(configPage ? 'plugins.bundle.config' : 'conversation.view')
  function draw() { dirty = false; renderEpoch++; nodes.length = 0; render(React.createElement(component, configPage ? { configForms: { get: () => controller } } : {})); for (const [key, hook] of hooks) if (hook.epoch !== renderEpoch) { hook.cleanup?.(); hooks.delete(key) } while (effects.length) effects.shift()() }
  async function settle() { for (let n = 0; n < 20; n++) { if (dirty) draw(); await Promise.resolve(); await Promise.resolve(); await Promise.resolve(); if (!dirty && !effects.length && n > 3) break } }
  function button(label) { const hit = nodes.find(n => n.type === 'button' && (n.props['aria-label'] === label || text(n).trim() === label)); assert.ok(hit, 'missing button: ' + label); return hit }
  async function click(label) { const hit = button(label); assert.ok(!hit.props.disabled, 'disabled button: ' + label); doc.activeElement = hit; const pending = hit.props.onClick?.({ currentTarget: hit }); if (pending?.then) await pending; await settle() }
  function input(label, value) { const hit = nodes.find(n => n.props['aria-label'] === label && ['input', 'select', 'textarea'].includes(n.type)); assert.ok(hit, 'missing input: ' + label); hit.props.onChange({ target: { value, checked: value } }); return settle() }
  function event(name, e = {}) { for (const fn of [...(listeners.get(name) || [])]) fn(e) }
  function unmount() { alive = false; for (const s of hooks.values()) s.cleanup?.(); timers.clear() }
  return { settle, click, button, input, calls, nodes, timers, listeners, mediaListeners, match, doc, event, registered, unmount, text: () => nodes.map(n => text(n)).join(' '), mod, fireTimer: async () => { const entry = timers.entries().next().value; if (entry) { timers.delete(entry[0]); entry[1](); await settle() } } }
}

