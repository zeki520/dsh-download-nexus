import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import path from 'node:path'
import os from 'node:os'
import { Readable } from 'node:stream'
import { createHash } from 'node:crypto'
import { createDirectEngine } from '../engines/direct.mjs'
import { downloadDirect } from '../lib/http.mjs'
const digest=value=>createHash('sha256').update(value).digest('hex')
async function fixture(t,respond){
 const dir=await fs.mkdtemp(path.join(os.tmpdir(),'nexus-sources-')),requests=[],policies=[]
 t.after(()=>fs.rm(dir,{recursive:true,force:true}))
 const netPolicy={async assertUrlAllowed(raw){policies.push(raw);if(raw.includes('private.example'))throw Object.assign(new Error('blocked'),{code:'E_TARGET'});return {url:new URL(raw),addresses:[{address:'203.0.113.10',family:4}]}}}
 const engine=createDirectEngine({cfg:{maxBytes:1000,requestTimeoutMs:1000,directConnections:1},netPolicy,downloadDirectImpl:options=>downloadDirect({...options,random:()=>0,sleep:async()=>{},requestOnceImpl:async request=>{
   requests.push({url:request.allowed.url.href,headers:request.headers})
   const value=await respond(request,requests.length)
   if(value.throw)throw value.throw
   const res=Readable.from((async function*(){for(const item of value.body||[])yield Buffer.from(item);if(value.error)throw value.error})())
   res.statusCode=value.status||200;res.headers=value.headers||{};res.socket={remoteAddress:'203.0.113.10'};return res
 }})})
 t.after(()=>engine.close())
 const run=extra=>engine.submit({target:{kind:'url',url:'https://primary.example/file.bin'},saveDir:dir,filename:'file.bin',expectedSha256:digest('correct file'),sourceUrls:['https://mirror.example/file.bin'],headers:{authorization:'Bearer SECRET',cookie:'secret=cookie'},...extra})
 return {dir,requests,policies,engine,run}
}

test('verified source fallback closes original partial and strips credentials before alternate requests',async t=>{
 const f=await fixture(t,request=>request.allowed.url.hostname==='primary.example'?{body:['wrong'],error:Object.assign(new Error('reset'),{code:'ECONNRESET'}),headers:{'content-length':'12'}}:{body:['correct file'],headers:{'content-length':'12'}})
 const result=await f.run()
 assert.equal(await fs.readFile(result.task.finalPath,'utf8'),'correct file')
 assert.equal(f.requests.length,4)
 assert.equal(f.requests[0].headers.authorization,'Bearer SECRET')
 assert.equal(f.requests.at(-1).headers.authorization,undefined)
 assert.equal(f.requests.at(-1).headers.cookie,undefined)
 assert.deepEqual(await fs.readdir(f.dir),['file.bin'])
 assert.equal(JSON.stringify(f.engine.diagnostics()).includes('file.bin'),false)
})

test('source fallback requires an explicit full-file checksum and rejects unsafe candidates before transfer',async t=>{
 const f=await fixture(t,()=>({body:['correct file']}))
 for(const extra of [{expectedSha256:undefined},{sourceUrls:['http://mirror.example/file']},{sourceUrls:['https://name:pass@mirror.example/file']},{sourceUrls:['https://private.example/file']},{sourceUrls:Array(4).fill('https://mirror.example/file')}]){
  await assert.rejects(f.run(extra),error=>error.code==='E_TARGET')
 }
 assert.equal(f.requests.length,0)
})

test('corrupted alternate hash never publishes and does not try another source after verification starts',async t=>{
 const f=await fixture(t,request=>request.allowed.url.hostname==='primary.example'?{status:503}:{body:['bad alternate'],headers:{'content-length':'13'}})
 await assert.rejects(f.run({sourceUrls:['https://mirror.example/file','https://last.example/file']}),error=>error.code==='E_HASH_MISMATCH')
 assert.equal(f.requests.some(value=>value.url.includes('last.example')),false)
 assert.deepEqual(await fs.readdir(f.dir),[])
})

test('path or cancellation errors do not switch download source',async t=>{
 const f=await fixture(t,()=>({throw:Object.assign(new Error('path rejected'),{code:'E_FILE_IDENTITY'})}))
 await assert.rejects(f.run(),error=>error.code==='E_FILE_IDENTITY')
 assert.equal(f.requests.length,1)
 const controller=new AbortController();controller.abort()
 await assert.rejects(f.run({signal:controller.signal}),error=>error.code==='E_CANCELLED')
 assert.equal(f.requests.length,1)
})

test('failed source cooldown skips fresh network traffic on a later explicit request',async t=>{
 const f=await fixture(t,request=>request.allowed.url.hostname==='primary.example'?{status:503}:{body:['correct file'],headers:{'content-length':'12'}})
 await f.run()
 const primary=f.requests.filter(value=>value.url.includes('primary.example')).length
 await f.run({filename:'second.bin'})
 assert.equal(f.requests.filter(value=>value.url.includes('primary.example')).length,primary)
 assert.equal(f.engine.diagnostics().sources.some(value=>value.host==='primary.example'&&value.cooldownMs>0),true)
})

test('fallback refuses caller partial-range headers when a complete-file identity is required',async t=>{
 const f=await fixture(t,()=>({body:['correct file']}))
 await assert.rejects(f.run({headers:{range:'bytes=0-11'}}),error=>error.code==='E_TARGET')
 assert.equal(f.requests.length,0)
})

test('an unknown write result never switches sources even if it also carries a transient HTTP status',async t=>{
 const f=await fixture(t,()=>({throw:Object.assign(new Error('unknown result'),{code:'E_IO',info:{status:503,submission_unknown:true}})}))
 await assert.rejects(f.run(),error=>error.info?.submission_unknown===true)
 assert.equal(f.requests.length,1)
})
