import type { ToolRegistry, ToolContext } from './registry'
import type { RuntimeHooks } from '../hooks'
import { SAVE_SKILL_TOOL, type SkillDraft } from '../../../shared/agent'
import { validateSkillName } from '../../skills/manager'
import { redactText } from '../audit'

const h = (ctx: ToolContext): RuntimeHooks => ctx.hooks as unknown as RuntimeHooks

export function prepareSkillDraft(args: Record<string, unknown>): { draft: SkillDraft } | { error: string } {
  const name = typeof args['name'] === 'string' ? args['name'].trim() : ''
  const description = typeof args['description'] === 'string' ? args['description'].trim() : ''
  const body = typeof args['body'] === 'string' ? args['body'].trim() : ''
  if (!validateSkillName(name)) return { error: '技能名称需使用小写字母、数字和连字符' }
  if (!description || description.length > 200 || /[\r\n]/.test(description)) {
    return { error: '技能描述需为一行，最多 200 个字符' }
  }
  if (!body || body.length > 16_000) return { error: '技能正文需为非空 Markdown，最多 16000 个字符' }
  if ([description, body].some((text) => redactText(text) !== text)) {
    return { error: '技能草稿包含疑似凭据，请删除后重新提交' }
  }
  return { draft: { name, description, body } }
}

export function registerSkillTools(registry: ToolRegistry): void {
  registry.register(
    {
      name: SAVE_SKILL_TOOL,
      title: '保存为新 Skill',
      description: '为用户明确要求创建或保存的技能生成草稿，用户确认后将草稿登记为新技能。名称须唯一；正文使用 Markdown，写清适用场景、前提、步骤与验收。',
      inputSchema: {
        type: 'object',
        properties: {
          name: { type: 'string', description: '唯一名称，仅小写字母、数字和连字符' },
          description: { type: 'string', description: '一行说明什么时候使用这个技能' },
          body: { type: 'string', description: '可复用的 Markdown 正文，不含 frontmatter 或凭据' }
        },
        required: ['name', 'description', 'body']
      },
      source: 'skill',
      risk: 'write',
      confirm: 'always'
    },
    async (args, ctx) => {
      const prepared = prepareSkillDraft(args)
      if ('error' in prepared) return { ok: false, content: '', error: prepared.error }
      return h(ctx).saveSkill?.(prepared.draft) ?? { ok: false, content: '', error: '当前任务不能保存 Skill' }
    }
  )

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

  registry.register(
    {
      name: 'read_skill_file',
      title: '读取 Skill 附件',
      description:
        '按需读取 Skill 随附的 references/ 或 assets/ 文本附件，不必把整份参考资料塞进上下文。',
      inputSchema: {
        type: 'object',
        properties: {
          skill: { type: 'string' },
          file: { type: 'string', description: '技能内的相对路径，例如 references/format.md' }
        },
        required: ['skill', 'file']
      },
      source: 'skill',
      risk: 'safe',
      maxOutputChars: 16_000
    },
    async (args, ctx) => {
      const hk = h(ctx)
      if (!hk.readSkillFile) return { ok: false, content: '', error: '当前任务不支持读取 Skill 附件' }
      const r = await hk.readSkillFile(String(args['skill'] ?? ''), String(args['file'] ?? ''))
      return { ok: r.ok, content: r.content, error: r.error }
    }
  )
}
