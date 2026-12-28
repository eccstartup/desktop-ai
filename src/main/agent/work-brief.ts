import crypto from 'node:crypto'
import type {
  TaskAcceptance,
  TaskBrief,
  TaskBriefVersion,
  TaskDeliverable,
  TaskWorkKind,
  VerificationCheckInput
} from '../../shared/agent'

export const UPDATE_TASK_BRIEF_TOOL = 'update_task_brief'
export const REQUEST_TASK_GRANT_TOOL = 'request_task_grant'
export const RECORD_DECISION_TOOL = 'record_decision'
export const RECORD_ATTEMPT_TOOL = 'record_attempt'

const WORK_KIND_PATTERNS: Array<{ kind: TaskWorkKind; re: RegExp }> = [
  {
    kind: 'code',
    re: /(代码|仓库|项目|bug|缺陷|测试|函数|模块|接口|重构|实现|修复|调试|编译|构建|git|commit|pull request|\bPR\b)/i
  },
  {
    kind: 'data',
    re: /(数据|CSV|TSV|Excel|XLSX|指标|图表|统计|口径|透视|合计|缺失值|异常值|数据集)/i
  },
  {
    kind: 'research',
    re: /(调研|研究|比较.{0,8}(方案|产品|工具|选型)|选型|评估|文献|资料|反例|结论|决策备忘|调研备忘)/i
  },
  {
    kind: 'document',
    re: /(文档|报告|方案书|备忘录|Word|DOCX|PPT|PPTX|演示|幻灯片|文稿|纪要|PDF|Markdown|提纲|草稿)/i
  }
]

const WORK_ACTION =
  /(写|撰写|起草|编写|生成|创建|制作|修改|修复|重构|实现|开发|分析|整理|调研|比较|评估|审查|导出|转换|合并|拆分|优化|测试|验证|交付|准备|设计|规划|总结|梳理)/i

const DELIVERABLE_EXT =
  /\.(?:md|markdown|txt|csv|tsv|json|xlsx|docx|pptx|pdf|html?|py|ts|tsx|js|mjs|go|rs|java|yaml|yml)\b/i

function text(value: unknown, max: number): string {
  return typeof value === 'string' ? value.trim().slice(0, max) : ''
}

function stringList(value: unknown, maxEach = 500, maxItems = 30): string[] {
  if (!Array.isArray(value)) return []
  return [...new Set(value.map((x) => text(x, maxEach)).filter(Boolean))].slice(0, maxItems)
}

export function inferWorkKind(goal: string): TaskWorkKind {
  for (const item of WORK_KIND_PATTERNS) {
    if (item.re.test(goal)) return item.kind
  }
  return 'general'
}

/** 宿主只做“这是否像一项有交付的工作”的保守预判；真正的范围和验收仍由契约说明。 */
export function isWorkRequest(goal: string): boolean {
  const kind = inferWorkKind(goal)
  if (kind === 'general') return false
  if (kind === 'research' && /^(什么是|解释一下|介绍一下|讲讲)/.test(goal.trim())) return false
  return WORK_ACTION.test(goal) || /\b(帮我|请|需要|做成|整理成|输出|交付|生成)\b/.test(goal)
}

function extractConstraints(goal: string): string[] {
  return goal
    .split(/[\n。；;]/)
    .map((s) => s.trim())
    .filter((s) => /(必须|不要|不得|不能|禁止|限定|只允许|最多|至少|以内|以内|不可)/.test(s))
    .map((s) => s.slice(0, 300))
    .slice(0, 10)
}

function explicitPaths(goal: string): string[] {
  const found: string[] = []
  const quoted = [...goal.matchAll(/[`"'“”‘’]([^`"'“”‘’\n]+)[`"'“”‘’]/g)].map((m) => m[1] ?? '')
  const absolute = goal.match(/(?:~|\/)[^\s"'`，。；;、）)]+/g) ?? []
  for (const raw of [...quoted, ...absolute]) {
    const value = raw.trim().replace(/[.,，。；;：:]+$/, '')
    if (value.length > 1 && value.length < 300 && DELIVERABLE_EXT.test(value)) found.push(value)
  }
  return [...new Set(found)].slice(0, 8)
}

function normalizeDeliverable(raw: unknown, index: number): TaskDeliverable | null {
  if (!raw || typeof raw !== 'object') return null
  const v = raw as Record<string, unknown>
  const name = text(v['name'], 200) || text(v['path'], 200) || `交付物 ${index + 1}`
  const pathValue = text(v['path'], 1000)
  return {
    id: text(v['id'], 80) || `d${index + 1}`,
    name,
    ...(pathValue ? { path: pathValue } : {}),
    ...(text(v['format'], 40) ? { format: text(v['format'], 40) } : {}),
    required: v['required'] !== false
  }
}

const MACHINE_CHECK_TYPES = new Set<VerificationCheckInput['type']>([
  'file_exists',
  'file_not_exists',
  'file_contains',
  'file_not_contains',
  'file_nonempty',
  'file_size',
  'file_sha256',
  'file_regex',
  'json_valid',
  'json_path',
  'json_equals',
  'document_shape',
  'document_contains',
  'xlsx_table',
  'command',
  'screen_text',
  'screen_not_text',
  'screen_regex',
  'app',
  'window_title'
])

function normalizeCheck(raw: unknown): VerificationCheckInput | null {
  if (!raw || typeof raw !== 'object') return null
  const v = raw as Record<string, unknown>
  const type = String(v['type'] ?? '') as VerificationCheckInput['type']
  if (!MACHINE_CHECK_TYPES.has(type)) return null
  const out: VerificationCheckInput = { type }
  if (typeof v['path'] === 'string') out.path = v['path'].slice(0, 1000)
  if (typeof v['text'] === 'string') out.text = v['text'].slice(0, 4000)
  if (typeof v['cwd'] === 'string') out.cwd = v['cwd'].slice(0, 1000)
  if (typeof v['sheet'] === 'string') out.sheet = v['sheet'].slice(0, 200)
  if (typeof v['expectedExitCode'] === 'number' && Number.isFinite(v['expectedExitCode'])) {
    out.expectedExitCode = Math.trunc(v['expectedExitCode'])
  }
  if (typeof v['timeoutMs'] === 'number' && Number.isFinite(v['timeoutMs'])) {
    out.timeoutMs = Math.max(100, Math.min(120_000, Math.trunc(v['timeoutMs'])))
  }
  for (const key of ['min', 'max', 'minRows', 'maxRows', 'minColumns', 'maxColumns'] as const) {
    if (typeof v[key] === 'number' && Number.isFinite(v[key])) out[key] = v[key] as number
  }
  if ('expected' in v) out.expected = v['expected']
  if (type === 'command' && !out.text) return null
  if (
    !['file_exists', 'file_not_exists', 'screen_text', 'screen_not_text', 'screen_regex', 'app', 'window_title', 'command'].includes(type) &&
    !out.path
  ) {
    return null
  }
  if (['file_contains', 'file_not_contains', 'file_regex', 'file_sha256', 'json_path', 'json_equals', 'document_contains'].includes(type) && !out.text) {
    return null
  }
  return out
}

function normalizeAcceptance(raw: unknown, index: number): TaskAcceptance | null {
  if (!raw || typeof raw !== 'object') return null
  const v = raw as Record<string, unknown>
  const kind = String(v['kind'] ?? 'machine')
  if (!['machine', 'command', 'review', 'user_confirm'].includes(kind)) return null
  const k = kind as TaskAcceptance['kind']
  const description = text(v['description'], 500) || `验收项 ${index + 1}`
  const check = normalizeCheck(v['check'])
  if ((k === 'machine' || k === 'command') && !check) return null
  if (k === 'command' && check?.type !== 'command') return null
  return {
    id: text(v['id'], 80) || `a${index + 1}`,
    description,
    kind: k,
    required: v['required'] !== false,
    ...(check ? { check } : {})
  }
}

function dedupeById<T extends { id: string }>(items: T[]): T[] {
  const out: T[] = []
  const seen = new Set<string>()
  for (const item of items) {
    if (seen.has(item.id)) continue
    seen.add(item.id)
    out.push(item)
  }
  return out
}

function normalizeInputs(raw: unknown): TaskBrief['inputs'] {
  if (!Array.isArray(raw)) return []
  return raw
    .slice(0, 50)
    .map((item, i) => {
      if (typeof item === 'string') {
        return { id: `i${i + 1}`, label: '输入', value: item.slice(0, 1000) }
      }
      if (!item || typeof item !== 'object') return null
      const v = item as Record<string, unknown>
      return {
        id: text(v['id'], 80) || `i${i + 1}`,
        label: text(v['label'], 100) || '输入',
        value: text(v['value'], 2000)
      }
    })
    .filter((x): x is TaskBrief['inputs'][number] => Boolean(x && x.value))
}

/** 把宿主 / 用户 / 模型的输入规范成当前契约版本。 */
export function createTaskBrief(input: {
  goal: string
  patch?: Partial<TaskBrief>
  source?: TaskBrief['source']
  budget?: TaskBrief['budget']
  requireReview?: boolean
  now?: number
}): TaskBrief | undefined {
  const goal = input.goal.trim().slice(0, 4000)
  const patch = input.patch ?? {}
  const inferredKind = inferWorkKind(goal)
  const patchKind = ['research', 'code', 'data', 'document', 'general'].includes(String(patch.kind))
    ? (patch.kind as TaskWorkKind)
    : undefined
  const kind = patchKind ?? inferredKind
  const work = isWorkRequest(goal) || Boolean(input.patch)
  if (!work && kind === 'general') return undefined
  const now = input.now ?? Date.now()
  const paths = explicitPaths(goal)
  const deliverables = dedupeById(
    (Array.isArray(patch.deliverables) ? patch.deliverables : paths.map((p) => ({ name: p, path: p, required: true })))
      .map((d, i) => normalizeDeliverable(d, i))
      .filter((d): d is TaskDeliverable => Boolean(d))
  ).slice(0, 20)
  const acceptance = dedupeById(
    (Array.isArray(patch.acceptance) ? patch.acceptance : [])
      .map((a, i) => normalizeAcceptance(a, i))
      .filter((a): a is TaskAcceptance => Boolean(a))
  ).slice(0, 30)
  const source =
    input.source ?? (Object.keys(patch).length ? 'user' : kind === 'general' ? 'host' : 'host-draft')
  return {
    version: 1,
    createdAt: now,
    updatedAt: now,
    source,
    updatedBy: source === 'user' ? 'user' : 'host',
    goal,
    title: text(patch.title, 200) || goal.replace(/\s+/g, ' ').slice(0, 60) || '未命名任务',
    kind,
    deliverables,
    constraints: stringList(patch.constraints, 500, 30).concat(
      extractConstraints(goal).filter((c) => !stringList(patch.constraints, 500, 30).includes(c))
    ),
    nonGoals: stringList(patch.nonGoals, 500, 30),
    inputs: normalizeInputs(patch.inputs),
    acceptance,
    assumptions: stringList(patch.assumptions, 500, 30),
    writeScope: stringList(patch.writeScope, 1000, 20),
    ...(input.budget ? { budget: { ...input.budget } } : patch.budget ? { budget: { ...patch.budget } } : {}),
    reviewRequired: input.requireReview === true || patch.reviewRequired === true || (kind === 'research' && patch.reviewRequired !== false)
  }
}

export function cloneBrief(brief: TaskBrief): TaskBrief {
  return JSON.parse(JSON.stringify(brief)) as TaskBrief
}

/** 合并时，模型只能增加约束和验收，不能悄悄删除用户已经确认的必需项。 */
export function applyBriefPatch(
  current: TaskBrief,
  rawPatch: Record<string, unknown>,
  actor: 'model' | 'user' | 'host',
  reason?: string,
  now = Date.now()
): { brief: TaskBrief; previous: TaskBrief; version: TaskBriefVersion } {
  const previous = cloneBrief(current)
  const next = cloneBrief(current)
  const patch: Record<string, unknown> = { ...rawPatch }
  // 预算和授权只能由用户 / 宿主改；模型传了也无效，由工具层明确报错。
  delete patch['budget']
  delete patch['goal']
  if (typeof patch['title'] === 'string' && patch['title'].trim()) next.title = patch['title'].trim().slice(0, 200)
  if (
    actor !== 'model' &&
    ['research', 'code', 'data', 'document', 'general'].includes(String(patch['kind']))
  ) {
    next.kind = patch['kind'] as TaskWorkKind
  }
  const union = (a: string[], b: string[], max = 50): string[] => [...new Set([...a, ...b])].slice(0, max)
  if (Array.isArray(patch['constraints'])) {
    next.constraints = union(next.constraints, stringList(patch['constraints'], 500, 30))
  }
  if (Array.isArray(patch['nonGoals'])) {
    next.nonGoals = union(next.nonGoals, stringList(patch['nonGoals'], 500, 30))
  }
  if (Array.isArray(patch['assumptions'])) {
    next.assumptions = union(next.assumptions, stringList(patch['assumptions'], 500, 30))
  }
  if (Array.isArray(patch['writeScope'])) {
    next.writeScope = union(next.writeScope, stringList(patch['writeScope'], 1000, 20), 20)
  }
  if (Array.isArray(patch['inputs'])) {
    const incoming = normalizeInputs(patch['inputs'])
    const byId = new Map(next.inputs.map((i) => [i.id, i]))
    for (const item of incoming) byId.set(item.id, item)
    next.inputs = [...byId.values()].slice(0, 50)
  }
  if (Array.isArray(patch['deliverables'])) {
    const incoming = dedupeById(
      patch['deliverables']
        .map((d, i) => normalizeDeliverable(d, i))
        .filter((d): d is TaskDeliverable => Boolean(d))
    )
    if (actor === 'model') {
      const existing = new Set(next.deliverables.map((d) => d.id))
      next.deliverables = [...next.deliverables, ...incoming.filter((d) => !existing.has(d.id))].slice(0, 20)
    } else {
      const incomingIds = new Set(incoming.map((d) => d.id))
      const kept = next.deliverables.filter((d) => !incomingIds.has(d.id) && (actor === 'user' ? d.required : true))
      next.deliverables = dedupeById([...kept, ...incoming]).slice(0, 20)
    }
  }
  if (Array.isArray(patch['acceptance'])) {
    const incoming = dedupeById(
      patch['acceptance']
        .map((a, i) => normalizeAcceptance(a, i))
        .filter((a): a is TaskAcceptance => Boolean(a))
    )
    if (actor === 'model') {
      const existing = new Set(next.acceptance.map((a) => a.id))
      next.acceptance = [...next.acceptance, ...incoming.filter((a) => !existing.has(a.id))].slice(0, 30)
    } else {
      const incomingIds = new Set(incoming.map((a) => a.id))
      const kept = next.acceptance.filter((a) => !incomingIds.has(a.id))
      next.acceptance = dedupeById([...kept, ...incoming]).slice(0, 30)
    }
  }
  if (patch['reviewRequired'] === true) next.reviewRequired = true
  if (patch['reviewRequired'] === false && actor !== 'model' && current.source !== 'user') {
    next.reviewRequired = false
  }
  next.version = current.version + 1
  next.updatedAt = now
  next.updatedBy = actor
  if (current.source === 'host-draft' && actor === 'model') next.source = 'model'
  else if (current.source === 'host-draft' && actor === 'user') next.source = 'user'
  const version: TaskBriefVersion = {
    version: previous.version,
    at: previous.updatedAt,
    source: previous.source,
    ...(reason ? { reason: reason.slice(0, 300) } : {}),
    brief: previous
  }
  return { brief: next, previous, version }
}

/** 用户在原任务里补充/纠正要求：不新建任务，生成契约新版本。 */
export function applyUserBriefUpdate(
  goal: string,
  current: TaskBrief | undefined,
  update: string,
  now = Date.now()
): { brief: TaskBrief; previous?: TaskBrief; version?: TaskBriefVersion } | undefined {
  const clean = update.trim().slice(0, 4000)
  if (!clean) return undefined
  const base = current ?? createTaskBrief({ goal, now })
  if (!base) return undefined
  const patch: Record<string, unknown> = {
    inputs: [{ id: `u_${now.toString(36)}`, label: '用户补充要求', value: clean }],
    constraints: extractConstraints(clean)
  }
  return applyBriefPatch(base, patch, 'user', clean, now)
}

export function formatBriefForPrompt(brief: TaskBrief): string {
  const lines: string[] = [
    `# 当前任务契约 v${brief.version}（每次模型调用都会重新提供；与旧摘要冲突时以这里和运行时状态为准）`,
    `目标：${brief.goal.slice(0, 1200)}`,
    `类型：${brief.kind}；来源：${brief.source}${brief.updatedBy ? `；最近更新：${brief.updatedBy}` : ''}`
  ]
  if (brief.deliverables.length) {
    lines.push(
      '交付物：\n' +
        brief.deliverables
          .map(
            (d) =>
              `- [${d.required ? '必需' : '可选'}] ${d.id} ${d.name}${d.path ? ` → ${d.path}` : ''}${d.format ? `（${d.format}）` : ''}`
          )
          .join('\n')
    )
  } else {
    lines.push('交付物：尚未具体化。若这是多步工作，请先用 update_task_brief 记录可检查的交付物和验收项。')
  }
  if (brief.acceptance.length) {
    lines.push(
      '验收项：\n' +
        brief.acceptance
          .map(
            (a) =>
              `- [${a.required ? '必需' : '可选'}] ${a.id} (${a.kind}) ${a.description}${a.check ? ` · ${a.check.type}` : ''}`
          )
          .join('\n')
    )
  }
  if (brief.constraints.length) lines.push(`约束：\n${brief.constraints.map((x) => `- ${x}`).join('\n')}`)
  if (brief.nonGoals.length) lines.push(`不做：\n${brief.nonGoals.map((x) => `- ${x}`).join('\n')}`)
  if (brief.inputs.length) {
    lines.push(
      `补充输入：\n${brief.inputs
        .slice(-12)
        .map((i) => `- ${i.label}：${i.value}`)
        .join('\n')}`
    )
  }
  if (brief.assumptions.length) {
    lines.push(`已记录假设（不能当成已验证事实）：\n${brief.assumptions.map((x) => `- ${x}`).join('\n')}`)
  }
  if (brief.writeScope.length) lines.push(`声明的写入范围：${brief.writeScope.join('、')}（只有用户确认的任务授权才生效）`)
  if (brief.reviewRequired) lines.push('独立复核：必需或已请求；finish 会由宿主另起只读上下文复核，复核不能替代用户授权。')
  lines.push(
    '边界：用户补充要求会更新这份契约；模型不能自行扩大 writeScope、延长预算、改变审批策略或把未验证写成已验证。'
  )
  return lines.join('\n')
}

export function shortHash(value: string): string {
  return crypto.createHash('sha256').update(value).digest('hex').slice(0, 16)
}
