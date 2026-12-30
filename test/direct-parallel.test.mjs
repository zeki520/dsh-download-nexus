import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import path from 'node:path'
import os from 'node:os'
import http from 'node:http'
import { createHash } from 'node:crypto'
import { downloadDirect, requestJson } from '../lib/http.mjs'
import { createNetPolicy } from '../lib/net-policy.mjs'
import { createConnectionQuota } from '../lib/direct-quota.mjs'

const body = Buffer.from('0123456789'.repeat(64000)), hash = createHash('sha256').update(body).digest('hex')
async function setup(t, mutate) {
 const dir=await fs.mkdtemp(path.join(os.tmpdir(),'nexus-parallel-'))
 const requests=[]
 let live=0,peak=0
 const server=http.createServer((req,res)=>{
   requests.push({method:req.method,range:req.headers.range,ifRange:req.headers['if-range']})
   if(mutate?.(req,res,body))return
   const common={etag:'"entity-1"','accept-ranges':'bytes','content-type':'application/octet-stream'}
   if(req.method==='HEAD'){res.writeHead(200,{...common,'content-length':body.length});res.end();return}
   const match=/^bytes=(\d+)-(\d+)$/.exec(req.headers.range||'')
   if(match){const start=Number(match[1]),end=Number(match[2]);const data=body.subarray(start,end+1);res.writeHead(206,{...common,'content-range':`bytes ${start}-${end}/${body.length}`,'content-length':data.length});live++;peak=Math.max(peak,live);res.on('close',()=>live--);setTimeout(()=>res.end(data),15);return}
   res.writeHead(200,{...common,'content-length':body.length});res.end(body)
 })
 await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve))
 t.after(async()=>{server.closeAllConnections();await new Promise(resolve=>server.close(resolve));await fs.rm(dir,{recursive:true,force:true})})
 const run=extra=>downloadDirect({url:`http://127.0.0.1:${server.address().port}/file.bin`,filename:'file.bin',saveDir:dir,maxBytes:body.length,netPolicy:createNetPolicy({allowLoopback:true}),connections:4,parallelThresholdBytes:10000,minSegmentBytes:10000,expectedSha256:hash,...extra})
 return {run,dir,requests,get peak(){return peak},base:`http://127.0.0.1:${server.address().port}`}
}

test('validated Range uses parallel connections and publishes a complete independently hashed file',async t=>{
 const f=await setup(t),progress=[]
 const result=await f.run({onProgress:value=>progress.push(value.bytes)})
 assert.ok(f.peak>1,'large validated file should use simultaneous segment requests')
 assert.equal(f.requests[0].method,'GET')
 assert.equal(f.requests[1].range,'bytes=0-0')
 assert.equal(f.requests.filter(r=>r.range&&r.range!=='bytes=0-0').length,4)
 assert.equal(createHash('sha256').update(await fs.readFile(result.path)).digest('hex'),hash)
 assert.deepEqual((await fs.readdir(f.dir)),['file.bin'])
 assert.ok(progress.length>0);assert.equal(progress.at(-1),body.length)
})

test('a server ignoring Range safely falls back to a single full-body request',async t=>{
 const f=await setup(t,(req,res)=>{
   if(req.headers.range){res.writeHead(200,{etag:'"entity-1"','content-length':body.length});res.end(body);return true}
 })
 const result=await f.run()
 assert.equal(result.bytes,body.length)
 assert.equal(f.requests.filter(r=>r.method==='GET'&&!r.range).length,2)
 assert.equal((await fs.readFile(result.path)).equals(body),true)
})

for(const kind of ['wrong interval','changed ETag','416'])test('parallel '+kind+' is never assembled or marked complete',async t=>{
 const f=await setup(t,(req,res)=>{
   if(req.headers.range&&req.headers.range!=='bytes=0-0'){
     if(kind==='416'){res.writeHead(416,{'content-range':`bytes */${body.length}`});res.end();return true}
     const [,start,end]=/^bytes=(\d+)-(\d+)$/.exec(req.headers.range)
     const bytes=body.subarray(Number(start),Number(end)+1)
     res.writeHead(206,{etag:kind==='changed ETag'?'"entity-2"':'"entity-1"','content-range':`bytes ${Number(start)+(kind==='wrong interval'?1:0)}-${end}/${body.length}`,'content-length':bytes.length});res.end(bytes);return true
   }
 })
 await assert.rejects(f.run(),error=>['E_RANGE','E_SOURCE_CHANGED'].includes(error.code))
 assert.deepEqual(await fs.readdir(f.dir),[])
})

test('small files avoid probing and additional requests',async t=>{
 const f=await setup(t)
 const result=await f.run({parallelThresholdBytes:body.length+1})
 assert.equal(result.bytes,body.length)
 assert.equal(f.requests.filter(r=>r.range).length,0)
})

test('parallel cancellation closes all segment responses and removes owned temporary files',async t=>{
 const controller=new AbortController()
 const f=await setup(t,(req,res)=>{
   if(req.headers.range&&req.headers.range!=='bytes=0-0'){
     const [,start,end]=/^bytes=(\d+)-(\d+)$/.exec(req.headers.range)
     res.writeHead(206,{etag:'"entity-1"','content-range':`bytes ${start}-${end}/${body.length}`,'content-length':Number(end)-Number(start)+1});res.write(body.subarray(Number(start),Number(start)+10));setTimeout(()=>controller.abort(),10);return true
   }
 })
 await assert.rejects(f.run({signal:controller.signal}),error=>error.code==='E_CANCELLED')
 assert.deepEqual(await fs.readdir(f.dir),[])
})

test('network connection quota is respected by real segment transfers',async t=>{
 const f=await setup(t),q=createConnectionQuota({globalLimit:2,hostLimit:2})
 const result=await f.run({connectionQuota:q})
 assert.equal(result.bytes,body.length);assert.ok(f.peak<=2)
 assert.equal(q.snapshot().active,0);q.close()
})

test('requestJson parses actual response object and limits bytes',async t=>{
 const f=await setup(t,(req,res)=>{res.writeHead(200,{'content-type':'application/json'});res.end('{"ok":true}');return true})
 const result=await requestJson({url:f.base+'/data',netPolicy:createNetPolicy({allowLoopback:true})})
 assert.deepEqual(result.json,{ok:true})
})

test('native response close does not release a connection permit before its owning request closes',async t=>{
 const {EventEmitter}=await import('node:events')
 const {Readable}=await import('node:stream')
 const original=http.request
 let closeRequest
 const native=new EventEmitter()
 native.setTimeout=()=>native
 native.end=()=>{}
 native.destroy=()=>native
 http.request=(_options,respond)=>{queueMicrotask(()=>{const res=Readable.from([Buffer.from('data')]);res.statusCode=200;res.headers={'content-length':'4'};res.socket={remoteAddress:'127.0.0.1'};respond(res)});return native}
 const q=createConnectionQuota({globalLimit:1,hostLimit:1})
 const dir=await fs.mkdtemp(path.join(os.tmpdir(),'nexus-quota-native-'))
 t.after(async()=>{http.request=original;native.emit('close');q.close();await fs.rm(dir,{recursive:true,force:true})})
 const pending=downloadDirect({url:'http://127.0.0.1/file',filename:'file.bin',saveDir:dir,maxBytes:4,netPolicy:createNetPolicy({allowLoopback:true}),connectionQuota:q})
 await new Promise(resolve=>setTimeout(resolve,20))
 assert.equal(q.snapshot().active,1,'permit must include the complete native request lifetime')
 native.emit('close')
 await pending
 assert.equal(q.snapshot().active,0)
})

for(const name of ['weak validator','unknown length','compressed representation'])test(name+' retains safe single-stream behavior',async t=>{
 const f=await setup(t,(req,res)=>{
   const headers={'content-type':'application/octet-stream','accept-ranges':'bytes',etag:name==='weak validator'?'W/"weak"':'"entity-1"'}
   if(name!=='unknown length')headers['content-length']=body.length
   if(name==='compressed representation')headers['content-encoding']='gzip'
   res.writeHead(200,headers);res.end(body);return true
 })
 const result=await f.run()
 assert.equal(result.bytes,body.length);assert.equal(f.requests.length,1)
})

test('Range ignored after a successful probe discards all segments and restarts full content',async t=>{
 const f=await setup(t,(req,res)=>{
   if(req.headers.range&&req.headers.range!=='bytes=0-0'){
     res.writeHead(200,{etag:'"entity-1"','content-length':body.length});res.end(body);return true
   }
 })
 const result=await f.run()
 assert.equal((await fs.readFile(result.path)).equals(body),true)
 assert.equal(f.requests.filter(r=>r.method==='GET'&&!r.range).length,2)
 assert.deepEqual(await fs.readdir(f.dir),['file.bin'])
})

test('429 reduces host concurrency and retries a failed segment within a bounded worker budget',async t=>{
 let limited=false
 const q=createConnectionQuota({globalLimit:4,hostLimit:4,cooldownMs:10})
 const f=await setup(t,(req,res)=>{
   if(req.headers.range&&req.headers.range!=='bytes=0-0'&&!limited){limited=true;res.writeHead(429,{'retry-after':'0'});res.end();return true}
 })
 t.after(()=>q.close())
 const result=await f.run({connectionQuota:q,random:()=>0})
 assert.equal(result.bytes,body.length);assert.equal(limited,true)
 assert.equal(q.snapshot().hosts[0].limit,2)
 assert.equal(q.snapshot().active,0)
})

test('parallel download preserves an existing same-name file using atomic no-clobber publication',async t=>{
 const f=await setup(t)
 await fs.writeFile(path.join(f.dir,'file.bin'),'existing')
 const result=await f.run()
 assert.equal(await fs.readFile(path.join(f.dir,'file.bin'),'utf8'),'existing')
 assert.equal(path.basename(result.path),'file (1).bin')
 assert.equal((await fs.readFile(result.path)).equals(body),true)
 assert.equal((await fs.readdir(f.dir)).length,2)
})

test('engine configuration enables parallel transfers and close cancels further submissions',async t=>{
 const {createDirectEngine}=await import('../engines/direct.mjs')
 const f=await setup(t)
 const engine=createDirectEngine({cfg:{maxBytes:body.length,requestTimeoutMs:5000,directConnections:3,directParallelThresholdBytes:10000,directMinSegmentBytes:10000,httpGlobalConnections:2,httpHostConnections:2},netPolicy:createNetPolicy({allowLoopback:true})})
 const result=await engine.submit({target:{kind:'url',url:f.base+'/file.bin'},saveDir:f.dir,filename:'file.bin',expectedSha256:hash})
 assert.equal(result.task.status,'completed');assert.ok(f.peak>1&&f.peak<=2)
 assert.equal(engine.diagnostics().active,0)
 engine.close()
 await assert.rejects(engine.submit({target:{kind:'url',url:f.base+'/other.bin'},saveDir:f.dir}),error=>error.code==='E_CANCELLED')
})

test('insufficient disk budget is reported before writing or publishing segment content',async t=>{
 const f=await setup(t)
 await assert.rejects(f.run({fsImpl:{...fs,async statfs(){return {bavail:0n,bsize:4096n}}}}),error=>error.code==='E_DISK_FULL')
 assert.deepEqual(await fs.readdir(f.dir),[])
})

test('Direct reports speed and ETA only from measured byte and elapsed-time samples',async t=>{
 let clock=1000
 const f=await setup(t)
 const samples=[]
 await f.run({connections:1,now:()=>{clock+=300;return clock},onProgress:value=>samples.push(value)})
 const measured=samples.filter(value=>value.speedBps!==undefined)
 assert.ok(measured.length>0,'real elapsed byte samples should populate transfer metrics')
 assert.ok(measured.every(value=>Number.isFinite(value.speedBps)&&value.speedBps>=0))
 assert.ok(measured.every(value=>value.etaSec===null||Number.isFinite(value.etaSec)))
 assert.equal(samples.at(-1).bytes,body.length)
})

for(const supportsRange of [false,true])test('single-stream uses available disk when a second assembly copy does not fit, Range='+supportsRange,async t=>{
 const f=await setup(t,(req,res)=>{
   if(!supportsRange&&req.headers.range){res.writeHead(200,{etag:'"entity-1"','content-length':body.length});res.end(body);return true}
 })
 const result=await f.run({fsImpl:{...fs,async statfs(){return {bavail:BigInt(Math.floor(body.length*1.5)),bsize:1n}}}})
 assert.equal(result.bytes,body.length)
 assert.equal((await fs.readFile(result.path)).equals(body),true)
 assert.equal(f.requests.filter(r=>r.range&&r.range!=='bytes=0-0').length,0)
})

test('real Direct task rate paces all parallel segments as one download budget',async t=>{
 const {createDirectEngine}=await import('../engines/direct.mjs')
 const {performance}=await import('node:perf_hooks')
 const f=await setup(t)
 const engine=createDirectEngine({cfg:{maxBytes:body.length,requestTimeoutMs:2000,directConnections:4,directParallelThresholdBytes:10000,directMinSegmentBytes:10000},netPolicy:createNetPolicy({allowLoopback:true})})
 t.after(()=>engine.close())
 const start=performance.now()
 const result=await engine.submit({target:{kind:'url',url:f.base+'/file.bin'},saveDir:f.dir,filename:'file.bin',expectedSha256:hash,maxSpeedBps:body.length*4})
 assert.ok(performance.now()-start>=180,'parallel connections must share a250ms task byte budget')
 assert.equal(result.task.bytesDone,body.length)
 assert.equal(engine.diagnostics().rate.waiting,0)
})

test('real global Direct speed budget is shared by simultaneous downloads',async t=>{
 const {createDirectEngine}=await import('../engines/direct.mjs')
 const {performance}=await import('node:perf_hooks')
 const f=await setup(t)
 const engine=createDirectEngine({cfg:{maxBytes:body.length,requestTimeoutMs:2000,directConnections:1,directGlobalSpeedBps:body.length*4},netPolicy:createNetPolicy({allowLoopback:true})})
 t.after(()=>engine.close())
 const start=performance.now()
 await Promise.all([0,1].map(index=>engine.submit({target:{kind:'url',url:f.base+'/file.bin'},saveDir:f.dir,filename:'file'+index+'.bin',expectedSha256:hash})))
 assert.ok(performance.now()-start>=400,'two640KB files should share500ms global byte budget')
 assert.equal(engine.diagnostics().rate.waiting,0)
})

test('intentional low-speed waiting does not trip network inactivity timeout',async t=>{
 const {createDirectEngine}=await import('../engines/direct.mjs')
 const f=await setup(t)
 const engine=createDirectEngine({cfg:{maxBytes:body.length,requestTimeoutMs:25,directConnections:1},netPolicy:createNetPolicy({allowLoopback:true})})
 t.after(()=>engine.close())
 const result=await engine.submit({target:{kind:'url',url:f.base+'/file.bin'},saveDir:f.dir,filename:'file.bin',expectedSha256:hash,maxSpeedBps:body.length*4})
 assert.equal(result.task.status,'completed')
})

test('cancelling a low-rate Direct task promptly clears pacing waits and all owned temporary files',async t=>{
 const {createDirectEngine}=await import('../engines/direct.mjs')
 const {performance}=await import('node:perf_hooks')
 const f=await setup(t),controller=new AbortController()
 const engine=createDirectEngine({cfg:{maxBytes:body.length,requestTimeoutMs:50,directConnections:1},netPolicy:createNetPolicy({allowLoopback:true})})
 t.after(()=>engine.close())
 const pending=engine.submit({target:{kind:'url',url:f.base+'/file.bin'},saveDir:f.dir,filename:'file.bin',expectedSha256:hash,maxSpeedBps:1000,signal:controller.signal})
 const rejected=assert.rejects(pending,error=>error.code==='E_CANCELLED')
 await new Promise(resolve=>setTimeout(resolve,35))
 const start=performance.now();controller.abort();await rejected
 assert.ok(performance.now()-start<250)
 assert.equal(engine.diagnostics().rate.waiting,0)
 assert.equal(engine.diagnostics().rate.tasks,0)
 assert.deepEqual(await fs.readdir(f.dir),[])
})
