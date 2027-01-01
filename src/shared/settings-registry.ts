/**
 * 设置页的唯一信息架构来源：一级分类、子页、说明、搜索别名与深链目标。
 * 左侧导航、右侧子页 tab、搜索和 `openSettings(target)` 都从这里生成。
 */

export type SettingsGroupId =
  | 'appearance'
  | 'models'
  | 'agents'
  | 'capabilities'
  | 'proactive'
  | 'knowledge'
  | 'system'

export type SettingsSectionId =
  | 'appearance/desktop'
  | 'appearance/greeting'
  | 'appearance/voice'
  | 'appearance/shortcuts'
  | 'models/setup'
  | 'models/keys'
  | 'models/jev'
  | 'models/voice'
  | 'agents/usage'
  | 'agents/collab'
  | 'agents/runtime'
  | 'agents/petnet'
  | 'capabilities/web'
  | 'capabilities/skills'
  | 'capabilities/mcp'
  | 'capabilities/im'
  | 'capabilities/pack'
  | 'capabilities/documents'
  | 'proactive/digest'
  | 'proactive/reminders'
  | 'proactive/watches'
  | 'proactive/goals'
  | 'proactive/automations'
  | 'proactive/policies'
  | 'proactive/evolution'
  | 'proactive/metrics'
  | 'knowledge/memory'
  | 'knowledge/materials'
  | 'system/permissions'
  | 'system/tasks'
  | 'system/evidence'
  | 'system/usage'
  | 'system/data'
  | 'system/update'

export interface SettingsTarget {
  group: SettingsGroupId
  section: SettingsSectionId
  highlight?: string
}

export interface SettingsGroupDef {
  id: SettingsGroupId
  label: string
  /** 左侧导航里的一句话说明：这里改什么 */
  summary: string
}

export interface SettingsSectionDef {
  id: SettingsSectionId
  group: SettingsGroupId
  label: string
  /** 子页顶部的一行说明 */
  description: string
  /** 搜索命中与深链别名（例如 日报、晨报、Key、MCP） */
  aliases: string[]
}

export const SETTINGS_GROUPS: SettingsGroupDef[] = [
  { id: 'appearance', label: '外观与交互', summary: '桌面、主题、语音、发送行为与快捷键' },
  { id: 'models', label: '模型与判断', summary: '主模型、自动判断、语音模型与密钥' },
  { id: 'agents', label: '智能体与协作', summary: '使用方式、身份、协作、运行与子代理' },
  { id: 'capabilities', label: '能力与连接', summary: '联网、Skills、MCP、IM 与能力包' },
  { id: 'proactive', label: '主动与自动化', summary: '每日简报、提醒、关注任务、目标与规则' },
  { id: 'knowledge', label: '记忆与资料', summary: '长期记忆与资料库' },
  { id: 'system', label: '权限与数据', summary: '权限、任务记录、证据、用量与更新' }
]

export const SETTINGS_SECTIONS: SettingsSectionDef[] = [
  {
    id: 'appearance/desktop',
    group: 'appearance',
    label: '桌面与菜单栏',
    description: '主题（浅色 / 深色 / 跟随系统）、置顶强度、小球大小、开机自启与菜单栏图标。',
    aliases: [
      '主题',
      '外观',
      '亮色',
      '浅色',
      '深色',
      '暗色',
      '跟随系统',
      'theme',
      'appearance',
      '桌面',
      '置顶',
      '小球',
      '开机自启',
      '菜单栏',
      '托盘',
      'topLevel',
      '托盘图标'
    ]
  },
  {
    id: 'appearance/greeting',
    group: 'appearance',
    label: '招呼卡与说话气泡',
    description: '左上 / 右上角的新内容提示卡（每日简报、外部新闻、邮箱消息）、能力建议与智能体之间的说话气泡。',
    aliases: [
      '招呼',
      '打招呼',
      '问候',
      '提示卡',
      '弹窗',
      '新消息',
      '能力建议',
      '说话气泡',
      'speech_bubble',
      '角落',
      'greeting',
      'nudge',
      'tips'
    ]
  },
  {
    id: 'appearance/voice',
    group: 'appearance',
    label: '语音与朗读',
    description: '语音提问开关、音色、语速、自动朗读与屏幕文字。',
    aliases: [
      '语音',
      '朗读',
      '音色',
      '语速',
      '自动朗读',
      '浏览器语音',
      '屏幕文字',
      '屏幕回答',
      '大字',
      '字幕',
      'speech bubble',
      'screen text'
    ]
  },
  {
    id: 'appearance/shortcuts',
    group: 'appearance',
    label: '交互与快捷键',
    description: '智能体执行中按 Enter / 发送的行为，以及全局快捷键与常用按键说明。',
    aliases: [
      '快捷键',
      '热键',
      'shortcut',
      'hotkey',
      '键盘',
      '交互',
      '繁忙',
      '插话',
      '排队',
      '发送行为'
    ]
  },
  {
    id: 'models/keys',
    group: 'models',
    label: '模型与密钥',
    description: '连接供应商、添加模型，或更换当前使用的模型和 Key。',
    aliases: ['api key', 'key', '密钥', 'deepseek', '模型', '供应商', '模型角色', 'routerplus', '配置文件', 'config', 'json']
  },
  {
    id: 'models/jev',
    group: 'models',
    label: '自动判断（Jev）',
    description: '判断开关、提供商与模型、Key 与端点。',
    aliases: [
      'jev',
      '判断',
      'typesafe',
      '自动判断',
      '判断模型',
      'openai',
      'claude',
      'anthropic',
      'gemini',
      'deepseek',
      '提供商'
    ]
  },
  {
    id: 'models/voice',
    group: 'models',
    label: '语音模型',
    description: '千问实时通话模型与密钥，以及普通语音的转写和合成服务。',
    aliases: ['asr', 'tts', 'qwen', '千问', '实时语音', 'realtime', 'qwen-audio', '语音模型', '朗读引擎', '语音识别服务', '语音合成']
  },
  {
    id: 'models/setup',
    group: 'models',
    label: '快速设置',
    description: '先连接主模型，再按需配置自动判断、实时通话和系统权限。',
    aliases: ['初始化', '首次使用', '开始使用', '新手引导', '配置向导', 'setup']
  },
  {
    id: 'agents/usage',
    group: 'agents',
    label: '使用方式与身份',
    description: '单/多智能体使用方式、身份列表、新建/复制身份与身份提示词。',
    aliases: ['智能体', '身份', '使用方式', '模式', '提示词', 'identity', 'persona', '新建身份']
  },
  {
    id: 'agents/collab',
    group: 'agents',
    label: '智能体会话与信任',
    description: '每个对话的多个 session、智能体协作、群聊与委托信任；需要时打开抽屉。',
    aliases: ['协作', '会话', '线程', '群聊', '委托', '信任', 'peer', 'thread']
  },
  {
    id: 'agents/runtime',
    group: 'agents',
    label: '运行与工具',
    description: 'Agent 运行时、思考深度、确认模式、预算、上下文与项目/工作区上下文。',
    aliases: [
      '运行时',
      'runtime',
      '思考',
      'thinking',
      '确认',
      '预算',
      '上下文',
      'context',
      '项目',
      'project',
      '自动执行',
      '节奏',
      'cua',
      'computer use',
      'computer-use',
      '操作桌面',
      '桌面操作',
      '操作电脑',
      '界面操作',
      '界面自动化',
      '旧版',
      '旧版自动',
      '快速模式',
      'legacy',
      'jev',
      'JEV',
      'Jev 判断'
    ]
  },
  {
    id: 'agents/petnet',
    group: 'agents',
    label: '子代理宠物网',
    description: '子代理显示、并发、舞台尺寸与动画。',
    aliases: ['子代理', '宠物网', '舞台', 'stage', '并发', '动画']
  },
  {
    id: 'capabilities/web',
    group: 'capabilities',
    label: '联网搜索',
    description: '联网开关、每次搜索上限、结果数与正文/确认。',
    aliases: ['联网', '搜索', 'web', 'search', 'fetch', '网页']
  },
  {
    id: 'capabilities/skills',
    group: 'capabilities',
    label: 'Skills',
    description: 'Skills 开关、导入、已安装列表与自动沉淀候选。',
    aliases: ['skills', 'skill', '技能', '候选', '沉淀']
  },
  {
    id: 'capabilities/mcp',
    group: 'capabilities',
    label: 'MCP 服务器',
    description: 'MCP 服务器列表、编辑、测试、启用与工具筛选。',
    aliases: ['mcp', '服务器', 'server', '工具']
  },
  {
    id: 'capabilities/im',
    group: 'capabilities',
    label: 'IM 接入',
    description: 'Telegram / 飞书配对与投递路由。',
    aliases: ['im', 'telegram', '飞书', 'feishu', '机器人', '配对']
  },
  {
    id: 'capabilities/pack',
    group: 'capabilities',
    label: '能力包',
    description: '导出 / 导入 Skills 与 MCP 配置；安装 Agent Plugins；导出 / 导入可携带上下文包。',
    aliases: ['能力包', 'pack', '导出', '导入', '上下文包', 'context bundle', 'AGENTS.md']
  },
  {
    id: 'capabilities/documents',
    group: 'capabilities',
    label: '文稿阅读器',
    description: '内置文稿格式、能力包接入的文稿提供方，以及独立阅读器入口。',
    aliases: [
      '文稿',
      '文档',
      '阅读器',
      '解析器',
      'Office',
      'Word',
      'DOCX',
      'Excel',
      'XLSX',
      'PowerPoint',
      'PPTX',
      'PDF',
      'Markdown',
      'documents'
    ]
  },
  {
    id: 'proactive/digest',
    group: 'proactive',
    label: '每日简报',
    description: '默认发送时间、晨报/晚报窗口、分组方式与空内容策略。',
    aliases: ['日报', '简报', '晨报', '晚报', '每日简报', 'digest', '发送时间', '今日', 'briefing']
  },
  {
    id: 'proactive/reminders',
    group: 'proactive',
    label: '提醒与安静',
    description: '主动智能体总开关、安静时段、每日总提醒上限与收件箱消息接口。',
    aliases: [
      '提醒',
      '安静',
      '免打扰',
      'quiet',
      'daily limit',
      '收件箱',
      '收件箱接口',
      '收件箱消息接口',
      'inbox api',
      'webhook',
      '活动',
      '新闻'
    ]
  },
  {
    id: 'proactive/watches',
    group: 'proactive',
    label: '关注任务',
    description: '关注任务列表、暂停/恢复、运行记录与跨设备接管。',
    aliases: ['关注任务', '关注', 'watch', '监控', '运行记录', '跨设备']
  },
  {
    id: 'proactive/goals',
    group: 'proactive',
    label: '目标与承诺',
    description: '长期目标与待确认承诺入口。',
    aliases: ['目标', '承诺', 'goal', 'commitment', '待确认']
  },
  {
    id: 'proactive/automations',
    group: 'proactive',
    label: '自动化',
    description: '普通自动化任务。',
    aliases: ['自动化', 'automation', 'cron', '定时']
  },
  {
    id: 'proactive/policies',
    group: 'proactive',
    label: '主动规则',
    description: '主动规则列表与编辑。',
    aliases: ['规则', 'policy', '主动规则', '审批', '打扰']
  },
  {
    id: 'proactive/evolution',
    group: 'proactive',
    label: '自主演化',
    description:
      '空闲时自动反思、每日模型调用预算、最短间隔与是否自动执行代码类演化或受控自主管理动作（默认不自动执行）。',
    aliases: [
      '自主演化',
      '自我演化',
      '反思',
      '反思调度',
      '空闲反思',
      '演化',
      'evolution',
      'reflection',
      'self',
      '空闲',
      '自动执行',
      '预算',
      'autoExecute',
      'idle',
      '意图',
      '演化目标'
    ]
  },
  {
    id: 'proactive/metrics',
    group: 'proactive',
    label: '指标与记录',
    description: '主动指标摘要与运行记录入口。',
    aliases: ['指标', 'metrics', '统计', '记录', '运行记录']
  },
  {
    id: 'knowledge/memory',
    group: 'knowledge',
    label: '记忆',
    description: '记忆开关、写入策略与注入条数；管理记忆在抽屉里。',
    aliases: ['记忆', 'memory', '置顶', '注入']
  },
  {
    id: 'knowledge/materials',
    group: 'knowledge',
    label: '资料',
    description: '导入、检索测试与资料管理。',
    aliases: ['资料', 'materials', '文档', '检索', '知识库']
  },
  {
    id: 'system/permissions',
    group: 'system',
    label: '权限',
    description: '辅助功能、屏幕录制、麦克风、自动化权限与自检。',
    aliases: ['权限', 'permission', '辅助功能', '屏幕录制', '麦克风', '自动化权限']
  },
  {
    id: 'system/tasks',
    group: 'system',
    label: '任务记录与回滚',
    description: '任务记录、回滚、导出与复盘候选。',
    aliases: ['任务', '记录', '回滚', 'checkpoint', 'review', '复盘', '检查点']
  },
  {
    id: 'system/evidence',
    group: 'system',
    label: '证据',
    description: '证据保留天数与清空任务证据。',
    aliases: ['证据', 'evidence', '截图', '保留']
  },
  {
    id: 'system/usage',
    group: 'system',
    label: '用量与花费',
    description: '今日、本月与累计花费。',
    aliases: ['花费', '用量', 'cost', 'usage', 'token', '账单']
  },
  {
    id: 'system/data',
    group: 'system',
    label: '数据',
    description: '清空追问历史与退出知了。',
    aliases: ['数据', '清空', '历史', '退出', 'data', 'quit']
  },
  {
    id: 'system/update',
    group: 'system',
    label: '软件更新',
    description: '检查新版本并升级知了。',
    aliases: ['更新', '升级', '版本', 'update', 'upgrade', '检查更新']
  }
]

export const SETTINGS_GROUP_MAP: Record<SettingsGroupId, SettingsGroupDef> = Object.fromEntries(
  SETTINGS_GROUPS.map((g) => [g.id, g])
) as Record<SettingsGroupId, SettingsGroupDef>

export const SETTINGS_SECTION_MAP: Record<SettingsSectionId, SettingsSectionDef> =
  Object.fromEntries(SETTINGS_SECTIONS.map((s) => [s.id, s])) as Record<
    SettingsSectionId,
    SettingsSectionDef
  >

const GROUP_IDS = new Set<string>(SETTINGS_GROUPS.map((g) => g.id))
const SECTION_IDS = new Set<string>(SETTINGS_SECTIONS.map((s) => s.id))

export function isSettingsGroup(value: unknown): value is SettingsGroupId {
  return typeof value === 'string' && GROUP_IDS.has(value)
}

export function isSettingsSection(value: unknown): value is SettingsSectionId {
  return typeof value === 'string' && SECTION_IDS.has(value)
}

/** 构造一个合法 target；section 必须属于 group。 */
export function settingsTarget(section: SettingsSectionId, highlight?: string): SettingsTarget {
  const def = SETTINGS_SECTION_MAP[section]
  return highlight ? { group: def.group, section, highlight } : { group: def.group, section }
}

/** 校验并规整来自 IPC / localStorage 的 target，避免把任意对象传进界面。 */
export function normalizeSettingsTarget(value: unknown): SettingsTarget | undefined {
  if (!value || typeof value !== 'object') return undefined
  const raw = value as Record<string, unknown>
  const section = raw['section']
  if (!isSettingsSection(section)) return undefined
  const def = SETTINGS_SECTION_MAP[section]
  const group = raw['group']
  if (group !== undefined && !isSettingsGroup(group)) return undefined
  if (group !== undefined && group !== def.group) return undefined
  const highlight = raw['highlight']
  return {
    group: def.group,
    section,
    ...(typeof highlight === 'string' && highlight ? { highlight } : {})
  }
}

export function sectionsForGroup(group: SettingsGroupId): SettingsSectionDef[] {
  return SETTINGS_SECTIONS.filter((s) => s.group === group)
}

export interface SettingsSearchResult {
  section: SettingsSectionDef
  group: SettingsGroupDef
  /** 命中的字段说明，便于提示为什么出现 */
  matched: string
}

/**
 * 设置搜索：匹配子页名、一级分类名、说明和别名。
 * 结果按「子页名直接命中 → 别名命中」的权重排序，保证「每日简报」「记忆」「MCP」「API Key」
 * 能直接落到对应子页。
 */
export function searchSettings(query: string, limit = 12): SettingsSearchResult[] {
  const q = query.trim().toLowerCase()
  if (!q) return []
  const tokens = q.split(/\s+/).filter(Boolean)
  const scored: Array<SettingsSearchResult & { score: number }> = []
  for (const section of SETTINGS_SECTIONS) {
    const group = SETTINGS_GROUP_MAP[section.group]
    const haystacks: Array<{ text: string; weight: number; label: string }> = [
      { text: section.label, weight: 60, label: '子页' },
      { text: group.label, weight: 30, label: '分类' },
      { text: section.description, weight: 25, label: '说明' },
      { text: section.aliases.join(' '), weight: 40, label: '别名' },
      { text: section.id, weight: 20, label: 'ID' }
    ]
    let score = 0
    let matched = ''
    let allTokens = true
    for (const token of tokens) {
      let tokenHit = false
      for (const h of haystacks) {
        if (h.text.toLowerCase().includes(token)) {
          tokenHit = true
          score += h.weight
          if (!matched) matched = h.label
        }
      }
      if (!tokenHit) allTokens = false
    }
    if (!allTokens || score === 0) continue
    // 名称完全相等或前缀命中更靠前
    if (section.label.toLowerCase() === q) score += 100
    else if (section.label.toLowerCase().startsWith(q)) score += 50
    scored.push({ section, group, matched, score })
  }
  return scored
    .sort((a, b) => b.score - a.score || a.section.id.localeCompare(b.section.id))
    .slice(0, limit)
    .map(({ section, group, matched }) => ({ section, group, matched }))
}

/** 旧的九个顶层 tab 到新子页的一次性迁移映射。 */
export function legacySettingsPageTarget(page: string): SettingsTarget {
  switch (page) {
    case 'appearance':
      return settingsTarget('appearance/desktop')
    case 'agents':
      return settingsTarget('agents/usage')
    case 'agent':
      return settingsTarget('agents/runtime')
    case 'knowledge':
      return settingsTarget('knowledge/memory')
    case 'integration':
      return settingsTarget('capabilities/mcp')
    case 'automation':
      return settingsTarget('proactive/digest')
    case 'config':
      return settingsTarget('models/keys')
    case 'system':
      return settingsTarget('system/permissions')
    case 'general':
    default:
      return settingsTarget('models/keys')
  }
}

/** 当前页面存储值的解析：既支持新 section id，也迁移旧 page 名。 */
export function parseSettingsPage(value: string | null | undefined): SettingsTarget | undefined {
  if (!value) return undefined
  if (isSettingsSection(value)) return settingsTarget(value)
  if (['general', 'appearance', 'agents', 'agent', 'knowledge', 'integration', 'automation', 'config', 'system'].includes(value)) {
    return legacySettingsPageTarget(value)
  }
  return undefined
}
