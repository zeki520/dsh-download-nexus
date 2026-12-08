import test from 'node:test'
import assert from 'node:assert/strict'
import { createTools } from '../tools/index.mjs'
const cfg = { toolPrefix: '', maxWaitSeconds: 60, defaultSaveDir: 'C:/downloads' }
const text = (tool, value) => tool.output.render({}, value)[0].text

test('snake-case session task stats never become fake zero progress or global bandwidth', () => {
  const tool = createTools({ conductor: {}, cfg })[1]
  const output = text(tool, { ok: true, tasks: [{ task_ref: 'stable', engine: 'hf', status: 'submission_unknown', progress: null }], total: 120, next_cursor: 'opaque', stats: { by_status: { downloading: 1, queued: 2, starting: 1, verifying: 1 }, speed_bps: null } })
  assert.match(output, /提交结果未知/); assert.match(output, /进度未知|—/)
  assert.doesNotMatch(output, /0%|全局速度|0 B\/s/)
  assert.match(output, /120/); assert.match(output, /opaque/)
})

test('new canonical states and unknown download progress render faithfully', () => {
  const tools = createTools({ conductor: {}, cfg })
  for (const [state, label] of [['starting', '启动中'], ['verifying', '校验中'], ['interrupted', '已中断'], ['failed', '失败']]) {
    assert.match(text(tools[1], { ok: true, engine: 'direct', task_ref: 'stable', task: { status: state, progress: null } }), new RegExp(label))
  }
  const download = text(tools[0], { ok: true, engine: 'hf', task_ref: 'stable', task: { status: 'downloading', progress: null } })
  assert.doesNotMatch(download, /0%/)
})

test('status parameters expose bounded filters and forward the same session execution context', async () => {
  let received
  const tool = createTools({ conductor: { async status(args, exec) { received = { args, exec }; return { ok: true, tasks: [] } } }, cfg })[1]
  const filters = { engine: 'direct', status: ['failed', 'interrupted'], from: 1, until: 20, cursor: 'opaque', limit: 25 }
  const exec = { sessionId: 'agent-session', signal: new AbortController().signal }
  await tool.execute(filters, exec)
  assert.equal(received.args, filters); assert.equal(received.exec, exec)
  for (const key of ['engine', 'status', 'from', 'until', 'cursor', 'limit']) assert.ok(tool.parameters.properties[key], key)
  for (const key of ['owner', 'principal', 'peer_id', 'session']) assert.equal(tool.parameters.properties[key], undefined)
  assert.equal(tool.parameters.properties.limit.maximum, 100)
})
