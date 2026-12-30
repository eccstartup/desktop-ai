/**
 * 远程扩展更新源：只读取签名发布清单及其列出的文件，不执行归档解压。
 *
 * 远程源必须使用 HTTPS（本机回环地址允许 HTTP，供本地静态源 / 测试使用），
 * 请求不跟随重定向，所有文件必须与发布清单同源。发布清单必须先由受信任的
 * Ed25519 公钥验签，之后才下载文件；下载后再按清单逐文件校验大小与 sha256。
 */

import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { isSafeExtensionPath } from '../../../vendor/zhiliao-core/src/extensions/types'
import {
  EXTENSION_RELEASE_FILE,
  parseExtensionReleaseText,
  verifyExtensionReleaseDescriptor,
  type ExtensionRelease
} from './release'

const MAX_RELEASE_BYTES = 1024 * 1024
const FETCH_TIMEOUT_MS = 15_000

export interface ExtensionRemoteRelease {
  url: string
  release: ExtensionRelease
  keyId: string
  publisher?: string
}

function isLoopbackHost(hostname: string): boolean {
  return hostname === 'localhost' || hostname === '127.0.0.1' || hostname === '::1' || hostname === '[::1]'
}

export function validateExtensionRemoteReleaseUrl(
  raw: string
): { ok: true; url: URL } | { ok: false; error: string } {
  let url: URL
  try {
    url = new URL(raw.trim())
  } catch {
    return { ok: false, error: '更新源不是合法 URL' }
  }
  if (url.username || url.password) return { ok: false, error: '更新源 URL 不能包含用户名或密码' }
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && isLoopbackHost(url.hostname))) {
    return { ok: false, error: '远程更新源必须使用 HTTPS（仅本机回环地址可用 HTTP）' }
  }
  if (url.search || url.hash) return { ok: false, error: '更新源 URL 不能带查询参数或片段' }
  if (!url.pathname.endsWith(`/${EXTENSION_RELEASE_FILE}`)) {
    return { ok: false, error: `更新源应指向签名发布清单（以 /${EXTENSION_RELEASE_FILE} 结尾）` }
  }
  return { ok: true, url }
}

async function readBounded(
  response: Response,
  maxBytes: number
): Promise<{ ok: true; bytes: Buffer } | { ok: false; error: string }> {
  const declared = Number(response.headers.get('content-length') ?? '')
  if (Number.isFinite(declared) && declared > maxBytes) {
    return { ok: false, error: `响应超过大小上限 ${maxBytes} 字节` }
  }
  if (!response.body) {
    const bytes = Buffer.from(await response.arrayBuffer())
    if (bytes.length > maxBytes) return { ok: false, error: `响应超过大小上限 ${maxBytes} 字节` }
    return { ok: true, bytes }
  }
  const reader = response.body.getReader()
  const chunks: Buffer[] = []
  let total = 0
  try {
    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      total += value.byteLength
      if (total > maxBytes) {
        await reader.cancel().catch(() => undefined)
        return { ok: false, error: `响应超过大小上限 ${maxBytes} 字节` }
      }
      chunks.push(Buffer.from(value))
    }
  } catch (err) {
    return {
      ok: false,
      error: `读取更新源失败：${err instanceof Error ? err.message : String(err)}`
    }
  } finally {
    reader.releaseLock()
  }
  return { ok: true, bytes: Buffer.concat(chunks, total) }
}

async function fetchBytes(
  url: string,
  maxBytes: number,
  fetchImpl: typeof fetch
): Promise<{ ok: true; bytes: Buffer } | { ok: false; error: string }> {
  let response: Response
  try {
    response = await fetchImpl(url, {
      method: 'GET',
      redirect: 'error',
      headers: { Accept: 'application/json' },
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS)
    })
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err)
    return { ok: false, error: `请求更新源失败：${message}` }
  }
  if (!response.ok) {
    await response.body?.cancel().catch(() => undefined)
    return { ok: false, error: `更新源返回 HTTP ${response.status}` }
  }
  return readBounded(response, maxBytes)
}

/** 读取并验签远程发布清单；此时还没有下载任何扩展文件。 */
export async function fetchExtensionRemoteRelease(
  rawUrl: string,
  options: { fetchImpl?: typeof fetch } = {}
): Promise<
  | { ok: true; candidate: ExtensionRemoteRelease }
  | { ok: false; error: string }
> {
  const validated = validateExtensionRemoteReleaseUrl(rawUrl)
  if (!validated.ok) return { ok: false, error: validated.error }
  const fetched = await fetchBytes(
    validated.url.toString(),
    MAX_RELEASE_BYTES,
    options.fetchImpl ?? globalThis.fetch
  )
  if (!fetched.ok) return fetched
  const parsed = parseExtensionReleaseText(fetched.bytes.toString('utf8'))
  if (!parsed.ok || !parsed.release) {
    return { ok: false, error: parsed.errors.join('；') || '发布清单无效' }
  }
  const verified = verifyExtensionReleaseDescriptor(parsed.release)
  if (verified.status !== 'verified' || !verified.release) {
    return {
      ok: false,
      error: verified.errors.join('；') || '远程更新源必须提供受信任的发布签名'
    }
  }
  return {
    ok: true,
    candidate: {
      url: validated.url.toString(),
      release: verified.release,
      keyId: verified.release.signature.keyId,
      ...(verified.publisher ? { publisher: verified.publisher } : {})
    }
  }
}

/** 按已验证的发布清单下载文件到空目录；返回后仍需重新做目录级验签。 */
export async function downloadExtensionRemoteRelease(
  candidate: ExtensionRemoteRelease,
  targetDirectory: string,
  options: { fetchImpl?: typeof fetch } = {}
): Promise<{ ok: boolean; error?: string }> {
  const base = new URL(candidate.url)
  const target = path.resolve(targetDirectory)
  fs.mkdirSync(target, { recursive: true, mode: 0o700 })
  const fetchImpl = options.fetchImpl ?? globalThis.fetch
  const files = candidate.release.files
  let next = 0
  let failure: string | undefined
  const worker = async (): Promise<void> => {
    while (!failure) {
      const index = next
      next += 1
      const file = files[index]
      if (!file) return
      if (!isSafeExtensionPath(file.path)) {
        failure = `发布清单包含不安全路径：${file.path}`
        return
      }
      let fileUrl: URL
      try {
        const encoded = file.path.split('/').map(encodeURIComponent).join('/')
        fileUrl = new URL(encoded, base)
      } catch {
        failure = `无法为文件生成下载地址：${file.path}`
        return
      }
      if (fileUrl.origin !== base.origin) {
        failure = `发布清单文件与更新源不同源：${file.path}`
        return
      }
      const fetched = await fetchBytes(fileUrl.toString(), file.size, fetchImpl)
      if (!fetched.ok) {
        failure = `${file.path}：${fetched.error}`
        return
      }
      if (fetched.bytes.length !== file.size) {
        failure = `${file.path}：下载大小与发布清单不符`
        return
      }
      const digest = crypto.createHash('sha256').update(fetched.bytes).digest('hex')
      if (digest !== file.sha256) {
        failure = `${file.path}：下载文件 sha256 与发布清单不符`
        return
      }
      const absolute = path.resolve(target, file.path)
      if (absolute !== target && !absolute.startsWith(target + path.sep)) {
        failure = `发布清单文件越出下载目录：${file.path}`
        return
      }
      try {
        fs.mkdirSync(path.dirname(absolute), { recursive: true, mode: 0o700 })
        fs.writeFileSync(absolute, fetched.bytes, { mode: 0o600 })
      } catch (err) {
        failure = `写入下载文件失败：${err instanceof Error ? err.message : String(err)}`
        return
      }
    }
  }
  await Promise.all(
    Array.from({ length: Math.min(4, files.length) }, () => worker())
  )
  if (failure) return { ok: false, error: failure }
  try {
    fs.writeFileSync(
      path.join(target, EXTENSION_RELEASE_FILE),
      `${JSON.stringify(candidate.release, null, 2)}\n`,
      { mode: 0o600 }
    )
  } catch (err) {
    return { ok: false, error: `写入发布清单失败：${err instanceof Error ? err.message : String(err)}` }
  }
  return { ok: true }
}
