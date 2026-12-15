import type { ToolRegistry, ToolContext } from './registry'
import type { RuntimeHooks } from '../hooks'

const h = (ctx: ToolContext): RuntimeHooks => ctx.hooks as unknown as RuntimeHooks

export function registerWebTools(registry: ToolRegistry): void {
  registry.register(
    {
      name: 'web_search',
      title: '联网搜索',
      description:
        '用 DeepSeek 联网搜索。query 最多 128 字，支持 site:/lang:/after:/before: 等运算符；返回带编号、标题、URL、摘要、发布时间的来源。',
      inputSchema: {
        type: 'object',
        properties: {
          query: { type: 'string' },
          count: { type: 'number' },
          oriQuestion: { type: 'string' },
          includeContent: { type: 'boolean' }
        },
        required: ['query']
      },
      source: 'builtin',
      risk: 'network',
      timeoutMs: 45_000,
      maxOutputChars: 6000
    },
    async (args, ctx) => {
      const r = await h(ctx).webSearch(args)
      return { ok: r.ok, content: r.content, error: r.error, meta: r.meta }
    }
  )

  registry.register(
    {
      name: 'web_fetch',
      title: '阅读网页',
      description: '用 DeepSeek Fetch 抓取一个 http/https 网页并返回 Markdown 正文。',
      inputSchema: {
        type: 'object',
        properties: {
          url: { type: 'string' },
          maxChars: { type: 'number' }
        },
        required: ['url']
      },
      source: 'builtin',
      risk: 'network',
      timeoutMs: 45_000,
      maxOutputChars: 8000
    },
    async (args, ctx) => {
      const r = await h(ctx).webFetch(args)
      return { ok: r.ok, content: r.content, error: r.error, meta: r.meta }
    }
  )
}
