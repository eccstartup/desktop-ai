import { getSettings } from '../store'
import { executeFetch } from '../web/fetch'
import { webErrorMessage } from '../web/provider'
import { executeSearch } from '../web/search'
import type { RuntimeHooks } from './hooks'
import type { LiveTask, SourceRef } from './runtime-types'
import { wrapExternal } from './runtime-utils'

/** 联网工具钩子：搜索来源与抓取内容都作为外部数据包装，并记入任务来源。 */
export function buildWebHooks(
  state: LiveTask,
  trace: (taskId: string, entry: Record<string, unknown>) => void
): Pick<RuntimeHooks, 'webSearch' | 'webFetch'> {
  return {
    webSearch: async (input) => {
      const s = getSettings()
      if (!s.web.enabled) return { ok: false, content: '', error: '联网功能已关闭' }
      const query = String(input['query'] ?? '')
      state.task.usage.webSearches += 1
      try {
        const res = await executeSearch({
          query,
          count: typeof input['count'] === 'number' ? (input['count'] as number) : undefined,
          oriQuestion: typeof input['oriQuestion'] === 'string' ? (input['oriQuestion'] as string) : undefined,
          includeContent: input['includeContent'] === true
        })
        const sources: SourceRef[] = res.results.map((r) => ({
          id: r.id,
          title: r.title,
          url: r.url,
          date: r.date,
          siteName: r.siteName
        }))
        const lines = res.results.map(
          (r) =>
            `[${r.id}] ${r.title}\n${r.url}${r.date ? `\n日期：${r.date}` : ''}\n${(r.summary || r.snippet).slice(0, 800)}${r.content ? `\n正文摘录：${r.content.slice(0, 1200)}` : ''}`
        )
        const content = wrapExternal(
          `web_search: ${query}${res.cached ? '（缓存）' : ''}`,
          `搜索词：${query}\n${lines.join('\n\n') || '没有返回结果'}`
        )
        trace(state.task.id, {
          kind: 'web_search',
          query,
          count: res.results.length,
          cached: res.cached
        })
        return { ok: true, content, meta: { sources, cached: res.cached } }
      } catch (err) {
        return { ok: false, content: '', error: webErrorMessage(err) }
      }
    },
    webFetch: async (input) => {
      if (!getSettings().web.enabled) return { ok: false, content: '', error: '联网功能已关闭' }
      try {
        const res = await executeFetch({
          url: String(input['url'] ?? ''),
          maxChars: typeof input['maxChars'] === 'number' ? (input['maxChars'] as number) : undefined
        })
        const content = wrapExternal(
          `web_fetch: ${res.url}`,
          `${res.title ? `标题：${res.title}\n` : ''}URL：${res.url}\n抓取时间：${new Date(res.fetchedAt).toLocaleString('zh-CN')}${res.truncated ? '（已截断）' : ''}\n\n${res.content}`
        )
        trace(state.task.id, {
          kind: 'web_fetch',
          url: res.url,
          cached: res.cached,
          truncated: res.truncated
        })
        return { ok: true, content, meta: { cached: res.cached } }
      } catch (err) {
        return { ok: false, content: '', error: webErrorMessage(err) }
      }
    }
  }
}
