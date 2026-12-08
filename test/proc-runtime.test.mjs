import test from 'node:test'
import assert from 'node:assert/strict'
import { setTimeout as delay } from 'node:timers/promises'
import { runProc } from '../engines/proc.mjs'

function exists(pid) { try { process.kill(pid, 0); return true } catch { return false } }

test('runProc reports final progress even without a trailing newline', async () => {
  const lines = []
  const result = await runProc({ command: process.execPath, args: ['-e', 'process.stdout.write("last progress")'], onStdoutLine: line => lines.push(line) })
  assert.equal(result.stdout, 'last progress')
  assert.deepEqual(lines, ['last progress'])
})

test('runProc cancellation resolves only after the actual process has closed', async () => {
  const controller = new AbortController()
  let pid
  let closed = false
  let startedResolve
  const started = new Promise(resolve => { startedResolve = resolve })
  const pending = runProc({ command: process.execPath, args: ['-e', 'console.log(process.pid); setInterval(() => {}, 1000)'], signal: controller.signal,
    onSpawn(child) { child.once('close', () => { closed = true }) },
    onStdoutLine(line) { pid = Number(line); startedResolve() },
  })
  try {
    await started
    assert.equal(exists(pid), true)
    controller.abort()
    await assert.rejects(pending, e => e.code === 'E_CANCELLED')
    assert.equal(closed, true, 'cancellation must wait for child close rather than taskkill timeout')
    assert.equal(exists(pid), false)
  } finally { controller.abort(); await pending.catch(() => {}); if (pid && exists(pid)) process.kill(pid) }
})

test('pre-aborted runProc never starts a child process', async () => {
  const controller = new AbortController()
  controller.abort()
  let spawned = false
  await assert.rejects(runProc({ command: process.execPath, args: ['-e', 'setInterval(() => {}, 1000)'], signal: controller.signal, onSpawn() { spawned = true } }), e => e.code === 'E_CANCELLED')
  await delay(5)
  assert.equal(spawned, false)
})
