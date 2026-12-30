import fs from 'node:fs/promises'
import path from 'node:path'
import http from 'node:http'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { randomUUID, createHash } from 'node:crypto'
import { pipeline } from 'node:stream/promises'
import { Transform } from 'node:stream'
import { openResponse, stopResponse, normalizeHeaders } from '../lib/http.mjs'
import { assertLocalProxy } from '../lib/net-policy.mjs'
import { assertSafeFilename, filenameFromDisposition, filenameFromUrl } from '../lib/paths.mjs'
import { openDirectPart } from '../lib/direct-part.mjs'
import { detectInstalledViaRegistry } from '../lib/provisioning/detect.mjs'
import { ConductorError } from '../lib/errors.mjs'

async function executable(env) {
  const name = process.platform === 'win32' ? 'aria2c.exe' : 'aria2c'
  const candidates = (env.PATH || env.Path || '').split(path.delimiter).filter(x => path.isAbsolute(x)).map(x => path.join(x,name))
  if (env.DSH_ARIA2C_PATH) candidates.unshift(env.DSH_ARIA2C_PATH)
  async function find(list) {
    for (const file of list) {
      if (!path.isAbsolute(file) || path.basename(file).toLowerCase() !== name || /^[/\\]{2}/.test(file)) continue
      try { if ((await fs.lstat(file)).isFile()) return file } catch {}
    }
  }
  const located = await find(candidates)
  if (located || process.platform !== 'win32') return located
  const installed = await detectInstalledViaRegistry({ env })
  return find(installed.filter(x => x.path).map(x => path.join(path.dirname(x.path),'resources','extra','win32',process.arch,name)))
}

// The one-shot client gets only a random local URL. Upstream redirects,
// credentials, DNS pinning and byte limits stay inside the host's HTTP layer.
export function createAria2Engine({ cfg, env, netPolicy }) {
  let program
  async function probe() {
    program = await executable(env)
    return { available: !!program, detail: program ? 'aria2c 已找到 · 任务结束后退出' : '未找到 aria2c，请设置 DSH_ARIA2C_PATH' }
  }
  return {
    id: 'aria2', label: 'aria2', probe,
    capabilities: { cancel: true },
    async submit({ target, filename, saveDir, headers, proxy, signal, onSpawn, onProgress, onPhase }) {
      if (!program && !(await probe()).available) throw new ConductorError('E_ENGINE_UNAVAILABLE','未找到 aria2c')
      const clean = normalizeHeaders(headers)
      if (clean.range || clean['if-range']) throw new ConductorError('E_UNSUPPORTED','aria2 仅接受完整文件请求')
      const local = new AbortController()
      const stop = signal ? AbortSignal.any([signal,local.signal]) : local.signal
      let server, part, dir, child, exited, delivery, completed = false
      const { res, finalUrl } = await openResponse({ startUrl: target.url, headers: { ...clean, 'accept-encoding':'identity' },
        proxy: typeof proxy === 'string' ? assertLocalProxy(proxy) : proxy, netPolicy, timeoutMs: cfg.requestTimeoutMs, signal: stop, strictClose: true })
      try {
        const total = res.headers['content-length'] === undefined ? null : Number(res.headers['content-length'])
        if (res.statusCode !== 200 || (total !== null && (!Number.isSafeInteger(total) || total < 0 || total > cfg.maxBytes)))
          throw new ConductorError('E_IO','上游响应不完整或文件超限')
        const name = assertSafeFilename(filename || filenameFromDisposition(res.headers['content-disposition']) || filenameFromUrl(finalUrl) || 'download', { allowExecutable:cfg.allowExecutable })
        part = await openDirectPart({saveDir,filename:name})
        if (total !== null) await part.ensureSpace(total*2)
        await part.verifyIdentity()
        dir = await fs.mkdtemp(path.join(saveDir,'.nexus-aria2-'))
        await part.verifyIdentity()
        const route = '/' + randomUUID(), digest = createHash('sha256')
        let bytes = 0
        server = http.createServer((req,out) => {
          if (req.url !== route || req.method !== 'GET' || delivery) { out.writeHead(404); out.end(); return }
          if (total !== null) out.setHeader('Content-Length',total)
          out.setHeader('Content-Type','application/octet-stream')
          delivery = pipeline(res,new Transform({ transform(chunk,_,done) {
            bytes += chunk.length
            if (bytes > cfg.maxBytes || total !== null && bytes > total) return done(new ConductorError('E_IO','aria2 下载超出限制'))
            digest.update(chunk)
            onProgress?.({ bytes,total })
            done(null,chunk)
          }}),out,{signal:stop})
          delivery.catch(() => local.abort())
        })
        server.listen(0,'127.0.0.1')
        await once(server,'listening')
        await onPhase?.('downloading')
        stop.throwIfAborted()
        const args = ['--no-conf=true','--no-netrc=true','--enable-rpc=false','--follow-torrent=false',
          '--follow-metalink=false','--auto-file-renaming=false','--allow-overwrite=false','--file-allocation=none',
          '--max-tries=1','--split=1','--quiet=true','--out=payload','--dir=.',
          'http://127.0.0.1:' + server.address().port + route]
        child = spawn(program,args,{ cwd:dir, windowsHide:true, shell:false, stdio:'ignore',
          env:{ SystemRoot:env.SystemRoot, PATH:env.PATH, NO_PROXY:'127.0.0.1', no_proxy:'127.0.0.1' } })
        exited = new Promise(resolve => { child.once('error',() => resolve(-1)); child.once('close',resolve) })
        const bootTimeout = setTimeout(() => { if (!delivery) local.abort() }, 15000)
        const cancel = () => child.kill()
        stop.addEventListener('abort',cancel,{once:true})
        onSpawn?.(child)
        const code = await exited
        clearTimeout(bootTimeout)
        stop.removeEventListener('abort',cancel)
        if (code !== 0 || !delivery) throw new ConductorError('E_IO','aria2c 未完成传输，退出码 ' + code)
        await delivery
        if (total !== null && bytes !== total) throw new ConductorError('E_IO','aria2 下载长度不符')
        await onPhase?.('verifying')
        const payload = path.join(dir,'payload'), stat = await fs.lstat(payload)
        if (!stat.isFile() || stat.nlink !== 1 || stat.size !== bytes) throw new ConductorError('E_FILE_IDENTITY','aria2 暂存文件异常')
        const handle = await fs.open(payload,'r')
        try {
          for await (const chunk of handle.createReadStream({ autoClose:false, signal:stop })) {
            if (part.size+chunk.length > bytes) throw new ConductorError('E_IO','aria2 暂存大小异常')
            await part.write(chunk)
          }
        } finally { await handle.close() }
        await part.hash({ expectedSha256: digest.digest('hex'), signal:stop })
        const finalPath = await part.publish({ signal:stop })
        completed = true
        return { nativeId:randomUUID(),task:{ status:'completed',name:path.basename(finalPath),saveDir,finalPath,bytesDone:bytes,bytesTotal:bytes,progress:100 } }
      } finally {
        local.abort()
        if (child && !completed && child.exitCode === null) child.kill()
        server?.close(); server?.closeAllConnections()
        await Promise.allSettled([exited,delivery,stopResponse(res),part?.close()])
        if (dir && (await fs.lstat(dir).catch(() => null))?.isDirectory()) {
          for (const name of ['payload','payload.aria2']) await fs.unlink(path.join(dir,name)).catch(() => {})
          await fs.rmdir(dir).catch(() => {})
        }
      }
    },
  }
}
