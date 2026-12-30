import { ConductorError } from './errors.mjs'

// Each worker owns an exclusive interval of block indices. A worker that
// finishes early steals half of another worker's unstarted tail. Never split
// the block currently being written, even while an await is in progress.
const UNIT = 512 * 1024
export async function adaptiveRanges({ entity, checkpoint, count, minSegmentBytes, part, signal, open, onProgress, retry }) {
  const blocks = await checkpoint.blocks(entity)
  const total = entity.total, n = Math.ceil(total / UNIT)
  const size = i => Math.min(UNIT,total - i * UNIT)
  const lengths = new Uint32Array(n)
  const group = new AbortController()
  const stop = AbortSignal.any([signal || new AbortController().signal, group.signal])
  let bytes = 0, wireBytes = 0, failure
  const report = () => onProgress({ bytes, total, wireBytes })
  for (let i=0; i<n; i++) {
    stop.throwIfAborted()
    if (!blocks.has(i)) continue
    const data = await blocks.load(i)
    if (data.length > size(i)) throw new ConductorError('E_CHECKPOINT','续传块长度不匹配')
    bytes += lengths[i] = data.length
  }
  report()
  const jobs = []
  const width = Math.min(n,count)
  for (let i=0; i<width; i++) jobs.push({ i: Math.floor(i*n/width), end: Math.floor((i+1)*n/width) })
  const min = Math.max(1, Math.ceil(minSegmentBytes / UNIT))
  function steal(job) {
    let donor
    for (const x of jobs) {
      const remaining = x.end - x.i - 1
      if (remaining >= min*2 && (!donor || remaining > donor.end-donor.i-1)) donor = x
    }
    if (!donor) return false
    job.end = donor.end
    job.i = donor.end -= Math.floor((donor.end-donor.i-1)/2)
    return true
  }
  async function worker(job) {
    let attempt = 1, waitedMs = 0
    for (;;) {
      stop.throwIfAborted()
      while (job.i < job.end && lengths[job.i] === size(job.i)) job.i++
      if (job.i >= job.end) { if (steal(job)) continue; return }
      let limit = job.i+1
      while (limit < job.end && lengths[limit] === 0) limit++
      const from = job.i * UNIT + lengths[job.i], to = Math.min(total,limit*UNIT)-1
      let stream, buf, filled = 0
      async function persist() {
        if (!buf || !filled) return
        await blocks.save(job.i,buf.subarray(0,filled))
        lengths[job.i] = filled
        if (filled === size(job.i)) job.i++
        buf = null; filled = 0
      }
      try {
        stream = await open(from,to,stop)
        for await (const chunk of stream) {
          stop.throwIfAborted()
          wireBytes += chunk.length
          if (wireBytes > total*3) throw new ConductorError('E_RANGE','分段传输超出重试预算')
          let offset = 0
          while (offset < chunk.length && job.i < job.end) {
            if (job.i >= limit) throw new ConductorError('E_RANGE','分段响应过长')
            if (!buf) {
              buf = Buffer.allocUnsafe(size(job.i))
              filled = lengths[job.i]
              if (filled) (await blocks.load(job.i)).copy(buf)
            }
            const len = Math.min(buf.length-filled,chunk.length-offset)
            chunk.copy(buf,filled,offset,offset+len)
            filled += len; offset += len; bytes += len
            if (filled === buf.length) await persist()
            report()
          }
          if (job.end < limit && job.i === job.end) break
          if (offset < chunk.length) throw new ConductorError('E_RANGE','分段响应越界')
        }
        if (job.i < Math.min(limit,job.end)) throw new ConductorError('E_RANGE','分段传输提前结束')
        attempt = 1; waitedMs = 0
      } catch (error) {
        await persist()
        stop.throwIfAborted()
        waitedMs += await retry(error,attempt++,waitedMs,stop)
      } finally { await stream?.return?.() }
    }
  }
  await Promise.allSettled(jobs.map(job => worker(job).catch(e => { failure ||= e; group.abort() })))
  if (failure) throw failure
  if (bytes !== total) throw new ConductorError('E_RANGE','下载区间未完整覆盖')
  for (let i=0; i<n; i++) {
    stop.throwIfAborted()
    const data = await blocks.load(i)
    if (data.length !== size(i)) throw new ConductorError('E_CHECKPOINT','续传块不完整')
    await part.write(data)
  }
}
