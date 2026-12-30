import test from 'node:test'
import assert from 'node:assert/strict'
import { createConnectionQuota } from '../lib/direct-quota.mjs'
const delay = ms => new Promise(resolve => setTimeout(resolve, ms))

test('global and per-host budgets release idempotently and do not block an eligible different host', async () => {
  const q = createConnectionQuota({ globalLimit: 2, hostLimit: 1 })
  const a = await q.acquire('https://a.example/file')
  let granted = false
  const waiting = q.acquire('https://a.example/other').then(release => { granted = true; return release })
  const b = await q.acquire('https://b.example/file')
  assert.equal(granted, false)
  assert.equal(q.snapshot().active, 2)
  b(); b(); a()
  const second = await waiting
  assert.equal(granted, true)
  second()
  assert.equal(q.snapshot().active, 0)
  q.close()
})

test('429 cooldown shrinks one host and its queued request never owns a global permit', async () => {
  const q = createConnectionQuota({ globalLimit: 1, hostLimit: 4, cooldownMs: 50 })
  q.onLimited('https://a.example/file', '0')
  const controller = new AbortController()
  const waiting = q.acquire('https://a.example/file', { signal: controller.signal })
  const rejected = assert.rejects(waiting, error => error.code === 'E_CANCELLED')
  const release = await q.acquire('https://b.example/file')
  assert.equal(q.snapshot().active, 1)
  assert.equal(q.snapshot().hosts.find(x => x.host === 'a.example').limit, 2)
  controller.abort(); release(); await rejected
  q.close()
})

test('queued acquisition can be cancelled without retaining queue entries or listeners', async () => {
  const q = createConnectionQuota({ globalLimit: 1, hostLimit: 1 })
  const release = await q.acquire('https://a.example/file')
  const controller = new AbortController()
  const pending = q.acquire('https://b.example/file', { signal: controller.signal })
  const rejected = assert.rejects(pending, error => error.code === 'E_CANCELLED')
  controller.abort(); await rejected
  assert.equal(q.snapshot().waiting, 0)
  release(); q.close()
})

test('Retry-After exceeding bounded queue budget exits promptly without violating server delay', async () => {
  const q = createConnectionQuota({ maxWaitMs: 100, cooldownMs: 5 })
  q.onLimited('https://a.example/file', '999999')
  await assert.rejects(q.acquire('https://a.example/file'), error => error.code === 'E_RATE_LIMIT')
  assert.equal(q.snapshot().active, 0)
  q.close()
})

test('successful traffic gradually restores host concurrency and shutdown rejects pending work', async () => {
  let clock = 1000
  const q = createConnectionQuota({ now: () => clock, globalLimit: 1, hostLimit: 4, cooldownMs: 5, recoverAfterMs: 20 })
  q.onLimited('https://a.example/file', '0'); clock += 25
  q.onSuccess('https://a.example/file')
  assert.equal(q.snapshot().hosts.find(x => x.host === 'a.example').limit, 3)
  const release = await q.acquire('https://a.example/file')
  const pending = q.acquire('https://b.example/file')
  const rejected = assert.rejects(pending, error => error.code === 'E_CANCELLED')
  q.close(); await rejected; release()
  assert.equal(q.snapshot().active, 0)
})

test('healthy connection saturation can wait beyond the short cooldown budget without losing queued work',async()=>{
 let clock=1000
 const q=createConnectionQuota({globalLimit:1,hostLimit:1,now:()=>clock,maxWaitMs:100})
 const first=await q.acquire('https://a.example/file')
 const waiting=q.acquire('https://a.example/long-download')
 const outcome=waiting.then(release=>({release}),error=>({error}))
 clock+=1000;first()
 const result=await outcome
 assert.equal(result.error,undefined)
 result.release();assert.equal(q.snapshot().active,0);q.close()
})
