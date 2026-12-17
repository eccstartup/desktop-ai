import type { ToolRegistry } from './tools/registry'
import type { RuntimeHooks } from './hooks'
import type { Source } from './runtime-types'

/**
 * 按任务来源注册额外工具：对等协作、图片发送、后台通知、子代理与子代理消息。
 * 工具本身只做参数校验与钩子转发，实际实现仍在 Runtime 中。
 */
export function registerExtraTools(registry: ToolRegistry, source: Source): void {
  if (source === 'chat' || source === 'peer') {
    registry.register(
      {
        name: 'list_peer_agents',
        title: '列出对等智能体',
        description:
          '列出当前活跃（至少在一个桌面可见）的对等智能体身份：是否可被呼叫、是否允许读取工作内容、当前在哪些桌面是当前宠物。消息与委托可以跨桌面，不需要目标显示在自己的桌面。',
        inputSchema: { type: 'object', properties: {}, required: [] },
        source: 'builtin',
        risk: 'safe'
      },
      async (_args, ctx) => {
        const h = ctx.hooks as unknown as RuntimeHooks
        if (!h.listPeerAgents) return { ok: false, content: '', error: '当前任务不支持对等协作' }
        const r = await h.listPeerAgents()
        return { ok: r.ok, content: r.content, error: r.error }
      }
    )
    registry.register(
      {
        name: 'message_agent',
        title: '给对等智能体发消息',
        description:
          '向另一个活跃、可被呼叫的对等智能体发消息 / 提问 / 请求做事；可以跨桌面。默认免确认。消息线程独立于用户日常对话。',
        inputSchema: {
          type: 'object',
          properties: {
            to: { type: 'string', description: '目标智能体 id 或名字' },
            text: { type: 'string' },
            delivery: {
              type: 'string',
              enum: ['insert', 'queue'],
              description: '目标忙时：insert 在安全边界插进来（默认）；queue 排到当前工作之后'
            },
            threadId: { type: 'string', description: '可选：继续已有消息线程' }
          },
          required: ['to', 'text']
        },
        source: 'builtin',
        risk: 'safe',
        maxOutputChars: 3000
      },
      async (args, ctx) => {
        const h = ctx.hooks as unknown as RuntimeHooks
        if (!h.messagePeer) return { ok: false, content: '', error: '当前任务不支持对等消息' }
        const r = await h.messagePeer(args)
        return { ok: r.ok, content: r.content, error: r.error }
      }
    )
    registry.register(
      {
        name: 'share_context',
        title: '共享显式选择的上下文',
        description:
          '把用户明确选择的消息、记忆片段或文件 / 产物引用分享给另一个活跃智能体。只分享你放进 items 的内容，不携带环境、工具权限或完整私有 context；不写入长期记忆；原始内容分享需要用户确认。',
        inputSchema: {
          type: 'object',
          properties: {
            to: { type: 'string' },
            items: {
              type: 'array',
              items: { type: 'string' },
              description: '显式选择要共享的文本片段 / 记忆片段 / 文件或产物引用'
            },
            note: { type: 'string' },
            delivery: { type: 'string', enum: ['insert', 'queue'] },
            threadId: { type: 'string' }
          },
          required: ['to', 'items']
        },
        source: 'builtin',
        risk: 'safe',
        confirm: 'always',
        maxOutputChars: 2000
      },
      async (args, ctx) => {
        const h = ctx.hooks as unknown as RuntimeHooks
        if (!h.sharePeerContext) return { ok: false, content: '', error: '当前任务不支持共享上下文' }
        const r = await h.sharePeerContext(args)
        return { ok: r.ok, content: r.content, error: r.error }
      }
    )
    registry.register(
      {
        name: 'request_agent_work',
        title: '读取对等智能体工作内容',
        description:
          '请求另一个活跃智能体当前 / 最近任务的 status、目标、计划摘要、产物与结论。不返回私有对话、记忆、系统提示或环境；目标关闭 shareWork 时会拒绝。',
        inputSchema: {
          type: 'object',
          properties: { to: { type: 'string' } },
          required: ['to']
        },
        source: 'builtin',
        risk: 'safe',
        maxOutputChars: 6000
      },
      async (args, ctx) => {
        const h = ctx.hooks as unknown as RuntimeHooks
        if (!h.requestPeerWork) return { ok: false, content: '', error: '当前任务不支持读取工作内容' }
        const r = await h.requestPeerWork(args)
        return { ok: r.ok, content: r.content, error: r.error }
      }
    )
    registry.register(
      {
        name: 'call_agent',
        title: '委托任务给对等智能体',
        description:
          '把一个有明确目标的子任务委托给另一个活跃智能体，由它用自己的 context 与环境执行并返回结果。首次委托需要用户确认，批准后记住这条委托信任；结果不回传目标私有 context。async=true 时后台执行，结果会推回运行中的调用者或进入任务收件箱。',
        inputSchema: {
          type: 'object',
          properties: {
            to: { type: 'string' },
            goal: { type: 'string' },
            delivery: { type: 'string', enum: ['insert', 'queue'] },
            async: { type: 'boolean', description: 'true 表示后台委托、立即返回；默认同步等待结果' },
            timeoutMs: { type: 'number', description: '同步等待的最长毫秒数（默认 10 分钟）' }
          },
          required: ['to', 'goal']
        },
        source: 'builtin',
        risk: 'safe',
        confirm: 'always',
        timeoutMs: 10 * 60_000,
        maxOutputChars: 4000
      },
      async (args, ctx) => {
        const h = ctx.hooks as unknown as RuntimeHooks
        if (!h.delegatePeer) return { ok: false, content: '', error: '当前任务不支持委托对等智能体' }
        const r = await h.delegatePeer(args)
        return { ok: r.ok, content: r.content, error: r.error }
      }
    )
    registry.register(
      {
        name: 'observe_agent_task',
        title: '观察对等任务',
        description:
          '只读查看一个已委托 / 对等任务的当前状态、目标、计划进度、摘要、产物与用量；不返回目标的私有 context、系统提示或环境。',
        inputSchema: {
          type: 'object',
          properties: {
            taskId: { type: 'string' },
            threadId: { type: 'string' }
          },
          required: []
        },
        source: 'builtin',
        risk: 'safe',
        maxOutputChars: 5000
      },
      async (args, ctx) => {
        const h = ctx.hooks as unknown as RuntimeHooks
        if (!h.observePeerTask) return { ok: false, content: '', error: '当前任务不支持观察对等任务' }
        const r = await h.observePeerTask(args)
        return { ok: r.ok, content: r.content, error: r.error }
      }
    )
    registry.register(
      {
        name: 'wait_agent_task',
        title: '等待对等任务',
        description:
          '等待一个对等任务结束并返回只读结果摘要（状态 / 摘要 / 产物）。超时可再观察或取消；不会自动重试。',
        inputSchema: {
          type: 'object',
          properties: {
            taskId: { type: 'string' },
            threadId: { type: 'string' },
            timeoutMs: { type: 'number' }
          },
          required: []
        },
        source: 'builtin',
        risk: 'safe',
        timeoutMs: 10 * 60_000,
        maxOutputChars: 5000
      },
      async (args, ctx) => {
        const h = ctx.hooks as unknown as RuntimeHooks
        if (!h.waitPeerTask) return { ok: false, content: '', error: '当前任务不支持等待对等任务' }
        const r = await h.waitPeerTask(args)
        return { ok: r.ok, content: r.content, error: r.error }
      }
    )
    registry.register(
      {
        name: 'cancel_agent_task',
        title: '取消对等任务',
        description: '停止一个由自己发起 / 参与的对等任务（含其子任务）；不会自动重试。',
        inputSchema: {
          type: 'object',
          properties: {
            taskId: { type: 'string' },
            threadId: { type: 'string' }
          },
          required: []
        },
        source: 'builtin',
        risk: 'safe',
        maxOutputChars: 1000
      },
      async (args, ctx) => {
        const h = ctx.hooks as unknown as RuntimeHooks
        if (!h.cancelPeerTask) return { ok: false, content: '', error: '当前任务不支持取消对等任务' }
        const r = await h.cancelPeerTask(args)
        return { ok: r.ok, content: r.content, error: r.error }
      }
    )
  }
  if (source === 'im' || source === 'chat') {
    registry.register(
      {
        name: 'send_image',
        title: '发送图片给用户',
        description:
          '把当前屏幕截图或本机图片发给用户。用户要求「截屏给我 / 把图片发我 / 看看这张屏幕」时调用；图片会随本次回复一起发送，不需要先保存到桌面。',
        inputSchema: {
          type: 'object',
          properties: {
            screen: { type: 'boolean', description: 'true 表示抓取当前屏幕截图' },
            path: { type: 'string', description: '本机图片文件路径（png / jpg / jpeg / webp / gif）' }
          }
        },
        source: 'builtin',
        risk: 'safe',
        maxOutputChars: 300
      },
      async (args, ctx) => {
        const h = ctx.hooks as unknown as RuntimeHooks
        if (!h.sendImage) return { ok: false, content: '', error: '当前任务不支持发送图片' }
        const r = await h.sendImage({
          screen: args['screen'] === true,
          path: typeof args['path'] === 'string' ? args['path'] : undefined
        })
        return { ok: r.ok, content: r.content, error: r.error }
      }
    )
  }
  if (source === 'watch' || source === 'automation') {
    registry.register(
      {
        name: 'notify_user',
        title: '通知用户',
        description: '只在发现真正需要用户知道的事情时调用；没有就安静结束。',
        inputSchema: {
          type: 'object',
          properties: {
            title: { type: 'string' },
            summary: { type: 'string' },
            reason: { type: 'string' },
            priority: { type: 'string', enum: ['low', 'normal', 'high'] },
            source: { type: 'string' },
            url: { type: 'string' },
            dedupeKey: { type: 'string' },
            actions: { type: 'array', items: { type: 'object' } }
          },
          required: ['title']
        },
        source: 'builtin',
        risk: 'safe'
      },
      async (args, ctx) => {
        const r = await (ctx.hooks as unknown as RuntimeHooks).notify(args as Record<string, unknown>)
        return { ok: r.ok, content: r.content, error: r.error }
      }
    )
  }
  registry.register(
    {
      name: 'spawn_subagent',
      title: '派生子代理',
      description:
        '把自包含的独立任务委派给子代理（独立上下文，只返回摘要）；适合并行调研、复核或执行，可同时发起多个。',
      guidance:
        '并行委派：两个以上互不依赖、各自需要多轮调研、复核或执行的子任务，用 spawn_subagent 并行处理；在一条 assistant 消息里同时发起多个。简单或高度依赖当前上下文的任务自己做；instructions 要自包含；结果由你复核整合。不要等用户提醒。',
      inputSchema: {
        type: 'object',
        properties: {
          title: { type: 'string' },
          taskLabel: { type: 'string' },
          instructions: { type: 'string' },
          mode: { type: 'string', enum: ['research', 'review', 'worker'] },
          tools: { type: 'array', items: { type: 'string' } },
          avatar: { type: 'string' },
          allowPeerMessages: { type: 'boolean' }
        },
        required: ['title', 'taskLabel', 'instructions']
      },
      source: 'builtin',
      risk: 'safe',
      timeoutMs: 10 * 60_000,
      maxOutputChars: 4000
    },
    async (args, ctx) => {
      const h = ctx.hooks as unknown as RuntimeHooks
      if (!h.spawnSubagent) return { ok: false, content: '', error: '当前任务不支持子代理' }
      const r = await h.spawnSubagent(args)
      return { ok: r.ok, content: r.content, error: r.error }
    }
  )
  registry.register(
    {
      name: 'send_message',
      title: '给其他代理发消息',
      description: '仅子代理可用：向父代理或同组兄弟发短消息（finding/question/status）。',
      inputSchema: {
        type: 'object',
        properties: {
          to: { type: 'string' },
          kind: { type: 'string', enum: ['finding', 'question', 'status'] },
          text: { type: 'string' }
        },
        required: ['to', 'kind', 'text']
      },
      source: 'builtin',
      risk: 'safe'
    },
    async (args, ctx) => {
      const h = ctx.hooks as unknown as RuntimeHooks
      if (!h.sendMessage) return { ok: false, content: '', error: '当前不是子代理，不能发消息' }
      const r = await h.sendMessage(args)
      return { ok: r.ok, content: r.content, error: r.error }
    }
  )
}
