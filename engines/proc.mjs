import { spawn } from 'node:child_process'
import path from 'node:path'
import { ConductorError } from '../lib/errors.mjs'

const MAX_CAPTURE = 1024 * 1024
function capture(state, chunk) { state.text = (state.text + chunk.toString('utf8')).slice(-MAX_CAPTURE) }

async function killTree(child) {
  if (!child?.pid || child.exitCode !== null || child.signalCode !== null) return
  if (process.platform === 'win32') {
    const command = path.join(process.env.SystemRoot || 'C:\Windows', 'System32', 'taskkill.exe')
    await new Promise(resolve => {
      const killer = spawn(command, ['/pid', String(child.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' })
      const timer = setTimeout(() => { try { child.kill('SIGKILL') } catch {} resolve() }, 2000)
      const done = () => { clearTimeout(timer); resolve() }
      killer.once('close', done)
      killer.once('error', done)
    })
    return
  }
  const send = signal => { try { process.kill(-child.pid, signal) } catch { try { child.kill(signal) } catch {} } }
  send('SIGTERM')
  await new Promise(resolve => { const timer = setTimeout(resolve, 500); timer.unref?.(); child.once('close', () => { clearTimeout(timer); resolve() }) })
  if (child.exitCode === null && child.signalCode === null) send('SIGKILL')
}

/** Rejection on abort/timeout is delayed until the actual child's close event. */
export function runProc({ command, args = [], env, cwd, signal, timeoutMs = 120000, onStderrLine, onStdoutLine, onSpawn }) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) { reject(new ConductorError('E_CANCELLED', '下载已取消')); return }
    if (!command || typeof command !== 'string') { reject(new ConductorError('E_ENGINE_UNAVAILABLE', '缺少可执行文件路径')); return }
    let child
    try {
      child = spawn(command, args, { cwd, env: env || process.env, windowsHide: true, shell: false, detached: process.platform !== 'win32', stdio: ['ignore', 'pipe', 'pipe'] })
    } catch (error) { reject(new ConductorError('E_ENGINE_UNAVAILABLE', '无法启动 ' + command + '：' + error.message, { cause: error })); return }
    const stdout = { text: '' }; const stderr = { text: '' }
    let outBuffer = ''; let errBuffer = ''; let timer; let pendingError; let settled = false
    function fail(error) {
      if (settled || pendingError) return
      pendingError = error
      clearTimeout(timer)
      void killTree(child).catch(() => {})
    }
    const abort = () => fail(new ConductorError('E_CANCELLED', '下载已取消'))
    function emit(callback, line) { if (line.trim() && typeof callback === 'function') { try { callback(line) } catch (error) { fail(error) } } }
    child.stdout.on('data', chunk => {
      capture(stdout, chunk)
      const lines = (outBuffer + chunk.toString('utf8')).split(/\r?\n/)
      outBuffer = (lines.pop() || '').slice(-MAX_CAPTURE)
      for (const line of lines) emit(onStdoutLine, line)
    })
    child.stderr.on('data', chunk => {
      capture(stderr, chunk)
      const lines = (errBuffer + chunk.toString('utf8')).split(/\r?\n/)
      errBuffer = (lines.pop() || '').slice(-MAX_CAPTURE)
      for (const line of lines) emit(onStderrLine, line)
    })
    child.once('error', error => fail(new ConductorError('E_ENGINE_UNAVAILABLE', '无法启动 ' + command + '：' + error.message, { cause: error })))
    child.once('close', (code, signalName) => {
      emit(onStdoutLine, outBuffer); emit(onStderrLine, errBuffer)
      settled = true
      clearTimeout(timer)
      signal?.removeEventListener('abort', abort)
      if (pendingError) { reject(pendingError); return }
      if (code === 0) { resolve({ code, stdout: stdout.text, stderr: stderr.text }); return }
      const tail = stderr.text.trim().split(/\r?\n/).slice(-5).join('\n')
      reject(new ConductorError('E_ENGINE_REJECTED', command + ' 退出码 ' + (code ?? signalName), { info: { tail } }))
    })
    if (Number.isFinite(timeoutMs) && timeoutMs > 0) timer = setTimeout(() => fail(new ConductorError('E_IO', command + ' 超时（' + timeoutMs + 'ms）')), timeoutMs)
    signal?.addEventListener('abort', abort, { once: true })
    if (signal?.aborted) abort()
    if (typeof onSpawn === 'function') { try { onSpawn(child) } catch (error) { fail(error) } }
  })
}
