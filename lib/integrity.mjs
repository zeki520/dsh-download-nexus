import { createHash, timingSafeEqual } from 'node:crypto'
import { ConductorError } from './errors.mjs'

export function normalizeExpectedSha256(value) {
  if (value === undefined) return ''
  if (typeof value !== 'string' || value.length !== 64 || !/^[A-Fa-f0-9]{64}$/.test(value)) {
    throw new ConductorError('E_TARGET', 'expected_sha256 必须是完整的 64 位十六进制 SHA-256')
  }
  return value.toLowerCase()
}
function checkCancelled(signal) {
  if (signal?.aborted) throw new ConductorError('E_CANCELLED', '文件校验已取消')
}
export async function verifySha256({ fileHandle, expectedSha256, signal } = {}) {
  const expected = normalizeExpectedSha256(expectedSha256)
  checkCancelled(signal)
  const hash = createHash('sha256'), buffer = Buffer.allocUnsafe(64 * 1024)
  let bytes = 0
  for (;;) {
    checkCancelled(signal)
    const { bytesRead } = await fileHandle.read(buffer, 0, buffer.length, bytes)
    checkCancelled(signal)
    if (!Number.isSafeInteger(bytesRead) || bytesRead < 0 || bytesRead > buffer.length || !Number.isSafeInteger(bytes + bytesRead)) {
      throw new ConductorError('E_IO', '文件校验读取长度异常')
    }
    if (bytesRead === 0) break
    hash.update(buffer.subarray(0, bytesRead))
    bytes += bytesRead
  }
  const sha256 = hash.digest('hex')
  if (expected && !timingSafeEqual(Buffer.from(expected, 'hex'), Buffer.from(sha256, 'hex'))) {
    throw new ConductorError('E_HASH_MISMATCH', 'SHA-256 文件校验不匹配；未发布最终文件')
  }
  checkCancelled(signal)
  return { sha256, bytes }
}
