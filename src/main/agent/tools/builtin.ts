import type { ToolRegistry, ToolContext } from './registry'
import type { RuntimeHooks } from '../hooks'

function hooks(ctx: ToolContext): RuntimeHooks {
  return ctx.hooks as unknown as RuntimeHooks
}

const ACTIONS: Array<{
  name: string
  title: string
  description: string
  properties: Record<string, unknown>
  required: string[]
  risk: 'ui' | 'exec' | 'safe'
}> = [
  {
    name: 'press',
    title: '点击控件',
    description: '按无障碍元素 id 点击/按下控件。',
    properties: { id: { type: 'number', description: '观察结果里的元素 id' }, note: { type: 'string' } },
    required: ['id'],
    risk: 'ui'
  },
  {
    name: 'set_value',
    title: '填写控件',
    description: '按无障碍元素 id 设置输入值。',
    properties: {
      id: { type: 'number' },
      text: { type: 'string' },
      note: { type: 'string' }
    },
    required: ['id', 'text'],
    risk: 'ui'
  },
  {
    name: 'focus',
    title: '聚焦控件',
    description: '按无障碍元素 id 聚焦。',
    properties: { id: { type: 'number' }, note: { type: 'string' } },
    required: ['id'],
    risk: 'ui'
  },
  {
    name: 'click',
    title: '点击屏幕',
    description: '按相对坐标 (rx, ry, 0~1) 点击屏幕。',
    properties: {
      rx: { type: 'number' },
      ry: { type: 'number' },
      x: { type: 'number' },
      y: { type: 'number' },
      note: { type: 'string' }
    },
    required: ['rx', 'ry'],
    risk: 'ui'
  },
  {
    name: 'double_click',
    title: '双击屏幕',
    description: '按相对坐标双击屏幕。',
    properties: {
      rx: { type: 'number' },
      ry: { type: 'number' },
      note: { type: 'string' }
    },
    required: ['rx', 'ry'],
    risk: 'ui'
  },
  {
    name: 'right_click',
    title: '右键屏幕',
    description: '按相对坐标右键点击屏幕。',
    properties: {
      rx: { type: 'number' },
      ry: { type: 'number' },
      note: { type: 'string' }
    },
    required: ['rx', 'ry'],
    risk: 'ui'
  },
  {
    name: 'type',
    title: '输入文字',
    description: '在当前焦点处粘贴/输入文字。',
    properties: { text: { type: 'string' }, note: { type: 'string' } },
    required: ['text'],
    risk: 'ui'
  },
  {
    name: 'key',
    title: '按键',
    description: '发送按键组合，如 cmd+l、enter、cmd+a。',
    properties: { key: { type: 'string' }, note: { type: 'string' } },
    required: ['key'],
    risk: 'ui'
  },
  {
    name: 'scroll',
    title: '滚动',
    description: '在鼠标位置滚动，dy>0 向下。',
    properties: { dy: { type: 'number' }, note: { type: 'string' } },
    required: ['dy'],
    risk: 'ui'
  },
  {
    name: 'wait',
    title: '等待',
    description: '等待界面变化（毫秒，最多 10 秒）。',
    properties: { ms: { type: 'number' }, note: { type: 'string' } },
    required: ['ms'],
    risk: 'safe'
  },
  {
    name: 'open',
    title: '打开',
    description: '打开 URL 或激活应用。',
    properties: { target: { type: 'string' }, note: { type: 'string' } },
    required: ['target'],
    risk: 'ui'
  },
  {
    name: 'activate',
    title: '切到应用',
    description: '把某个应用切到前台。',
    properties: { app: { type: 'string' }, note: { type: 'string' } },
    required: ['app'],
    risk: 'ui'
  },
  {
    name: 'shell',
    title: '运行命令',
    description: '在用户机器上执行 shell 命令（危险命令会被拦截）。',
    properties: {
      command: { type: 'string' },
      cwd: { type: 'string' },
      note: { type: 'string' }
    },
    required: ['command'],
    risk: 'exec'
  }
]

export function registerBuiltinTools(registry: ToolRegistry): void {
  for (const a of ACTIONS) {
    registry.register(
      {
        name: a.name,
        title: a.title,
        description: a.description,
        inputSchema: {
          type: 'object',
          properties: a.properties,
          required: a.required
        },
        source: 'builtin',
        risk: a.risk,
        timeoutMs: a.name === 'shell' ? 120_000 : 15_000
      },
      async (args, ctx) => {
        const r = await hooks(ctx).runAction(a.name, args)
        return {
          ok: r.ok,
          content: r.content,
          output: r.output,
          verified: r.verified,
          error: r.error
        }
      }
    )
  }

  registry.register(
    {
      name: 'observe',
      title: '观察屏幕',
      description: '抓取当前屏幕截图 + 无障碍树快照，返回元素 id 列表与当前前台应用。',
      inputSchema: {
        type: 'object',
        properties: {
          maxNodes: { type: 'number' },
          withImage: { type: 'boolean' },
          region: {
            type: 'object',
            description: '局部放大观察的屏幕区域（点坐标 x/y/width/height）',
            properties: {
              x: { type: 'number' },
              y: { type: 'number' },
              width: { type: 'number' },
              height: { type: 'number' }
            },
            required: ['x', 'y', 'width', 'height']
          },
          scale: { type: 'number', description: '局部放大倍数 1~4' }
        },
        required: []
      },
      source: 'builtin',
      risk: 'safe',
      timeoutMs: 25_000,
      maxOutputChars: 8000
    },
    async (args, ctx) => {
      const rawRegion = args['region'] as Record<string, unknown> | undefined
      const region =
        rawRegion &&
        typeof rawRegion['x'] === 'number' &&
        typeof rawRegion['y'] === 'number' &&
        typeof rawRegion['width'] === 'number' &&
        typeof rawRegion['height'] === 'number'
          ? {
              x: rawRegion['x'] as number,
              y: rawRegion['y'] as number,
              width: rawRegion['width'] as number,
              height: rawRegion['height'] as number
            }
          : undefined
      const r = await hooks(ctx).observe({
        maxNodes: typeof args['maxNodes'] === 'number' ? (args['maxNodes'] as number) : undefined,
        withImage: args['withImage'] !== false,
        region,
        scale: typeof args['scale'] === 'number' ? (args['scale'] as number) : undefined
      })
      return { ok: r.ok, content: r.content, image: r.image, output: r.output, error: r.error }
    }
  )

  registry.register(
    {
      name: 'update_plan',
      title: '更新计划',
      description: '提交或更新当前任务的计划步骤列表，供用户查看进度。',
      inputSchema: {
        type: 'object',
        properties: {
          steps: {
            type: 'array',
            items: {
              type: 'object',
              properties: {
                title: { type: 'string' },
                status: { type: 'string', enum: ['pending', 'running', 'done', 'failed'] },
                note: { type: 'string' }
              }
            }
          },
          explanation: { type: 'string' }
        },
        required: ['steps']
      },
      source: 'builtin',
      risk: 'safe'
    },
    async (args, ctx) => {
      const steps = Array.isArray(args['steps']) ? (args['steps'] as Array<Record<string, unknown>>) : []
      hooks(ctx).updatePlan(steps, typeof args['explanation'] === 'string' ? (args['explanation'] as string) : undefined)
      return { ok: true, content: `计划已更新，共 ${steps.length} 步` }
    }
  )

  registry.register(
    {
      name: 'finish',
      title: '完成任务',
      description: '声明任务完成并给出结论与验证依据。',
      inputSchema: {
        type: 'object',
        properties: {
          summary: { type: 'string' },
          evidence: { type: 'string' }
        },
        required: ['summary']
      },
      source: 'builtin',
      risk: 'safe'
    },
    async (args, ctx) => {
      hooks(ctx).finish(String(args['summary'] ?? ''), args['evidence'] ? String(args['evidence']) : undefined)
      return { ok: true, content: '已记录任务结论' }
    }
  )

  registry.register(
    {
      name: 'ask_user',
      title: '询问用户',
      description: '遇到歧义或需要用户决定时暂停任务提问。',
      inputSchema: {
        type: 'object',
        properties: {
          question: { type: 'string' },
          options: { type: 'array', items: { type: 'string' } },
          allowFreeText: { type: 'boolean' }
        },
        required: ['question']
      },
      source: 'builtin',
      risk: 'safe',
      timeoutMs: 10 * 60_000
    },
    async (args, ctx) => {
      const options = Array.isArray(args['options']) ? (args['options'] as unknown[]).map(String) : undefined
      const answer = await hooks(ctx).askUser(
        String(args['question'] ?? ''),
        options,
        args['allowFreeText'] !== false
      )
      return { ok: true, content: `用户回答：${answer}` }
    }
  )
}
