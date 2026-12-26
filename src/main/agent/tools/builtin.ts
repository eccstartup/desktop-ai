import type { ToolRegistry, ToolContext } from './registry'
import type { RuntimeHooks } from '../hooks'
import type { VerificationCheckInput } from '../../../shared/agent'
import { lookupDesktopTerm } from '../../../shared/desktop-glossary'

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
    description: '按界面元素 id 点击/按下控件。',
    properties: { id: { type: 'number', description: '观察结果里的元素 id' }, note: { type: 'string' } },
    required: ['id'],
    risk: 'ui'
  },
  {
    name: 'set_value',
    title: '填写控件',
    description: '按界面元素 id 设置输入值。',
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
    description: '按界面元素 id 聚焦。',
    properties: { id: { type: 'number' }, note: { type: 'string' } },
    required: ['id'],
    risk: 'ui'
  },
  {
    name: 'click',
    title: '点击屏幕',
    description:
      '按最新观察图的相对坐标 (rx, ry, 0~1) 点击屏幕；左上角 (0,0)，右下角 (1,1)，保留 4 位小数。局部放大观察后以放大图为准。',
    properties: {
      rx: { type: 'number', description: '横向 0~1 相对坐标（保留 4 位小数）' },
      ry: { type: 'number', description: '纵向 0~1 相对坐标（保留 4 位小数）' },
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
    description: '按最新观察图的相对坐标 (rx, ry, 0~1) 双击屏幕；保留 4 位小数。',
    properties: {
      rx: { type: 'number', description: '横向 0~1 相对坐标（保留 4 位小数）' },
      ry: { type: 'number', description: '纵向 0~1 相对坐标（保留 4 位小数）' },
      note: { type: 'string' }
    },
    required: ['rx', 'ry'],
    risk: 'ui'
  },
  {
    name: 'right_click',
    title: '右键屏幕',
    description: '按最新观察图的相对坐标 (rx, ry, 0~1) 右键点击屏幕；保留 4 位小数。',
    properties: {
      rx: { type: 'number', description: '横向 0~1 相对坐标（保留 4 位小数）' },
      ry: { type: 'number', description: '纵向 0~1 相对坐标（保留 4 位小数）' },
      note: { type: 'string' }
    },
    required: ['rx', 'ry'],
    risk: 'ui'
  },
  {
    name: 'drag',
    title: '按住拖拽',
    description:
      '按住鼠标左键从起点 (fromRx, fromRy) 拖到终点 (toRx, toRy)：拖动滑块 / 文件 / 窗口、框选或选中文字。坐标是相对最新观察图的 0~1 值，保留 4 位小数。',
    properties: {
      fromRx: { type: 'number', description: '起点横向 0~1 相对坐标（保留 4 位小数）' },
      fromRy: { type: 'number', description: '起点纵向 0~1 相对坐标（保留 4 位小数）' },
      toRx: { type: 'number', description: '终点横向 0~1 相对坐标（保留 4 位小数）' },
      toRy: { type: 'number', description: '终点纵向 0~1 相对坐标（保留 4 位小数）' },
      durationMs: { type: 'number', description: '拖拽时长（毫秒，可选，默认 350）' },
      note: { type: 'string' }
    },
    required: ['fromRx', 'fromRy', 'toRx', 'toRy'],
    risk: 'ui'
  },
  {
    name: 'switch_desktop',
    title: '切换桌面',
    description:
      '切到左侧或右侧的桌面。使用系统默认快捷键（macOS 为 Ctrl+←/→，Windows 为 Win+Ctrl+←/→）；切换后先重新 observe。',
    properties: {
      direction: { type: 'string', enum: ['left', 'right'], description: '向左或向右切换' },
      note: { type: 'string' }
    },
    required: ['direction'],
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
    description:
      '在用户机器上执行 shell 命令并等待结果（危险命令会被拦截）。需要循环、后台或并行运行时改用 start_script；运行中的命令可在「运行中的脚本」里停止。',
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
      description:
        '抓取当前屏幕截图 + 界面树快照，返回元素 id 列表与当前前台应用。每批 UI 动作后运行时已自动观察，通常无需重复调用；用于等待后刷新、局部放大（region）或关闭自动观察时。',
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
      description:
        '声明任务完成并给出结论与验证依据。可传 checks 让运行时用文件/界面状态核对是否真的完成；核对失败时需要继续修复。',
      inputSchema: {
        type: 'object',
        properties: {
          summary: { type: 'string' },
          evidence: { type: 'string' },
          checks: {
            type: 'array',
            description:
              '可验证的完成条件。支持 file_exists、file_not_exists、file_contains、file_not_contains、screen_text、screen_not_text、screen_regex、app、window_title。',
            items: {
              type: 'object',
              properties: {
                type: {
                  type: 'string',
                  enum: [
                    'file_exists',
                    'file_not_exists',
                    'file_contains',
                    'file_not_contains',
                    'screen_text',
                    'screen_not_text',
                    'screen_regex',
                    'app',
                    'window_title'
                  ]
                },
                path: { type: 'string' },
                text: { type: 'string' }
              },
              required: ['type']
            }
          }
        },
        required: ['summary']
      },
      source: 'builtin',
      risk: 'safe',
      guidance:
        '收尾时尽量给出可验证的 checks（文件是否存在/包含文本、前台应用、窗口标题、界面文字），让运行时用当前观察核对；简单闲聊或无法机检的结果可以省略，系统会标记为未验证。'
    },
    async (args, ctx) => {
      const checks = Array.isArray(args['checks'])
        ? (args['checks'] as Array<Record<string, unknown>>).map((c): VerificationCheckInput => ({
            type: String(c['type'] ?? '') as VerificationCheckInput['type'],
            path: typeof c['path'] === 'string' ? c['path'] : undefined,
            text: typeof c['text'] === 'string' ? c['text'] : undefined
          }))
        : undefined
      const r = await hooks(ctx).finish(
        String(args['summary'] ?? ''),
        args['evidence'] ? String(args['evidence']) : undefined,
        checks
      )
      if (!r.ok) return { ok: false, content: '', error: r.error }
      return {
        ok: true,
        content: `${r.content}${r.verification?.summary ? `（${r.verification.summary}）` : ''}`
      }
    }
  )

  registry.register(
    {
      name: 'ask_user',
      title: '询问用户',
      description: '遇到歧义或需要用户决定时暂停任务提问；后台关注任务的提问会出现在注意力收件箱，用户回答后继续同一个任务。',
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
      timeoutMs: 35 * 60_000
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

  registry.register(
    {
      name: 'recall_observation',
      title: '回看旧观察',
      description:
        '按 evidenceId 回看之前保存的界面观察（截图、窗口信息）。用于比较界面前后变化或核对历史证据；动作之前仍需重新 observe。',
      inputSchema: {
        type: 'object',
        properties: {
          evidenceId: { type: 'string' },
          region: {
            type: 'object',
            properties: {
              x: { type: 'number' },
              y: { type: 'number' },
              width: { type: 'number' },
              height: { type: 'number' }
            }
          },
          scale: { type: 'number' }
        },
        required: ['evidenceId']
      },
      source: 'builtin',
      risk: 'safe',
      maxOutputChars: 6000
    },
    async (args, ctx) => {
      const hk = hooks(ctx)
      if (!hk.recallObservation) return { ok: false, content: '', error: '当前任务不支持回看观察' }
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
      const r = await hk.recallObservation(
        String(args['evidenceId'] ?? ''),
        region,
        typeof args['scale'] === 'number' ? (args['scale'] as number) : undefined
      )
      return { ok: r.ok, content: r.content, image: r.image, error: r.error }
    }
  )

  registry.register(
    {
      name: 'read_artifact',
      title: '读取完整工具输出',
      description:
        '读取被截断工具输出的完整 artifact。artifact 属于当前任务；用 offset 分页读取，不要假设未读部分不存在。',
      inputSchema: {
        type: 'object',
        properties: {
          artifactId: { type: 'string' },
          offset: { type: 'number' },
          maxChars: { type: 'number' }
        },
        required: ['artifactId']
      },
      source: 'builtin',
      risk: 'safe',
      maxOutputChars: 10_000
    },
    async (args, ctx) => {
      const hk = hooks(ctx)
      if (!hk.readArtifact) return { ok: false, content: '', error: '当前任务不支持读取 artifact' }
      const r = await hk.readArtifact(
        String(args['artifactId'] ?? ''),
        typeof args['offset'] === 'number' ? (args['offset'] as number) : undefined,
        typeof args['maxChars'] === 'number' ? (args['maxChars'] as number) : undefined
      )
      return { ok: r.ok, content: r.content, error: r.error }
    }
  )

  registry.register(
    {
      name: 'lookup_desktop_term',
      title: '查桌面术语',
      description:
        '把用户口语（如状态栏、顶部菜单、底下一排、红绿灯、托盘、Dock、调度中心）对齐到 macOS 的系统部件，返回统一叫法、常见意图、操作要点和易混淆点。用户描述桌面某个部件时先查再操作，尤其当“状态栏 / 桌面 / 全屏 / 最大化”等说法可能有歧义时。',
      inputSchema: {
        type: 'object',
        properties: {
          query: { type: 'string', description: '用户原话或术语，例如“右上角状态栏”“下面那一排”' }
        },
        required: ['query']
      },
      source: 'builtin',
      risk: 'safe',
      maxOutputChars: 4000,
      guidance:
        '用户说“状态栏 / 菜单栏 / 托盘 / 下面那一排 / 红绿灯 / 程序坞 / 桌面 / 全屏 / 最大化”等桌面口语时，调用 lookup_desktop_term 确认对应部件；不要把自己的猜测当成 macOS 官方叫法。'
    },
    async (args) => {
      const result = lookupDesktopTerm(String(args['query'] ?? ''))
      return { ok: true, content: result.text }
    }
  )
}
