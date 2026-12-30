import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import vm from 'node:vm'

// Simulated DOM/hooks only: no browser automation, no real DSH profile or download.
function harness({ tasks, responder, configPage = false, dark = false, badControlJson = false } = {}) {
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
    const out = { ...node, focus() { doc.activeElement = out }, contains(target) { return out === target || descendants(out).includes(target) }, querySelectorAll() { return descendants(out).filter(n => ['button', 'input', 'select', 'a'].includes(n.type) && !n.props.disabled && n.props.tabIndex !== -1) } }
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
  function input(label, value) { const hit = nodes.find(n => n.props['aria-label'] === label && ['input', 'select'].includes(n.type)); assert.ok(hit, 'missing input: ' + label); hit.props.onChange({ target: { value, checked: value } }); return settle() }
  function event(name, e = {}) { for (const fn of [...(listeners.get(name) || [])]) fn(e) }
  function unmount() { alive = false; for (const s of hooks.values()) s.cleanup?.(); timers.clear() }
  return { settle, click, button, input, calls, nodes, timers, listeners, mediaListeners, match, doc, event, registered, unmount, text: () => nodes.map(n => text(n)).join(' '), mod, fireTimer: async () => { const entry = timers.entries().next().value; if (entry) { timers.delete(entry[0]); entry[1](); await settle() } } }
}

test('Operations is independent of configForms and exposes three complete views with unknown metrics', async () => {
  const h = harness(); await h.settle()
  assert.notEqual(h.registered.get('conversation.view'), h.registered.get('plugins.bundle.config'))
  assert.match(h.text(), /下载任务中心/)
  assert.match(h.text(), /宿主所有者/)
  for (const tab of ['总览', '实时任务', '历史与诊断']) await h.click(tab)
  assert.match(h.text(), /asset.bin/)
  assert.match(h.text(), /—|未采集/)
  assert.doesNotMatch(h.text(), /0%|全局速度|完整带宽/)
  h.unmount()
})

test('Operations filters reset the cursor and pagination forwards opaque cursor', async () => {
  const h = harness(); await h.settle(); await h.click('实时任务')
  await h.click('下一页')
  assert.equal(h.calls.filter(c => c.url.searchParams.get('op') === 'list').at(-1).url.searchParams.get('cursor'), 'page-2')
  await h.input('按引擎过滤', 'hf')
  const next = h.calls.filter(c => c.url.searchParams.get('op') === 'list').at(-1).url
  assert.equal(next.searchParams.get('engine'), 'hf'); assert.equal(next.searchParams.has('cursor'), false)
  await h.input('按状态过滤', 'failed')
  assert.equal(h.calls.filter(c => c.url.searchParams.get('op') === 'list').at(-1).url.searchParams.get('status'), 'failed')
  h.unmount()
})

test('Operations capability controls and strict purge confirmation send one JSON POST', async () => {
  const h = harness(); await h.settle(); await h.click('实时任务')
  assert.equal(h.nodes.some(n => n.type === 'button' && ['暂停', '恢复'].includes(n.props['aria-label'])), false)
  await h.click('查看 asset.bin')
  assert.ok(h.nodes.some(n => n.props.role === 'dialog' && n.props['aria-modal'] === true))
  await h.click('删除任务和文件')
  assert.equal(h.button('确认删除任务和文件').props.disabled, true)
  assert.equal(h.calls.some(c => c.init.method === 'POST'), false)
  await h.input('我确认删除任务和文件', true)
  await h.click('确认删除任务和文件')
  const writes = h.calls.filter(c => c.init.method === 'POST')
  assert.equal(writes.length, 1)
  assert.deepEqual(JSON.parse(writes[0].init.body), { task_ref: 'stable-1', action: 'purge', confirm: true })
  assert.equal(writes[0].init.credentials, 'same-origin')
  h.unmount()
})

test('Operations keeps the previous snapshot on sync error and never replays uncertain writes', async () => {
  let failRead = false, writes = 0
  const h = harness({ responder(call) { if (call.init.method === 'POST') { writes++; return new Error('network interrupted') } if (failRead && call.url.searchParams.get('op') === 'list') return new Error('sync unavailable') } })
  await h.settle(); await h.click('实时任务'); await h.click('查看 asset.bin'); await h.click('取消任务')
  assert.equal(writes, 1)
  assert.match(h.text(), /核对|结果未知/)
  await h.click('关闭详情'); failRead = true; await h.click('刷新任务')
  assert.match(h.text(), /asset.bin/); assert.match(h.text(), /同步失败|上次快照/)
  assert.equal(writes, 1)
  h.unmount()
})

test('Operations pauses hidden polling, aborts old requests, cleans listeners and follows system theme', async () => {
  const h = harness({ dark: true }); await h.settle()
  await h.input('主题', 'system')
  assert.ok(h.nodes.some(n => n.props.className === 'dc-root' && n.props['data-theme'] === 'dark'))
  h.match.matches = false; for (const fn of h.mediaListeners) fn({ matches: false }); await h.settle()
  assert.ok(h.nodes.some(n => n.props.className === 'dc-root' && n.props['data-theme'] === 'light'))
  const count = h.calls.length
  h.doc.hidden = true; h.doc.visibilityState = 'hidden'; h.event('visibilitychange'); await h.fireTimer()
  assert.equal(h.calls.length, count)
  h.doc.hidden = false; h.doc.visibilityState = 'visible'; h.event('visibilitychange'); await h.settle()
  assert.ok(h.calls.length > count)
  const signals = h.calls.map(c => c.init.signal).filter(Boolean)
  h.unmount()
  assert.equal(h.timers.size, 0); assert.equal(h.mediaListeners.size, 0)
  assert.equal([...h.listeners.values()].reduce((n, set) => n + set.size, 0), 0)
  assert.ok(signals.every(s => s.aborted))
})


test('dialog traps focus, Escape closes and restores its trigger; tab arrows choose the matching panel', async () => {
  const h = harness(); await h.settle(); await h.click('实时任务')
  const trigger = h.button('查看 asset.bin'); await h.click('查看 asset.bin')
  const dialog = h.nodes.find(n => n.props.role === 'dialog'), items = dialog.querySelectorAll()
  h.doc.activeElement = items.at(-1)
  let prevented = false
  h.event('keydown', { key: 'Tab', preventDefault() { prevented = true } })
  assert.equal(prevented, true); assert.equal(h.doc.activeElement, items[0])
  h.doc.activeElement = items[0]; h.event('keydown', { key: 'Tab', shiftKey: true, preventDefault() {} })
  assert.equal(h.doc.activeElement, items.at(-1))
  h.event('keydown', { key: 'Escape', preventDefault() {} }); await h.settle()
  assert.equal(h.nodes.some(n => n.props.role === 'dialog'), false); assert.equal(h.doc.activeElement, trigger)
  assert.equal(h.listeners.get('keydown').size, 0)
  h.button('实时任务').props.onKeyDown({ key: 'ArrowRight', preventDefault() {} }); await h.settle()
  assert.equal(h.nodes.find(n => n.props.role === 'tabpanel').props.id, 'dc-op-panel-history'); h.unmount()
})

test('empty and first-load errors render complete task surfaces with a retry', async () => {
  const empty = harness({ tasks: [] }); await empty.settle(); await empty.click('实时任务')
  assert.match(empty.text(), /没有符合筛选的任务/); assert.equal(empty.button('下一页').props.disabled, true); empty.unmount()
  const failed = harness({ responder() { return new Error('offline') } }); await failed.settle(); await failed.click('实时任务')
  assert.match(failed.text(), /同步失败/); assert.ok(failed.button('重新读取')); failed.unmount()
})

test('explicit health observation is one read-only refresh request and metric scope stays visible', async () => {
  const h = harness(); await h.settle(); await h.click('刷新引擎观察')
  const refreshes = h.calls.filter(c => c.url.searchParams.get('refresh') === '1')
  assert.equal(refreshes.length, 1); assert.equal(refreshes[0].url.searchParams.get('op'), 'overview')
  assert.equal(h.calls.some(c => c.init.method === 'POST'), false)
  assert.match(h.text(), /宿主进程资源/); assert.match(h.text(), /包含其他插件/); assert.match(h.text(), /CPU：未采集/); h.unmount()
})

test('double click admits one control and blocks close until acknowledgement; no write is replayed', async () => {
  let release, entered
  const started = new Promise(resolve => { entered = resolve }), pending = new Promise(resolve => { release = resolve })
  const h = harness({ async responder(call) { if (call.init.method === 'POST') { entered(); return await pending } } })
  await h.settle(); await h.click('实时任务'); await h.click('查看 asset.bin')
  const button = h.button('取消任务'), first = button.props.onClick(), second = button.props.onClick(); await started; await h.settle()
  assert.equal(h.calls.filter(c => c.init.method === 'POST').length, 1); assert.equal(h.button('关闭详情').props.disabled, true)
  release({ ok: true, task_ref: 'stable-1', task: { task_ref: 'stable-1', name: 'asset.bin', status: 'cancelled', capabilities: {}, allowed_actions: [] } })
  await Promise.all([first, second]); await h.settle(); assert.equal(h.calls.filter(c => c.init.method === 'POST').length, 1); h.unmount()
})

test('a filter change aborts the old read and late completion cannot replace the selected filter', async () => {
  let release
  const pending = new Promise(resolve => { release = resolve })
  const h = harness({ async responder(call) { if (call.url.searchParams.get('op') === 'list' && !call.url.searchParams.get('engine')) return await pending } })
  await h.settle()
  const oldSignal = h.calls.find(c => c.url.searchParams.get('op') === 'list').init.signal
  await h.input('按引擎过滤', 'hf'); await h.click('实时任务'); assert.equal(oldSignal.aborted, true)
  release({ ok: true, tasks: [{ task_ref: 'old', name: 'stale.bin', status: 'failed' }], total: 1, next_cursor: null })
  await h.settle(); assert.doesNotMatch(h.text(), /stale.bin/); assert.match(h.text(), /asset.bin/); h.unmount()
})

test('detail timeout leaves a retryable error instead of a permanently busy dialog', async () => {
  let first = true
  const h = harness({ responder(call) { if (first && call.url.searchParams.get('op') === 'detail') { first = false; return new Promise((resolve, reject) => call.init.signal.addEventListener('abort', () => reject(new Error('aborted')), { once: true })) } } })
  await h.settle(); await h.click('实时任务')
  const opening = h.button('查看 asset.bin').props.onClick(); await h.settle()
  await h.fireTimer(); await h.fireTimer(); await opening; await h.settle()
  assert.match(h.text(), /详情同步失败/); assert.equal(h.button('核对任务状态').props.disabled, false)
  await h.click('核对任务状态'); h.unmount()
})

test('malformed upstream control responses remain uncertain until an explicit detail reconciliation', async () => {
  const h = harness({ badControlJson: true }); await h.settle(); await h.click('实时任务'); await h.click('查看 asset.bin'); await h.click('取消任务')
  assert.match(h.text(), /操作结果未知/); assert.equal(h.button('取消任务').props.disabled, true)
  assert.equal(h.calls.filter(c => c.init.method === 'POST').length, 1)
  await h.click('核对任务状态'); assert.equal(h.button('取消任务').props.disabled, false); h.unmount()
})

test('configuration manual probe actions force refresh while initial probe stays cached', async () => {
  const h = harness({ configPage: true }); await h.settle(); await h.click('引擎管理')
  const probes = () => h.calls.filter(c => c.url.pathname.endsWith('/status') && c.url.searchParams.get('op') === 'probe')
  assert.equal(probes()[0].url.searchParams.get('force'), '0')
  await h.click('检测全部')
  assert.equal(probes().at(-1).url.searchParams.get('force'), '1')
  await h.click('下载策略'); await h.click('引擎管理'); await h.click('检测全部')
  assert.equal(probes().at(-1).url.searchParams.get('force'), '1')
  h.unmount()
})
