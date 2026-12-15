import type { ToolRegistry, ToolContext } from './registry'
import type { RuntimeHooks } from '../hooks'

const h = (ctx: ToolContext): RuntimeHooks => ctx.hooks as unknown as RuntimeHooks

export function registerMemoryTools(registry: ToolRegistry): void {
  registry.register(
    {
      name: 'memory_search',
      title: '检索记忆',
      description: '检索长期记忆（用户偏好、环境事实、任务经历）。',
      inputSchema: {
        type: 'object',
        properties: {
          query: { type: 'string' },
          kinds: { type: 'array', items: { type: 'string', enum: ['profile', 'episodic'] } },
          topK: { type: 'number' }
        },
        required: ['query']
      },
      source: 'memory',
      risk: 'safe'
    },
    async (args, ctx) => {
      const r = await h(ctx).searchMemory(String(args['query'] ?? ''), args)
      return { ok: r.ok, content: r.content }
    }
  )

  registry.register(
    {
      name: 'memory_write',
      title: '写入记忆',
      description: '写入或更新一条长期记忆。敏感信息（密钥/密码/验证码）会被拒绝。',
      inputSchema: {
        type: 'object',
        properties: {
          kind: { type: 'string', enum: ['profile', 'episodic'] },
          content: { type: 'string' },
          tags: { type: 'array', items: { type: 'string' } },
          scope: { type: 'string', enum: ['global', 'app', 'project'] },
          scopeKey: { type: 'string' },
          importance: { type: 'number' },
          confidence: { type: 'number' }
        },
        required: ['kind', 'content']
      },
      source: 'memory',
      risk: 'write'
    },
    async (args, ctx) => {
      const r = await h(ctx).writeMemory(args)
      return { ok: r.ok, content: r.content, error: r.error }
    }
  )

  registry.register(
    {
      name: 'memory_forget',
      title: '删除记忆',
      description: '按 id 或 query 删除长期记忆。',
      inputSchema: {
        type: 'object',
        properties: {
          id: { type: 'string' },
          query: { type: 'string' },
          confirm: { type: 'boolean' }
        },
        required: []
      },
      source: 'memory',
      risk: 'write'
    },
    async (args, ctx) => {
      const r = await h(ctx).forgetMemory(args)
      return { ok: r.ok, content: r.content, error: r.error }
    }
  )
}
