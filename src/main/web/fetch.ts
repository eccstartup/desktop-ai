import { getSettings } from '../store'
import { webCache, WebCache } from './cache'
import { getWebProvider } from './search'
import type { WebFetchResult, WebProvider } from './provider'

export const FETCH_CACHE_TTL = 30 * 60_000

export function validateUrl(input: string): string | null {
  if (typeof input !== 'string' || !input.trim()) return 'url 不能为空'
  if (input.length > 8192) return 'url 太长（最多 8192 字符）'
  let u: URL
  try {
    u = new URL(input)
  } catch {
    return 'url 格式不正确'
  }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') return '只支持 http/https 链接'
  if (!u.hostname) return 'url 必须带 host'
  if (u.username || u.password) return 'url 不能包含用户名或密码'
  return null
}

export async function executeFetch(
  input: { url: string; maxChars?: number },
  opts: { bypassCache?: boolean; provider?: WebProvider; cache?: WebCache } = {}
): Promise<WebFetchResult> {
  const bad = validateUrl(input.url)
  if (bad) throw new Error(bad)
  const settings = getSettings()
  const url = input.url.trim()
  const maxChars = Math.min(
    100_000,
    Math.max(500, input.maxChars ?? settings.web.fetchMaxChars ?? 12_000)
  )
  const cache = opts.cache ?? webCache
  if (!opts.bypassCache) {
    const cached = cache.get<WebFetchResult>(`fetch:${url}:${maxChars}`)
    if (cached) return { ...cached, cached: true }
  }
  const provider = opts.provider ?? getWebProvider('fetch')
  const res = await provider.fetch(url)
  const content = res.content ?? ''
  const truncated = content.length > maxChars
  const result: WebFetchResult = {
    url,
    title: res.title ?? '',
    content: truncated ? content.slice(0, maxChars) : content,
    truncated,
    fetchedAt: Date.now()
  }
  cache.set(`fetch:${url}:${maxChars}`, result, settings.web.cacheTtlMs ? settings.web.cacheTtlMs * 3 : FETCH_CACHE_TTL)
  return result
}
