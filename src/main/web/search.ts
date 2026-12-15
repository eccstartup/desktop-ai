import { getSettings } from '../store'
import { resolveServiceRole } from '../config/models'
import { webCache } from './cache'
import { DeepSeekWebProvider } from './deepseek'
import type { WebProvider, WebSearchRequest, WebSearchResponse } from './provider'

export const SEARCH_CACHE_TTL = 10 * 60_000

export function validateQuery(query: string): string | null {
  const q = (query ?? '').trim()
  if (!q) return 'query 不能为空'
  if (q.length > 128) return `query 太长（${q.length} 字，最多 128 字），请缩短后重试`
  return null
}

export function validateCount(count: unknown): string | null {
  if (count === undefined) return null
  if (typeof count !== 'number' || !Number.isInteger(count) || count < 1 || count > 50) {
    return 'count 必须是 1–50 的整数'
  }
  return null
}

let providerFactory: ((role: 'search' | 'fetch') => WebProvider) | null = null

export function setWebProviderFactory(factory: (role: 'search' | 'fetch') => WebProvider): void {
  providerFactory = factory
}

export function getWebProvider(role: 'search' | 'fetch' = 'search'): WebProvider {
  if (providerFactory) return providerFactory(role)
  const svc = resolveServiceRole(role)
  return new DeepSeekWebProvider(() => ({
    baseUrl: svc.baseUrl,
    apiKey: svc.apiKey,
    headers: svc.headers,
    requiresApiKey: svc.requiresApiKey,
    searchPath: role === 'search' ? svc.path : undefined,
    fetchPath: role === 'fetch' ? svc.path : undefined
  }))
}

export async function executeSearch(
  input: WebSearchRequest,
  opts: { bypassCache?: boolean; provider?: WebProvider } = {}
): Promise<WebSearchResponse> {
  const bad = validateQuery(input.query) ?? validateCount(input.count)
  if (bad) throw new Error(bad)
  const settings = getSettings()
  const query = input.query.trim()
  const count = Math.max(1, Math.min(50, Math.round(input.count ?? settings.web.maxResults)))
  const includeContent = input.includeContent ?? settings.web.includeContent
  const key = JSON.stringify({ q: query, c: count, ic: includeContent })
  if (!opts.bypassCache) {
    const cached = webCache.get<WebSearchResponse>(key)
    if (cached) return { ...cached, query, cached: true }
  }
  const provider = opts.provider ?? getWebProvider('search')
  const results = await provider.search({
    query,
    count,
    oriQuestion: input.oriQuestion?.slice(0, 128),
    includeContent
  })
  const response: WebSearchResponse = { query, results }
  webCache.set(key, response, settings.web.cacheTtlMs || SEARCH_CACHE_TTL)
  return response
}
