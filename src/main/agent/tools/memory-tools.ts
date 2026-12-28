import type { ToolRegistry, ToolContext } from './registry'
import type { RuntimeHooks } from '../hooks'

const h = (ctx: ToolContext): RuntimeHooks => ctx.hooks as unknown as RuntimeHooks

export function registerMemoryTools(registry: ToolRegistry): void {
  registry.register(
    {
      name: 'memory_search',
      title: '检索记忆',
      description:
        '检索自己名下的长期记忆（用户偏好、环境事实、任务经历）以及别的智能体以活链接共享给你的记忆。返回摘要和引用 ref；需要全文时用 memory_read。',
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
      name: 'memory_read',
      title: '读取记忆全文',
      description:
        '按 memory_search 返回的 ref 或记忆 id 读取完整内容；可指定历史版本。共享给你的活链接始终读取对方的当前版本，撤销或过期后不可读。',
      inputSchema: {
        type: 'object',
        properties: {
          ref: { type: 'string', description: '例如 mem://zhiliao/m_ab12@3' },
          id: { type: 'string', description: '记忆 id（不能确定 ref 时使用）' },
          version: { type: 'number', description: '自己的记忆可读指定历史版本' }
        },
        required: []
      },
      source: 'memory',
      risk: 'safe'
    },
    async (args, ctx) => {
      const r = await h(ctx).readMemory(args)
      return { ok: r.ok, content: r.content, error: r.error }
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
      name: 'memory_share',
      title: '共享记忆',
      description:
        '把自己名下的一条记忆以可撤销的只读活链接共享给另一个智能体。对方读取时始终看到你的当前版本；撤销、过期或删除后立即失效。只共享指定的这一条，不共享其他记忆、会话或环境。',
      inputSchema: {
        type: 'object',
        properties: {
          memoryId: { type: 'string' },
          ref: { type: 'string' },
          granteeAgentId: { type: 'string', description: '接收共享的智能体 id' },
          note: { type: 'string' },
          expiresAt: { type: 'number', description: '可选：毫秒时间戳' }
        },
        required: ['granteeAgentId']
      },
      source: 'memory',
      risk: 'write',
      confirm: 'always'
    },
    async (args, ctx) => {
      const r = await h(ctx).shareMemory(args)
      return { ok: r.ok, content: r.content, error: r.error }
    }
  )

  registry.register(
    {
      name: 'memory_unshare',
      title: '撤销记忆共享',
      description: '撤销自己发出的共享活链接；可用 shareId，或用 memoryId + granteeAgentId 指定。',
      inputSchema: {
        type: 'object',
        properties: {
          shareId: { type: 'string' },
          memoryId: { type: 'string' },
          granteeAgentId: { type: 'string' }
        },
        required: []
      },
      source: 'memory',
      risk: 'write'
    },
    async (args, ctx) => {
      const r = await h(ctx).unshareMemory(args)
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
