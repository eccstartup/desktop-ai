import type { WebProvider, WebSearchRequest, WebSearchResult } from './provider'
import { WebError } from './provider'

function asRecord(v: unknown): Record<string, unknown> {
  return v && typeof v === 'object' ? (v as Record<string, unknown>) : {}
}

function pick(...vals: unknown[]): unknown {
  for (const v of vals) if (v !== undefined && v !== null) return v
  return undefined
}

function mapResult(raw: unknown, index: number): WebSearchResult {
  const r = asRecord(raw)
  return {
    id: index + 1,
    title: String(pick(r['title'], r['name']) ?? ''),
    url: String(pick(r['url'], r['link']) ?? ''),
    snippet: String(pick(r['snippet'], r['summary']) ?? ''),
    summary: String(pick(r['summary'], r['snippet']) ?? ''),
    content: r['content'] !== undefined ? String(r['content']) : undefined,
    date: r['date'] !== undefined ? String(r['date']) : r['published_date'] !== undefined ? String(r['published_date']) : undefined,
    siteName:
      r['site_name'] !== undefined
        ? String(r['site_name'])
        : r['siteName'] !== undefined
          ? String(r['siteName'])
          : undefined,
    authority: typeof r['authority'] === 'number' ? r['authority'] : undefined,
    rerankScore: typeof r['rerank_score'] === 'number' ? r['rerank_score'] : undefined
  }
}

const RETRYABLE = new Set([408, 429])

async function readError(res: Response): Promise<WebError> {
  let detail = ''
  try {
    const text = await res.text()
    const json = JSON.parse(text) as { error?: { message?: string }; message?: string }
    detail = json.error?.message ?? json.message ?? text.slice(0, 300)
  } catch {
    /* ignore */
  }
  return new WebError(res.status, detail || res.statusText, RETRYABLE.has(res.status) || (res.status >= 500 && res.status < 600))
}

async function request(
  baseUrl: string,
  apiKey: string,
  path: string,
  body: unknown,
  retry = 2,
  headers?: Record<string, string>
): Promise<unknown> {
  const url = `${baseUrl.replace(/\/+$/, '')}${path}`
  let last: unknown
  for (let attempt = 0; attempt <= retry; attempt++) {
    try {
      const res = await fetch(url, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...(headers ?? { Authorization: `Bearer ${apiKey}` })
        },
        body: JSON.stringify(body)
      })
      if (!res.ok) {
        const err = await readError(res)
        if (!err.retryable || attempt === retry) throw err
        last = err
      } else {
        const text = await res.text()
        try {
          return JSON.parse(text) as unknown
        } catch {
          throw new WebError(500, '联网接口返回了无法解析的内容', false)
        }
      }
    } catch (err) {
      if (err instanceof WebError && !err.retryable) throw err
      last = err
      if (attempt === retry) throw err
    }
    await new Promise((r) => setTimeout(r, 400 * Math.pow(2, attempt)))
  }
  throw last instanceof Error ? last : new WebError(500, '联网请求失败', false)
}

export class DeepSeekWebProvider implements WebProvider {
  constructor(
    private config: () => {
      baseUrl: string
      apiKey: string
      searchPath?: string
      fetchPath?: string
      headers?: Record<string, string>
      requiresApiKey?: boolean
    }
  ) {}

  async search(req: WebSearchRequest): Promise<WebSearchResult[]> {
    const { baseUrl, apiKey, headers, requiresApiKey } = this.config()
    if (requiresApiKey !== false && !apiKey.trim()) throw new WebError(401, '没有模型服务 API Key')
    const payload: Record<string, unknown> = {
      query: req.query,
      count: req.count ?? 5
    }
    if (req.oriQuestion) payload['ori_question'] = req.oriQuestion
    if (req.includeContent) payload['need_content'] = true
    const json = asRecord(
      await request(baseUrl, apiKey, this.config().searchPath ?? '/v1/tools/search', payload, 2, headers)
    )
    const data = asRecord(json['data'])
    const list = (pick(json['results'], data['results'], json['data'], json['items']) as unknown[]) ?? []
    if (!Array.isArray(list)) return []
    return list.map(mapResult)
  }

  async fetch(url: string): Promise<{ title: string; content: string }> {
    const { baseUrl, apiKey, headers, requiresApiKey } = this.config()
    if (requiresApiKey !== false && !apiKey.trim()) throw new WebError(401, '没有模型服务 API Key')
    const json = asRecord(
      await request(baseUrl, apiKey, this.config().fetchPath ?? '/v1/tools/fetch', { url }, 2, headers)
    )
    const data = asRecord(json['data'])
    return {
      title: String(pick(json['title'], data['title']) ?? ''),
      content: String(pick(json['content'], data['content'], data['markdown']) ?? '')
    }
  }
}
