import type { ToolRegistry } from './tools/registry'
import type { RuntimeHooks } from './hooks'
import type { Source } from './runtime-types'
import type { ProactivePolicyRule } from '../../shared/agent'
import { registerMissionTools } from './mission-tools'
import { LEGACY_DESKTOP_TOOL } from './runtime-utils'

/**
 * 按任务来源注册额外工具：对等协作、图片发送、后台通知、子代理与子代理消息。
 * 工具本身只做参数校验与钩子转发，实际实现仍在 Runtime 中。
 */
export function registerExtraTools(
  registry: ToolRegistry,
  source: Source,
  opts: { legacyDesktopEnabled?: boolean } = {}
): void {
  if (source === 'chat') {
    registry.register(
      {
        name: 'request_code_workspace',
        title: '进入代码工作台',
        description:
          '用户明确要求修改当前项目的真实代码时，提出一次结构化代码任务请求：宿主会确认项目目录、仓库信任和开工就绪，然后打开代码工作台。只生成一段示例代码、解释代码或做一次性问答不要调用；需要写代码的自主演化改动也不要用它直接改用户当前工作区。',
        guidance:
          '只有用户是要改这个真实项目的代码（修 bug、加功能、重构、补测试等）时调用。goal 写清这次要做的具体改动；root 省略时使用当前项目根。调用后按返回的现实状态决定下一步：就绪则告诉用户已打开代码工作台，阻断则说明缺少的信任或环境条件。',
        inputSchema: {
          type: 'object',
          properties: {
            goal: { type: 'string', description: '这次代码改动的具体目标与验收期望' },
            root: { type: 'string', description: '可选：项目根目录绝对路径；省略使用当前项目' }
          },
          required: ['goal']
        },
        source: 'builtin',
        risk: 'safe',
        confirm: 'never',
        maxOutputChars: 1200
      },
      async (args, ctx) => {
        const h = ctx.hooks as unknown as RuntimeHooks
        if (!h.requestCodeWorkspace) {
          return { ok: false, content: '', error: '当前任务不支持代码工作台' }
        }
        return h.requestCodeWorkspace(args as Record<string, unknown>)
      }
    )
    registry.register(
      {
        name: 'speech_bubble',
        title: '在桌面显示说话气泡',
        description:
          '在桌面左上 / 右上角弹出属于你这个身份的说话气泡，展示一两句想对用户说的话。用户会在桌面上看到「谁在说 + 这句话」，点一下气泡就会展开你的完整对话窗口。适合任务进行中简短播报进展、提醒、确认或表达态度；它不是最终答复，气泡会一直留到用户点击。',
        guidance:
          '当用户没在看对话窗口、但有一两句值得让 TA 马上看见的话时，用 speech_bubble 主动在桌面说一句（例如开始前说明打算、发现关键点、遇到阻碍或完成时的一句话）。每次只写 1–2 句、最多 120 字，口语、具体，不要 Markdown、代码块或长清单；不要在短时间里连发多条。最终结论仍然用 finish 给出。',
        inputSchema: {
          type: 'object',
          properties: {
            text: {
              type: 'string',
              description: '要在说话气泡里显示的 1–2 句口语，最多 120 字。'
            }
          },
          required: ['text']
        },
        source: 'builtin',
        risk: 'safe',
        confirm: 'never',
        maxOutputChars: 500
      },
      async (args, ctx) => {
        const h = ctx.hooks as unknown as RuntimeHooks
        if (!h.showSpeechBubble) {
          return { ok: false, content: '', error: '当前任务不支持说话气泡' }
        }
        return h.showSpeechBubble({ text: String(args['text'] ?? '') })
      }
    )
    registry.register(
      {
        name: 'screen_text',
        title: '在屏幕中央显示屏幕文字回答',
        description:
          '在用户屏幕中央用大字显示一段屏幕文字（黑底白字，不抢焦点、鼠标可以穿透），用于「电脑控制 / 自动操作」时没有语音输出、用户又看不到对话窗的情况，直接把回答写给他们看。如果用户能听到语音（语音通话或正在朗读回答），不要调用它重复显示；它不是角落里的说话气泡，也不会展开对话；同一桌面只保留最新一条，默认按文字长度 6–30 秒后自动收起。',
        guidance:
          '只在用户听不到语音、又没有方便看到的对话窗口时，用 screen_text 把要回答用户的话直接显示在屏幕中央：一次 1–3 行、大约 120 字以内，口语、具体，不要 Markdown、代码块或长清单；适合最终结论、关键进展和需要用户知道的下一步。如果用户能听到你的语音（语音通话中或正在朗读回答），不要调用它重复显示。别每一轮都刷屏。与 speech_bubble 的分工：speech_bubble 是桌面角落的一两句提醒并留到用户点击；screen_text 是屏幕中央的大字回答，短暂停留后自动收起。传 text: "" 可清除当前屏幕文字。',
        inputSchema: {
          type: 'object',
          properties: {
            text: {
              type: 'string',
              description: '要显示在屏幕中央的文字（1–3 行）；传空字符串清除当前的屏幕文字。'
            },
            durationMs: {
              type: 'number',
              description:
                '可选：显示多久后自动收起（毫秒）。0 = 不自动收起直到被替换 / 清除；不传时按文字长度约 6–30 秒。'
            }
          },
          required: ['text']
        },
        source: 'builtin',
        risk: 'safe',
        confirm: 'never',
        maxOutputChars: 500
      },
      async (args, ctx) => {
        const h = ctx.hooks as unknown as RuntimeHooks
        if (!h.showScreenText) {
          return { ok: false, content: '', error: '当前任务不支持屏幕文字' }
        }
        const durationMs = args['durationMs']
        return h.showScreenText({
          text: String(args['text'] ?? ''),
          ...(typeof durationMs === 'number' ? { durationMs } : {})
        })
      }
    )
    if (opts.legacyDesktopEnabled) {
      registry.register(
        {
          name: LEGACY_DESKTOP_TOOL,
          title: '旧版快速操作桌面',
          description:
            '用旧版快速自动执行器完成一个需要看屏幕 / 操作界面的目标：抓屏 + 无障碍树 → 模型一次给出一批 actions → 按顺序执行 → JEV 判断目标完成或界面加载中（JEV 不可用时用无障碍树指纹兜底）。适合点击、输入、打开应用等 GUI 任务；它不替代文件 / 终端 / 联网工具。',
          guidance:
            '当前是旧版快速桌面模式。只要目标需要看屏幕、点击、输入、拖拽、切换应用，就调用 legacy_desktop，把用户真正想达成的完整目标写进 goal；不要自己一步步规划点击，也不要因为当前没有 observe/click 工具就说做不到。同一任务中 legacy_desktop 已经完成或正在返回结果时，不要把同一目标重复交给它。',
          inputSchema: {
            type: 'object',
            properties: {
              goal: {
                type: 'string',
                description: '要达成的具体界面目标，包含目标应用、对象和停止条件（例如「在微信里点击老婆」）。'
              },
              maxRounds: {
                type: 'number',
                description: '最多抓屏 / 判断轮数（可选，默认 10，最大 10）'
              },
              maxSteps: {
                type: 'number',
                description: '最多执行的界面动作数（可选，默认 50，最大 50）'
              }
            },
            required: ['goal']
          },
          source: 'builtin',
          risk: 'ui',
          confirm: 'never',
          timeoutMs: 10 * 60_000,
          maxOutputChars: 8000
        },
        async (args, ctx) => {
          const h = ctx.hooks as unknown as RuntimeHooks
          if (!h.legacyDesktop) {
            return { ok: false, content: '', error: '当前任务不支持旧版快速桌面' }
          }
          return h.legacyDesktop({
            goal: String(args['goal'] ?? ''),
            ...(typeof args['maxRounds'] === 'number' ? { maxRounds: args['maxRounds'] } : {}),
            ...(typeof args['maxSteps'] === 'number' ? { maxSteps: args['maxSteps'] } : {})
          })
        }
      )
    }
  }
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
        title: '给对等智能体发会话消息（兼容旧名）',
        description:
          '兼容旧版的别名；与 call_agent 一样把消息发到消息中心。新调用请优先用 call_agent。',
        inputSchema: {
          type: 'object',
          properties: {
            to: {
              anyOf: [{ type: 'string' }, { type: 'array', items: { type: 'string' } }],
              description: '目标智能体 id 或名字；多个目标会创建 / 使用群聊'
            },
            text: { type: 'string' },
            delivery: {
              type: 'string',
              enum: ['insert', 'queue'],
              description: '目标忙时：insert 在安全边界插进来（默认）；queue 排到当前工作之后'
            },
            threadId: { type: 'string', description: '可选：继续已有会话 session' },
            newSession: { type: 'boolean', description: 'true：在同一逻辑对话中新开上下文隔离的 session' },
            newGroup: { type: 'boolean', description: 'to 是多人时：true 会新建一个独立群聊（参与者可与已有群聊相同）' },
            title: { type: 'string', description: '新建 / 群聊会话的标题' }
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
        title: '呼叫对等智能体（对话）',
        description:
          '在消息中心给另一个（或一组）活跃智能体发消息。默认复用同一个逻辑对话的最近 session；newSession=true 强制另开上下文隔离的新会话，to 传数组会创建 / 使用群聊，newGroup=true 可再拉一个参与者相同的独立群聊。消息默认异步，对方完成后回复会显示在会话时间线；正文里 @名字 也会触发对应成员回复。首次呼叫需确认，之后记住信任。只有 wait=true 才同步等待结果；旧参数 async=true 仍可用。',
        inputSchema: {
          type: 'object',
          properties: {
            to: {
              anyOf: [{ type: 'string' }, { type: 'array', items: { type: 'string' } }],
              description: '目标智能体 id 或名字；多个目标会创建 / 使用群聊'
            },
            goal: { type: 'string' },
            delivery: { type: 'string', enum: ['insert', 'queue'] },
            threadId: { type: 'string', description: '指定继续某个已有会话 session' },
            newSession: { type: 'boolean', description: '在同一逻辑对话中新开一个上下文隔离的 session' },
            newGroup: { type: 'boolean', description: 'to 是多人时：true 会新建一个独立群聊（参与者可与已有群聊相同）' },
            title: { type: 'string', description: '新建 / 群聊会话的标题' },
            wait: { type: 'boolean', description: 'true：同步等待结果（默认 false，回复会进入消息中心 / 异步结果）' },
            async: { type: 'boolean', description: '兼容旧参数：false 等同于 wait=true' },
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
        description:
          '只在发现真正需要用户知道的事情时调用；没有就安静结束。需要用户决定时用 question 一次问一件具体的事。',
        inputSchema: {
          type: 'object',
          properties: {
            title: { type: 'string' },
            summary: { type: 'string' },
            reason: { type: 'string', description: '为什么这件事值得打扰用户' },
            evidence: { type: 'string', description: '具体依据（链接、原文片段、数据）' },
            question: { type: 'string', description: '需要用户决定时，一个具体问题；不需要就省略' },
            confidence: { type: 'number', description: '0~1，对“值得提醒”的把握' },
            priority: { type: 'string', enum: ['low', 'normal', 'high'] },
            source: { type: 'string' },
            url: { type: 'string' },
            dedupeKey: { type: 'string' },
            actions: {
              type: 'array',
              description: '最多 4 个用户可点击的动作',
              items: {
                type: 'object',
                properties: {
                  label: { type: 'string' },
                  kind: { type: 'string', enum: ['open', 'complete', 'dismiss', 'snooze', 'act'] },
                  url: { type: 'string', description: 'kind=open 时的 http(s) 链接' }
                },
                required: ['label', 'kind']
              }
            }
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
  if (source === 'chat' || source === 'im' || source === 'notification') {
    registry.register(
      {
        name: 'manage_watch',
        title: '管理关注任务',
        description:
          '创建、查看、修改、暂停或删除长期关注任务。关注任务会在后台按计划或事件检查，并只在有需要时提醒用户。',
        guidance:
          '何时用：用户明确要求持续关注、定期检查、到点提醒，或对话中出现值得后续跟进、但不必现在处理的承诺（例如“过两天再看看”“下周提醒我”）。不要为一次性请求创建。goal 必须自包含：未来每次运行没有当前对话，要写清检查什么、什么情况才提醒、不要什么。MCP 来源只能轮询只读（safe）工具，输出变化时才会触发检查；日历、邮件可以通过 Gmail / Google Calendar 等 MCP 只读工具接入。用户明确要求提醒时用 autonomy=notify；只是你推断值得跟进时用 observe（只记录候选）；只有用户明确授权代为操作并说明范围时才用 act（每个有副作用的动作仍会请求确认）。创建前先 action=list 查重；创建后告诉用户名称、触发方式，以及去哪看提醒。',
        inputSchema: {
          type: 'object',
          properties: {
            action: {
              type: 'string',
              enum: ['list', 'create', 'update', 'pause', 'resume', 'delete'],
              description: '要执行的操作'
            },
            id: { type: 'string', description: 'update/pause/resume/delete/run 时的关注任务 id' },
            name: { type: 'string', description: '简短名称' },
            goal: { type: 'string', description: '每次运行要做的事；必须自包含' },
            trigger: {
              type: 'object',
              description:
                '触发方式：{type:"schedule",cron:"0 9 * * *"}、{type:"interval",everyMs:3600000}、{type:"app",app:"Mail"}、{type:"file",path:"/绝对路径"}、{type:"web",url:"https://…",everyMs:900000}、{type:"mcp",tool:"mcp__server__read_tool",args:{},everyMs:900000}、{type:"calendar",calendar:"工作",lookaheadMs:604800000,everyMs:900000}、{type:"mail",mailbox:"INBOX",fromContains:"",subjectContains:"",everyMs:900000}、{type:"clipboard",contains:"关键词",everyMs:10000}、{type:"window",app:"Safari",titleContains:"关键词",everyMs:20000}、{type:"im",channelId:"telegram",chatId:"-100…",chatType:"group",contains:"关键词"}、{type:"once",at:毫秒时间戳}、{type:"manual"}'
            },
            autonomy: { type: 'string', enum: ['observe', 'notify', 'act'] },
            kind: { type: 'string', enum: ['watch', 'commitment'] },
            goalId: { type: 'string', description: '所属长期目标 id；没有就省略' },
            notify: { type: 'string', enum: ['important-only', 'always', 'digest'] },
            maxPerDay: { type: 'number', description: '每天最多立即提醒几次；超出进摘要' },
            allowTools: { type: 'array', items: { type: 'string' } }
          },
          required: ['action']
        },
        source: 'builtin',
        risk: 'write',
        maxOutputChars: 2400
      },
      async (args, ctx) => {
        const { watchManager } = await import('../proactive/watches')
        const { policyManager } = await import('../proactive/policy')
        const action = String(args['action'] ?? '')
        const summarize = (w: import('../../shared/agent').Watch): string => {
          const trig =
            w.trigger.type === 'schedule'
              ? `cron ${w.trigger.cron}`
              : w.trigger.type === 'interval'
                ? `每 ${Math.round((w.trigger.everyMs ?? 0) / 60000)} 分钟`
                : w.trigger.type === 'app'
                  ? `应用 ${w.trigger.app} ${w.trigger.event ?? 'activate'}`
                  : w.trigger.type === 'file'
                    ? `文件 ${w.trigger.path}`
                  : w.trigger.type === 'web'
                    ? `网页 ${w.trigger.url}（每 ${Math.round((w.trigger.everyMs ?? 900000) / 60000)} 分钟）`
                    : w.trigger.type === 'calendar'
                      ? `日历${w.trigger.calendar ? ` ${w.trigger.calendar}` : ''}变化（每 ${Math.round((w.trigger.everyMs ?? 900000) / 60000)} 分钟）`
                      : w.trigger.type === 'mail'
                        ? `邮件${w.trigger.mailbox ? ` ${w.trigger.mailbox}` : ''}到达（每 ${Math.round((w.trigger.everyMs ?? 900000) / 60000)} 分钟）`
                        : w.trigger.type === 'clipboard'
                          ? `剪贴板变化（每 ${Math.round((w.trigger.everyMs ?? 10000) / 1000)} 秒）`
                          : w.trigger.type === 'window'
                            ? `窗口变化 ${w.trigger.app ?? ''}${w.trigger.titleContains ?? ''}`
                    : w.trigger.type === 'im'
                        ? `IM ${w.trigger.chatType === 'private' ? '私聊' : '群聊'}${w.trigger.contains ? ` 含「${w.trigger.contains}」` : ''}`
                        : w.trigger.type === 'mcp'
                          ? `MCP ${w.trigger.tool}（每 ${Math.round((w.trigger.everyMs ?? 900000) / 60000)} 分钟）`
                          : w.trigger.type === 'once'
                            ? `一次 ${new Date(w.trigger.at).toLocaleString('zh-CN')}`
                            : '手动'
          const state = w.enabled ? '启用' : '暂停'
          const mode = w.autonomy ?? 'notify'
          return `- [${w.id}] ${w.name}（${state}，${mode}，${trig}）${w.stats ? ` 有用${w.stats.useful}/没用${w.stats.notUseful}` : ''}`
        }
        if (action === 'list') {
          const list = watchManager.list()
          return {
            ok: true,
            content: list.length ? list.map(summarize).join('\n') : '还没有关注任务'
          }
        }
        if (action === 'create') {
          const triggerArg = args['trigger'] as import('../../shared/agent').WatchTrigger | undefined
          const policy = policyManager.resolve({
            source: ctx.source === 'im' ? 'im' : 'chat',
            kind: args['kind'] === 'commitment' ? 'commitment' : 'watch',
            triggerType:
              triggerArg && typeof triggerArg === 'object'
                ? (triggerArg.type as import('../../shared/agent').WatchTrigger['type'])
                : undefined
          })
          const inferred = args['autonomy'] === undefined
          const autonomy =
            (args['autonomy'] as import('../../shared/agent').WatchAutonomy | undefined) ??
            (policy.action.autoAccept ? (policy.action.autonomy ?? 'notify') : 'observe')
          const r = watchManager.upsert({
            name: String(args['name'] ?? ''),
            goal: String(args['goal'] ?? ''),
            trigger: args['trigger'] as import('../../shared/agent').WatchTrigger,
            autonomy,
            kind: args['kind'] as import('../../shared/agent').WatchKind | undefined,
            goalId: args['goalId'] !== undefined ? String(args['goalId']) : undefined,
            notify: args['notify'] as import('../../shared/agent').Watch['notify'] | undefined,
            maxPerDay: typeof args['maxPerDay'] === 'number' ? args['maxPerDay'] : undefined,
            allowTools: Array.isArray(args['allowTools']) ? args['allowTools'].map(String) : undefined
          })
          if (!r.ok || !r.watch) return { ok: false, content: '', error: r.error ?? '创建失败' }
          return {
            ok: true,
            content: `已创建关注任务：${summarize(r.watch)}${
              inferred && policy.action.autoAccept ? '（按主动规则自动接受）' : ''
            }`
          }
        }
        const id = String(args['id'] ?? '')
        if (!id) return { ok: false, content: '', error: '缺少关注任务 id' }
        const existing = watchManager.list().find((w) => w.id === id)
        if (action === 'update') {
          if (!existing) return { ok: false, content: '', error: '关注任务不存在' }
          const r = watchManager.upsert({
            ...existing,
            id,
            name: typeof args['name'] === 'string' ? args['name'] : existing.name,
            goal: typeof args['goal'] === 'string' ? args['goal'] : existing.goal,
            trigger: (args['trigger'] as import('../../shared/agent').WatchTrigger) ?? existing.trigger,
            autonomy: (args['autonomy'] as import('../../shared/agent').WatchAutonomy) ?? existing.autonomy,
            kind: (args['kind'] as import('../../shared/agent').WatchKind) ?? existing.kind,
            goalId: args['goalId'] !== undefined ? String(args['goalId']) : existing.goalId,
            notify: (args['notify'] as import('../../shared/agent').Watch['notify']) ?? existing.notify,
            maxPerDay:
              typeof args['maxPerDay'] === 'number' ? args['maxPerDay'] : existing.maxPerDay,
            allowTools: Array.isArray(args['allowTools'])
              ? args['allowTools'].map(String)
              : existing.allowTools
          })
          if (!r.ok || !r.watch) return { ok: false, content: '', error: r.error ?? '更新失败' }
          return { ok: true, content: `已更新：${summarize(r.watch)}` }
        }
        if (action === 'pause' || action === 'resume') {
          const r = watchManager.setEnabled(id, action === 'resume')
          return r.ok
            ? { ok: true, content: action === 'pause' ? '已暂停' : '已恢复' }
            : { ok: false, content: '', error: '关注任务不存在' }
        }
        if (action === 'delete') {
          watchManager.delete(id)
          return { ok: true, content: '已删除' }
        }
        return { ok: false, content: '', error: `未知操作：${action}` }
      }
    )
    registry.register(
      {
        name: 'manage_goal',
        title: '管理长期目标',
        description:
          '创建、查看、更新、暂停、等待、完成、放弃、复盘或删除长期目标；关注任务可以用 goalId 挂在目标下，每日简报按目标分组。',
        guidance:
          '何时用：用户描述一个跨越多次行动、有明确结果或期限的目标（例如找工作、搬家、准备一次发布、学完一门课）时创建；一次性请求不要建目标。创建后用 manage_watch 的 goalId 把相关关注任务挂上来；完成目标时相关的关注任务会自动暂停。deadline 用 ISO 8601 时间；没有明确期限就省略。',
        inputSchema: {
          type: 'object',
          properties: {
            action: {
              type: 'string',
              enum: [
                'list',
                'create',
                'update',
                'pause',
                'resume',
                'waiting',
                'complete',
                'abandon',
                'review',
                'delete'
              ]
            },
            id: { type: 'string' },
            name: { type: 'string' },
            description: { type: 'string' },
            deadline: { type: 'string', description: 'ISO 8601 截止时间；清除可用空字符串' },
            progress: { type: 'number', description: '0~100；不传表示不改' },
            summary: { type: 'string', description: 'action=review 时的复盘内容' }
          },
          required: ['action']
        },
        source: 'builtin',
        risk: 'write',
        maxOutputChars: 2400
      },
      async (args) => {
        const { goalManager } = await import('../proactive/goals')
        const { watchManager } = await import('../proactive/watches')
        const action = String(args['action'] ?? '')
        const parseDeadline = (raw: unknown): number | undefined => {
          if (typeof raw === 'number' && Number.isFinite(raw)) return raw
          if (typeof raw === 'string' && raw.trim()) {
            const n = Date.parse(raw)
            return Number.isFinite(n) ? n : undefined
          }
          return undefined
        }
        if (action === 'list') {
          const watches = watchManager.list()
          const goals = goalManager.list()
          if (!goals.length) return { ok: true, content: '还没有长期目标' }
          return {
            ok: true,
            content: goals
              .map((g) => {
                const count = watches.filter((w) => w.goalId === g.id).length
                return `- [${g.id}] ${g.name}（${g.status}，${count} 个关注任务${
                  g.deadline ? `，截止 ${new Date(g.deadline).toLocaleString('zh-CN')}` : ''
                }）${g.description ? `：${g.description.slice(0, 80)}` : ''}`
              })
              .join('\n')
          }
        }
        const id = String(args['id'] ?? '')
        if (action === 'create') {
          const r = goalManager.upsert({
            name: String(args['name'] ?? ''),
            description: args['description'] !== undefined ? String(args['description']) : undefined,
            deadline: parseDeadline(args['deadline'])
          })
          if (!r.ok || !r.goal) return { ok: false, content: '', error: r.error ?? '创建失败' }
          return { ok: true, content: `已创建目标：${r.goal.name}（${r.goal.id}）` }
        }
        if (!id) return { ok: false, content: '', error: '缺少目标 id' }
        const existing = goalManager.get(id)
        if (!existing) return { ok: false, content: '', error: '目标不存在' }
        if (action === 'update') {
          const r = goalManager.upsert({
            id,
            name: typeof args['name'] === 'string' && args['name'].trim() ? args['name'] : existing.name,
            description:
              args['description'] !== undefined
                ? String(args['description'])
                : existing.description,
            deadline:
              args['deadline'] !== undefined ? parseDeadline(args['deadline']) ?? null : existing.deadline,
            progress:
              typeof args['progress'] === 'number' ? args['progress'] : existing.progress,
            status: existing.status
          })
          if (!r.ok || !r.goal) return { ok: false, content: '', error: r.error ?? '更新失败' }
          return { ok: true, content: `已更新目标：${r.goal.name}` }
        }
        if (action === 'pause') {
          goalManager.setStatus(id, 'paused')
          return { ok: true, content: '已暂停目标' }
        }
        if (action === 'resume') {
          goalManager.setStatus(id, 'active')
          return { ok: true, content: '已恢复目标' }
        }
        if (action === 'waiting') {
          goalManager.setStatus(id, 'waiting')
          return { ok: true, content: '目标已标记为等待中' }
        }
        if (action === 'complete') {
          goalManager.setStatus(id, 'done')
          const paused = watchManager.pauseByGoal(id)
          return {
            ok: true,
            content: `已完成目标${paused ? `，并暂停了 ${paused} 个相关关注任务` : ''}`
          }
        }
        if (action === 'abandon') {
          goalManager.setStatus(id, 'abandoned')
          const paused = watchManager.pauseByGoal(id)
          return {
            ok: true,
            content: `已放弃目标${paused ? `，并暂停了 ${paused} 个相关关注任务` : ''}`
          }
        }
        if (action === 'review') {
          const summary = String(args['summary'] ?? '').trim()
          const r = goalManager.addReview(
            id,
            summary,
            typeof args['progress'] === 'number' ? args['progress'] : undefined
          )
          if (!r.ok) return { ok: false, content: '', error: r.error ?? '复盘失败' }
          return {
            ok: true,
            content: `已记录复盘${r.goal?.progress !== undefined ? `，当前进度 ${r.goal.progress}%` : ''}`
          }
        }
        if (action === 'delete') {
          goalManager.delete(id)
          watchManager.clearGoal(id)
          return { ok: true, content: '已删除目标（关注任务保留但不再归属它）' }
        }
        return { ok: false, content: '', error: `未知操作：${action}` }
      }
    )
    registry.register(
      {
        name: 'record_commitment',
        title: '记下待跟进承诺',
        description:
          '把对话里用户说过但还没做的承诺记成待确认候选；用户确认后才创建一次性关注任务，到点前检查并提醒用户跟进。',
        guidance:
          '只在用户表达了延后处理或之后要做的承诺时使用，例如“我回头再看”“下周给你答复”“等我想想，晚点确认”；一次性请求、已经完成的事、你随口提的建议不要记录。尽量从上下文推断截止时间并传 dueAt（ISO 8601）；不确定就省略，默认 24 小时后检查。用户明确要求“到点提醒我”时用 autonomy=notify；只是推断承诺时用默认的 observe。不要在记录后声称已经替用户完成、已经创建关注任务或已联系对方；告诉用户这是待确认候选，请在收件箱确认。',
        inputSchema: {
          type: 'object',
          properties: {
            what: { type: 'string', description: '承诺的内容' },
            dueAt: { type: 'string', description: 'ISO 8601 截止时间；没有就省略' },
            promisedTo: { type: 'string', description: '向谁承诺（可选）' },
            goalId: { type: 'string', description: '所属长期目标 id（可选）' },
            checkBeforeMin: { type: 'number', description: '提前多少分钟检查，默认 30' },
            autonomy: { type: 'string', enum: ['observe', 'notify'] }
          },
          required: ['what']
        },
        source: 'builtin',
        risk: 'write',
        maxOutputChars: 1200
      },
      async (args, ctx) => {
        const { commitmentManager } = await import('../proactive/commitments')
        const { policyManager } = await import('../proactive/policy')
        const what = String(args['what'] ?? '').trim()
        if (!what) return { ok: false, content: '', error: '承诺内容不能为空' }
        const now = Date.now()
        const parsed = typeof args['dueAt'] === 'string' ? Date.parse(args['dueAt']) : NaN
        const dueAt = Number.isFinite(parsed) ? parsed : now + 24 * 3600_000
        const beforeRaw = Number(args['checkBeforeMin'])
        const before = Number.isFinite(beforeRaw) ? Math.min(24 * 60, Math.max(0, beforeRaw)) : 30
        const checkAt = Math.max(now + 60_000, dueAt - before * 60_000)
        const promisedTo = typeof args['promisedTo'] === 'string' ? args['promisedTo'].trim() : ''
        const source = ctx.source === 'im' ? 'im' : 'chat'
        const policy = policyManager.resolve({ source, kind: 'commitment', triggerType: 'once' })
        const autoAccept = policy.action.autoAccept === true
        const autonomy: 'observe' | 'notify' =
          args['autonomy'] === 'notify' || (autoAccept && policy.action.autonomy === 'notify')
            ? 'notify'
            : 'observe'
        const r = commitmentManager.create(
          {
            what,
            promisedTo,
            dueAt,
            checkAt,
            goalId: typeof args['goalId'] === 'string' ? args['goalId'] : undefined,
            autonomy
          },
          { notify: !autoAccept }
        )
        if (!r.ok || !r.candidate) return { ok: false, content: '', error: r.error ?? '记录失败' }
        if (autoAccept) {
          const confirmed = commitmentManager.confirm(r.candidate.id)
          if (!confirmed.ok) {
            return { ok: false, content: '', error: confirmed.error ?? '自动接受承诺失败' }
          }
          return {
            ok: true,
            content: `已按主动规则自动接受承诺「${what.slice(0, 60)}」，将在 ${new Date(checkAt).toLocaleString(
              'zh-CN'
            )} 检查（截止 ${new Date(dueAt).toLocaleString('zh-CN')}）。`
          }
        }
        return {
          ok: true,
          content: `已记下承诺候选「${what.slice(0, 60)}」，计划在 ${new Date(checkAt).toLocaleString(
            'zh-CN'
          )} 检查（截止 ${new Date(dueAt).toLocaleString('zh-CN')}）。这是待确认候选，还没有创建关注任务；请在注意力收件箱确认或忽略。`
        }
      }
    )
    registry.register(
      {
        name: 'manage_commitment',
        title: '确认或忽略承诺候选',
        description: '查看待确认的承诺候选；用户明确确认后转为一次性关注任务，用户表示忽略则不再跟踪。',
        guidance: '只在用户明确说“确认这个承诺”“记下来吧”或“不用管了”时确认 / 忽略；不要替用户确认推断出来的承诺。',
        inputSchema: {
          type: 'object',
          properties: {
            action: { type: 'string', enum: ['list', 'confirm', 'reject'] },
            id: { type: 'string', description: '承诺候选 id' }
          },
          required: ['action']
        },
        source: 'builtin',
        risk: 'write',
        maxOutputChars: 1600
      },
      async (args) => {
        const { commitmentManager } = await import('../proactive/commitments')
        const action = String(args['action'] ?? '')
        if (action === 'list') {
          const rows = commitmentManager.list('pending')
          return {
            ok: true,
            content: rows.length
              ? rows
                  .map(
                    (c) =>
                      `- [${c.id}] ${c.what}（检查 ${new Date(c.checkAt).toLocaleString('zh-CN')}，截止 ${new Date(
                        c.dueAt
                      ).toLocaleString('zh-CN')}${c.promisedTo ? `，对 ${c.promisedTo}` : ''}）`
                  )
                  .join('\n')
              : '没有待确认的承诺候选'
          }
        }
        const id = String(args['id'] ?? '')
        if (!id) return { ok: false, content: '', error: '缺少承诺候选 id' }
        if (action === 'confirm') {
          const r = commitmentManager.confirm(id)
          return r.ok
            ? { ok: true, content: `已确认承诺，并创建关注任务（${r.watchId ?? ''}）` }
            : { ok: false, content: '', error: r.error ?? '确认失败' }
        }
        if (action === 'reject') {
          const r = commitmentManager.reject(id)
          return r.ok
            ? { ok: true, content: '已忽略这个承诺候选' }
            : { ok: false, content: '', error: r.error ?? '忽略失败' }
        }
        return { ok: false, content: '', error: `未知操作：${action}` }
      }
    )
    registry.register(
      {
        name: 'manage_policy',
        title: '管理主动规则',
        description:
          '查看、添加、修改、启停或删除主动规则：规则可以按关注任务、触发方式、来源或身份匹配，决定是否允许触发、是否自动接受承诺、提醒时间、自治级别、每日上限与是否需要审批。',
        guidance:
          '只在用户明确要求设定规则时使用，例如“以后周末别提醒我”“工作相关的任务只允许通知”“聊天里推断的承诺自动接受”。规则变更从下一次运行生效，并会通知受影响的任务。',
        inputSchema: {
          type: 'object',
          properties: {
            action: { type: 'string', enum: ['list', 'upsert', 'delete', 'toggle'] },
            id: { type: 'string' },
            name: { type: 'string' },
            enabled: { type: 'boolean' },
            priority: { type: 'number' },
            match: {
              type: 'object',
              description:
                '匹配条件（都可省略）：{watchId, kind:"watch"|"commitment", triggerType, source:"chat"|"im"|"watch"|"automation"|"system", agentId}'
            },
            ruleAction: {
              type: 'object',
              description:
                '动作：{allowTrigger, autoAccept, autonomy:"observe"|"notify"|"act", notify:"important-only"|"always"|"digest", maxPerDay, disturbHours:{from,to,days}, requireApproval}'
            }
          },
          required: ['action']
        },
        source: 'builtin',
        risk: 'write',
        maxOutputChars: 2400
      },
      async (args) => {
        const { policyManager } = await import('../proactive/policy')
        const action = String(args['action'] ?? '')
        if (action === 'list') {
          const rows = policyManager.list()
          return {
            ok: true,
            content: rows.length
              ? rows
                  .map(
                    (r) =>
                      `- [${r.id}] ${r.name}（${r.enabled ? '启用' : '停用'}，优先级 ${r.priority}）${policyManager.describe(
                        r
                      )}`
                  )
                  .join('\n')
              : '还没有主动规则'
          }
        }
        if (action === 'upsert') {
          const r = policyManager.upsert({
            id: typeof args['id'] === 'string' ? args['id'] : undefined,
            name: String(args['name'] ?? ''),
            enabled: typeof args['enabled'] === 'boolean' ? args['enabled'] : undefined,
            priority: typeof args['priority'] === 'number' ? args['priority'] : undefined,
            match:
              args['match'] && typeof args['match'] === 'object'
                ? (args['match'] as Partial<ProactivePolicyRule['match']>)
                : undefined,
            action:
              args['ruleAction'] && typeof args['ruleAction'] === 'object'
                ? (args['ruleAction'] as Partial<ProactivePolicyRule['action']>)
                : undefined
          })
          if (!r.ok || !r.rule) return { ok: false, content: '', error: r.error ?? '保存规则失败' }
          return {
            ok: true,
            content: `已保存规则「${r.rule.name}」${r.affected?.length ? `，影响 ${r.affected.length} 个关注任务` : ''}`
          }
        }
        const id = String(args['id'] ?? '')
        if (!id) return { ok: false, content: '', error: '缺少规则 id' }
        if (action === 'delete') {
          const r = policyManager.delete(id)
          return r.ok
            ? { ok: true, content: '已删除规则' }
            : { ok: false, content: '', error: r.error ?? '删除失败' }
        }
        if (action === 'toggle') {
          const r = policyManager.setEnabled(id, args['enabled'] !== false)
          return r.ok
            ? { ok: true, content: args['enabled'] !== false ? '已启用规则' : '已停用规则' }
            : { ok: false, content: '', error: r.error ?? '更新失败' }
        }
        return { ok: false, content: '', error: `未知操作：${action}` }
      }
    )
  }
  if (source === 'watch') {
    registry.register(
      {
        name: 'list_peer_agents',
        title: '列出对等智能体',
        description:
          '列出当前活跃的对等智能体身份，用于把关注任务发现的工作交接给更合适的身份。',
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
        name: 'handoff_task',
        title: '把后续工作交给对等智能体',
        description:
          '把一项有明确目标的后续工作交给另一个活跃智能体；默认后台执行，结果完成后回到注意力收件箱；wait=true 时同步等待结果。首次向某个智能体交接需要用户确认，之后记住这条委托信任。',
        inputSchema: {
          type: 'object',
          properties: {
            to: { type: 'string', description: '目标智能体 id 或名字' },
            goal: { type: 'string', description: '要交给对方完成的、自包含的目标' },
            wait: { type: 'boolean', description: '是否同步等待结果；默认不等待' },
            timeoutMs: { type: 'number', description: '同步等待最长毫秒数（默认 10 分钟）' },
            delivery: { type: 'string', enum: ['insert', 'queue'] }
          },
          required: ['to', 'goal']
        },
        source: 'builtin',
        risk: 'write',
        timeoutMs: 11 * 60_000,
        maxOutputChars: 4000
      },
      async (args, ctx) => {
        const h = ctx.hooks as unknown as RuntimeHooks
        if (!h.delegatePeer) return { ok: false, content: '', error: '当前任务不支持对等协作' }
        const r = await h.delegatePeer({
          to: args['to'],
          goal: args['goal'],
          async: args['wait'] !== true,
          ...(typeof args['timeoutMs'] === 'number' ? { timeoutMs: args['timeoutMs'] } : {}),
          ...(typeof args['delivery'] === 'string' ? { delivery: args['delivery'] } : {})
        })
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
  // 收件箱接口：知了只有用户自己的一个收件箱，智能体只能往里写消息。
  registry.register(
    {
      name: 'inbox_send',
      title: '写入收件箱',
      description:
        '把一个任务结果、发现或补充消息写入用户自己的收件箱。收件箱只有一个，不区分智能体。',
      guidance:
        '何时用：对话任务正常结束（完成 / 失败）时宿主会自动把结果写入收件箱，不要再用 inbox_send 重复发送。inbox_send 用于任务之外的主动消息或补充结果；写清标题、摘要、来源和依据。智能体之间聊天请用 call_agent / 消息中心，不要用收件箱。后台任务、关注任务仍可用 notify_user 走提醒预算与安静时段。',
      inputSchema: {
        type: 'object',
        properties: {
          title: { type: 'string', description: '一句话标题（必填）' },
          summary: { type: 'string', description: '结果 / 消息摘要' },
          reason: { type: 'string', description: '为什么值得写进收件箱' },
          evidence: { type: 'string', description: '具体依据（链接、原文片段、数据）' },
          source: { type: 'string', description: '来源标识，缺省用当前任务来源' },
          sourceName: { type: 'string', description: '界面显示的「来自 …」，缺省用你的名字' },
          url: { type: 'string', description: 'http(s) 链接' },
          priority: { type: 'string', enum: ['low', 'normal', 'high'] },
          dedupeKey: { type: 'string', description: '收件箱内的去重键' },
          actions: {
            type: 'array',
            description: '最多 4 个用户可点击的动作',
            items: {
              type: 'object',
              properties: {
                label: { type: 'string' },
                kind: { type: 'string', enum: ['open', 'complete', 'dismiss', 'snooze', 'act'] },
                url: { type: 'string', description: 'kind=open 时的 http(s) 链接' }
              },
              required: ['label', 'kind']
            }
          }
        },
        required: ['title']
      },
      source: 'builtin',
      risk: 'safe',
      confirm: 'never'
    },
    async (args, ctx) => {
      const h = ctx.hooks as unknown as RuntimeHooks
      if (!h.inboxSend) return { ok: false, content: '', error: '当前任务不支持收件箱接口' }
      const r = await h.inboxSend(args)
      return { ok: r.ok, content: r.content, error: r.error }
    }
  )
  registerMissionTools(registry, source)
}
