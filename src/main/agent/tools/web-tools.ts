import type { ToolRegistry, ToolContext } from './registry'
import type { RuntimeHooks } from '../hooks'

const h = (ctx: ToolContext): RuntimeHooks => ctx.hooks as unknown as RuntimeHooks

export function registerWebTools(registry: ToolRegistry): void {
  registry.register(
    {
      name: 'web_search',
      title: '联网搜索',
      description:
        '搜索网页当前信息，返回带编号的来源（标题、URL、摘要、时间）。涉及最新信息、实时数据、价格、版本、新闻或没把握的事实时先调用。',
      guidance:
        '联网查证：涉及最新信息、实时数据、价格、版本、新闻等外部事实，或你没把握时，先 web_search；关键结论再用 web_fetch 核实，并在回答里给链接。常识和稳定知识不用搜，也不要等用户提醒。',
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
      description:
        '抓取网页 Markdown 正文，用于核实 web_search 的关键来源或读取用户给的链接。',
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
