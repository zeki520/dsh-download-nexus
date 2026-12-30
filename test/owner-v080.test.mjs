import test from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { Readable } from 'node:stream'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { loadConfig } from '../lib/config.mjs'
import { createConductor } from '../lib/conductor.mjs'
import { createTaskRegistry } from '../registry/tasks.mjs'
import { createTasksRoute } from '../lib/status-route.mjs'
import { createStatusService } from '../lib/status.mjs'
const principal = { scope:'owner', peer_id:'qa-owner' }
const root=fs.mkdtempSync(path.join(os.tmpdir(),'nexus-v080-api-'))
test.after(()=>fs.rmSync(root,{recursive:true,force:true}))
function fixture(){
 const registry=createTaskRegistry()
 const submissions=[]
 let stopped=false
 const engine={capabilities:{cancel:true},async probe(){return {available:true}},async submit(input){submissions.push(input);const {signal,onProgress}=input;onProgress?.({status:'downloading',bytesDone:1,bytesTotal:10,progress:10});await new Promise((resolve,reject)=>{signal.addEventListener('abort',()=>{stopped=true;reject(Object.assign(new Error('stopped'),{code:'E_CANCELLED'}))},{once:true})});},async info(){return {connected:false}}}
 const cfg={...loadConfig({defaultSaveDir:root,allowedRoots:[root]},{env:{}}),proxyCandidates:[]}
 const engines=Object.fromEntries(['direct','motrix','ytdlp','hf'].map(id=>[id,engine]))
 const c=createConductor({cfg,env:{},engines,registry,netPolicy:{async assertRemoteTargetAllowed(){return {binding:'fixture',verifiable:true}}}})
 return {c,cfg,registry,submissions,stopped:()=>stopped}
}
test('Direct rate settings preserve unlimited default and enforce safe bounds',async()=>{
 assert.equal(loadConfig({}, {env:{}}).directGlobalSpeedBps,0)
 assert.equal(loadConfig({directGlobalSpeedBps:'1048576'}, {env:{}}).directGlobalSpeedBps,1048576)
 for(const rate of [-1,0.5,1073741825,NaN])assert.equal(loadConfig({directGlobalSpeedBps:rate},{env:{}}).directGlobalSpeedBps,0)
 const f=fixture()
 try{
  assert.equal((await createStatusService({cfg:f.cfg,conductor:f.c}).snapshot()).config.directGlobalSpeedBps,0)
  for(const max_speed_bps of [-1,0.5,1073741825,'1000',null])await assert.rejects(f.c.management.create({url:'https://example.test/a.zip',max_speed_bps},{principal}),e=>e.code==='E_TARGET')
  await assert.rejects(f.c.management.create({url:'https://example.test/a.zip',engine:'motrix',max_speed_bps:1000},{principal}),e=>e.code==='E_UNSUPPORTED')
  await assert.rejects(f.c.management.create({url:'magnet:?xt=urn:btih:0123456789012345678901234567890123456789',max_speed_bps:1000},{principal}),e=>e.code==='E_UNSUPPORTED')
  const result=await f.c.management.create({url:'https://example.test/rate.zip',engine:'auto',max_speed_bps:1048576},{principal})
  assert.equal(result.engine,'direct');assert.match(result.reason,/限速/)
  await new Promise(r=>setTimeout(r,10));assert.equal(f.submissions[0].maxSpeedBps,1048576)
 }finally{await f.c.dispose()}
})
test('owner creation produces a background task detached from completed browser request',async()=>{
 const f=fixture();const aborter=new AbortController()
 try{
  assert.equal(typeof f.c.management.create,'function')
  const result=await f.c.management.create({url:'https://example.test/file.zip',engine:'direct',save_dir:root,filename:'file.zip'},{principal,signal:aborter.signal})
  aborter.abort();await new Promise(r=>setTimeout(r,15))
  const task=await f.c.management.status(result.task_ref,{principal})
  assert.equal(task.task.status,'downloading');assert.equal(f.stopped(),false)
  await assert.rejects(f.c.status({task_ref:result.task_ref},{agent:{id:'unrelated'}}),e=>e.code==='E_NOT_FOUND')
  await assert.rejects(f.c.management.create({url:'https://example.test/file.zip'},{}),e=>e.code==='E_AUTH')
 }finally{await f.c.dispose()}
})
test('owner search, grouped states and sorting paginate across the complete ledger',async()=>{
 const f=fixture()
 try{
  for(let i=0;i<6;i++){const r=f.registry.issue('direct','item-'+i,{task:{status:i==4?'failed':i==5?'downloading':'completed',name:'asset-'+i+'.zip',bytesTotal:i*10}},'s:fixture');r.createdAt=100+i}
  let result=await f.c.management.list({q:'ASSET',status_group:'history',sort:'name_asc',limit:2},{principal})
  assert.equal(result.total,5);assert.deepEqual(result.tasks.map(t=>t.name),['asset-0.zip','asset-1.zip'])
  result=await f.c.management.list({q:'ASSET',status_group:'history',sort:'name_asc',limit:2,cursor:result.next_cursor},{principal})
  assert.deepEqual(result.tasks.map(t=>t.name),['asset-2.zip','asset-3.zip'])
  const attention=await f.c.management.list({status_group:'attention'},{principal});assert.equal(attention.total,1);assert.equal(attention.tasks[0].status,'failed')
  const size=await f.c.management.list({sort:'size_desc'},{principal});assert.equal(size.tasks[0].name,'asset-4.zip')
  const overview=await f.c.management.overview({q:'asset-4'},{principal});assert.equal(overview.counts.total,1)
  await assert.rejects(f.c.management.list({sort:'unsafe'},{principal}),e=>e.code==='E_TARGET')
 }finally{await f.c.dispose()}
})
test('owner create HTTP validates the body and origin, uses the server owner and redacts result',async()=>{
 const f=fixture();const peer={id:'qa-owner',principal:{kind:'owner'}}
 const handler=createTasksRoute({status:createStatusService({cfg:f.cfg,conductor:f.c}),authenticate:()=>({ok:true,peer}),getOrigin:()=> 'http://127.0.0.1:5000'})
 async function request(body,origin='http://127.0.0.1:5000'){
  const req=Readable.from([JSON.stringify(body)]);req.method='POST';req.url='/api/dsh-download-nexus/tasks';req.headers={origin,'sec-fetch-site':'same-origin','content-type':'application/json'}
  const res=new EventEmitter();res.setHeader=()=>{};res.end=x=>{res.body=JSON.parse(x);res.emit('close')};await handler(req,res);return res
 }
 try{
  assert.equal((await request({op:'create',url:'https://example.test/a.zip',engine:'direct'})).statusCode,200)
  assert.equal((await f.c.management.list({},{principal})).total,1)
  for(const body of [{op:'create',url:'x',owner:'spoof'},{op:'create',url:'x',headers:{Authorization:'secret'}},{op:'create',url:42},{op:'create',url:'x',engine:'exec'},{op:'create',url:'x',sha256:'bad'}])assert.equal((await request(body)).statusCode,400)
  assert.equal((await request({op:'create',url:'https://example.test/a.zip'},'https://evil.test')).statusCode,403)
  assert.equal((await f.c.management.list({},{principal})).total,1)
 }finally{await f.c.dispose()}
})
test('new Direct resource settings have safe bounded defaults and normalize untrusted values',()=>{
 const cfg=loadConfig({directConnections:999,httpGlobalConnections:0,httpHostConnections:-1,directMinSegmentBytes:'2097152'},{env:{}})
 assert.equal(cfg.directConnections,4);assert.equal(cfg.httpGlobalConnections,16);assert.equal(cfg.httpHostConnections,6);assert.equal(cfg.directMinSegmentBytes,2097152)
 assert.equal(loadConfig({}, {env:{}}).directParallelThresholdBytes,8388608)
})


 test('conductor disposal closes the Direct engine connection budget exactly once',async()=>{
  const f=fixture();let closes=0;f.c.engines.direct.close=()=>{closes++}
  await f.c.ready;await Promise.all([f.c.dispose(),f.c.dispose()]);assert.equal(closes,1)
 })

 test('alternate source inputs require an integrity digest and public HTTPS shape before submission',async()=>{
  const f=fixture()
  try{
   for(const args of [
    {sources:['https://mirror.test/a']},
    {expected_sha256:'a'.repeat(64),sources:['http://mirror.test/a']},
    {expected_sha256:'a'.repeat(64),sources:['https://user:pass@mirror.test/a']},
    {expected_sha256:'a'.repeat(64),sources:Array(4).fill('https://mirror.test/a')},
   ])await assert.rejects(f.c.management.create({url:'https://example.test/a.zip',engine:'direct',...args},{principal}),e=>e.code==='E_TARGET')
   assert.equal((await f.c.management.list({},{principal})).total,0)
  }finally{await f.c.dispose()}
 })

 test('owner create storage uncertainty is explicitly marked to block repeat submission',async()=>{
  const req=Readable.from([JSON.stringify({op:'create',url:'https://example.test/a.zip'})]);req.method='POST';req.url='/api/dsh-download-nexus/tasks';req.headers={origin:'http://127.0.0.1:5000','sec-fetch-site':'same-origin','content-type':'application/json'}
  const handler=createTasksRoute({status:{async createTask(){throw Object.assign(new Error('uncertain'),{code:'E_STORAGE'})}},authenticate:()=>({ok:true,peer:{id:'owner',principal:{kind:'owner'}}}),getOrigin:()=> 'http://127.0.0.1:5000'})
  const res={setHeader(){},end(x){this.body=JSON.parse(x)}};await handler(req,res)
  assert.equal(res.body.error.result_unknown,true)
 })

 test('owner disconnect during alternate source validation prevents late background admission',async()=>{
  const f=fixture(),controller=new AbortController();let resolve;let entered
  const seen=new Promise(r=>{entered=r})
  f.c.netPolicy.assertRemoteTargetAllowed=async raw=>{if(raw.includes('mirror')){entered();await new Promise(r=>{resolve=r})}return {binding:'fixture',verifiable:true}}
  try{
   const pending=f.c.management.create({url:'https://example.test/a.zip',engine:'direct',expected_sha256:'a'.repeat(64),sources:['https://mirror.test/a.zip']},{principal,signal:controller.signal})
   await seen;controller.abort();resolve();await assert.rejects(pending,e=>e.code==='E_CANCELLED')
   assert.equal((await f.c.management.list({},{principal})).total,0)
  }finally{resolve?.();await f.c.dispose()}
 })
