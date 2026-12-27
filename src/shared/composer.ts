/**
 * 聊天输入框的 `/` 指令与 `@` 引用。
 *
 * 这个模块是纯函数：触发识别、候选过滤、指令解析和引用数据结构。
 * 文件读取、链接抓取、身份 / 会话查询都在主进程 `src/main/composer.ts` 里完成，
 * 渲染层只负责把用户选中的引用随消息一起交给主进程。
 */

import type { AgentUsageMode } from './agents'
import { BINARY_DOCUMENT_EXTENSIONS } from './documents'

/* ---------------------------- 引用 ---------------------------- */

export type ComposerReference =
  | { kind: 'file'; path: string }
  | { kind: 'folder'; path: string }
  | { kind: 'link'; url: string; title?: string }
  | { kind: 'agent'; agentId: string; name: string }
  | { kind: 'session'; sessionId: string; title: string }

export type ComposerAgentReference = Extract<ComposerReference, { kind: 'agent' }>

export function composerReferenceKey(ref: ComposerReference): string {
  switch (ref.kind) {
    case 'file':
    case 'folder':
      return `${ref.kind}:${ref.path}`
    case 'link':
      return `link:${ref.url}`
    case 'agent':
      return `agent:${ref.agentId}`
    case 'session':
      return `session:${ref.sessionId}`
  }
}

/** 同一个引用只保留一条（同文件同时选了「引用」和「委托」时按 key 保留先到的那条）。 */
export function dedupeComposerReferences(refs: readonly ComposerReference[]): ComposerReference[] {
  const seen = new Set<string>()
  const out: ComposerReference[] = []
  for (const ref of refs) {
    const key = composerReferenceKey(ref)
    if (seen.has(key)) continue
    seen.add(key)
    out.push(ref)
  }
  return out
}

/** 给输入框里显示用的短标签（不参与发送内容）。 */
export function composerReferenceLabel(ref: ComposerReference): string {
  switch (ref.kind) {
    case 'file':
    case 'folder': {
      const clean = ref.path.replace(/[\\/]+$/, '')
      const name = clean.split(/[\\/]/).pop() || clean
      return ref.kind === 'folder' ? `${name}/` : name
    }
    case 'link': {
      try {
        return new URL(ref.url).hostname.replace(/^www\./, '') || ref.url
      } catch {
        return ref.url
      }
    }
    case 'agent':
      return `@${ref.name}`
    case 'session':
      return `对话 · ${ref.title}`
  }
}

/**
 * 带 PDF / Word / Excel / PowerPoint 附件的消息要交给 Agent Runtime：
 * 轻量问答只拿到输入框解析出的文本片段，Agent Runtime 才有 document_* 工具按页 / 区域继续读。
 */
export function referencesUseDocumentTools(refs: readonly ComposerReference[]): boolean {
  return refs.some((ref) => {
    if (ref.kind !== 'file') return false
    const lower = ref.path.trim().toLowerCase()
    return BINARY_DOCUMENT_EXTENSIONS.some((ext) => lower.endsWith(ext))
  })
}

export interface ComposerFileCandidate {
  /** 绝对路径；发送时交给主进程读取。 */
  path: string
  /** 工作区内的相对路径（工作区外则是绝对路径），用于输入框里显示的 @ 提及。 */
  relative: string
  name: string
  kind: 'file' | 'folder'
  size?: number
}

export interface ComposerAgentTarget {
  id: string
  name: string
  description: string
  color: string
  kind: 'main' | 'agent'
  /** 至少在一个桌面可见。 */
  active: boolean
  callable: boolean
  shareWork: boolean
  busy: boolean
  currentDesktopKeys: string[]
}

export interface ComposerSessionTarget {
  id: string
  title: string
  updatedAt: number
}

export interface ComposerTargets {
  mode: AgentUsageMode
  peers: ComposerAgentTarget[]
  sessions: ComposerSessionTarget[]
}

/* ---------------------------- 触发识别 ---------------------------- */

export interface ComposerTrigger {
  kind: 'slash' | 'at'
  /** 触发符 `@` / `/` 在文本中的位置。 */
  start: number
  /** 选中候选时要替换掉的结束位置（不含后面的标点）。 */
  end: number
  /** 触发符之后、光标之前的查询文字。 */
  query: string
}

/** 「@小美，帮我」里的全角标点属于正文，不属于提及 token。 */
const MENTION_PUNCTUATION = new Set(['，', '。', '、', '！', '？', '；', '：', '）', '】', '》', '」', '』'])

function isWhitespace(ch: string | undefined): boolean {
  return ch !== undefined && /\s/.test(ch)
}

/**
 * 光标处是否有一个活跃的 `/` 或 `@` 触发。
 *
 * - `/` 只在整段草稿的第一个非空白 token 里生效，输入空格后菜单关闭（参数由回车解析）；
 * - `@` 必须是 token 的开头（`a@b.com` 这种邮箱不会触发）；
 * - `@"带空格的路径"` 支持引号形式，未闭合时一直查到结尾；
 * - 光标离开 token（或在中文标点之后）就不再触发。
 */
export function detectComposerTrigger(text: string, caret: number): ComposerTrigger | null {
  const value = text ?? ''
  const pos = Math.max(0, Math.min(value.length, Number.isFinite(caret) ? caret : value.length))

  const firstNonSpace = value.search(/\S/)
  if (firstNonSpace >= 0 && value[firstNonSpace] === '/') {
    let tokenEnd = firstNonSpace + 1
    while (tokenEnd < value.length && !isWhitespace(value[tokenEnd])) tokenEnd++
    if (pos >= firstNonSpace && pos <= tokenEnd) {
      return {
        kind: 'slash',
        start: firstNonSpace,
        end: tokenEnd,
        query: value.slice(firstNonSpace + 1, pos)
      }
    }
  }

  // 引号提及可以包含空格（@"my file"），无法用「往回找空白」来定位开头。
  const quoteStart = value.lastIndexOf('@"', pos)
  if (quoteStart >= 0 && (quoteStart === 0 || isWhitespace(value[quoteStart - 1]))) {
    const close = value.indexOf('"', quoteStart + 2)
    const tokenEnd = close >= 0 ? close + 1 : value.length
    if (pos <= tokenEnd) {
      return {
        kind: 'at',
        start: quoteStart,
        end: tokenEnd,
        query: value.slice(quoteStart + 2, Math.min(pos, close >= 0 ? close : value.length))
      }
    }
  }

  let start = pos
  while (start > 0 && !isWhitespace(value[start - 1])) start--
  if (value[start] !== '@') return null

  let end = start + 1
  while (end < value.length && !isWhitespace(value[end]) && !MENTION_PUNCTUATION.has(value[end])) end++
  if (pos > end) return null
  return { kind: 'at', start, end, query: value.slice(start + 1, pos) }
}

/** 用于「Esc 关掉之后，同一个触发不要再弹」的去重 key。 */
export function composerTriggerKey(trigger: ComposerTrigger | null): string {
  if (!trigger) return ''
  return `${trigger.kind}:${trigger.start}:${trigger.end}:${trigger.query}`
}

/** 把触发范围替换成选中的提及文字，返回新草稿和光标位置。 */
export function applyComposerTrigger(
  text: string,
  trigger: ComposerTrigger,
  insertion: string
): { text: string; caret: number } {
  const before = text.slice(0, trigger.start)
  const after = text.slice(trigger.end)
  // 选中的提及末尾统一留一个空格，这样光标之后不再被当成同一个 @ token；
  // 原文后面已经是空白就不重复加。
  const nextChar = after[0]
  const suffix =
    insertion.endsWith(' ') ||
    (nextChar !== undefined && (isWhitespace(nextChar) || MENTION_PUNCTUATION.has(nextChar)))
      ? ''
      : ' '
  const next = `${before}${insertion}${suffix}${after}`
  return { text: next, caret: before.length + insertion.length + suffix.length }
}

/** 输入框里显示的 `@` 提及写法；带空格的路径用 `@"…"`。 */
export function composerMentionText(relative: string, kind: 'file' | 'folder'): string {
  let path = relative.replace(/\\/g, '/')
  if (kind === 'folder' && !path.endsWith('/')) path += '/'
  if (/\s/.test(path)) return `@"${path.replace(/"/g, "'")}"`
  return `@${path}`
}

/** 选了桌面智能体之后插入的 @ 写法。 */
export function composerAgentMentionText(name: string): string {
  return `@${name.replace(/\s+/g, ' ').trim()}`
}

/** 去掉用户正文里用于点名桌面智能体的 `@名字`（结构化 directives 仍然携带目标）。 */
export function stripAgentMentions(text: string, names: readonly string[]): string {
  let out = text
  for (const raw of [...new Set(names)].sort((a, b) => b.length - a.length)) {
    const name = raw.trim()
    if (!name) continue
    out = out.split(`@${name}`).join(' ')
  }
  return out
    .replace(/[ \t]{2,}/g, ' ')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n[ \t]+/g, '\n')
    .trim()
}

/* ---------------------------- 指令 ---------------------------- */

export type ComposerCommandGroupId = 'insert' | 'agent' | 'session' | 'mode' | 'view' | 'help'

export const COMPOSER_COMMAND_GROUPS: Record<ComposerCommandGroupId, string> = {
  insert: '添加与引用',
  agent: '智能体',
  session: '对话与任务',
  mode: '模式',
  view: '打开',
  help: '帮助'
}

export interface ComposerCommandDef {
  id: string
  /** 所有可输入的名字（不含 /），第一个作为菜单里的英文别名展示。 */
  names: readonly string[]
  title: string
  description: string
  group: ComposerCommandGroupId
  argHint?: string
  /** 有参数时：`await` 表示没写参数就先补上 `/name ` 等用户输入；`inline` 表示没参数也能直接执行。 */
  args?: 'required' | 'optional'
}

export const COMPOSER_COMMANDS: readonly ComposerCommandDef[] = [
  {
    id: 'file',
    names: ['file', '文件'],
    title: '添加文件',
    description: '挑选一个或多个文件，把内容作为这条消息的参考资料',
    group: 'insert',
    args: 'optional',
    argHint: '/file 路径（也可以直接选文件）'
  },
  {
    id: 'folder',
    names: ['folder', 'dir', '文件夹'],
    title: '添加文件夹',
    description: '引用一个文件夹：附上目录清单，路径仍可按需读取',
    group: 'insert',
    args: 'optional',
    argHint: '/folder 路径'
  },
  {
    id: 'link',
    names: ['link', 'url', '链接'],
    title: '添加链接',
    description: '粘贴网址，抓取网页正文作为参考资料',
    group: 'insert',
    args: 'required',
    argHint: '/link https://…'
  },
  {
    id: 'screen',
    names: ['screen', 'shot', '截图'],
    title: '截取屏幕',
    description: '把此刻的屏幕截图挂到输入框',
    group: 'insert'
  },
  {
    id: 'voice',
    names: ['voice', '语音', '录音'],
    title: '语音输入',
    description: '开始 / 结束录音，把话转成文字',
    group: 'insert'
  },
  {
    id: 'subagent',
    names: ['subagent', '子智能体', '子代理'],
    title: '派生子智能体',
    description: '把一项自包含的任务交给独立上下文的子智能体，结果回传后再汇总',
    group: 'agent',
    args: 'required',
    argHint: '/subagent 调研一下……'
  },
  {
    id: 'call',
    names: ['call', '呼叫', '委托'],
    title: '呼叫桌面智能体',
    description: '打开 / 继续与另一只智能体的对话并发送消息；默认复用上次会话',
    group: 'agent',
    args: 'required',
    argHint: '/call 小美 帮我核对一下…（--new 新开会话，小美,小工 建群聊）'
  },
  {
    id: 'new',
    names: ['new', '新对话'],
    title: '新对话',
    description: '清空当前上下文，开一段新对话',
    group: 'session'
  },
  {
    id: 'compact',
    names: ['compact', '压缩'],
    title: '压缩上下文',
    description: '正在运行 Agent 任务时，把较早的步骤压成摘要',
    group: 'session'
  },
  {
    id: 'stop',
    names: ['stop', '停止'],
    title: '停止当前任务',
    description: '停止正在回答 / 正在执行的当前任务',
    group: 'session'
  },
  {
    id: 'temp',
    names: ['temp', '临时', '临时对话'],
    title: '临时对话',
    description: '切换：不写长期记忆',
    group: 'mode'
  },
  {
    id: 'auto',
    names: ['auto', '自动', '自动模式'],
    title: '自动模式',
    description: '切换：让知了自己拆步骤、连续执行',
    group: 'mode'
  },
  {
    id: 'deep',
    names: ['deep', '深度', '深度规划'],
    title: '深度规划',
    description: '切换：首轮启用 thinking（模型支持时）',
    group: 'mode'
  },
  {
    id: 'messages',
    names: ['messages', '消息', '消息中心', '群聊'],
    title: '消息中心',
    description: '打开私聊、智能体协作、群聊与全部聊天记录',
    group: 'view'
  },
  {
    id: 'history',
    names: ['history', '历史', '历史对话'],
    title: '历史对话',
    description: '打开这段身份的历史对话',
    group: 'view'
  },
  {
    id: 'settings',
    names: ['settings', '设置'],
    title: '打开设置',
    description: '打开知了设置',
    group: 'view'
  },
  {
    id: 'model',
    names: ['model', '模型', '模型设置'],
    title: '模型设置',
    description: '打开模型与密钥设置',
    group: 'view'
  },
  {
    id: 'agents',
    names: ['agents', 'agent', '智能体'],
    title: '智能体与协作设置',
    description: '打开身份、协作与子代理设置',
    group: 'view'
  },
  {
    id: 'help',
    names: ['help', '帮助', '?'],
    title: '指令与提及',
    description: '打开全部指令菜单；任何输入框里输入 @ 可引用文件、链接、对话和桌面智能体',
    group: 'help'
  }
]

const COMMAND_BY_NAME = new Map<string, ComposerCommandDef>()
for (const def of COMPOSER_COMMANDS) {
  for (const name of def.names) COMMAND_BY_NAME.set(name.toLowerCase(), def)
}

export function findComposerCommand(nameOrAlias: string): ComposerCommandDef | undefined {
  return COMMAND_BY_NAME.get(nameOrAlias.trim().replace(/^\//, '').toLowerCase())
}

export function composerCommandMarkdown(def: ComposerCommandDef): string {
  const names = def.names.map((name) => `/${name}`).join(' · ')
  return `${names} — ${def.title}：${def.description}${def.argHint ? `（${def.argHint}）` : ''}`
}

/** 模糊匹配：完全相等 > 前缀 > 包含 > 有序子序列。 */
export function scoreComposerText(query: string, text: string): number {
  const q = query.trim().toLowerCase()
  const t = text.trim().toLowerCase()
  if (!q) return 0
  if (!t) return -1
  if (t === q) return 100
  if (t.startsWith(q)) return 78 - Math.min(20, t.length - q.length)
  const at = t.indexOf(q)
  if (at >= 0) return 58 - Math.min(20, at)
  let qi = 0
  for (const ch of t) {
    if (ch === q[qi]) qi++
    if (qi >= q.length) return 26
  }
  return -1
}

export function filterComposerCommands(query: string): ComposerCommandDef[] {
  const q = query.trim().toLowerCase()
  if (!q) return COMPOSER_COMMANDS.slice()
  const scored = COMPOSER_COMMANDS.map((def, index) => {
    let best = -1
    for (const name of def.names) best = Math.max(best, scoreComposerText(q, name))
    best = Math.max(best, scoreComposerText(q, def.title) - 3)
    best = Math.max(best, scoreComposerText(q, def.description) - 12)
    return { def, score: best, index }
  }).filter((item) => item.score >= 0)
  scored.sort((a, b) => b.score - a.score || a.index - b.index)
  return scored.map((item) => item.def)
}

export interface ParsedSlashCommand {
  command: ComposerCommandDef
  /** 用户实际输入的写法（如 new / 新对话）。 */
  name: string
  /** 名称之后的原文（去掉前导空白，保留后面的所有内容）。 */
  rawInput: string
  /** 这一行在草稿中的起始位置。 */
  start: number
  /** 整行结束位置。 */
  end: number
}

/**
 * 解析一整行 `/指令 参数…`。只有已知指令才会被识别；
 * 不认识的 `/…` 保持普通文本，不吞用户输入（例如以 / 开头的路径）。
 */
export function parseSlashCommand(line: string): ParsedSlashCommand | null {
  const text = line ?? ''
  const start = text.search(/\S/)
  if (start < 0 || text[start] !== '/') return null
  let nameEnd = start + 1
  while (nameEnd < text.length && !isWhitespace(text[nameEnd])) nameEnd++
  const name = text.slice(start + 1, nameEnd)
  const def = COMMAND_BY_NAME.get(name.toLowerCase())
  if (!def) return null
  let argStart = nameEnd
  while (argStart < text.length && isWhitespace(text[argStart])) argStart++
  return {
    command: def,
    name,
    rawInput: text.slice(argStart).trim(),
    start,
    end: text.length
  }
}

/* ---------------------------- 菜单条目 ---------------------------- */

export interface ComposerMenuItem {
  id: string
  group: string
  label: string
  /** 右侧的别名 / 快捷键提示（如 /file）。 */
  alias?: string
  description?: string
  hint?: string
  action:
    | { type: 'command'; commandId: string }
    | { type: 'file'; candidate: ComposerFileCandidate }
  | { type: 'folder'; candidate: ComposerFileCandidate }
  | { type: 'link'; url: string }
  | { type: 'agent'; agentId: string; name: string }
    | { type: 'session'; sessionId: string; title: string }
}

export const COMPOSER_SUBAGENT_DIRECTIVE =
  '用户用输入框里的 /subagent 指令明确要求派生子智能体。请调用 spawn_subagent：instructions 用用户这条任务原文，并补足必要背景使其自包含；给一个简短的 title / taskLabel。等子智能体返回后复核要点并汇总给用户。不要自己把整个任务直接做完，也不要把父任务的私密对话、系统提示或环境塞给子智能体——只提供完成任务所需的最小信息。'

const COMMAND_ORDER = new Map(COMPOSER_COMMANDS.map((def, index) => [def.id, index]))

export function composerCommandMenuItems(query: string): ComposerMenuItem[] {
  // 菜单按定义顺序展示，保证同一组的指令相邻；过滤只决定「显示哪些」。
  const matched = filterComposerCommands(query).slice().sort((a, b) =>
    (COMMAND_ORDER.get(a.id) ?? 0) - (COMMAND_ORDER.get(b.id) ?? 0)
  )
  return matched.map((def) => ({
    id: `command:${def.id}`,
    group: COMPOSER_COMMAND_GROUPS[def.group],
    label: def.title,
    alias: `/${def.names[0]}`,
    description: def.description,
    hint: def.argHint,
    action: { type: 'command', commandId: def.id }
  }))
}

/**
 * 由 `@` 的查询和当前可用的目标，生成菜单条目。
 * 顺序：链接（如果是网址）→ 文件与文件夹 → 桌面智能体 → 最近对话。
 */
export function buildAtMentionMenu(input: {
  query: string
  files: readonly ComposerFileCandidate[]
  targets: ComposerTargets | null
  selfAgentId?: string
}): ComposerMenuItem[] {
  const query = input.query.trim()
  const items: ComposerMenuItem[] = []

  if (/^https?:\/\//i.test(query)) {
    let host = query
    try {
      host = new URL(query).hostname.replace(/^www\./, '')
    } catch {
      /* 保留原样 */
    }
    items.push({
      id: `link:${query}`,
      group: '链接',
      label: `添加链接 · ${host}`,
      description: query,
      action: { type: 'link', url: query }
    })
  }

  for (const candidate of input.files) {
    items.push({
      id: `${candidate.kind}:${candidate.path}`,
      group: '文件与文件夹',
      label: candidate.relative || candidate.name,
      alias: candidate.kind === 'folder' ? '文件夹' : undefined,
      description:
        candidate.kind === 'folder'
          ? '引用文件夹'
          : typeof candidate.size === 'number'
            ? `${Math.max(1, Math.round(candidate.size / 1024))} KB`
            : undefined,
      action: {
        type: candidate.kind === 'folder' ? 'folder' : 'file',
        candidate
      }
    })
  }

  const peers = (input.targets?.peers ?? []).filter(
    (peer) => peer.id !== input.selfAgentId && peer.active && peer.callable
  )
  const matchedPeers = query
    ? peers.filter(
        (peer) =>
          scoreComposerText(query, peer.name) >= 0 ||
          scoreComposerText(query, peer.description) >= 0
      )
    : peers
  for (const peer of matchedPeers.slice(0, 8)) {
    const desc = peer.description || '桌面智能体'
    items.push({
      id: `agent:${peer.id}`,
      group: '桌面智能体',
      label: `${peer.name} · 呼叫`,
      description: `${desc}${peer.busy ? ' · 正忙，会排队' : ''} · 打开 / 继续对话`,
      action: { type: 'agent', agentId: peer.id, name: peer.name }
    })
  }

  const sessions = (input.targets?.sessions ?? []).filter(
    (session) => !query || scoreComposerText(query, session.title) >= 0
  )
  for (const session of sessions.slice(0, query ? 5 : 3)) {
    items.push({
      id: `session:${session.id}`,
      group: '最近对话',
      label: session.title || '未命名对话',
      description: '引用这段历史对话的摘录',
      action: { type: 'session', sessionId: session.id, title: session.title || '未命名对话' }
    })
  }

  return items
}

/** 引用 / 提及被选中后，输入框里显示的原文。 */
export function composerReferenceMention(ref: ComposerReference): string {
  switch (ref.kind) {
    case 'file':
      return `@${ref.path}`
    case 'folder':
      return `@${ref.path.replace(/\/?$/, '/')}`
    case 'link':
      return ref.url
    case 'agent':
      return `@${ref.name}`
    case 'session':
      return `@「${ref.title}」`
  }
}

/** 发送前把带别名的 `@小美` 之类的引用从正文里去掉，得到要交给智能体的正文。 */
export function composerTextWithoutAgentMentions(text: string, refs: readonly ComposerReference[]): string {
  const names = refs.filter((ref) => ref.kind === 'agent').map((ref) => ref.name)
  if (!names.length) return text.trim()
  // `@小美，帮我看看` 去掉点名后残留的开头标点也一并清理掉。
  return stripAgentMentions(text, names).replace(/^[，,、。；;：:]+\s*/, '').trim()
}

/** 粗略的「是不是一个只填了网址的草稿」判断。 */
export function isSingleUrl(text: string): string | null {
  const value = text.trim()
  if (!value || /\s/.test(value)) return null
  if (!/^https?:\/\//i.test(value)) return null
  try {
    const url = new URL(value)
    return url.protocol === 'http:' || url.protocol === 'https:' ? url.toString() : null
  } catch {
    return null
  }
}

/**
 * `/call` 是唯一的智能体联络指令：`/call 小美 正文` 默认复用对话的最近 session；
 * `--new` 强制开一个上下文隔离的新会话，`小美,小工` 则创建 / 使用群聊。
 */
export function splitAgentCommandInput(rawInput: string): {
  targets: string[]
  text: string
  newSession: boolean
} {
  let value = rawInput.trim()
  let newSession = false
  const flag = /^(?:--new|-n)\s+/i.exec(value)
  if (flag) {
    newSession = true
    value = value.slice(flag[0].length).trim()
  }
  const match = /^(\S+)\s*([\s\S]*)$/.exec(value)
  if (!match) return { targets: [], text: '', newSession }
  const targets = match[1]
    .replace(/^@/, '')
    .split(/[,，、]/)
    .map((item) => item.trim())
    .filter(Boolean)
  return { targets, text: match[2].trim(), newSession }
}
