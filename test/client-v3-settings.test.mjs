import test from 'node:test'
import assert from 'node:assert/strict'
import { loadClientModule } from './client-loader.mjs'
test('v3 Direct settings validate real integer budgets and coerce segment units',()=>{
 const {__test:t}=loadClientModule()
 assert.equal(t.coerceField('directConnections','4'),4)
 assert.equal(t.coerceField('directMinSegmentBytes','2'),2097152)
 assert.equal(t.coerceField('directGlobalSpeedBps','0'),0)
 assert.equal(t.coerceField('directGlobalSpeedBps','1.5'),1572864)
 assert.equal(t.coerceField('directGlobalSpeedBps','-1'),undefined)
 assert.equal(t.coerceField('directGlobalSpeedBps','1025'),undefined)
 const base={defaultSaveDir:'C:/downloads',connections:4,maxBytes:1073741824,requestTimeoutMs:30000,pollMs:500,maxWaitSeconds:60}
 assert.equal(t.validateDraft({...base,directConnections:1.2}).directConnections,'需要范围内的整数')
 assert.equal(t.validateDraft({...base,httpHostConnections:17}).httpHostConnections,'需要范围内的整数')
 assert.equal(t.validateDraft({...base,directGlobalSpeedBps:-1}).directGlobalSpeedBps,'需要范围内的整数')
 assert.equal(t.validateDraft({...base,directGlobalSpeedBps:0}).directGlobalSpeedBps,undefined)
 assert.equal(t.validateDraft({...base,directConnections:4,httpGlobalConnections:16,httpHostConnections:6,directParallelThresholdBytes:8388608,directMinSegmentBytes:2097152}).directConnections,undefined)
})
