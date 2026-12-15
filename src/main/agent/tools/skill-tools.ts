import type { ToolRegistry, ToolContext } from './registry'
import type { RuntimeHooks } from '../hooks'

const h = (ctx: ToolContext): RuntimeHooks => ctx.hooks as unknown as RuntimeHooks

export function registerSkillTools(registry: ToolRegistry): void {
  registry.register(
    {
      name: 'load_skill',
      title: '加载 Skill',
      description: '按名称加载 Skill 全文操作手册。',
      inputSchema: {
        type: 'object',
        properties: { name: { type: 'string' } },
        required: ['name']
      },
      source: 'skill',
      risk: 'safe',
      maxOutputChars: 16_000
    },
    async (args, ctx) => {
      const r = await h(ctx).loadSkill(String(args['name'] ?? ''))
      return { ok: r.ok, content: r.content, error: r.error }
    }
  )

  registry.register(
    {
      name: 'run_skill_script',
      title: '运行 Skill 脚本',
      description: '运行 Skill 目录下 scripts/ 中的附带脚本（只能访问该脚本目录内的文件）。',
      inputSchema: {
        type: 'object',
        properties: {
          skill: { type: 'string' },
          script: { type: 'string' },
          args: { type: 'array', items: { type: 'string' } }
        },
        required: ['skill', 'script']
      },
      source: 'skill',
      risk: 'exec',
      timeoutMs: 70_000,
      maxOutputChars: 8000
    },
    async (args, ctx) => {
      const r = await h(ctx).runSkillScript(
        String(args['skill'] ?? ''),
        String(args['script'] ?? ''),
        Array.isArray(args['args']) ? (args['args'] as unknown[]).map(String) : []
      )
      return { ok: r.ok, content: r.content, error: r.error }
    }
  )
}
