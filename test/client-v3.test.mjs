import test from 'node:test'
import assert from 'node:assert/strict'
import { harness } from './client-v3-harness.mjs'

test('v3 opens with the task table and six primary sections', async () => {
  const h = harness(); await h.settle()
  assert.match(h.text(), /实时任务列表/)
  assert.ok(h.button('新建下载'))
  for (const label of ['引擎管理', '下载策略', '安全与权限', '诊断与日志']) assert.ok(h.button(label))
  assert.ok(h.nodes.some(n => n.props['aria-label'] === '搜索文件名'))
  h.unmount()
})

test('v3 search and sorting reset pagination and reach the real list API', async () => {
  const h = harness(); await h.settle(); await h.click('下一页')
  await h.input('搜索文件名', 'model'); await h.input('任务排序', 'name_asc')
  const req = h.calls.filter(c => c.url.searchParams.get('op') === 'list').at(-1).url
  assert.equal(req.searchParams.get('q'), 'model')
  assert.equal(req.searchParams.get('sort'), 'name_asc')
  assert.equal(req.searchParams.has('cursor'), false)
  h.unmount()
})

test('v3 create validates a link and submits genuine owner API once', async () => {
  const h = harness(); await h.settle(); await h.click('新建下载')
  assert.equal(h.button('开始下载').props.disabled, true)
  await h.input('下载链接', 'https://example.com/archive.zip')
  await h.input('保存目录', 'C:/downloads')
  await h.input('文件名', 'archive.zip')
  await h.click('开始下载')
  const writes = h.calls.filter(c => c.init.method === 'POST')
  assert.equal(writes.length, 1)
  assert.deepEqual(JSON.parse(writes[0].init.body), {op:'create',url:'https://example.com/archive.zip',save_dir:'C:/downloads',filename:'archive.zip'})
  assert.equal(writes[0].init.credentials, 'same-origin')
  h.unmount()
})

test('v3 Direct task limit preserves zero and converts fractional MiB/s to bytes', async () => {
  for (const [input, expected] of [['0',0],['1.5',1572864]]) {
    const h=harness(); await h.settle(); await h.click('新建下载')
    await h.input('下载链接','https://example.com/rate.bin'); await h.input('下载引擎','direct')
    await h.input('任务限速（MiB/s）',input); await h.click('开始下载')
    assert.equal(JSON.parse(h.calls.find(c=>c.init.method==='POST').init.body).max_speed_bps,expected)
    h.unmount()
  }
})

test('v3 task limit rejects negative values and is omitted after switching away from Direct', async () => {
  const h=harness(); await h.settle(); await h.click('新建下载')
  await h.input('下载链接','https://example.com/rate.bin'); await h.input('下载引擎','direct')
  await h.input('任务限速（MiB/s）','-1'); assert.equal(h.button('开始下载').props.disabled,true)
  await h.input('任务限速（MiB/s）','1.25'); await h.input('下载引擎','motrix')
  assert.equal(h.nodes.find(n=>n.props['aria-label']==='任务限速（MiB/s）').props.disabled,true)
  await h.click('开始下载')
  assert.equal(Object.hasOwn(JSON.parse(h.calls.find(c=>c.init.method==='POST').init.body),'max_speed_bps'),false)
  h.unmount()
})

test('v3 global rate input can return from a fractional limit to unlimited zero', async () => {
  const h=harness({configPage:true}); await h.settle(); await h.click('下载策略')
  const rateInput=()=>h.nodes.find(n=>n.props['aria-label']==='Direct 全局限速（MiB/s）')
  assert.equal(rateInput().props.value,'0')
  await h.input('Direct 全局限速（MiB/s）','1.5'); assert.equal(rateInput().props.value,'1.5')
  await h.input('Direct 全局限速（MiB/s）','0'); assert.equal(rateInput().props.value,'0')
  h.unmount()
})

test('v3 unknown create response blocks another submission and never retries automatically', async () => {
  const h = harness({ responder(call) { if (call.init.method === 'POST') return new Error('connection lost') } })
  await h.settle(); await h.click('新建下载'); await h.input('下载链接', 'https://example.com/test.bin'); await h.click('开始下载')
  assert.match(h.text(), /结果未知/)
  assert.equal(h.button('开始下载').props.disabled, true)
  assert.equal(h.calls.filter(c => c.init.method === 'POST').length, 1)
  h.unmount()
})

test('v3 selected batch operates only explicitly supported actions', async () => {
  const h = harness(); await h.settle()
  await h.input('选择 asset.bin', true)
  assert.equal(h.button('批量暂停').props.disabled, true)
  await h.click('批量取消')
  const writes = h.calls.filter(c => c.init.method === 'POST')
  assert.equal(writes.length, 1)
  assert.deepEqual(JSON.parse(writes[0].init.body), {task_ref:'stable-1',action:'cancel'})
  h.unmount()
})

test('v3 alternate sources require a SHA256 identity and submit HTTPS candidates', async () => {
  const h = harness(); await h.settle(); await h.click('新建下载')
  await h.input('下载链接', 'https://example.com/model.bin')
  await h.input('备用下载地址', 'https://mirror.example.com/model.bin\nhttps://cdn.example.com/model.bin')
  assert.equal(h.button('开始下载').props.disabled, true)
  await h.input('SHA-256 校验值', 'a'.repeat(64))
  await h.click('开始下载')
  const body = JSON.parse(h.calls.filter(c=>c.init.method==='POST')[0].init.body)
  assert.deepEqual(body.sources,['https://mirror.example.com/model.bin','https://cdn.example.com/model.bin'])
  assert.equal(body.sha256,'a'.repeat(64))
  h.unmount()
})

test('v3 context menu supports Escape and returns focus to its trigger', async () => {
 const h=harness();await h.settle();const trigger=h.button('更多操作 asset.bin');await h.click('更多操作 asset.bin')
 assert.ok(h.nodes.some(n=>n.props.role==='menu'))
 h.event('keydown',{key:'Escape',preventDefault(){}});await h.settle()
 assert.equal(h.nodes.some(n=>n.props.role==='menu'),false)
 assert.equal(h.doc.activeElement,trigger)
 h.unmount()
})

test('v3 owner rejection displays an explicit permissions state', async()=>{
 const h=harness({responder(){return {ok:false,code:'E_OWNER',message:'需要宿主所有者身份'}}})
 await h.settle();assert.match(h.text(),/权限不足|宿主所有者身份/);h.unmount()
})

test('v3 acknowledged create storage failure marked result_unknown locks repeat submission', async()=>{
 const h=harness({responder(call){if(call.init.method==='POST')return {ok:false,code:'E_STORAGE',message:'账本写入未确认',result_unknown:true}}})
 await h.settle();await h.click('新建下载');await h.input('下载链接','https://example.com/test.bin');await h.click('开始下载')
 assert.equal(h.button('开始下载').props.disabled,true)
 assert.match(h.text(),/提交结果未知/)
 assert.equal(h.calls.filter(c=>c.init.method==='POST').length,1)
 h.unmount()
})

test('v3 plugin configuration entry opens the real task manager by default',async()=>{
 const h=harness({configPage:true});await h.settle()
 assert.ok(h.button('新建下载'));assert.match(h.text(),/实时任务列表/)
 for(const name of ['引擎管理','下载策略','安全与权限','诊断与日志'])assert.ok(h.button(name))
 h.unmount()
})

test('v3 unsaved settings draft survives task and settings navigation',async()=>{
 const h=harness({configPage:true});await h.settle();await h.click('下载策略')
 const field=h.nodes.find(n=>n.type==='input'&&n.props.className==='dc-input mono'&&n.props.value==='')
 assert.ok(field);field.props.onChange({target:{value:'C:/unsaved-downloads'}});await h.settle()
 await h.click('总览');await h.click('下载策略')
 assert.ok(h.nodes.some(n=>n.type==='input'&&n.props.value==='C:/unsaved-downloads'))
 h.unmount()
})
