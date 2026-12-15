export interface WebSearchResult {
  id: number
  title: string
  url: string
  snippet: string
  summary: string
  content?: string
  date?: string
  siteName?: string
  authority?: number
  rerankScore?: number
}

export interface WebSearchResponse {
  query: string
  results: WebSearchResult[]
  cached?: boolean
}

export interface WebFetchResult {
  url: string
  title: string
  content: string
  truncated: boolean
  fetchedAt: number
  cached?: boolean
}

export interface WebSearchRequest {
  query: string
  count?: number
  oriQuestion?: string
  includeContent?: boolean
}

export interface WebProvider {
  search(req: WebSearchRequest): Promise<WebSearchResult[]>
  fetch(url: string): Promise<{ title: string; content: string }>
}

export class WebError extends Error {
  status: number
  retryable: boolean
  constructor(status: number, message: string, retryable = false) {
    super(message)
    this.status = status
    this.retryable = retryable
    this.name = 'WebError'
  }
}

export function webErrorMessage(err: unknown): string {
  if (err instanceof WebError) {
    switch (err.status) {
      case 400:
        return `搜索/抓取参数有问题：${err.message}`
      case 401:
        return 'DeepSeek API Key 无效，无法使用联网搜索'
      case 402:
        return 'DeepSeek 账户余额不足，联网搜索/抓取不可用'
      case 403:
        return '这个页面被 DeepSeek Fetch 的安全策略拒绝访问'
      case 404:
        return 'Get 不到可用内容（页面不存在或无法抓取）'
      case 408:
        return '联网请求超时，请稍后再试'
      case 413:
        return '请求太大被拒绝'
      case 429:
        return '联网请求太频繁，请稍后再试'
      default:
        return err.message
    }
  }
  return err instanceof Error ? err.message : String(err)
}
