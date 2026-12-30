import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import path from 'node:path'
import os from 'node:os'
import http from 'node:http'
import { once } from 'node:events'
import { setTimeout as delay } from 'node:timers/promises'
import { createHash } from 'node:crypto'
import { createConductor } from '../lib/conductor.mjs'
import { loadConfig } from '../lib/config.mjs'
import { createNetPolicy } from '../lib/net-policy.mjs'
import { openTaskStore } from '../lib/task-store.mjs'
import { createTools } from '../tools/index.mjs'

const exec = { agent:{id:'session-test'} }
const MiB = 1024*1024
const digest = b => createHash('sha256').update(b).digest('hex')
async function setup(t,{size=4*MiB, slow=false}={}) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(),'dsh-090-'))
  const dir = path.join(root,'files')
  await fs.mkdir(dir)
  const data = Buffer.alloc(size)
  for(let i=0;i<size;i++) data[i]=(i*31+(i>>14))%251
  const requests=[]
  const server=http.createServer(async (req,res)=>{
    const m=/^bytes=(\d+)-(\d+)$/.exec(req.headers.range || '')
    const start=m?+m[1]:0, end=m?+m[2]:size-1
    requests.push({start,end,range:!!m})
    const h={'content-length':end-start+1,etag:'"sample"','accept-ranges':'bytes'}
    if(m) h['content-range']='bytes '+start+'-'+end+'/'+size
    res.writeHead(m?206:200,h)
    for(let i=start;i<=end&&!res.destroyed;i+=65536){
      res.write(data.subarray(i,Math.min(i+65536,end+1)))
      if (end>0) await delay(slow && start===0 ? 17 : 3)
    }
    res.end()
  })
  server.listen(0,'127.0.0.1');await once(server,'listening')
  const url='http://127.0.0.1:'+server.address().port+'/asset.bin'
  const cfg={...loadConfig({defaultSaveDir:dir,allowedRoots:[dir],pollMs:10}),proxyCandidates:[],directConnections:2,directParallelThresholdBytes:MiB,directMinSegmentBytes:MiB}
  const netPolicy=createNetPolicy({allowLoopback:true})
  let c
  async function restart(){
    await c?.dispose()
    c=createConductor({cfg,env:{PATH:process.env.PATH,SystemRoot:process.env.SystemRoot,LOCALAPPDATA:process.env.LOCALAPPDATA,DSH_ARIA2C_PATH:process.env.DSH_ARIA2C_PATH},netPolicy,homeDir:root,store:openTaskStore({directory:path.join(root,'ledger')})})
    await c.ready
  }
  t.after(async()=>{ await c?.dispose(); server.closeAllConnections();server.close();await fs.rm(root,{recursive:true,force:true}) })
  await restart()
  async function wait(ref,predicate){
    let row
    for(let i=0;i<500;i++){
      row=(await c.status({task_ref:ref},exec)).task
      if(predicate(row))return row
      if(['failed','cancelled'].includes(row.status))break
      await delay(15)
    }
    assert.fail(JSON.stringify(row))
  }
  async function done(ref){
    const row=await wait(ref,r=>r.status==='completed')
    assert.equal(digest(await fs.readFile(row.final_path)),digest(data))
    assert.deepEqual(await fs.readdir(dir),['asset.bin'])
  }
  const create=async(engine='direct')=>(await c.download({engine,url,save_dir:dir},exec)).task_ref
  return {get c(){return c},restart,requests,dir,root,wait,create,done,data,url}
}

test('Direct pause, paused restart, manual resume, exact bytes and ref',async t=>{
  const f=await setup(t)
  const ref=await f.create()
  const active=await f.wait(ref,r=>r.bytes_done>=262144)
  assert.ok(active.allowed_actions.includes('pause'))
  assert.equal((await f.c.control({task_ref:ref,action:'pause'},exec)).task.status,'paused')
  await f.restart()
  const paused=await f.wait(ref,r=>r.status==='paused')
  assert.ok(paused.allowed_actions.includes('resume'))
  f.requests.length=0
  await f.c.control({task_ref:ref,action:'resume'},exec)
  await f.done(ref)
  assert.ok(f.requests.some(r=>r.start>0 && r.start<2*MiB))
})
test('Direct shutdown and new runtime automatically reuse authenticated partial ranges',async t=>{
  const f=await setup(t)
  const ref=await f.create()
  await f.wait(ref,r=>r.bytes_done>=MiB)
  f.requests.length=0
  await f.restart()
  await f.done(ref)
  assert.ok(f.requests.some(r=>r.start>0 && r.start<2*MiB))
})
test('faster range worker splits slow worker tail',async t=>{
  const f=await setup(t,{size:12*MiB,slow:true})
  const ref=await f.create()
  await f.done(ref)
  assert.ok(f.requests.some(r=>r.start>0 && r.start<6*MiB && r.end===6*MiB-1),JSON.stringify(f.requests))
})
test('independent real aria2c process downloads and exits',async t=>{
  const f=await setup(t)
  if (!(await f.c.probeEngine('aria2')).available) return t.skip('aria2c missing')
  const ref=await f.create('aria2')
  assert.match(ref,/^aria2:/)
  await f.done(ref)
  await f.restart()
  await f.wait(ref,r=>r.status==='completed')
})
test('download_batch preserves order, reports duplicate and invalid item independently',async t=>{
  const f=await setup(t)
  const batch=createTools({cfg:f.c.cfg,conductor:f.c}).find(x=>x.name==='download_batch')
  const item={url:f.url,engine:'direct'}
  const result=await batch.execute({save_dir:f.dir,items:[item,item,{url:''},{...item,filename:'other.bin'}]},exec)
  assert.equal(result.accepted,2)
  assert.equal(result.items[1].code,'E_DUPLICATE')
  assert.equal(result.items[2].code,'E_TARGET')
  assert.notEqual(result.items[0].task_ref,result.items[3].task_ref)
  await Promise.all([0,3].map(i=>f.wait(result.items[i].task_ref,r=>r.status==='completed')))
})


test('Direct resumes across an actual child process exit with the same public ref',async t=>{
  const f=await setup(t,{size:6*MiB,slow:true})
  await f.c.dispose()
  const {spawn}=await import('node:child_process')
  const script = `
    import {createConductor} from './lib/conductor.mjs'
    import {loadConfig} from './lib/config.mjs'
    import {openTaskStore} from './lib/task-store.mjs'
    import {createNetPolicy} from './lib/net-policy.mjs'
    import {setTimeout as delay} from 'node:timers/promises'
    const [root,dir,url] = process.argv.slice(1)
    const cfg={...loadConfig({defaultSaveDir:dir,allowedRoots:[dir]}),proxyCandidates:[],directConnections:2,directParallelThresholdBytes:1048576,directMinSegmentBytes:1048576}
    const c=createConductor({cfg,homeDir:root,env:{},store:openTaskStore({directory:root+'/ledger'}),netPolicy:createNetPolicy({allowLoopback:true})})
    const exec={agent:{id:'session-test'}}
    const {task_ref}=await c.download({engine:'direct',url,save_dir:dir},exec)
    for(let i=0;i<200;i++){
      const {task}=await c.status({task_ref},exec)
      if(task.bytes_done>524288){console.log(task_ref);break}
      await delay(10)
    }
    await c.dispose()
  `
  const child=spawn(process.execPath,['--input-type=module','-e',script,f.root,f.dir,f.url],{cwd:new URL('../',import.meta.url),windowsHide:true})
  let ref='',errors=''
  child.stdout.on('data',data=>ref+=data)
  child.stderr.on('data',data=>errors+=data)
  assert.equal((await once(child,'close'))[0],0,errors)
  assert.match(ref,/^direct:/)
  f.requests.length=0
  await f.restart()
  await f.done(ref.trim())
  assert.ok(f.requests.some(r=>r.start>0 && r.start<3*MiB))
})

test('corrupted blocks are rejected, no visible file is published',async t=>{
  const f=await setup(t)
  const ref=await f.create()
  await f.wait(ref,r=>r.bytes_done>=MiB)
  await f.c.control({task_ref:ref,action:'pause'},exec)
  const base=path.join(f.root,'.dsh','data','nexus-parts-v1')
  const dir=path.join(base,(await fs.readdir(base)).find(n=>n!=='key'))
  assert.equal((await fs.readFile(path.join(dir,'request'))).includes(Buffer.from(f.url)),false)
  const block=(await fs.readdir(dir)).find(n=>n.endsWith('-0'))
  await fs.writeFile(path.join(dir,block),Buffer.alloc(80,1))
  await f.c.control({task_ref:ref,action:'resume'},exec)
  const result=await f.wait(ref,r=>r.status==='failed')
  assert.equal(result.error_code,'E_CHECKPOINT')
  await f.c.dispose()
  assert.deepEqual(await fs.readdir(f.dir),[])
})

test('paused task cancellation cleans cached ranges and does not resurrect on restart',async t=>{
  const f=await setup(t)
  const ref=await f.create()
  await f.wait(ref,r=>r.bytes_done>=262144)
  await f.c.control({task_ref:ref,action:'pause'},exec)
  await f.c.control({task_ref:ref,action:'cancel'},exec)
  await f.restart()
  await f.wait(ref,r=>r.status==='cancelled')
  assert.deepEqual(await fs.readdir(f.dir),[])
  assert.deepEqual(await fs.readdir(path.join(f.root,'.dsh','data','nexus-parts-v1')),['key'])
})
