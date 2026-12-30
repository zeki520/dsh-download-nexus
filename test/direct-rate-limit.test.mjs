import test from 'node:test'
import assert from 'node:assert/strict'
import { performance } from 'node:perf_hooks'
import { createDirectRateLimiter } from '../lib/direct-rate-limit.mjs'

test('zero rates are unlimited and do not schedule pending byte waits',async()=>{
 const limiter=createDirectRateLimiter({globalSpeedBps:0}),task=limiter.createTask(0)
 await task.take(1024*1024)
 assert.equal(limiter.snapshot().waiting,0)
 task.close();limiter.close()
})

test('task rate has a bounded initial burst and enforces real elapsed byte pacing',async()=>{
 const limiter=createDirectRateLimiter(),task=limiter.createTask(64*1024),start=performance.now()
 await task.take(16*1024)
 assert.ok(performance.now()-start>=180,'16KiB should take about250ms less its bounded100ms burst')
 task.close();limiter.close()
})

test('shared global rate applies across simultaneous tasks and their segment waiters',async()=>{
 const limiter=createDirectRateLimiter({globalSpeedBps:64*1024}),a=limiter.createTask(0),b=limiter.createTask(0),start=performance.now()
 await Promise.all([a.take(8192),a.take(8192),b.take(8192),b.take(8192)])
 assert.ok(performance.now()-start>=350,'32KiB aggregate should not receive a full per-task global bucket')
 assert.equal(limiter.snapshot().waiting,0)
 a.close();b.close();limiter.close()
})

test('rate waits cancel promptly and engine close drains every outstanding task',async()=>{
 const limiter=createDirectRateLimiter({globalSpeedBps:1}),a=limiter.createTask(0),b=limiter.createTask(0)
 const controller=new AbortController()
 const first=a.take(1000,{signal:controller.signal}),second=b.take(1000)
 const rejectedA=assert.rejects(first,error=>error.code==='E_CANCELLED'),rejectedB=assert.rejects(second,error=>error.code==='E_CANCELLED')
 controller.abort();limiter.close();await Promise.all([rejectedA,rejectedB])
 assert.equal(limiter.snapshot().waiting,0)
})

test('rate input validation rejects negative fractional nonfinite and over-limit values',()=>{
 for(const value of [-1,0.5,Infinity,NaN,2**31])assert.throws(()=>createDirectRateLimiter({globalSpeedBps:value}),error=>error.code==='E_TARGET')
 const limiter=createDirectRateLimiter()
 assert.throws(()=>limiter.createTask(-2),error=>error.code==='E_TARGET')
 limiter.close()
})

test('a slow task budget does not reserve global tokens needed by an eligible faster task',async()=>{
 const {performance}=await import('node:perf_hooks')
 const limiter=createDirectRateLimiter({globalSpeedBps:65536}),slow=limiter.createTask(1),fast=limiter.createTask(0)
 const controller=new AbortController()
 const pending=slow.take(2,{signal:controller.signal}),rejected=assert.rejects(pending,error=>error.code==='E_CANCELLED')
 const start=performance.now();await fast.take(16384)
 assert.ok(performance.now()-start<600)
 controller.abort();await rejected;slow.close();fast.close();limiter.close()
})

test('mixed task rates cannot starve a larger global byte quantum',async t=>{
 t.mock.timers.enable({apis:['setTimeout']})
 let at=0
 const limiter=createDirectRateLimiter({globalSpeedBps:1000,now:()=>at})
 const tasks=[limiter.createTask(0),limiter.createTask(500),limiter.createTask(500)],totals=[0,0,0]
 const flows=tasks.map((task,index)=>(async()=>{
  try{while(true){await task.take(task.chunkSize);totals[index]+=task.chunkSize}}
  catch(error){if(error.code!=='E_CANCELLED')throw error}
 })())
 try{
  await Promise.resolve();await Promise.resolve()
  for(at=1;at<=1000;at++){t.mock.timers.tick(1);await Promise.resolve();await Promise.resolve()}
  assert.ok(totals[0]>=250,`unlimited task must progress beyond its initial burst: ${totals}`)
  assert.ok(totals[1]>=150&&totals[2]>=150,`both smaller task budgets must also progress: ${totals}`)
  assert.ok(totals.reduce((sum,n)=>sum+n,0)<=1051,'aggregate must respect the global budget and initial burst')
 }finally{limiter.close();await Promise.all(flows);t.mock.timers.reset()}
})

test('a multi-quantum request yields its turn to another eligible waiter',async t=>{
 t.mock.timers.enable({apis:['setTimeout']})
 let at=0,smallDone=false
 const limiter=createDirectRateLimiter({globalSpeedBps:1000,now:()=>at}),large=limiter.createTask(),small=limiter.createTask()
 const long=large.take(500).catch(error=>{if(error.code!=='E_CANCELLED')throw error})
 const short=small.take(50).then(()=>{smallDone=true})
 try{
  for(at=1;at<=150;at++){t.mock.timers.tick(1);await Promise.resolve();await Promise.resolve()}
  assert.equal(smallDone,true,'large single take() must not monopolize the byte bucket')
  await short
 }finally{limiter.close();await long;t.mock.timers.reset()}
})
