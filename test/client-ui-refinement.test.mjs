import test from 'node:test'
import assert from 'node:assert/strict'
import { harness } from './client-v3-harness.mjs'

test('history scopes results independently from queue filters', async t => {
  const h = harness()
  t.after(h.unmount)
  await h.settle()
  const query = () => h.calls.filter(c => c.url.searchParams.get('op') === 'list').at(-1).url.searchParams
  await h.input('按状态过滤', 'queued')
  await h.click('历史与诊断')
  assert.equal(query().get('status_group'), 'history')
  assert.ok(!query().has('status'))
  await h.click('失败')
  assert.equal(query().get('status'), 'failed')
  await h.click('总览')
  assert.ok(!query().has('status'))
  assert.ok(!query().has('status_group'))
})

test('single completed row replaces transfer columns, omits empty diagnostics and hides pager', async t => {
  const task = { name: 'fishy.tgz', task_ref: 'one', status: 'completed', progress: 100, engine: 'motrix',
    bytes_done: 62464, bytes_total: 62464, finished_at: 1796640000000 }
  const h = harness({ tasks: [task], responder: ({url}) => url.searchParams.get('op') === 'list'
    ? { ok: true, tasks: [task], total: 1, next_cursor: null } : undefined })
  t.after(h.unmount)
  await h.settle()
  assert.match(h.text(), /完成时间/)
  assert.doesNotMatch(h.text(), /100%|预计剩余|最近失败与恢复诊断/)
  assert.equal(h.nodes.find(n => n.props.className === 'dc-op-pagination').props.hidden, true)
})

test('keyboard navigation stays within six primary sections', async t => {
  const h = harness()
  t.after(h.unmount)
  await h.settle()
  h.button('总览').props.onKeyDown({ key: 'ArrowRight', preventDefault() {} })
  await h.settle()
  assert.equal(h.button('历史与诊断').props['aria-selected'], true)
  assert.equal(h.nodes.filter(n => n.props.role === 'tab' && n.props['aria-selected']).length, 1)
})
