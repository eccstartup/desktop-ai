import { useCallback, useEffect, useState } from 'react'
import type { Settings } from '../../../shared/types'
import type { AgentTask, AppNotification, Automation, CommitmentCandidate, MaterialMeta, MaterialSearchHit, MemoryRecord, ProactiveGoal, ProactiveMetrics, ProactivePolicyRule, ReviewCandidate, SkillCandidate, SkillMeta, Watch, WatchAutonomy, WatchTrigger } from '../../../shared/agent'
import { EvidenceHistory } from './EvidenceHistory'

function Toggle({ value, onChange }: { value: boolean; onChange: (v: boolean) => void }) {
  return (
    <button
      className={`toggle ${value ? 'toggle--on' : ''}`}
      role="switch"
      aria-checked={value}
      onClick={() => onChange(!value)}
    >
      <span />
    </button>
  )
}

function Num({
  value,
  onChange,
  min,
  max
}: {
  value: number
  onChange: (v: number) => void
  min?: number
  max?: number
}) {
  return (
    <input
      className="input input--mini"
      type="number"
      min={min}
      max={max}
      value={value}
      onChange={(e) => onChange(Number(e.target.value))}
    />
  )
}

interface McpServerConfigView {
  type?: 'stdio' | 'http'
  command?: string
  args?: string[]
  env?: Record<string, string>
  url?: string
  headers?: Record<string, string>
  enabled?: boolean
  timeoutMs?: number
  tools?: { allow?: string[]; deny?: string[]; confirm?: string[] }
  exposure?: 'auto' | 'direct' | 'deferred'
  oauth?: {
    clientId?: string
    clientSecret?: string
    callbackPort?: number
    scope?: string
    clientName?: string
    authServerMetadataUrl?: string
  }
}

interface McpFormState {
  name: string
  type: 'stdio' | 'http'
  command: string
  argsText: string
  url: string
  envText: string
  headersText: string
  secretsText: string
  enabled: boolean
  exposure: 'auto' | 'direct' | 'deferred'
  oauthEnabled: boolean
  oauthClientId: string
  oauthCallbackPort: string
  oauthScope: string
  hint?: string
}

const MCP_TEMPLATES: Array<{
  id: string
  label: string
  desc: string
  requiresFolder?: boolean
  base: McpServerConfigView
  hint?: string
}> = [
  {
    id: 'filesystem',
    label: '本地文件夹',
    desc: '读写指定文件夹里的文件',
    requiresFolder: true,
    base: {
      type: 'stdio',
      command: 'npx',
      args: ['-y', '@modelcontextprotocol/server-filesystem']
    }
  },
  {
    id: 'memory',
    label: '持久记忆',
    desc: '知识图谱式长期记忆',
    base: { type: 'stdio', command: 'npx', args: ['-y', '@modelcontextprotocol/server-memory'] }
  },
  {
    id: 'sequential',
    label: '顺序思考',
    desc: '分步推理辅助',
    base: { type: 'stdio', command: 'npx', args: ['-y', '@modelcontextprotocol/server-sequential-thinking'] }
  },
  {
    id: 'playwright',
    label: '浏览器自动化',
    desc: '用浏览器打开页面、点击、截图',
    base: { type: 'stdio', command: 'npx', args: ['-y', '@playwright/mcp@latest'] }
  },
  {
    id: 'github',
    label: 'GitHub',
    desc: '仓库、Issue、PR（需要 Token）',
    base: {
      type: 'stdio',
      command: 'npx',
      args: ['-y', '@modelcontextprotocol/server-github'],
      env: { GITHUB_PERSONAL_ACCESS_TOKEN: '${secret:github_token}' }
    },
    hint: '请在下方密钥里填写 github_token=你的 GitHub Token'
  }
]

function parseKv(text: string): Record<string, string> {
  const out: Record<string, string> = {}
  for (const line of text.split(/\r?\n/)) {
    const t = line.trim()
    if (!t || t.startsWith('#')) continue
    const i = t.indexOf('=')
    if (i <= 0) continue
    out[t.slice(0, i).trim()] = t.slice(i + 1).trim()
  }
  return out
}

function formatKv(obj?: Record<string, string>): string {
  return Object.entries(obj ?? {})
    .map(([k, v]) => `${k}=${v}`)
    .join('\n')
}

function parseArgs(text: string): string[] {
  const t = text.trim()
  if (!t) return []
  if (t.startsWith('[')) {
    try {
      const parsed = JSON.parse(t) as unknown
      if (Array.isArray(parsed)) return parsed.map(String)
    } catch {
      /* fall through */
    }
  }
  return t
    .split(/\r?\n/)
    .map((x) => x.trim())
    .filter(Boolean)
}

export function CapabilitySettings({
  settings,
  patch
}: {
  settings: Settings
  patch: (p: Partial<Settings>) => Promise<void> | void
}) {
  const [memories, setMemories] = useState<MemoryRecord[]>([])
  const [memoryQuery, setMemoryQuery] = useState('')
  const [skills, setSkillList] = useState<SkillMeta[]>([])
  const [materials, setMaterials] = useState<MaterialMeta[]>([])
  const [materialUrl, setMaterialUrl] = useState('')
  const [materialOwner, setMaterialOwner] = useState('')
  const [materialAgents, setMaterialAgents] = useState<Array<{ id: string; name: string }>>([])
  const [materialQuery, setMaterialQuery] = useState('')
  const [materialHits, setMaterialHits] = useState<MaterialSearchHit[]>([])
  const [taskHistory, setTaskHistory] = useState<{ taskId: string; evidenceId?: string } | null>(null)
  const [candidates, setCandidates] = useState<SkillCandidate[]>([])
  const [editingSkill, setEditingSkill] = useState<{ name: string; builtin: boolean } | null>(null)
  const [editBody, setEditBody] = useState('')
  const [tasks, setTasks] = useState<AgentTask[]>([])
  const [reviews, setReviews] = useState<ReviewCandidate[]>([])
  const [servers, setServers] = useState<
    Array<{
      name: string
      status: string
      lastError?: string
      oauth?: { authorized: boolean; configured: boolean; expiresAt?: number }
      tools: Array<{ mapped: string; original: string; risk: string }>
    }>
  >([])
  const [mcpJson, setMcpJson] = useState('')
  const [mcpRaw, setMcpRaw] = useState<Record<string, McpServerConfigView>>({})
  const [mcpEditing, setMcpEditing] = useState<McpFormState | null>(null)
  const [watches, setWatches] = useState<Watch[]>([])
  const [goals, setGoals] = useState<ProactiveGoal[]>([])
  const [pausedAll, setPausedAll] = useState(false)
  const [notifications, setNotifications] = useState<AppNotification[]>([])
  const [channels, setChannels] = useState<
    Array<{
      id: string
      enabled: boolean
      pairedChats: string[]
      status: { state: string; error?: string }
      hasCredential: boolean
      readOnlyRemote?: boolean
      deliver?: { watch: boolean; task: boolean; budget: boolean; ask: boolean }
      meta?: { username?: string }
    }>
  >([])
  const [automations, setAutomations] = useState<Automation[]>([])
  const [note, setNote] = useState<string | null>(null)
  const [testQuery, setTestQuery] = useState('')
  const [testResults, setTestResults] = useState<Array<{ title: string; url: string; snippet: string }>>([])
  const [watchName, setWatchName] = useState('')
  const [watchGoal, setWatchGoal] = useState('')
  const [watchCron, setWatchCron] = useState('0 9 * * *')
  const [watchTriggerType, setWatchTriggerType] = useState<'schedule' | 'interval' | 'app' | 'file' | 'web' | 'mcp' | 'calendar' | 'mail' | 'clipboard' | 'window' | 'im' | 'once' | 'manual'>('schedule')
  const [watchEveryMin, setWatchEveryMin] = useState('60')
  const [watchApp, setWatchApp] = useState('')
  const [watchFile, setWatchFile] = useState('')
  const [watchWebUrl, setWatchWebUrl] = useState('')
  const [watchMcpTool, setWatchMcpTool] = useState('')
  const [watchMcpArgs, setWatchMcpArgs] = useState('')
  const [watchImChannel, setWatchImChannel] = useState('')
  const [watchImChatId, setWatchImChatId] = useState('')
  const [watchImContains, setWatchImContains] = useState('')
  const [watchImChatType, setWatchImChatType] = useState<'group' | 'private'>('group')
  const [watchAutonomy, setWatchAutonomy] = useState<WatchAutonomy>('notify')
  const [watchGoalId, setWatchGoalId] = useState('')
  const [watchMaxPerDay, setWatchMaxPerDay] = useState('')
  const [goalName, setGoalName] = useState('')
  const [goalDesc, setGoalDesc] = useState('')
  const [goalDeadline, setGoalDeadline] = useState('')
  const [showObserved, setShowObserved] = useState(false)
  const [commitments, setCommitments] = useState<CommitmentCandidate[]>([])
  const [policies, setPolicies] = useState<ProactivePolicyRule[]>([])
  const [metrics, setMetrics] = useState<ProactiveMetrics | null>(null)
  const [metricsDays, setMetricsDays] = useState(7)
  const [policyEditingId, setPolicyEditingId] = useState<string | null>(null)
  const [goalReviewId, setGoalReviewId] = useState<string | null>(null)
  const [goalReviewText, setGoalReviewText] = useState('')
  const [goalReviewProgress, setGoalReviewProgress] = useState('')
  const [policyDraft, setPolicyDraft] = useState('')
  const [watchOnceAt, setWatchOnceAt] = useState(() => {
    const d = new Date(Date.now() + 24 * 3600_000)
    const pad = (n: number) => String(n).padStart(2, '0')
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`
  })
  const [watchCalendarName, setWatchCalendarName] = useState('')
  const [watchMailMailbox, setWatchMailMailbox] = useState('')
  const [watchMailFrom, setWatchMailFrom] = useState('')
  const [watchMailSubject, setWatchMailSubject] = useState('')
  const [watchClipboardContains, setWatchClipboardContains] = useState('')
  const [watchWindowApp, setWatchWindowApp] = useState('')
  const [watchWindowTitle, setWatchWindowTitle] = useState('')
  const [askDrafts, setAskDrafts] = useState<Record<string, string>>({})
  const [autoName, setAutoName] = useState('')
  const [autoGoal, setAutoGoal] = useState('')
  const [autoCron, setAutoCron] = useState('0 9 * * *')
  const [autoTools, setAutoTools] = useState('fs_search, web_search')
  const [autoDryRun, setAutoDryRun] = useState(false)
  const [tgToken, setTgToken] = useState('')
  const [fsAppId, setFsAppId] = useState('')
  const [fsSecret, setFsSecret] = useState('')
  const [pairCodes, setPairCodes] = useState<Record<string, string>>({})
  const [pairLinks, setPairLinks] = useState<Record<string, string>>({})

  const refresh = useCallback(() => {
    void window.zhiliao.memoryList().then(setMemories).catch(() => undefined)
    void window.zhiliao.skillsList().then(setSkillList).catch(() => undefined)
    void window.zhiliao.materialsList().then(setMaterials).catch(() => undefined)
    void window.zhiliao.agentsList().then(setMaterialAgents).catch(() => undefined)
    void window.zhiliao.skillCandidates().then(setCandidates).catch(() => undefined)
    void window.zhiliao.agentStoredTasks().then(setTasks).catch(() => undefined)
    void window.zhiliao.reviewCandidates().then(setReviews).catch(() => undefined)
    void window.zhiliao.mcpList().then((s) => setServers(s as typeof servers)).catch(() => undefined)
    void window.zhiliao
      .mcpRaw()
      .then((raw) => {
        setMcpRaw(raw as Record<string, McpServerConfigView>)
        setMcpJson(JSON.stringify({ mcpServers: raw }, null, 2))
      })
      .catch(() => undefined)
    void window.zhiliao.watchesList().then(setWatches).catch(() => undefined)
    void window.zhiliao.goalsList().then(setGoals).catch(() => undefined)
    void window.zhiliao.automationsList().then(setAutomations).catch(() => undefined)
    void window.zhiliao.watchesPaused().then(setPausedAll).catch(() => undefined)
    void window.zhiliao.notificationsList().then((n) => setNotifications(n as typeof notifications)).catch(() => undefined)
    void window.zhiliao.channelsList().then((c) => setChannels(c as typeof channels)).catch(() => undefined)
    void window.zhiliao.commitmentsList().then(setCommitments).catch(() => undefined)
    void window.zhiliao.policyList().then(setPolicies).catch(() => undefined)
    void window.zhiliao.proactiveMetrics(metricsDays).then(setMetrics).catch(() => undefined)
  }, [metricsDays])

  useEffect(() => {
    refresh()
  }, [refresh])

  useEffect(() => {
    const off = window.zhiliao.onEvent((evt) => {
      if (evt.type === 'notification:new') refresh()
    })
    return off
  }, [refresh])

  const flash = (text: string): void => {
    setNote(text)
    window.setTimeout(() => setNote(null), 3200)
  }
  const materialOwnerLabel = (id?: string): string =>
    id ? (materialAgents.find((a) => a.id === id)?.name ?? id) : '所有智能体共享'

  const buildWatchTrigger = (): WatchTrigger => {
    if (watchTriggerType === 'interval') {
      return { type: 'interval', everyMs: Math.max(60_000, Number(watchEveryMin) * 60_000 || 3_600_000) }
    }
    if (watchTriggerType === 'app') return { type: 'app', app: watchApp.trim(), event: 'activate' }
    if (watchTriggerType === 'file') return { type: 'file', path: watchFile.trim() }
    if (watchTriggerType === 'web') {
      return {
        type: 'web',
        url: watchWebUrl.trim(),
        everyMs: Math.max(5, Number(watchEveryMin) || 15) * 60_000
      }
    }
    if (watchTriggerType === 'mcp') {
      const raw = watchMcpArgs.trim()
      let args: Record<string, unknown> | undefined
      if (raw) {
        let parsed: unknown
        try {
          parsed = JSON.parse(raw)
        } catch {
          throw new Error('MCP 参数不是合法 JSON')
        }
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
          throw new Error('MCP 参数必须是 JSON 对象')
        }
        args = parsed as Record<string, unknown>
      }
      return {
        type: 'mcp',
        tool: watchMcpTool.trim(),
        ...(args ? { args } : {}),
        everyMs: Math.max(5, Number(watchEveryMin) || 15) * 60_000
      }
    }
    if (watchTriggerType === 'calendar') {
      return {
        type: 'calendar',
        ...(watchCalendarName.trim() ? { calendar: watchCalendarName.trim() } : {}),
        everyMs: Math.max(5, Number(watchEveryMin) || 15) * 60_000
      }
    }
    if (watchTriggerType === 'mail') {
      return {
        type: 'mail',
        ...(watchMailMailbox.trim() ? { mailbox: watchMailMailbox.trim() } : {}),
        ...(watchMailFrom.trim() ? { fromContains: watchMailFrom.trim() } : {}),
        ...(watchMailSubject.trim() ? { subjectContains: watchMailSubject.trim() } : {}),
        everyMs: Math.max(5, Number(watchEveryMin) || 15) * 60_000
      }
    }
    if (watchTriggerType === 'clipboard') {
      return {
        type: 'clipboard',
        ...(watchClipboardContains.trim() ? { contains: watchClipboardContains.trim() } : {}),
        everyMs: Math.max(1, Number(watchEveryMin) || 1) * 60_000
      }
    }
    if (watchTriggerType === 'window') {
      return {
        type: 'window',
        ...(watchWindowApp.trim() ? { app: watchWindowApp.trim() } : {}),
        ...(watchWindowTitle.trim() ? { titleContains: watchWindowTitle.trim() } : {}),
        everyMs: Math.max(1, Number(watchEveryMin) || 1) * 60_000
      }
    }
    if (watchTriggerType === 'once') {
      const at = Date.parse(watchOnceAt)
      if (!Number.isFinite(at)) throw new Error('一次性时间格式不正确')
      return { type: 'once', at }
    }
    if (watchTriggerType === 'manual') return { type: 'manual' }
    if (watchTriggerType === 'im') {
      return {
        type: 'im',
        chatType: watchImChatType,
        channelId: watchImChannel.trim() || undefined,
        chatId: watchImChatId.trim() || undefined,
        contains: watchImContains.trim() || undefined
      } as WatchTrigger
    }
    return { type: 'schedule', cron: watchCron }
  }
  const triggerLabel = (t: WatchTrigger): string => {
    if (t.type === 'schedule') return `定时 ${t.cron}`
    if (t.type === 'interval') return `每 ${Math.round(t.everyMs / 60_000)} 分钟`
    if (t.type === 'app') return `打开 ${t.app} 时`
    if (t.type === 'file') return `文件变更 ${t.path}`
    if (t.type === 'web') return `网页变化 ${t.url}`
    if (t.type === 'mcp') return `MCP ${t.tool}（每 ${Math.round((t.everyMs ?? 900000) / 60_000)} 分钟）`
    if (t.type === 'calendar') return `日历${t.calendar ? ` ${t.calendar}` : ''}变化（每 ${Math.round((t.everyMs ?? 900000) / 60_000)} 分钟）`
    if (t.type === 'mail') return `邮件${t.mailbox ? ` ${t.mailbox}` : ''}到达（每 ${Math.round((t.everyMs ?? 900000) / 60_000)} 分钟）`
    if (t.type === 'clipboard') return `剪贴板变化（每 ${Math.max(1, Math.round((t.everyMs ?? 10_000) / 60_000))} 分钟）`
    if (t.type === 'window') return `窗口变化 ${t.app ?? ''}${t.titleContains ? `「${t.titleContains}」` : ''}`
    if (t.type === 'im') return `IM ${t.chatType === 'private' ? '私聊' : '群聊'}${t.contains ? ` 含「${t.contains}」` : ''}`
    if (t.type === 'once') return `一次 ${new Date(t.at).toLocaleString()}`
    return '手动'
  }
  const autonomyLabel: Record<WatchAutonomy, string> = {
    observe: '观察',
    notify: '通知',
    act: '执行'
  }
  const goalStatusLabel: Record<ProactiveGoal['status'], string> = {
    active: '进行中',
    paused: '已暂停',
    waiting: '等待中',
    done: '已完成',
    abandoned: '已放弃'
  }
  const runOutcomeLabel = (outcome: string): string =>
    outcome === 'observed'
      ? '记录候选'
      : outcome === 'notified'
        ? '已提醒'
        : outcome === 'baseline'
          ? '建立基线'
          : outcome === 'quiet'
            ? '无需提醒'
            : outcome === 'paused'
              ? '被暂停'
              : '失败'
  const POLICY_TEMPLATE = {
    name: '新规则',
    enabled: true,
    priority: 10,
    match: {},
    action: { autonomy: 'notify' }
  }
  const newPolicyDraft = (): void => {
    setPolicyEditingId(null)
    setPolicyDraft(JSON.stringify(POLICY_TEMPLATE, null, 2))
  }
  const editPolicyDraft = (rule: ProactivePolicyRule): void => {
    setPolicyEditingId(rule.id)
    setPolicyDraft(
      JSON.stringify(
        {
          name: rule.name,
          enabled: rule.enabled,
          priority: rule.priority,
          match: rule.match,
          action: rule.action
        },
        null,
        2
      )
    )
  }
  const savePolicyDraft = (): void => {
    let parsed: unknown
    try {
      parsed = JSON.parse(policyDraft)
    } catch {
      flash('规则 JSON 格式不正确')
      return
    }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      flash('规则必须是一个 JSON 对象')
      return
    }
    const input = parsed as Record<string, unknown>
    if (policyEditingId) input['id'] = policyEditingId
    void window.zhiliao.policySave(input).then((r) => {
      flash(r.ok ? '已保存主动规则' : r.error ?? '保存失败')
      if (r.ok) {
        setPolicyEditingId(null)
        setPolicyDraft('')
        refresh()
      }
    })
  }
  const notificationAskType = (n: AppNotification): 'confirm' | 'question' | undefined =>
    n.askType ?? (n.callId ? 'confirm' : n.questionId ? 'question' : undefined)
  const answerNotice = (n: AppNotification, text: string): void => {
    const answer = text.trim()
    if (!answer) return
    void window.zhiliao.notificationAnswer(n.id, answer).then((r) => {
      refresh()
      if (!r.ok) flash(r.error ?? '回答失败')
      else if (r.queued) flash('原任务已结束，已交给关注任务继续处理')
      else flash('已回答，原任务继续')
    })
  }
  const notificationStatusLabel = (n: AppNotification): string => {
    if (n.status === 'candidate') return '观察候选'
    if (n.status === 'snoozed') return '稍后'
    if (n.status === 'done') return '已完成'
    if (n.status === 'dismissed') return '已忽略'
    if (n.status === 'seen') return '已读'
    return n.priority === 'high' ? '需要你' : '新'
  }
  const goalNameOf = (id?: string): string => goals.find((g) => g.id === id)?.name ?? ''
  const activeNotifications = notifications.filter(
    (n) =>
      n.status !== 'candidate' &&
      n.status !== 'done' &&
      n.status !== 'dismissed' &&
      n.status !== 'snoozed'
  )
  const notificationRank = (n: AppNotification): number => {
    if (n.status === 'candidate') return 2
    if (n.status === 'done' || n.status === 'dismissed') return 3
    if (n.status === 'snoozed') return 1
    return 0
  }
  const visibleNotifications = notifications
    .filter((n) => showObserved || n.status !== 'candidate')
    .sort((a, b) => {
      const rank = notificationRank(a) - notificationRank(b)
      if (rank) return rank
      const priority = (b.priority === 'high' ? 1 : 0) - (a.priority === 'high' ? 1 : 0)
      if (priority) return priority
      return b.ts - a.ts
    })

  const setAgent = (p: Partial<Settings['agent']>): void => {
    void patch({ agent: { ...settings.agent, ...p } })
  }
  const setMemory = (p: Partial<Settings['memory']>): void => {
    void patch({ memory: { ...settings.memory, ...p } })
  }
  const setSkills = (p: Partial<Settings['skills']>): void => {
    void patch({ skills: { ...settings.skills, ...p } })
  }
  const setWeb = (p: Partial<Settings['web']>): void => {
    void patch({ web: { ...settings.web, ...p } })
  }
  const setCtx = (p: Partial<Settings['context']>): void => {
    void patch({ context: { ...settings.context, ...p } })
  }
  const setEvidence = (p: Partial<Settings['evidence']>): void => {
    void patch({ evidence: { ...settings.evidence, ...p } })
  }
  const setPetNet = (p: Partial<Settings['petNet']>): void => {
    void patch({ petNet: { ...settings.petNet, ...p } })
  }
  const setProactive = (p: Partial<Settings['proactive']>): void => {
    void patch({ proactive: { ...settings.proactive, ...p } })
  }
  const proactiveRemote = settings.proactive.remote ?? {
    enabled: false,
    endpoint: '',
    token: '',
    notifyViaIm: false,
    leaseMs: 10 * 60_000
  }
  const digestWindows = settings.proactive.digestWindows ?? []
  const addDigestWindow = (): void => {
    setProactive({
      digestWindows: [
        ...digestWindows,
        { at: '18:00', label: digestWindows.length ? '晚报' : '晨报', groupBy: 'goal' }
      ]
    })
  }

  const openMcpEditor = (name?: string): void => {
    if (!name) {
      setMcpEditing({
        name: '',
        type: 'stdio',
        command: 'npx',
        argsText: '',
        url: '',
        envText: '',
        headersText: '',
        secretsText: '',
        enabled: true,
        exposure: 'auto',
        oauthEnabled: false,
        oauthClientId: '',
        oauthCallbackPort: '',
        oauthScope: ''
      })
      return
    }
    const cfg = mcpRaw[name] ?? {}
    setMcpEditing({
      name,
      type: cfg.type === 'http' || (!cfg.command && cfg.url) ? 'http' : 'stdio',
      command: cfg.command ?? '',
      argsText: (cfg.args ?? []).join('\n'),
      url: cfg.url ?? '',
      envText: formatKv(cfg.env),
      headersText: formatKv(cfg.headers),
      secretsText: '',
      enabled: cfg.enabled !== false,
      exposure: cfg.exposure ?? 'auto',
      oauthEnabled: Boolean(cfg.oauth),
      oauthClientId: cfg.oauth?.clientId ?? '',
      oauthCallbackPort: cfg.oauth?.callbackPort ? String(cfg.oauth.callbackPort) : '',
      oauthScope: cfg.oauth?.scope ?? ''
    })
  }

  const openMcpTemplate = (t: (typeof MCP_TEMPLATES)[number]): void => {
    const make = (extra: string[]): void => {
      setMcpEditing({
        name: t.id,
        type: 'stdio',
        command: t.base.command ?? 'npx',
        argsText: [...(t.base.args ?? []), ...extra].join('\n'),
        url: '',
        envText: formatKv(t.base.env),
        headersText: '',
        secretsText: '',
        enabled: true,
        exposure: 'auto',
        oauthEnabled: false,
        oauthClientId: '',
        oauthCallbackPort: '',
        oauthScope: '',
        hint: t.hint
      })
    }
    if (t.requiresFolder) {
      void window.zhiliao.pickFolder().then((r) => {
        if (r.ok && r.path) make([r.path])
        else flash('已取消选择文件夹')
      })
    } else {
      make([])
    }
  }

  const saveMcpForm = async (): Promise<void> => {
    const form = mcpEditing
    if (!form) return
    const name = form.name.trim()
    if (!name) {
      flash('请填写服务器名称')
      return
    }
    const old = mcpRaw[name] ?? {}
    const config: McpServerConfigView = { enabled: form.enabled }
    if (form.type === 'http') {
      const url = form.url.trim()
      if (!url) {
        flash('请填写 HTTP URL')
        return
      }
      config.type = 'http'
      config.url = url
      const headers = parseKv(form.headersText)
      if (Object.keys(headers).length) config.headers = headers
    } else {
      const command = form.command.trim()
      if (!command) {
        flash('请填写命令')
        return
      }
      config.type = 'stdio'
      config.command = command
      const args = parseArgs(form.argsText)
      if (args.length) config.args = args
      const env = parseKv(form.envText)
      if (Object.keys(env).length) config.env = env
    }
    if (old.tools) config.tools = old.tools
    config.exposure = form.exposure
    if (form.type === 'http' && form.oauthEnabled) {
      const port = Number(form.oauthCallbackPort)
      config.oauth = {
        ...(old.oauth ?? {}),
        clientId: form.oauthClientId.trim() || undefined,
        callbackPort: Number.isFinite(port) && port > 0 ? port : undefined,
        scope: form.oauthScope.trim() || undefined
      }
    }
    const secrets = parseKv(form.secretsText)
    if (Object.keys(secrets).length) await window.zhiliao.mcpSetSecrets(secrets)
    try {
      await window.zhiliao.mcpSaveServers({ ...mcpRaw, [name]: config })
      const r = await window.zhiliao.mcpTest(name)
      flash(r.ok ? `已保存并连接，发现 ${r.tools ?? 0} 个工具` : `已保存，但连接失败：${r.error ?? '未知错误'}`)
      setMcpEditing(null)
      refresh()
    } catch (err) {
      flash(`保存失败：${err instanceof Error ? err.message : String(err)}`)
    }
  }

  return (
    <>
      {note && <div className="toast toast--settings">{note}</div>}

      <section className="sec" data-page="agent">
        <h2>Agent 运行时</h2>
        <div className="row">
          <div className="row-main">
            <div className="row-label">启用主进程 Agent 循环</div>
            <div className="row-desc">自动模式在主进程规划、调工具、记记忆；关闭后回到普通问答</div>
          </div>
          <Toggle value={settings.agent.enabled} onChange={(v) => setAgent({ enabled: v })} />
        </div>
        <div className="row">
          <div className="row-main">
            <div className="row-label">原生 function calling</div>
            <div className="row-desc">优先用原生 tools，模型不支持时自动回退 actions JSON</div>
          </div>
          <Toggle value={settings.agent.nativeTools} onChange={(v) => setAgent({ nativeTools: v })} />
        </div>
        <div className="row">
          <div className="row-main">
            <div className="row-label">Set-of-mark 截图编号 / OCR 兜底</div>
            <div className="row-desc">Set-of-mark 在截图上叠加可点控件编号；AX 读不到时用系统 Vision OCR</div>
          </div>
          <Toggle value={settings.agent.setOfMark} onChange={(v) => setAgent({ setOfMark: v })} />
          <Toggle value={settings.agent.ocrFallback} onChange={(v) => setAgent({ ocrFallback: v })} />
        </div>
        <div className="row">
          <div className="row-main">
            <div className="row-label">Thinking 深度</div>
            <div className="row-desc">默认关闭，速度优先；首轮规划只思考第一步；每轮每步都思考，更慢更贵但更稳（模型不支持时自动回退）</div>
          </div>
          <select
            className="input input--mini"
            value={settings.agent.thinkingDepth}
            onChange={(e) =>
              setAgent({ thinkingDepth: e.target.value as Settings['agent']['thinkingDepth'] })
            }
          >
            <option value="off">关闭</option>
            <option value="plan">首轮规划</option>
            <option value="all">每轮</option>
          </select>
        </div>
        <div className="row">
          <div className="row-main">
            <div className="row-label">确认模式</div>
            <div className="row-desc">默认关闭（放宽策略）；开启后写入/执行/联网类工具先询问</div>
          </div>
          <Toggle value={settings.agent.confirmMode} onChange={(v) => setAgent({ confirmMode: v })} />
        </div>
        <div className="row">
          <div className="row-main">
            <div className="row-label">任务后自动沉淀记忆 / 轨迹</div>
            <div className="row-desc">情景记忆与运行轨迹（脱敏），可在设置里关闭</div>
          </div>
          <Toggle value={settings.agent.autoMemory} onChange={(v) => setAgent({ autoMemory: v })} />
          <Toggle value={settings.agent.trace} onChange={(v) => setAgent({ trace: v })} />
        </div>
        <div className="row">
          <div className="row-main">
            <div className="row-label">MCP 工具直接暴露阈值</div>
            <div className="row-desc">可用 MCP 工具超过这个数量时改走 tool_search 按需发现；单个 Server 可在编辑里强制直接/延迟</div>
          </div>
          <Num
            value={settings.agent.mcpDeferThreshold}
            min={1}
            onChange={(v) => setAgent({ mcpDeferThreshold: Math.max(1, Math.min(256, v)) })}
          />
        </div>
        <div className="row">
          <div className="row-main">
            <div className="row-label">预算上限（0 = 不限制）</div>
            <div className="row-desc">轮数 / 工具调用 / 时长(ms) / 连续失败 / 费用(USD)。达到上限会暂停询问</div>
          </div>
          <div className="row-actions">
            <Num value={settings.agent.maxRounds} min={0} onChange={(v) => setAgent({ maxRounds: v })} />
            <Num value={settings.agent.maxToolCalls} min={0} onChange={(v) => setAgent({ maxToolCalls: v })} />
            <Num value={settings.agent.maxWallMs} min={0} onChange={(v) => setAgent({ maxWallMs: v })} />
            <Num value={settings.agent.maxConsecutiveFailures} min={0} onChange={(v) => setAgent({ maxConsecutiveFailures: v })} />
            <Num value={settings.agent.maxCostUsd} min={0} onChange={(v) => setAgent({ maxCostUsd: v })} />
          </div>
        </div>
        <div className="row">
          <div className="row-main">
            <div className="row-label">规划 / 摘要 / 复核模型</div>
            <div className="row-desc">留空使用默认模型；执行轮始终用默认模型</div>
          </div>
          <input
            className="input input--mini"
            placeholder="默认"
            value={settings.agent.planModel}
            onChange={(e) => setAgent({ planModel: e.target.value })}
          />
          <input
            className="input input--mini"
            placeholder="默认"
            value={settings.agent.summaryModel}
            onChange={(e) => setAgent({ summaryModel: e.target.value })}
          />
          <input
            className="input input--mini"
            placeholder="默认"
            value={settings.agent.reviewModel}
            onChange={(e) => setAgent({ reviewModel: e.target.value })}
          />
        </div>
        <div className="row">
          <div className="row-main">
            <div className="row-label">上下文窗口 / 压缩阈值 / 目标比例 / 保留轮数</div>
            <div className="row-desc">默认 200K 触发压缩，压缩到阈值 60%，保留最近 6 轮</div>
          </div>
          <div className="row-actions">
            <Num value={settings.context.windowTokens} min={8000} onChange={(v) => setCtx({ windowTokens: v })} />
            <Num value={settings.context.compactThreshold} min={4000} onChange={(v) => setCtx({ compactThreshold: v })} />
            <Num value={Math.round(settings.context.targetRatio * 100)} min={20} max={95} onChange={(v) => setCtx({ targetRatio: v / 100 })} />
            <Num value={settings.context.keepRounds} min={1} max={20} onChange={(v) => setCtx({ keepRounds: v })} />
          </div>
        </div>
      </section>

      <section className="sec" data-page="agent">
        <h2>任务证据</h2>
        <div className="row">
          <div className="row-main">
            <div className="row-label">本地证据保留天数</div>
            <div className="row-desc">
              保存观察截图/AX 和超长工具输出，供回看、恢复和验证；默认 7 天。减少天数会立即清理旧证据。
            </div>
          </div>
          <Num
            value={settings.evidence.retentionDays}
            min={1}
            max={365}
            onChange={(v) => setEvidence({ retentionDays: Math.max(1, Math.min(365, v || 7)) })}
          />
        </div>
        <div className="row">
          <div className="row-main">
            <div className="row-label">清空任务证据</div>
            <div className="row-desc">删除所有任务的截图/AX 证据与完整工具输出 artifact；任务结论和普通会话不受影响。</div>
          </div>
          <button
            className="btn btn--ghost btn--sm"
            onClick={() => {
              if (!window.confirm('确定清空所有任务的截图/界面证据和完整工具输出？')) return
              void window.zhiliao.evidenceClear().then(() => {
                flash('已清空任务证据')
                refresh()
              })
            }}
          >
            清空任务证据
          </button>
        </div>
      </section>

      <section className="sec" data-page="agent">
        <h2>项目 / 工作区上下文</h2>
        <div className="row">
          <div className="row-main">
            <div className="row-label">启用项目指令与项目记忆作用域</div>
            <div className="row-desc">项目指令只作为用户偏好，不能覆盖安全策略；项目记忆按根目录隔离</div>
          </div>
          <Toggle
            value={settings.project.enabled}
            onChange={(v) => void patch({ project: { ...settings.project, enabled: v } })}
          />
        </div>
        <div className="key-row">
          <input
            className="input"
            placeholder="项目根目录（点右边选择文件夹）"
            value={settings.project.root}
            onChange={(e) => void patch({ project: { ...settings.project, root: e.target.value } })}
          />
          <button
            className="btn btn--ghost btn--sm"
            onClick={() =>
              void window.zhiliao.pickFolder().then((r) => {
                if (r.ok && r.path) {
                  void patch({ project: { ...settings.project, root: r.path } })
                  flash(`已选择项目目录：${r.path}`)
                }
              })
            }
          >
            选择文件夹
          </button>
        </div>
        <textarea
          className="input"
          rows={3}
          placeholder="项目指令（偏好，例如：这个仓库用 pnpm，提交信息用中文）"
          value={settings.project.instructions}
          onChange={(e) => void patch({ project: { ...settings.project, instructions: e.target.value } })}
        />
      </section>

      <section className="sec" data-page="agent">
        <h2>联网搜索（DeepSeek Search &amp; Fetch）</h2>
        <div className="row">
          <div className="row-main">
            <div className="row-label">启用联网</div>
            <div className="row-desc">复用现有 DeepSeek Key；关闭后不注册 web_search / web_fetch</div>
          </div>
          <Toggle value={settings.web.enabled} onChange={(v) => setWeb({ enabled: v })} />
        </div>
        <div className="row">
          <div className="row-main">
            <div className="row-label">每任务 web_search 上限 / 单次结果数</div>
            <div className="row-desc">默认每任务 20 次（web_fetch 不计入）；达到上限暂停询问是否继续</div>
          </div>
          <div className="row-actions">
            <Num value={settings.web.perTaskSearchLimit} min={0} onChange={(v) => setWeb({ perTaskSearchLimit: v })} />
            <Num value={settings.web.maxResults} min={1} max={50} onChange={(v) => setWeb({ maxResults: v })} />
          </div>
        </div>
        <div className="row">
          <div className="row-main">
            <div className="row-label">搜索带正文 / 每次搜索确认</div>
            <div className="row-desc">includeContent 对应 need_content；确认模式 ask 时每次搜索前询问</div>
          </div>
          <Toggle value={settings.web.includeContent} onChange={(v) => setWeb({ includeContent: v })} />
          <Toggle value={settings.web.confirmMode === 'ask'} onChange={(v) => setWeb({ confirmMode: v ? 'ask' : 'auto' })} />
        </div>
        <div className="key-row">
          <input
            className="input"
            placeholder="输入测试查询…"
            value={testQuery}
            onChange={(e) => setTestQuery(e.target.value)}
          />
          <button
            className="btn btn--ghost"
            onClick={() =>
              void window.zhiliao.webTest(testQuery).then((r) => {
                if (r.ok) {
                  setTestResults(r.results ?? [])
                  flash(`搜索通了，返回 ${r.results?.length ?? 0} 条`)
                } else flash(`搜索失败：${r.error}`)
              })
            }
          >
            试搜一次
          </button>
          <button className="btn btn--ghost" onClick={() => void window.zhiliao.webClearCache().then(() => flash('联网缓存已清空'))}>
            清空缓存
          </button>
        </div>
        {testResults.length > 0 && (
          <div className="row-desc">
            {testResults.map((r, i) => (
              <div key={r.url}>
                [{i + 1}] {r.title} · {r.url}
              </div>
            ))}
          </div>
        )}
      </section>

      <section className="sec" data-page="knowledge">
        <h2>记忆</h2>
        <div className="row">
          <div className="row-main">
            <div className="row-label">启用长期记忆</div>
            <div className="row-desc">偏好 / 环境事实 / 任务经历；敏感信息自动拒绝写入</div>
          </div>
          <Toggle value={settings.memory.enabled} onChange={(v) => setMemory({ enabled: v })} />
        </div>
        <div className="row">
          <div className="row-main">
            <div className="row-label">自动写入策略 / 注入条数</div>
            <div className="row-desc">low-risk：低风险偏好自动写；all：全部询问；manual：只手动</div>
          </div>
          <select
            className="input input--mini"
            value={settings.memory.autoWrite}
            onChange={(e) => setMemory({ autoWrite: e.target.value as Settings['memory']['autoWrite'] })}
          >
            <option value="low-risk">低风险自动</option>
            <option value="all">全部询问</option>
            <option value="manual">仅手动</option>
          </select>
          <Num value={settings.memory.topK} min={1} max={30} onChange={(v) => setMemory({ topK: v })} />
        </div>
        <div className="key-row">
          <input
            className="input"
            placeholder="搜索记忆内容 / 标签…"
            value={memoryQuery}
            onChange={(e) => setMemoryQuery(e.target.value)}
          />
        </div>
        {memories
          .filter((m) => !memoryQuery.trim() || `${m.content} ${m.tags.join(' ')}`.toLowerCase().includes(memoryQuery.toLowerCase()))
          .slice(0, 20)
          .map((m) => (
          <div className="row" key={m.id}>
            <div className="row-main">
              <div className="row-label">
                [{m.id}] {m.content.slice(0, 120)}
              </div>
              <div className="row-desc">
                {m.kind} · {m.scope} · 来源 {m.source} · confidence {m.confidence}
              </div>
            </div>
            <button
              className="btn btn--ghost btn--sm"
              onClick={() => void window.zhiliao.memoryPin(m.id, !m.pinned).then(refresh)}
            >
              {m.pinned ? '取消置顶' : '置顶'}
            </button>
            <button
              className="btn btn--ghost btn--sm"
              onClick={() => void window.zhiliao.memoryDelete(m.id).then(refresh)}
            >
              删除
            </button>
          </div>
        ))}
        <div className="row-actions">
          <button className="btn btn--ghost btn--sm" onClick={() => void window.zhiliao.memoryClear().then(refresh)}>
            清空全部记忆
          </button>
        </div>
      </section>

      <section className="sec" data-page="knowledge">
        <h2>Skills</h2>
        <div className="row">
          <div className="row-main">
            <div className="row-label">启用 Skills</div>
            <div className="row-desc">SKILL.md 渐进加载；用户目录 ~/Library/Application Support/知了/skills/</div>
          </div>
          <Toggle value={settings.skills.enabled} onChange={(v) => setSkills({ enabled: v })} />
        </div>
        <div className="row">
          <div className="row-main">
            <div className="row-label">导入文件夹 / 脚本执行前确认</div>
            <div className="row-desc">目录名需与 SKILL.md 的 name 一致</div>
          </div>
          <button
            className="btn btn--ghost btn--sm"
            onClick={() => void window.zhiliao.skillImport().then((r) => { flash(r.ok ? `已导入 ${r.name}` : r.error ?? '导入失败'); refresh() })}
          >
            导入 Skills
          </button>
          <Toggle value={settings.skills.confirmScripts} onChange={(v) => setSkills({ confirmScripts: v })} />
        </div>
        {skills.map((s) => (
          <div className="row" key={s.name}>
            <div className="row-main">
              <div className="row-label">
                {s.name} {s.builtin ? <span className="pill">内置</span> : null}
              </div>
              <div className="row-desc">{s.description}</div>
            </div>
            <button
              className="btn btn--ghost btn--sm"
              onClick={() =>
                void window.zhiliao.skillRead(s.name).then((r) => {
                  if (r) {
                    setEditingSkill({ name: r.name, builtin: r.builtin })
                    setEditBody(r.body)
                  }
                })
              }
            >
              查看/编辑
            </button>
            <button
              className="btn btn--ghost btn--sm"
              onClick={() => void window.zhiliao.skillToggle(s.name, false).then(refresh)}
            >
              停用
            </button>
          </div>
        ))}
        {editingSkill && (
          <div className="row">
            <div className="row-main">
              <div className="row-label">
                编辑 Skill：{editingSkill.name}
                {editingSkill.builtin ? '（保存后会生成用户覆盖）' : ''}
              </div>
              <textarea
                className="input"
                rows={10}
                value={editBody}
                onChange={(e) => setEditBody(e.target.value)}
              />
              <div className="row-actions">
                <button
                  className="btn btn--primary btn--sm"
                  onClick={() => {
                    void window.zhiliao.skillSave(editingSkill.name, editBody).then((r) => {
                      flash(r.ok ? 'Skill 已保存' : r.error ?? '保存失败')
                      if (r.ok) setEditingSkill(null)
                      refresh()
                    })
                  }}
                >
                  保存
                </button>
                <button
                  className="btn btn--ghost btn--sm"
                  onClick={() => setEditingSkill(null)}
                >
                  关闭
                </button>
              </div>
            </div>
          </div>
        )}
        {candidates.map((c) => (
          <div className="row" key={c.id}>
            <div className="row-main">
              <div className="row-label">
                {c.name} <span className="pill pill--warn">自动沉淀候选</span>
              </div>
              <div className="row-desc">
                {c.description} · 来自任务 {c.taskId}
              </div>
            </div>
            <button
              className="btn btn--primary btn--sm"
              onClick={() =>
                void window.zhiliao.skillAcceptCandidate(c.id).then((r) => {
                  flash(r.ok ? `已保存 Skill：${r.name}` : r.error ?? '保存失败')
                  refresh()
                })
              }
            >
              保存为 Skill
            </button>
            <button
              className="btn btn--ghost btn--sm"
              onClick={() => void window.zhiliao.skillDismissCandidate(c.id).then(refresh)}
            >
              忽略
            </button>
          </div>
        ))}
      </section>

      <section className="sec" data-page="knowledge">
        <h2>资料</h2>
        <div className="row">
          <div className="row-main">
            <div className="row-label">新导入资料归属</div>
            <div className="row-desc">可只给当前智能体或共享给所有身份；已有资料的归属不能在这里改</div>
          </div>
          <select
            className="input input--mini"
            value={materialOwner}
            onChange={(e) => setMaterialOwner(e.target.value)}
          >
            <option value="">所有智能体共享</option>
            {materialAgents.map((a) => (
              <option key={a.id} value={a.id}>
                {a.name}
              </option>
            ))}
          </select>
        </div>
        <div className="row">
          <div className="row-main">
            <div className="row-label">导入资料</div>
            <div className="row-desc">
              用户资料库只读供智能体检索（Markdown/TXT/JSON/CSV，或网页正文）；检索结果按需读取，不会整天塞进上下文。
            </div>
          </div>
          <button
            className="btn btn--ghost btn--sm"
            onClick={() =>
              void window.zhiliao.materialsImportFile(materialOwner || undefined).then((r) => {
                flash(
                  r.ok
                    ? r.duplicate
                      ? `资料已存在：${r.material?.title}`
                      : `已导入：${r.material?.title}`
                    : r.error ?? '导入失败'
                )
                refresh()
              })
            }
          >
            导入文件
          </button>
        </div>
        <div className="row">
          <div className="row-main">
            <div className="row-label">从网页导入</div>
            <div className="row-desc">抓取正文并保存在本地资料库，不作为指令执行</div>
          </div>
          <input
            className="input input--mini"
            placeholder="https://…"
            value={materialUrl}
            onChange={(e) => setMaterialUrl(e.target.value)}
          />
          <button
            className="btn btn--ghost btn--sm"
            onClick={() => {
              const url = materialUrl.trim()
              if (!url) return
              void window.zhiliao.materialsImportUrl(url, materialOwner || undefined).then((r) => {
                flash(r.ok ? `已导入：${r.material?.title}` : r.error ?? '导入失败')
                setMaterialUrl('')
                refresh()
              })
            }}
          >
            导入网页
          </button>
        </div>
        <div className="row">
          <div className="row-main">
            <div className="row-label">检索测试</div>
            <div className="row-desc">
              输入问题查看命中章节、快照与字符定位；资料更新后新检索用最新版本，旧引用仍指向旧快照
            </div>
          </div>
          <input
            className="input input--mini"
            placeholder="例如：付款条件"
            value={materialQuery}
            onChange={(e) => setMaterialQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key !== 'Enter' || !e.nativeEvent.isComposing) return
              const q = materialQuery.trim()
              if (!q) return
              void window.zhiliao.materialsSearch(q).then((r) => {
                if (!r.ok) flash(r.error ?? '检索失败')
                setMaterialHits(r.hits ?? [])
              })
            }}
          />
          <button
            className="btn btn--ghost btn--sm"
            onClick={() => {
              const q = materialQuery.trim()
              if (!q) return
              void window.zhiliao.materialsSearch(q).then((r) => {
                if (!r.ok) flash(r.error ?? '检索失败')
                setMaterialHits(r.hits ?? [])
              })
            }}
          >
            测试检索
          </button>
        </div>
        {materialHits.length > 0 && (
          <div className="material-hits">
            {materialHits.map((h) => (
              <div className="material-hit" key={`${h.materialId}:${h.chunkId}`}>
                <div className="row-label">
                  {h.title}
                  {h.heading ? ` · ${h.headingPath?.join(' › ') ?? h.heading}` : ''}
                  <span className="pill">
                    快照 {h.snapshotId ?? '—'}
                    {h.charStart !== undefined ? ` · 字符 ${h.charStart}–${h.charEnd ?? h.charStart}` : ''}
                  </span>
                </div>
                <div className="row-desc">{h.snippet.slice(0, 220)}</div>
              </div>
            ))}
          </div>
        )}
        {materials.map((m) => (
          <div className="row" key={m.id}>
            <div className="row-main">
              <div className="row-label">
                {m.title}{' '}
                <span className="pill">
                  {m.source.kind === 'web' ? '网页' : m.source.kind === 'file' ? '文件' : '粘贴文本'}
                </span>
                {(m.snapshotCount ?? 1) > 1 && (
                  <span className="pill pill--warn">版本 {m.snapshotCount ?? 1}</span>
                )}
              </div>
              <div className="row-desc">
                {m.chunkCount} 节 · {m.chars} 字
                {m.tags.length ? ` · ${m.tags.join('、')}` : ''}
                {` · ${materialOwnerLabel(m.ownerAgentId)}`}
                {` · 最新快照 ${m.latestSnapshotId ?? '—'}`}
                {` · 更新于 ${new Date(m.updatedAt).toLocaleString('zh-CN')}`}
                {m.enabled ? '' : ' · 已停用'}
                {m.source.kind === 'file' && m.source.path ? (
                  <div className="material-source" title={m.source.path}>
                    原文：{m.source.path}
                  </div>
                ) : m.source.kind === 'web' && m.source.url ? (
                  <div className="material-source" title={m.source.url}>
                    原文：{m.source.url}
                  </div>
                ) : null}
              </div>
            </div>
            {m.source.kind !== 'text' && (
              <button
                className="btn btn--ghost btn--sm"
                onClick={() => {
                  void window.zhiliao.materialsRefresh(m.id).then((r) => {
                    flash(
                      r.ok
                        ? r.changed
                          ? `已生成新快照：${r.material?.title}`
                          : '来源内容未变化，沿用当前快照'
                        : r.error ?? '刷新失败'
                    )
                    refresh()
                  })
                }}
              >
                刷新
              </button>
            )}
            {(m.source.kind === 'file' || m.source.kind === 'web') && (
              <button
                className="btn btn--ghost btn--sm"
                onClick={() => {
                  void window.zhiliao.materialsReveal(m.id).then((r) => {
                    if (!r.ok) flash(r.error ?? '无法定位原文')
                  })
                }}
              >
                {m.source.kind === 'web' ? '打开原网页' : '定位原文'}
              </button>
            )}
            <button
              className="btn btn--ghost btn--sm"
              onClick={() =>
                void window.zhiliao.materialsToggle(m.id, !m.enabled).then(refresh)
              }
            >
              {m.enabled ? '停用' : '启用'}
            </button>
            <button
              className="btn btn--ghost btn--sm"
              onClick={() => {
                if (!window.confirm(`删除资料「${m.title}」？`)) return
                void window.zhiliao.materialsDelete(m.id).then(refresh)
              }}
            >
              删除
            </button>
          </div>
        ))}
      </section>

      <section className="sec" data-page="automation">
        <h2>待确认承诺 · {commitments.filter((c) => c.status === 'pending').length}</h2>
        <div className="row-desc">
          对话里推断出的承诺先进入候选，确认后才创建一次性关注任务；忽略不会在后台跟踪。
        </div>
        {commitments.filter((c) => c.status === 'pending').length === 0 ? (
          <div className="row-desc">没有待确认的承诺。用户说“我回头再看”“下周给你答复”时会出现。</div>
        ) : (
          commitments
            .filter((c) => c.status === 'pending')
            .map((c) => (
              <div className="row" key={c.id}>
                <div className="row-main">
                  <div className="row-label">{c.what}</div>
                  <div className="row-desc">
                    {c.promisedTo ? `对 ${c.promisedTo} · ` : ''}
                    检查 {new Date(c.checkAt).toLocaleString()} · 截止 {new Date(c.dueAt).toLocaleString()} ·
                    {c.autonomy === 'notify' ? ' 到点提醒' : ' 到点先记录候选'}
                  </div>
                </div>
                <button
                  className="btn btn--primary btn--sm"
                  onClick={() =>
                    void window.zhiliao.commitmentConfirm(c.id).then((r) => {
                      flash(r.ok ? '已确认承诺并创建关注任务' : r.error ?? '确认失败')
                      refresh()
                    })
                  }
                >
                  确认转为关注
                </button>
                <button
                  className="btn btn--ghost btn--sm"
                  onClick={() =>
                    void window.zhiliao.commitmentReject(c.id).then((r) => {
                      flash(r.ok ? '已忽略承诺候选' : r.error ?? '失败')
                      refresh()
                    })
                  }
                >
                  忽略
                </button>
              </div>
            ))
        )}
      </section>

      <section className="sec" data-page="automation">
        <h2>主动规则 · {policies.length}</h2>
        <div className="row-desc">
          规则按优先级从高到低匹配任务 / 触发方式 / 来源 / 身份，可禁止触发、自动接受推断承诺、设置自治级别、提醒方式、每日上限、可打扰时间窗和审批要求；规则变更会通知受影响的任务。
        </div>
        <div className="row-actions">
          <button className="btn btn--ghost btn--sm" onClick={newPolicyDraft}>
            新建规则
          </button>
          {policyDraft ? (
            <>
              <button className="btn btn--primary btn--sm" onClick={savePolicyDraft}>
                {policyEditingId ? '保存修改' : '保存规则'}
              </button>
              <button
                className="btn btn--ghost btn--sm"
                onClick={() => {
                  setPolicyEditingId(null)
                  setPolicyDraft('')
                }}
              >
                取消
              </button>
            </>
          ) : null}
        </div>
        {policyDraft ? (
          <textarea
            className="input"
            rows={9}
            value={policyDraft}
            onChange={(e) => setPolicyDraft(e.target.value)}
            placeholder='{"name":"周末不打扰","enabled":true,"priority":10,"match":{"triggerType":"interval"},"action":{"disturbHours":{"from":"09:00","to":"18:00","days":[1,2,3,4,5]}}}'
          />
        ) : null}
        {policies.length === 0 ? (
          <div className="row-desc">还没有规则。没有规则时所有任务按自身配置运行。</div>
        ) : (
          policies.map((r) => (
            <div className="row" key={r.id}>
              <div className="row-main">
                <div className="row-label">
                  {r.name}{' '}
                  <span className={`pill ${r.enabled ? 'pill--ok' : ''}`}>{r.enabled ? '启用' : '停用'}</span>
                  <span className="pill">优先级 {r.priority}</span>
                </div>
                <div className="row-desc">
                  匹配 {JSON.stringify(r.match)} · 动作 {JSON.stringify(r.action)}
                </div>
              </div>
              <button
                className="btn btn--ghost btn--sm"
                onClick={() => void window.zhiliao.policyToggle(r.id, !r.enabled).then(refresh)}
              >
                {r.enabled ? '停用' : '启用'}
              </button>
              <button className="btn btn--ghost btn--sm" onClick={() => editPolicyDraft(r)}>
                编辑
              </button>
              <button
                className="btn btn--danger btn--sm"
                onClick={() =>
                  void window.zhiliao.policyDelete(r.id).then((res) => {
                    flash(res.ok ? '已删除规则' : res.error ?? '失败')
                    refresh()
                  })
                }
              >
                删除
              </button>
            </div>
          ))
        )}
      </section>

      <section className="sec" data-page="automation">
        <h2>主动指标</h2>
        <div className="row">
          <div className="row-main">
            <div className="row-label">统计范围</div>
            <div className="row-desc">有用率、忽略率、自动暂停率、补跑成功率、提醒到处理的时长与每个任务的每日打扰次数</div>
          </div>
          <select
            className="select"
            value={metricsDays}
            onChange={(e) => setMetricsDays(Number(e.target.value))}
          >
            <option value={7}>最近 7 天</option>
            <option value={30}>最近 30 天</option>
            <option value={90}>最近 90 天</option>
          </select>
        </div>
        {metrics ? (
          <>
            <div className="row-desc">
              提醒 {metrics.notifications} 条（立即 {metrics.immediate} / 摘要 {metrics.queued} / 候选{' '}
              {metrics.candidates}）· 有用 {metrics.useful} / 没用 {metrics.notUseful}（有用率{' '}
              {Math.round(metrics.usefulRate * 100)}%）· 忽略 {metrics.dismissed}（忽略率{' '}
              {Math.round(metrics.ignoreRate * 100)}%）· 自动暂停 {metrics.autoPaused}/{metrics.watched}（
              {Math.round(metrics.autoPauseRate * 100)}%）· 补跑 {metrics.catchUpSuccess}/{metrics.catchUpRuns}（
              {Math.round(metrics.catchUpSuccessRate * 100)}%）
              {metrics.avgResponseMs !== undefined
                ? ` · 平均处理 ${Math.round(metrics.avgResponseMs / 1000)} 秒`
                : ''}
            </div>
            {metrics.perWatch.map((m) => (
              <div className="row-desc" key={m.watchId}>
                {m.name}：有用 {m.useful} / 没用 {m.notUseful} · 平均每日立即提醒{' '}
                {m.immediatePerDay} 次 · 进摘要 {m.queued} · {m.autoPaused ? '已自动暂停' : '运行中'}
              </div>
            ))}
          </>
        ) : (
          <div className="row-desc">正在汇总指标…</div>
        )}
      </section>

      <section className="sec" data-page="integration">
        <h2>能力包</h2>
        <div className="row">
          <div className="row-main">
            <div className="row-label">导出 / 导入 Skills + MCP 配置</div>
            <div className="row-desc">
              本地 JSON 能力包；不包含 MCP 密钥、OAuth token 和运行记录。导入的 MCP 服务器默认停用，需手动启用。
            </div>
          </div>
          <button
            className="btn btn--ghost btn--sm"
            onClick={() =>
              void window.zhiliao.capabilityPackExport().then((r) => {
                flash(r.ok ? `已导出：${r.path ?? ''}` : r.error ?? '导出失败')
              })
            }
          >
            导出能力包
          </button>
          <button
            className="btn btn--ghost btn--sm"
            onClick={() => {
              if (!window.confirm('导入能力包会新增 Skills 和停用状态的 MCP 服务器，继续？')) return
              void window.zhiliao.capabilityPackImport().then((r) => {
                if (!r.ok) {
                  flash(r.error ?? '导入失败')
                  return
                }
                const skipped =
                  (r.skippedSkills?.length ?? 0) + (r.skippedServers?.length ?? 0)
                flash(
                  `导入 Skills ${r.importedSkills?.length ?? 0} 个、MCP ${r.importedServers?.length ?? 0} 个；跳过 ${skipped} 项`
                )
                refresh()
              })
            }}
          >
            导入能力包
          </button>
        </div>
      </section>

      <section className="sec" data-page="integration">
        <h2>MCP 服务器</h2>
        <div className="row">
          <div className="row-main">
            <div className="row-label">添加 MCP 服务器</div>
            <div className="row-desc">
              选一个模板自动生成配置，也可以让知了在聊天里帮你配置（说「帮我接入 GitHub MCP」），或者直接编辑 mcp.json 文件。
            </div>
          </div>
          <button className="btn btn--ghost btn--sm" onClick={() => openMcpEditor()}>
            自定义
          </button>
          <button
            className="btn btn--ghost btn--sm"
            onClick={() =>
              void window.zhiliao.mcpOpenConfig().then((r) => {
                flash(r.ok ? `已打开文件夹 ${r.path ?? ''}` : r.error ?? '打开失败')
              })
            }
          >
            打开配置文件夹
          </button>
        </div>
        <div className="mcp-templates">
          {MCP_TEMPLATES.map((t) => (
            <button key={t.id} className="mcp-template" onClick={() => openMcpTemplate(t)}>
              <strong>{t.label}</strong>
              <span>{t.desc}</span>
            </button>
          ))}
        </div>
        {mcpEditing && (
          <div className="mcp-editor">
            <div className="row-label">配置 MCP 服务器</div>
            {mcpEditing.hint && <div className="row-desc">{mcpEditing.hint}</div>}
            <div className="key-row">
              <input
                className="input input--mini"
                placeholder="名称，如 filesystem"
                value={mcpEditing.name}
                onChange={(e) => setMcpEditing({ ...mcpEditing, name: e.target.value })}
              />
              <select
                className="input input--mini"
                value={mcpEditing.type}
                onChange={(e) =>
                  setMcpEditing({ ...mcpEditing, type: e.target.value as 'stdio' | 'http' })
                }
              >
                <option value="stdio">stdio（命令）</option>
                <option value="http">HTTP</option>
              </select>
              <label className="row-desc">
                <input
                  type="checkbox"
                  checked={mcpEditing.enabled}
                  onChange={(e) => setMcpEditing({ ...mcpEditing, enabled: e.target.checked })}
                />{' '}
                启用
              </label>
              <select
                className="input input--mini"
                title="MCP 工具暴露策略"
                value={mcpEditing.exposure}
                onChange={(e) =>
                  setMcpEditing({
                    ...mcpEditing,
                    exposure: e.target.value as 'auto' | 'direct' | 'deferred'
                  })
                }
              >
                <option value="auto">工具：自动</option>
                <option value="direct">工具：直接</option>
                <option value="deferred">工具：按需发现</option>
              </select>
            </div>
            {mcpEditing.type === 'http' ? (
              <>
                <input
                  className="input"
                  placeholder="https://example.com/mcp"
                  value={mcpEditing.url}
                  onChange={(e) => setMcpEditing({ ...mcpEditing, url: e.target.value })}
                />
                <textarea
                  className="input"
                  rows={2}
                  placeholder={"Headers（每行 KEY=VALUE，可用 ${secret:key} 引用密钥）"}
                  value={mcpEditing.headersText}
                  onChange={(e) => setMcpEditing({ ...mcpEditing, headersText: e.target.value })}
                />
                <label className="row-desc">
                  <input
                    type="checkbox"
                    checked={mcpEditing.oauthEnabled}
                    onChange={(e) =>
                      setMcpEditing({ ...mcpEditing, oauthEnabled: e.target.checked })
                    }
                  />{' '}
                  需要 OAuth 授权（保存后在服务器行点「OAuth 登录」）
                </label>
                {mcpEditing.oauthEnabled && (
                  <div className="key-row">
                    <input
                      className="input input--mini"
                      placeholder="Client ID（留空用动态注册）"
                      value={mcpEditing.oauthClientId}
                      onChange={(e) =>
                        setMcpEditing({ ...mcpEditing, oauthClientId: e.target.value })
                      }
                    />
                    <input
                      className="input input--mini"
                      placeholder="回调端口（可选）"
                      value={mcpEditing.oauthCallbackPort}
                      onChange={(e) =>
                        setMcpEditing({ ...mcpEditing, oauthCallbackPort: e.target.value })
                      }
                    />
                    <input
                      className="input input--mini"
                      placeholder="scope（可选）"
                      value={mcpEditing.oauthScope}
                      onChange={(e) =>
                        setMcpEditing({ ...mcpEditing, oauthScope: e.target.value })
                      }
                    />
                  </div>
                )}
              </>
            ) : (
              <>
                <input
                  className="input input--mini"
                  placeholder="命令，如 npx / node / uvx"
                  value={mcpEditing.command}
                  onChange={(e) => setMcpEditing({ ...mcpEditing, command: e.target.value })}
                />
                <textarea
                  className="input"
                  rows={3}
                  placeholder="参数（每行一个，或 JSON 数组）"
                  value={mcpEditing.argsText}
                  onChange={(e) => setMcpEditing({ ...mcpEditing, argsText: e.target.value })}
                />
                <textarea
                  className="input"
                  rows={2}
                  placeholder={"环境变量（每行 KEY=VALUE，可用 ${secret:key} 引用密钥）"}
                  value={mcpEditing.envText}
                  onChange={(e) => setMcpEditing({ ...mcpEditing, envText: e.target.value })}
                />
              </>
            )}
            <textarea
              className="input"
              rows={2}
              placeholder="密钥（每行 KEY=VALUE，会加密存入 mcp-secrets.bin；不要写进 mcp.json）"
              value={mcpEditing.secretsText}
              onChange={(e) => setMcpEditing({ ...mcpEditing, secretsText: e.target.value })}
            />
            <div className="row-actions">
              <button className="btn btn--primary btn--sm" onClick={() => void saveMcpForm()}>
                保存并测试
              </button>
              <button className="btn btn--ghost btn--sm" onClick={() => setMcpEditing(null)}>
                取消
              </button>
            </div>
          </div>
        )}
        {servers.map((s) => (
          <div className="row" key={s.name}>
            <div className="row-main">
              <div className="row-label">
                {s.name}{' '}
                <span className={`pill ${s.status === 'ready' ? 'pill--ok' : s.status === 'error' ? 'pill--warn' : ''}`}>
                  {s.status}
                </span>
              </div>
              <div className="row-desc">
                {s.lastError
                  ? `错误：${s.lastError}`
                  : `${s.tools.length} 个工具：${s.tools.map((t) => t.mapped).slice(0, 6).join(', ')}`}
              </div>
              {mcpRaw[s.name] && (
                <div className="row-desc">
                  {mcpRaw[s.name].url
                    ? `HTTP：${mcpRaw[s.name].url}`
                    : `命令：${[mcpRaw[s.name].command, ...(mcpRaw[s.name].args ?? [])].filter(Boolean).join(' ')}`}
                </div>
              )}
            </div>
            {mcpRaw[s.name]?.url &&
              (mcpRaw[s.name]?.oauth ||
                s.oauth?.authorized ||
                /OAuth|HTTP 401/i.test(s.lastError ?? '')) && (
              <>
                {s.oauth?.authorized ? (
                  <button
                    className="btn btn--ghost btn--sm"
                    title={s.oauth.expiresAt ? `授权到期：${new Date(s.oauth.expiresAt).toLocaleString('zh-CN')}` : undefined}
                    onClick={() =>
                      void window.zhiliao.mcpOAuthLogout(s.name).then(() => {
                        flash('已退出 MCP OAuth 授权')
                        refresh()
                      })
                    }
                  >
                    退出 OAuth
                  </button>
                ) : (
                  <button
                    className="btn btn--primary btn--sm"
                    onClick={() => {
                      flash('请在弹出的浏览器完成 OAuth 授权…')
                      void window.zhiliao.mcpOAuthLogin(s.name).then((r) => {
                        flash(r.error ?? (r.ok ? 'OAuth 授权完成' : 'OAuth 授权失败'))
                        refresh()
                      })
                    }}
                  >
                    OAuth 登录
                  </button>
                )}
              </>
            )}
            <button className="btn btn--ghost btn--sm" onClick={() => openMcpEditor(s.name)}>
              编辑
            </button>
            <button
              className="btn btn--ghost btn--sm"
              onClick={() =>
                void window.zhiliao.mcpTest(s.name).then((r) => {
                  flash(r.ok ? `连接成功，${r.tools ?? 0} 个工具` : r.error ?? '失败')
                  refresh()
                })
              }
            >
              测试
            </button>
            <button
              className="btn btn--ghost btn--sm"
              onClick={() => void window.zhiliao.mcpSetEnabled(s.name, s.status === 'disabled').then(refresh)}
            >
              {s.status === 'disabled' ? '启用' : '停用'}
            </button>
            <button
              className="btn btn--ghost btn--sm"
              onClick={() =>
                void window.zhiliao
                  .mcpSetTools(s.name, {
                    allow: s.tools.filter((t) => t.risk === 'safe').map((t) => t.original),
                    deny: [],
                    confirm: []
                  })
                  .then(() => {
                    flash('已设为仅允许只读工具')
                    refresh()
                  })
              }
            >
              仅只读
            </button>
            <button
              className="btn btn--ghost btn--sm"
              onClick={() =>
                void window.zhiliao
                  .mcpSetTools(s.name, { allow: ['*'], deny: [], confirm: [] })
                  .then(() => {
                    flash('已允许全部工具')
                    refresh()
                  })
              }
            >
              全部允许
            </button>
            <button
              className="btn btn--danger btn--sm"
              onClick={() =>
                void window.zhiliao.mcpRemoveServer(s.name).then(() => {
                  flash(`已删除 ${s.name}`)
                  refresh()
                })
              }
            >
              删除
            </button>
          </div>
        ))}
        <div className="row">
          <div className="row-main">
            <div className="row-label">直接编辑 mcp.json</div>
            <div className="row-desc">
              兼容常见 MCP 客户端；密钥可用 {'${env:VAR}'} 或 {'${secret:key}'} 引用。
            </div>
          </div>
        </div>
        <textarea
          className="input"
          rows={4}
          placeholder='{"mcpServers":{"filesystem":{"command":"npx","args":["-y","@modelcontextprotocol/server-filesystem","/Users/me"]}}}'
          value={mcpJson}
          onChange={(e) => setMcpJson(e.target.value)}
        />
        <div className="row-actions">
          <button
            className="btn btn--primary btn--sm"
            onClick={() => {
              try {
                const parsed = JSON.parse(mcpJson || '{}') as { mcpServers?: Record<string, unknown> }
                void window.zhiliao.mcpSaveServers(parsed.mcpServers ?? {}).then(() => {
                  flash('MCP 配置已保存')
                  refresh()
                })
              } catch {
                flash('JSON 格式不正确')
              }
            }}
          >
            保存 JSON
          </button>
          <button className="btn btn--ghost btn--sm" onClick={() => void window.zhiliao.mcpReload().then(refresh)}>
            重新加载
          </button>
        </div>
      </section>

      <section className="sec" data-page="automation">
        <h2>主动智能体 · 关注任务</h2>
        <div className="row-desc">
          观察只记录候选、不打扰；通知只读并在有需要时提醒；执行可以动手，但每个有副作用的动作都会先问你。
          任务可由定时、间隔、应用激活、文件变化、网页变化、MCP 只读工具输出、日历、邮件、剪贴板、当前窗口标题、IM 消息或一次性时间触发；重启或睡眠错过的计划只补跑一次。
          关注任务和从对话里记下的承诺可以挂到长期目标下；每条提醒都可以「让他去做」，带原始依据启动任务。反馈会学习提醒时间窗与置信度门槛。
        </div>
        <div className="row">
          <div className="row-main">
            <div className="row-label">主动智能体总开关</div>
            <div className="row-desc">关闭后不再触发关注任务与摘要；注意力收件箱保留</div>
          </div>
          <Toggle
            value={settings.proactive.enabled}
            onChange={(v) => setProactive({ enabled: v })}
          />
        </div>
        <div className="row">
          <div className="row-main">
            <div className="row-label">安静时段</div>
            <div className="row-desc">安静时段内的提醒进入摘要队列；时间窗外的规则 / 学习约束同样进入摘要</div>
          </div>
          <input
            className="input input--mini"
            type="time"
            placeholder="22:00"
            value={settings.proactive.quietHours.from}
            onChange={(e) =>
              setProactive({ quietHours: { ...settings.proactive.quietHours, from: e.target.value } })
            }
          />
          <span>—</span>
          <input
            className="input input--mini"
            type="time"
            placeholder="08:00"
            value={settings.proactive.quietHours.to}
            onChange={(e) =>
              setProactive({ quietHours: { ...settings.proactive.quietHours, to: e.target.value } })
            }
          />
        </div>
        <div className="row">
          <div className="row-main">
            <div className="row-label">每日简报</div>
            <div className="row-desc">没有配置晨报 / 晚报窗口时，每天按这个时间发送一次；按目标、任务或平铺分组</div>
          </div>
          <input
            className="input input--mini"
            type="time"
            placeholder="09:00"
            value={settings.proactive.digestAt}
            onChange={(e) => setProactive({ digestAt: e.target.value })}
          />
          <select
            className="select"
            value={settings.proactive.digestGroupBy ?? 'goal'}
            onChange={(e) =>
              setProactive({
                digestGroupBy: e.target.value as 'goal' | 'watch' | 'flat'
              })
            }
          >
            <option value="goal">按目标分组</option>
            <option value="watch">按任务分组</option>
            <option value="flat">平铺</option>
          </select>
          <select
            className="select"
            value={settings.proactive.digestWhenEmpty ?? 'skip'}
            onChange={(e) =>
              setProactive({
                digestWhenEmpty: e.target.value as 'skip' | 'quiet'
              })
            }
          >
            <option value="skip">没有事项时跳过</option>
            <option value="quiet">没有事项时发安静摘要</option>
          </select>
        </div>
        <div className="row-actions">
          <span className="row-label">晨报 / 晚报窗口 · {digestWindows.length}</span>
          <button className="btn btn--ghost btn--sm" onClick={addDigestWindow}>
            添加窗口
          </button>
        </div>
        {digestWindows.map((w, index) => (
          <div className="key-row" key={index}>
            <input
              className="input input--mini"
              type="time"
              placeholder="08:00"
              value={w.at}
              onChange={(e) => {
                const next = [...digestWindows]
                next[index] = { ...w, at: e.target.value }
                setProactive({ digestWindows: next })
              }}
            />
            <input
              className="input"
              placeholder="名称，如 晨报"
              value={w.label ?? ''}
              onChange={(e) => {
                const next = [...digestWindows]
                next[index] = { ...w, label: e.target.value }
                setProactive({ digestWindows: next })
              }}
            />
            <select
              className="select"
              value={w.groupBy ?? 'goal'}
              onChange={(e) => {
                const next = [...digestWindows]
                next[index] = {
                  ...w,
                  groupBy: e.target.value as 'goal' | 'watch' | 'flat'
                }
                setProactive({ digestWindows: next })
              }}
            >
              <option value="goal">按目标</option>
              <option value="watch">按任务</option>
              <option value="flat">平铺</option>
            </select>
            <button
              className="btn btn--ghost btn--sm"
              onClick={() => setProactive({ digestWindows: digestWindows.filter((_, i) => i !== index) })}
            >
              移除
            </button>
          </div>
        ))}
        <div className="row">
          <div className="row-main">
            <div className="row-label">跨设备接管</div>
            <div className="row-desc">
              休眠 / 锁屏前把关注任务快照交给云端执行器，恢复时回收结果。端点接收 JSON 指令（takeover / reclaim）；本地状态始终是权威。
            </div>
          </div>
          <Toggle
            value={proactiveRemote.enabled}
            onChange={(v) => setProactive({ remote: { ...proactiveRemote, enabled: v } })}
          />
        </div>
        {proactiveRemote.enabled ? (
          <>
            <div className="key-row">
              <input
                className="input"
                placeholder="云端执行器端点 https://…"
                value={proactiveRemote.endpoint ?? ''}
                onChange={(e) =>
                  setProactive({ remote: { ...proactiveRemote, endpoint: e.target.value } })
                }
              />
              <input
                className="input input--mini"
                type="password"
                placeholder="Bearer Token（可选）"
                value={proactiveRemote.token ?? ''}
                onChange={(e) =>
                  setProactive({ remote: { ...proactiveRemote, token: e.target.value } })
                }
              />
              <label className="row-desc">
                <input
                  type="checkbox"
                  checked={proactiveRemote.notifyViaIm === true}
                  onChange={(e) =>
                    setProactive({
                      remote: { ...proactiveRemote, notifyViaIm: e.target.checked }
                    })
                  }
                />{' '}
                通过 IM 通告
              </label>
            </div>
          </>
        ) : null}
        <div className="row">
          <div className="row-main">
            <div className="row-label">每日总提醒上限</div>
            <div className="row-desc">所有关注任务与自动化合计；超出进摘要队列。提问、确认、系统提示与每日简报不计入；0 表示不限制</div>
          </div>
          <Num
            value={settings.proactive.dailyLimit}
            min={0}
            max={100}
            onChange={(v) => setProactive({ dailyLimit: Math.min(100, Math.max(0, v)) })}
          />
        </div>
        <div className="row">
          <div className="row-main">
            <div className="row-label">暂停全部关注任务</div>
            <div className="row-desc">暂停后不再触发；恢复时错过的计划会合并成一次补跑</div>
          </div>
          <button
            className="btn btn--ghost btn--sm"
            onClick={() => void window.zhiliao.watchesPauseAll(!pausedAll).then((r) => { setPausedAll(!pausedAll); flash(r.ok ? '已切换暂停状态' : '失败') })}
          >
            {pausedAll ? '恢复全部' : '暂停全部'}
          </button>
        </div>
        <div className="row-actions">
          <span className="row-label">长期目标 · {goals.length}</span>
        </div>
        <div className="key-row">
          <input className="input input--mini" placeholder="目标名称" value={goalName} onChange={(e) => setGoalName(e.target.value)} />
          <input className="input" placeholder="目标说明（可选）" value={goalDesc} onChange={(e) => setGoalDesc(e.target.value)} />
          <input className="input input--mini" placeholder="截止时间，如 2026-12-31 18:00" value={goalDeadline} onChange={(e) => setGoalDeadline(e.target.value)} />
          <button
            className="btn btn--primary btn--sm"
            onClick={() => {
              const trimmed = goalDeadline.trim()
              const deadline = trimmed ? Date.parse(trimmed) : undefined
              if (trimmed && !Number.isFinite(deadline)) {
                flash('截止时间格式不正确')
                return
              }
              void window.zhiliao
                .goalSave({
                  name: goalName,
                  description: goalDesc,
                  deadline
                })
                .then((r) => {
                  flash(r.ok ? '已保存目标' : r.error ?? '失败')
                  if (r.ok) {
                    setGoalName('')
                    setGoalDesc('')
                    setGoalDeadline('')
                    refresh()
                  }
                })
            }}
          >
            新建目标
          </button>
        </div>
        {goals.map((g) => {
          const linked = watches.filter((w) => w.goalId === g.id).length
          return (
            <div className="row" key={g.id}>
              <div className="row-main">
                <div className="row-label">
                  {g.name}{' '}
                  <span className={`pill ${g.status === 'done' ? 'pill--ok' : g.status === 'paused' || g.status === 'abandoned' || g.status === 'waiting' ? 'pill--warn' : ''}`}>
                    {goalStatusLabel[g.status]}
                  </span>
                  {g.progress !== undefined ? <span className="pill">{g.progress}%</span> : null}
                  {linked ? <span className="pill">{linked} 个关注</span> : null}
                </div>
                <div className="row-desc">
                  {g.description ? `${g.description.slice(0, 140)} · ` : ''}
                  {g.deadline ? `截止 ${new Date(g.deadline).toLocaleString()}` : '无截止时间'}
                </div>
                {(g.reviews ?? []).length ? (
                  <div className="row-desc">
                    最近复盘：
                    {(g.reviews ?? [])
                      .slice(-2)
                      .map((r) => `${new Date(r.ts).toLocaleDateString()} ${r.summary}`)
                      .join('；')}
                  </div>
                ) : null}
                {goalReviewId === g.id ? (
                  <div className="key-row">
                    <input
                      className="input"
                      placeholder="复盘：进展、阻碍、下一步"
                      value={goalReviewText}
                      onChange={(e) => setGoalReviewText(e.target.value)}
                    />
                    <input
                      className="input input--mini"
                      type="number"
                      min={0}
                      max={100}
                      placeholder="进度 0~100"
                      value={goalReviewProgress}
                      onChange={(e) => setGoalReviewProgress(e.target.value)}
                    />
                    <button
                      className="btn btn--primary btn--sm"
                      onClick={() => {
                        const text = goalReviewText.trim()
                        if (!text) {
                          flash('复盘内容不能为空')
                          return
                        }
                        const progress = goalReviewProgress.trim()
                          ? Number(goalReviewProgress)
                          : undefined
                        void window.zhiliao
                          .goalReview(
                            g.id,
                            text,
                            progress !== undefined && Number.isFinite(progress) ? progress : undefined
                          )
                          .then((r) => {
                            flash(r.ok ? '已记录复盘' : r.error ?? '失败')
                            if (r.ok) {
                              setGoalReviewId(null)
                              setGoalReviewText('')
                              setGoalReviewProgress('')
                            }
                            refresh()
                          })
                      }}
                    >
                      保存复盘
                    </button>
                    <button
                      className="btn btn--ghost btn--sm"
                      onClick={() => {
                        setGoalReviewId(null)
                        setGoalReviewText('')
                        setGoalReviewProgress('')
                      }}
                    >
                      取消
                    </button>
                  </div>
                ) : null}
              </div>
              {g.status === 'paused' || g.status === 'waiting' ? (
                <button className="btn btn--ghost btn--sm" onClick={() => void window.zhiliao.goalSetStatus(g.id, 'active').then(refresh)}>恢复</button>
              ) : null}
              {g.status === 'active' ? (
                <>
                  <button className="btn btn--ghost btn--sm" onClick={() => void window.zhiliao.goalSetStatus(g.id, 'waiting').then(refresh)}>等待</button>
                  <button className="btn btn--ghost btn--sm" onClick={() => void window.zhiliao.goalSetStatus(g.id, 'paused').then(refresh)}>暂停</button>
                </>
              ) : null}
              {g.status !== 'done' && g.status !== 'abandoned' ? (
                <>
                  <button
                    className="btn btn--primary btn--sm"
                    onClick={() =>
                      void window.zhiliao.goalSetStatus(g.id, 'done').then((r) => {
                        flash(r.ok ? '目标已完成，相关关注任务已暂停' : '失败')
                        refresh()
                      })
                    }
                  >
                    完成
                  </button>
                  <button
                    className="btn btn--ghost btn--sm"
                    onClick={() =>
                      void window.zhiliao.goalSetStatus(g.id, 'abandoned').then((r) => {
                        flash(r.ok ? '目标已放弃，相关关注任务已暂停' : '失败')
                        refresh()
                      })
                    }
                  >
                    放弃
                  </button>
                </>
              ) : (
                <button className="btn btn--ghost btn--sm" onClick={() => void window.zhiliao.goalSetStatus(g.id, 'active').then(refresh)}>重新开始</button>
              )}
              <button
                className="btn btn--ghost btn--sm"
                onClick={() => {
                  setGoalReviewId(g.id)
                  setGoalReviewText('')
                  setGoalReviewProgress('')
                }}
              >
                复盘
              </button>
              <button
                className="btn btn--danger btn--sm"
                onClick={() =>
                  void window.zhiliao.goalDelete(g.id).then(() => {
                    setWatchGoalId('')
                    refresh()
                  })
                }
              >
                删除
              </button>
            </div>
          )
        })}
        <div className="key-row">
          <input className="input input--mini" placeholder="名称" value={watchName} onChange={(e) => setWatchName(e.target.value)} />
          <input className="input" placeholder="目标：每次运行要检查什么、什么情况才提醒" value={watchGoal} onChange={(e) => setWatchGoal(e.target.value)} />
          <select
            className="select"
            value={watchTriggerType}
            onChange={(e) => {
              const next = e.target.value as typeof watchTriggerType
              setWatchTriggerType(next)
              if (next === 'clipboard' || next === 'window') setWatchEveryMin('1')
              else if (next === 'web' || next === 'mcp' || next === 'calendar' || next === 'mail') {
                setWatchEveryMin('15')
              }
            }}
          >
            <option value="schedule">定时</option>
            <option value="interval">间隔</option>
            <option value="app">应用激活</option>
            <option value="file">文件变更</option>
            <option value="web">网页变化</option>
            <option value="mcp">MCP 工具输出</option>
            <option value="calendar">日历变化</option>
            <option value="mail">邮件到达</option>
            <option value="clipboard">剪贴板变化</option>
            <option value="window">窗口标题变化</option>
            <option value="im">IM 消息</option>
            <option value="once">一次时间点</option>
            <option value="manual">手动</option>
          </select>
          {watchTriggerType === 'schedule' && (
            <input className="input input--mini" placeholder="0 9 * * *" value={watchCron} onChange={(e) => setWatchCron(e.target.value)} />
          )}
          {watchTriggerType === 'interval' && (
            <input className="input input--mini" placeholder="分钟" value={watchEveryMin} onChange={(e) => setWatchEveryMin(e.target.value)} />
          )}
          {watchTriggerType === 'app' && (
            <input className="input input--mini" placeholder="应用名，如 Mail" value={watchApp} onChange={(e) => setWatchApp(e.target.value)} />
          )}
          {watchTriggerType === 'file' && (
            <input className="input" placeholder="/路径/到/文件" value={watchFile} onChange={(e) => setWatchFile(e.target.value)} />
          )}
          {watchTriggerType === 'web' && (
            <>
              <input className="input" placeholder="https://example.com/page" value={watchWebUrl} onChange={(e) => setWatchWebUrl(e.target.value)} />
              <input className="input input--mini" placeholder="分钟" value={watchEveryMin} onChange={(e) => setWatchEveryMin(e.target.value)} />
            </>
          )}
          {watchTriggerType === 'mcp' && (
            <>
              <input className="input" placeholder="mcp__server__tool（只读工具）" value={watchMcpTool} onChange={(e) => setWatchMcpTool(e.target.value)} />
              <input className="input" placeholder='参数 JSON，如 {"limit":5}' value={watchMcpArgs} onChange={(e) => setWatchMcpArgs(e.target.value)} />
              <input className="input input--mini" placeholder="分钟" value={watchEveryMin} onChange={(e) => setWatchEveryMin(e.target.value)} />
            </>
          )}
          {watchTriggerType === 'calendar' && (
            <>
              <input className="input input--mini" placeholder="日历名称（可空=全部）" value={watchCalendarName} onChange={(e) => setWatchCalendarName(e.target.value)} />
              <input className="input input--mini" placeholder="分钟" value={watchEveryMin} onChange={(e) => setWatchEveryMin(e.target.value)} />
            </>
          )}
          {watchTriggerType === 'mail' && (
            <>
              <input className="input input--mini" placeholder="邮箱文件夹（可空=全部）" value={watchMailMailbox} onChange={(e) => setWatchMailMailbox(e.target.value)} />
              <input className="input" placeholder="发件人包含（可空）" value={watchMailFrom} onChange={(e) => setWatchMailFrom(e.target.value)} />
              <input className="input" placeholder="主题包含（可空）" value={watchMailSubject} onChange={(e) => setWatchMailSubject(e.target.value)} />
              <input className="input input--mini" placeholder="分钟" value={watchEveryMin} onChange={(e) => setWatchEveryMin(e.target.value)} />
            </>
          )}
          {watchTriggerType === 'clipboard' && (
            <>
              <input className="input" placeholder="包含文字（可空）" value={watchClipboardContains} onChange={(e) => setWatchClipboardContains(e.target.value)} />
              <input className="input input--mini" placeholder="分钟" value={watchEveryMin} onChange={(e) => setWatchEveryMin(e.target.value)} />
            </>
          )}
          {watchTriggerType === 'window' && (
            <>
              <input className="input input--mini" placeholder="应用名（可空）" value={watchWindowApp} onChange={(e) => setWatchWindowApp(e.target.value)} />
              <input className="input" placeholder="标题包含（可空）" value={watchWindowTitle} onChange={(e) => setWatchWindowTitle(e.target.value)} />
              <input className="input input--mini" placeholder="分钟" value={watchEveryMin} onChange={(e) => setWatchEveryMin(e.target.value)} />
            </>
          )}
          {watchTriggerType === 'once' && (
            <input
              className="input"
              type="datetime-local"
              value={watchOnceAt}
              onChange={(e) => setWatchOnceAt(e.target.value)}
            />
          )}
          {watchTriggerType === 'manual' && (
            <span className="row-desc">只在「立即运行」时运行</span>
          )}
          {watchTriggerType === 'im' && (
            <>
              <select className="select" value={watchImChatType} onChange={(e) => setWatchImChatType(e.target.value as 'group' | 'private')}>
                <option value="group">群聊</option>
                <option value="private">私聊</option>
              </select>
              <input className="input input--mini" placeholder="渠道 telegram / feishu" value={watchImChannel} onChange={(e) => setWatchImChannel(e.target.value)} />
              <input className="input input--mini" placeholder="会话 id（可空）" value={watchImChatId} onChange={(e) => setWatchImChatId(e.target.value)} />
              <input className="input input--mini" placeholder="包含文字（可空）" value={watchImContains} onChange={(e) => setWatchImContains(e.target.value)} />
            </>
          )}
          <select className="select" value={watchGoalId} onChange={(e) => setWatchGoalId(e.target.value)}>
            <option value="">不归属目标</option>
            {goals
              .filter((g) => g.status === 'active' || g.status === 'waiting')
              .map((g) => (
                <option key={g.id} value={g.id}>
                  {g.name}
                </option>
              ))}
          </select>
          <select className="select" value={watchAutonomy} onChange={(e) => setWatchAutonomy(e.target.value as WatchAutonomy)}>
            <option value="observe">观察</option>
            <option value="notify">通知</option>
            <option value="act">执行</option>
          </select>
          <input className="input input--mini" placeholder="每天上限" value={watchMaxPerDay} onChange={(e) => setWatchMaxPerDay(e.target.value)} />
          <button
            className="btn btn--primary btn--sm"
            onClick={() => {
              let trigger: WatchTrigger
              try {
                trigger = buildWatchTrigger()
              } catch (err) {
                flash(err instanceof Error ? err.message : '触发方式不正确')
                return
              }
              void window.zhiliao
                .watchSave({
                  name: watchName,
                  goal: watchGoal,
                  trigger,
                  autonomy: watchAutonomy,
                  goalId: watchGoalId || undefined,
                  maxPerDay: watchMaxPerDay ? Number(watchMaxPerDay) : undefined
                })
                .then((r) => {
                  flash(r.ok ? '已保存关注任务' : r.error ?? '失败')
                  if (r.ok) {
                    setWatchName('')
                    setWatchGoal('')
                    refresh()
                  }
                })
            }}
          >
            新建
          </button>
        </div>
        {watches.map((w) => {
          const autonomy: WatchAutonomy = w.autonomy ?? 'notify'
          const last = w.runs?.[w.runs.length - 1]
          return (
            <div className="row" key={w.id}>
              <div className="row-main">
                <div className="row-label">
                  {w.name}{' '}
                  <span className={`pill ${w.enabled ? 'pill--ok' : ''}`}>{w.enabled ? '启用' : '暂停'}</span>{' '}
                  <span className={`pill ${autonomy === 'act' ? 'pill--warn' : ''}`}>{autonomyLabel[autonomy]}</span>
                  {w.kind === 'commitment' ? <span className="pill pill--warn">承诺</span> : null}
                  {w.goalId && goalNameOf(w.goalId) ? <span className="pill">{goalNameOf(w.goalId)}</span> : null}
                  {w.health?.autoPausedAt ? <span className="pill pill--warn">反馈自动暂停</span> : null}
                </div>
                <div className="row-desc">
                  {w.goal.slice(0, 80)} · {triggerLabel(w.trigger)}
                  {w.nextRunAt ? ` · 下次 ${new Date(w.nextRunAt).toLocaleString()}` : ''}
                  {w.lastRun ? ` · 上次 ${new Date(w.lastRun.ts).toLocaleString()}` : ''}
                </div>
                {last && (
                  <div className="row-desc">
                    最近结果：{runOutcomeLabel(last.outcome)}
                    {last.summary ? ` · ${last.summary.slice(0, 80)}` : ''}
                    {w.stats ? ` · 反馈：有用 ${w.stats.useful} / 没用 ${w.stats.notUseful}` : ''}
                    {w.health?.consecutiveFailures ? ` · 连续失败 ${w.health.consecutiveFailures} 次` : ''}
                  </div>
                )}
                {w.learned ? (
                  <div className="row-desc">
                    反馈学习：
                    {w.learned.minConfidence !== undefined
                      ? ` 置信度≥${w.learned.minConfidence}；`
                      : ''}
                    {w.learned.allowedHours
                      ? ` 时间窗 ${w.learned.allowedHours.from}-${w.learned.allowedHours.to}；`
                      : ''}
                    {w.learned.allowedDays
                      ? ` 周 ${w.learned.allowedDays.join('、')}；`
                      : ''}
                    {w.learned.maxPerDay ? ` 每日上限 ${w.learned.maxPerDay}` : ''}
                  </div>
                ) : null}
                {w.runs?.length ? (
                  <details>
                    <summary className="row-desc">最近 {w.runs.length} 次运行</summary>
                    {w.runs
                      .slice()
                      .reverse()
                      .map((r, i) => (
                        <div className="row-desc" key={`${r.ts}-${i}`}>
                          {new Date(r.ts).toLocaleString()} · {runOutcomeLabel(r.outcome)}
                          {r.catchUp ? ' · 补跑' : ''}
                          {r.summary ? ` · ${r.summary.slice(0, 120)}` : ''}
                        </div>
                      ))}
                  </details>
                ) : null}
              </div>
              <button className="btn btn--ghost btn--sm" onClick={() => void window.zhiliao.watchRun(w.id).then((r) => { flash(r.ok ? `运行完成：${(r.summary ?? '').slice(0, 80)}` : r.error ?? '失败'); refresh() })}>立即运行</button>
              <button className="btn btn--ghost btn--sm" onClick={() => void window.zhiliao.watchPreview(w.id).then((r) => flash(r.ok ? `试运行：${(r.summary ?? '').slice(0, 80)}` : r.error ?? '失败'))}>试运行</button>
              <button className="btn btn--ghost btn--sm" onClick={() => void window.zhiliao.watchToggle(w.id, !w.enabled).then(refresh)}>{w.enabled ? '暂停' : '启用'}</button>
              <button className="btn btn--danger btn--sm" onClick={() => void window.zhiliao.watchDelete(w.id).then(refresh)}>删除</button>
            </div>
          )
        })}
        <div className="row-actions">
          <span className="row-label">需要你决定 · {activeNotifications.length}</span>
          <button className="btn btn--ghost btn--sm" onClick={() => setShowObserved(!showObserved)}>
            {showObserved ? '隐藏观察候选' : `显示观察候选（${notifications.filter((n) => n.status === 'candidate').length}）`}
          </button>
          <button className="btn btn--ghost btn--sm" onClick={() => void window.zhiliao.notificationsClear().then(refresh)}>清空收件箱</button>
        </div>
        {visibleNotifications.slice(0, 20).map((n) => (
          <div className="row" key={n.id}>
            <div className="row-main">
              <div className="row-label">
                {n.title}{' '}
                <span className={`pill ${n.priority === 'high' ? 'pill--warn' : n.status === 'candidate' ? '' : 'pill--ok'}`}>
                  {notificationStatusLabel(n)}
                </span>
                {n.feedback ? <span className="pill">{n.feedback === 'useful' ? '已标记有用' : '已标记没用'}</span> : null}
              </div>
              {n.question ? <div className="row-desc"><strong>需要你：</strong>{n.question}</div> : null}
              {n.summary ? <div className="row-desc">{n.summary.slice(0, 180)}</div> : null}
              {n.reason ? (
                <div className="row-desc">
                  为什么：{n.reason.slice(0, 140)}
                  {n.evidence ? ` · 依据：${n.evidence.slice(0, 120)}` : ''}
                </div>
              ) : null}
              <div className="row-desc">
                {new Date(n.ts).toLocaleString()}
                {n.watchId ? ' · 来自关注任务' : n.source ? ` · ${n.source}` : ''}
              </div>
              {n.kind === 'ask' &&
              n.status !== 'done' &&
              n.status !== 'dismissed' &&
              notificationAskType(n) === 'question' ? (
                <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 6, marginTop: 6 }}>
                  {(n.options ?? []).map((option) => (
                    <button
                      key={option}
                      className="btn btn--ghost btn--sm"
                      onClick={() => answerNotice(n, option)}
                    >
                      {option}
                    </button>
                  ))}
                  {n.allowFreeText !== false ? (
                    <>
                      <input
                        className="input input--mini"
                        placeholder="回答…"
                        value={askDrafts[n.id] ?? ''}
                        onChange={(e) => setAskDrafts({ ...askDrafts, [n.id]: e.target.value })}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter') {
                            answerNotice(n, askDrafts[n.id] ?? '')
                            setAskDrafts({ ...askDrafts, [n.id]: '' })
                          }
                        }}
                      />
                      <button
                        className="btn btn--primary btn--sm"
                        onClick={() => {
                          answerNotice(n, askDrafts[n.id] ?? '')
                          setAskDrafts({ ...askDrafts, [n.id]: '' })
                        }}
                      >
                        回答
                      </button>
                    </>
                  ) : null}
                </div>
              ) : null}
            </div>
            {n.status === 'candidate' ? (
              <>
                <button
                  className="btn btn--ghost btn--sm"
                  onClick={() => void window.zhiliao.notificationStatus(n.id, 'new').then(() => { refresh(); flash('已转为提醒') })}
                >
                  现在提醒
                </button>
                <button
                  className="btn btn--ghost btn--sm"
                  onClick={() =>
                    void window.zhiliao.notificationFeedback(n.id, 'useful').then(() => { refresh(); flash('已记为有用') })
                  }
                >
                  值得提醒
                </button>
                <button
                  className="btn btn--ghost btn--sm"
                  onClick={() =>
                    void window.zhiliao.notificationFeedback(n.id, 'not-useful').then((r) => { refresh(); flash(r.autoPaused ? '连续没用，已自动暂停该任务' : '已记为没用') })
                  }
                >
                  不必要
                </button>
              </>
            ) : (
              <>
                {n.source === 'digest' && n.briefingId ? (
                  <button
                    className="btn btn--primary btn--sm"
                    onClick={() => void window.zhiliao.briefingOpen(n.briefingId)}
                  >
                    查看简报
                  </button>
                ) : null}
                {n.status === 'snoozed' ? (
                  <button className="btn btn--ghost btn--sm" onClick={() => void window.zhiliao.notificationStatus(n.id, 'new').then(refresh)}>取消稍后</button>
                ) : null}
                {n.kind === 'ask' && n.status !== 'done' && n.status !== 'dismissed' ? (
                  notificationAskType(n) === 'confirm' && n.callId ? (
                    <>
                      <button
                        className="btn btn--primary btn--sm"
                        onClick={() =>
                          void window.zhiliao.notificationConfirm(n.id, true).then((r) => {
                            refresh()
                            flash(r.ok ? '已允许，原任务继续' : r.error ?? '原任务已结束')
                          })
                        }
                      >
                        允许
                      </button>
                      <button
                        className="btn btn--ghost btn--sm"
                        onClick={() =>
                          void window.zhiliao.notificationConfirm(n.id, false).then((r) => {
                            refresh()
                            flash(r.ok ? '已拒绝' : r.error ?? '原任务已结束')
                          })
                        }
                      >
                        拒绝
                      </button>
                    </>
                  ) : notificationAskType(n) === 'question' && n.questionId ? (
                    <button className="btn btn--ghost btn--sm" onClick={() => void window.zhiliao.showPanel()}>
                      在面板回答
                    </button>
                  ) : (
                    <button className="btn btn--primary btn--sm" onClick={() => void window.zhiliao.showPanel()}>
                      去处理
                    </button>
                  )
                ) : null}
                {n.kind !== 'ask' && n.status !== 'done' && n.status !== 'dismissed' && n.status !== 'snoozed' ? (
                  <>
                    <button
                      className="btn btn--ghost btn--sm"
                      onClick={() => void window.zhiliao.notificationFeedback(n.id, 'useful').then(() => { refresh(); flash('已记为有用') })}
                    >
                      有用
                    </button>
                    <button
                      className="btn btn--ghost btn--sm"
                      onClick={() =>
                        void window.zhiliao.notificationFeedback(n.id, 'not-useful').then((r) => { refresh(); flash(r.autoPaused ? '连续没用，已自动暂停该任务' : '已记为没用') })
                      }
                    >
                      没用
                    </button>
                    <button className="btn btn--ghost btn--sm" onClick={() => void window.zhiliao.notificationStatus(n.id, 'done').then(refresh)}>完成</button>
                    <button className="btn btn--ghost btn--sm" onClick={() => void window.zhiliao.notificationSnooze(n.id, 4 * 3600_000).then(refresh)}>稍后</button>
                    <button className="btn btn--ghost btn--sm" onClick={() => void window.zhiliao.notificationStatus(n.id, 'dismissed').then(refresh)}>忽略</button>
                  </>
                ) : null}
                {(n.actions ?? []).map((a) => (
                  <button key={a.id} className="btn btn--primary btn--sm" onClick={() => void window.zhiliao.notificationAct(n.id, a.id).then((r) => { flash(r.ok ? `已执行：${a.label}` : r.error ?? '失败'); refresh() })}>
                    {a.label}
                  </button>
                ))}
              </>
            )}
            <button className="btn btn--ghost btn--sm" onClick={() => void window.zhiliao.notificationDelete(n.id).then(refresh)}>删除</button>
          </div>
        ))}
      </section>

      <section className="sec" data-page="integration">
        <h2>IM 接入（Telegram / 飞书）</h2>
        <div className="im-guide">
          <div>
            <strong>Telegram 三步</strong>
            <p>
              1. 在 Telegram 打开 @BotFather 创建 Bot 并复制 Token；2. 粘贴到下面点「保存并测试」；
              3. 生成配对码后在 Telegram 私聊机器人发送 /pair 配对码（或直接点配对链接）。
            </p>
            <button
              className="btn btn--ghost btn--sm"
              onClick={() => void window.zhiliao.openExternal('https://t.me/BotFather')}
            >
              打开 @BotFather
            </button>
          </div>
          <div>
            <strong>飞书三步</strong>
            <p>
              1. 在飞书开放平台创建企业自建应用，开启机器人、消息收发权限与长连接事件订阅；
              2. 复制 App ID / App Secret 保存并测试；3. 在飞书私聊机器人发送 /pair 配对码。
            </p>
            <button
              className="btn btn--ghost btn--sm"
              onClick={() => void window.zhiliao.openExternal('https://open.feishu.cn/app')}
            >
              打开飞书开放平台
            </button>
          </div>
        </div>
        <div className="row">
          <div className="row-main">
            <div className="row-label">远程只读模式</div>
            <div className="row-desc">开启后 IM 发起的任务不能操作 UI / 写文件 / 执行命令；本机对话不受影响</div>
          </div>
          <Toggle
            value={settings.im.remoteReadOnly}
            onChange={(v) => void patch({ im: { ...settings.im, remoteReadOnly: v } })}
          />
        </div>
        <div className="key-row">
          <input
            className="input"
            type="password"
            placeholder="Telegram Bot Token（从 @BotFather 复制）"
            value={tgToken}
            onChange={(e) => setTgToken(e.target.value)}
          />
          <button
            className="btn btn--primary btn--sm"
            onClick={() => {
              const token = tgToken.trim()
              if (!token) {
                flash('先粘贴 Telegram Bot Token')
                return
              }
              void (async () => {
                await window.zhiliao.channelSave({ id: 'telegram', enabled: true })
                await window.zhiliao.channelSetSecrets('telegram', { token })
                const r = await window.zhiliao.channelTest('telegram')
                setTgToken('')
                flash(
                  r.ok
                    ? `Telegram Bot 已连接${r.username ? `：@${r.username}` : ''}`
                    : `Token 已加密保存，但连接失败：${r.error ?? '未知错误'}`
                )
                refresh()
              })()
            }}
          >
            保存并测试
          </button>
        </div>
        <div className="key-row">
          <input className="input" placeholder="飞书 App ID" value={fsAppId} onChange={(e) => setFsAppId(e.target.value)} />
          <input className="input" type="password" placeholder="飞书 App Secret" value={fsSecret} onChange={(e) => setFsSecret(e.target.value)} />
          <button
            className="btn btn--primary btn--sm"
            onClick={() => {
              if (!fsAppId.trim() || !fsSecret.trim()) {
                flash('先填写飞书 App ID 和 App Secret')
                return
              }
              void (async () => {
                await window.zhiliao.channelSave({ id: 'feishu', enabled: true })
                await window.zhiliao.channelSetSecrets('feishu', {
                  app_id: fsAppId.trim(),
                  app_secret: fsSecret.trim()
                })
                const r = await window.zhiliao.channelTest('feishu')
                setFsAppId('')
                setFsSecret('')
                flash(r.ok ? '飞书凭据已验证' : `凭据已加密保存，但验证失败：${r.error ?? '未知错误'}`)
                refresh()
              })()
            }}
          >
            保存并测试
          </button>
        </div>
        {channels.map((c) => (
          <div className="row" key={c.id}>
            <div className="row-main">
              <div className="row-label">
                {c.id} <span className={`pill ${c.status?.state === 'connected' ? 'pill--ok' : c.status?.state === 'error' ? 'pill--warn' : ''}`}>{c.status?.state ?? (c.enabled ? 'connecting' : 'disabled')}</span>
                {c.status?.error ? <span className="row-desc"> {c.status.error}</span> : null}
              </div>
              <div className="row-desc">
                已配对 {c.pairedChats.length} 个私聊
                {pairCodes[c.id] ? ` · 配对码 ${pairCodes[c.id]}（5 分钟内有效）` : ''}
              </div>
              {c.id.startsWith('telegram') && c.meta?.username && (
                <div className="row-desc">
                  机器人：@{c.meta.username}{' '}
                  <button
                    className="link"
                    onClick={() => void window.zhiliao.openExternal(`https://t.me/${c.meta?.username}`)}
                  >
                    在 Telegram 打开
                  </button>
                </div>
              )}
              {pairCodes[c.id] && (
                <div className="row-desc">
                  {c.id.startsWith('feishu')
                    ? `在飞书私聊机器人发送：/pair ${pairCodes[c.id]}`
                    : `在 Telegram 私聊机器人发送：/pair ${pairCodes[c.id]}`}
                  {pairLinks[c.id] && (
                    <>
                      {' · '}
                      <button
                        className="link"
                        onClick={() => void window.zhiliao.openExternal(pairLinks[c.id])}
                      >
                        一键打开机器人并配对
                      </button>
                    </>
                  )}
                </div>
              )}
              <div className="row-desc">
                {(
                  [
                    ['watch', '关注提醒'],
                    ['task', '任务结果'],
                    ['budget', '预算提示'],
                    ['ask', '提问/确认']
                  ] as const
                ).map(([k, label]) => (
                  <label key={k}>
                    <input
                      type="checkbox"
                      checked={c.deliver?.[k] !== false}
                      onChange={(e) =>
                        void window.zhiliao
                          .channelSave({
                            id: c.id,
                            deliver: {
                              watch: c.deliver?.watch ?? true,
                              task: c.deliver?.task ?? true,
                              budget: c.deliver?.budget ?? true,
                              ask: c.deliver?.ask ?? true,
                              [k]: e.target.checked
                            }
                          })
                          .then(refresh)
                      }
                    />
                    {label}{' '}
                  </label>
                ))}
                <label>
                  <input
                    type="checkbox"
                    checked={c.readOnlyRemote === true}
                    onChange={(e) =>
                      void window.zhiliao
                        .channelSave({ id: c.id, readOnlyRemote: e.target.checked })
                        .then(refresh)
                    }
                  />
                  远程只读
                </label>
              </div>
            </div>
            <button className="btn btn--ghost btn--sm" onClick={() => void window.zhiliao.channelTest(c.id).then((r) => flash(r.ok ? `连接成功：${r.detail ?? ''}` : r.error ?? '失败'))}>测试</button>
            <button
              className="btn btn--ghost btn--sm"
              onClick={() =>
                void window.zhiliao.channelPairCode(c.id).then((r) => {
                  if (r.ok && r.code) {
                    setPairCodes((cur) => ({ ...cur, [c.id]: r.code! }))
                    if (r.link) {
                      setPairLinks((cur) => ({ ...cur, [c.id]: r.link! }))
                      void window.zhiliao.copy(r.link)
                      flash('配对码已生成，配对链接已复制')
                    } else {
                      flash(`配对码已生成：/pair ${r.code}`)
                    }
                  } else {
                    flash(r.error ?? '失败')
                  }
                })
              }
            >
              生成配对码
            </button>
            <button className="btn btn--ghost btn--sm" onClick={() => void window.zhiliao.channelToggle(c.id, !c.enabled).then(refresh)}>{c.enabled ? '停用' : '启用'}</button>
            <button className="btn btn--danger btn--sm" onClick={() => void window.zhiliao.channelDelete(c.id).then(refresh)}>删除</button>
          </div>
        ))}
        <div className="row-actions">
          <button className="btn btn--ghost btn--sm" onClick={() => void window.zhiliao.channelSave({ id: 'telegram', enabled: true }).then(refresh)}>添加 Telegram 渠道</button>
          <button className="btn btn--ghost btn--sm" onClick={() => void window.zhiliao.channelSave({ id: 'feishu', enabled: true }).then(refresh)}>添加飞书渠道</button>
        </div>
      </section>

      <section className="sec" data-page="automation">
        <h2>自动化与子代理宠物网</h2>
        <div className="row">
          <div className="row-main">
            <div className="row-label">子代理宠物网</div>
            <div className="row-desc">子代理显示为桌面宠物与动态连线；完成后立即撤下；关闭后子代理继续运行</div>
          </div>
          <Toggle value={settings.petNet.enabled} onChange={(v) => setPetNet({ enabled: v })} />
          <Toggle value={settings.petNet.showAnimations} onChange={(v) => setPetNet({ showAnimations: v })} />
        </div>
        <div className="row">
          <div className="row-main">
            <div className="row-label">只读子代理并发上限 / 允许互发消息</div>
            <div className="row-desc">默认 3（最多 8）；子代理不能嵌套派生；消息默认每子代理最多 5 条</div>
          </div>
          <Num value={settings.petNet.maxConcurrentReadonly} min={1} max={8} onChange={(v) => setPetNet({ maxConcurrentReadonly: v })} />
          <Toggle value={settings.petNet.allowPeerMessages} onChange={(v) => setPetNet({ allowPeerMessages: v })} />
        </div>
        <div className="row">
          <div className="row-main">
            <div className="row-label">节点大小 / 失败提示时长 / 舞台尺寸</div>
            <div className="row-desc">透明舞台跟随主宠物；无子代理时自动隐藏</div>
          </div>
          <div className="row-actions">
            <Num value={settings.petNet.nodeSize} min={40} max={96} onChange={(v) => setPetNet({ nodeSize: v })} />
            <Num value={settings.petNet.failureHintMs} min={0} max={10000} onChange={(v) => setPetNet({ failureHintMs: v })} />
            <Num value={settings.petNet.stageWidth} min={400} max={2000} onChange={(v) => setPetNet({ stageWidth: v })} />
            <Num value={settings.petNet.stageHeight} min={300} max={1600} onChange={(v) => setPetNet({ stageHeight: v })} />
          </div>
        </div>
        <div className="key-row">
          <input className="input input--mini" placeholder="名称" value={autoName} onChange={(e) => setAutoName(e.target.value)} />
          <input className="input" placeholder="自动化目标，例如：每天整理下载目录里的发票" value={autoGoal} onChange={(e) => setAutoGoal(e.target.value)} />
          <input className="input input--mini" placeholder="cron" value={autoCron} onChange={(e) => setAutoCron(e.target.value)} />
          <input className="input input--mini" placeholder="允许工具（逗号分隔）" value={autoTools} onChange={(e) => setAutoTools(e.target.value)} />
          <label className="row-desc">
            <input type="checkbox" checked={autoDryRun} onChange={(e) => setAutoDryRun(e.target.checked)} /> 试运行
          </label>
          <button
            className="btn btn--primary btn--sm"
            onClick={() =>
              void window.zhiliao
                .automationSave({
                  name: autoName,
                  goal: autoGoal,
                  trigger: { type: 'schedule', cron: autoCron },
                  allowTools: autoTools.split(',').map((x) => x.trim()).filter(Boolean),
                  dryRun: autoDryRun
                })
                .then((r) => {
                  flash(r.ok ? '已保存自动化' : r.error ?? '失败')
                  setAutoName('')
                  setAutoGoal('')
                  refresh()
                })
            }
          >
            新建自动化
          </button>
        </div>
        {automations.map((a) => (
          <div className="row" key={a.id}>
            <div className="row-main">
              <div className="row-label">{a.name} <span className={`pill ${a.enabled ? 'pill--ok' : ''}`}>{a.enabled ? '启用' : '暂停'}</span></div>
              <div className="row-desc">
                {a.goal.slice(0, 80)} · 触发 {a.trigger.type}{a.trigger.type === 'schedule' ? ` ${a.trigger.cron}` : ''}
                {a.dryRun ? ' · 试运行模式' : ''}
              </div>
            </div>
            <button className="btn btn--ghost btn--sm" onClick={() => void window.zhiliao.automationRun(a.id).then((r) => { flash(r.ok ? '已触发' : r.error ?? '失败'); refresh() })}>立即运行</button>
            <button className="btn btn--ghost btn--sm" onClick={() => void window.zhiliao.automationPreview(a.id).then((r) => flash(r.ok ? '试运行已启动，结果看收件箱/任务摘要' : r.error ?? '失败'))}>试运行</button>
            <button className="btn btn--ghost btn--sm" onClick={() => void window.zhiliao.automationToggle(a.id, !a.enabled).then(refresh)}>{a.enabled ? '暂停' : '启用'}</button>
            <button className="btn btn--danger btn--sm" onClick={() => void window.zhiliao.automationDelete(a.id).then(refresh)}>删除</button>
          </div>
        ))}
      </section>
      <section className="sec" data-page="automation">
        <h2>任务检查点与回滚</h2>
        <div className="row">
          <div className="row-main">
            <div className="row-label">最近任务</div>
            <div className="row-desc">每次任务的状态、摘要与产物；未完成的可恢复，文件改动可回滚</div>
          </div>
          <button
            className="btn btn--danger btn--sm"
            onClick={() =>
              void window.zhiliao.agentStopAll().then((r) => {
                flash(`已停止 ${r.stopped.length} 个任务`)
                refresh()
              })
            }
          >
            全部停止
          </button>
        </div>
        {reviews.map((r) => (
          <div className="row" key={r.id}>
            <div className="row-main">
              <div className="row-label">
                复盘候选：{r.goal.slice(0, 60)} <span className="pill pill--warn">待确认</span>
              </div>
              <div className="row-desc">{r.lesson.slice(0, 200)}</div>
            </div>
            <button
              className="btn btn--primary btn--sm"
              onClick={() =>
                void window.zhiliao.reviewAcceptCandidate(r.id).then((res) => {
                  flash(res.ok ? '已写入教训记忆' : res.error ?? '保存失败')
                  refresh()
                })
              }
            >
              采纳
            </button>
            <button
              className="btn btn--ghost btn--sm"
              onClick={() => void window.zhiliao.reviewDismissCandidate(r.id).then(refresh)}
            >
              忽略
            </button>
          </div>
        ))}
        {tasks.slice(0, 12).map((t) => (
          <div className="row" key={t.id}>
            <div className="row-main">
              <div className="row-label">
                {t.goal.slice(0, 60)}{' '}
                <span className={`pill ${t.status === 'done' ? 'pill--ok' : t.status === 'failed' ? 'pill--warn' : ''}`}>
                  {t.status}
                </span>
              </div>
              <div className="row-desc">
                {new Date(t.updatedAt).toLocaleString()} · {t.usage.toolCalls} 次工具 ·{' '}
                {(t.summary ?? '').slice(0, 90)}
                {(t.artifacts?.length ?? 0) > 0 ? ` · 产物：${(t.artifacts ?? []).join(', ')}` : ''}
              </div>
            </div>
            {t.status !== 'done' && (
              <button
                className="btn btn--ghost btn--sm"
                onClick={() =>
                  void window.zhiliao.agentResume(t.id).then((r) => {
                    flash(r.taskId ? '已从检查点恢复任务' : r.error ?? '恢复失败')
                    refresh()
                  })
                }
              >
                恢复
              </button>
            )}
            {t.lastEvidenceId && (
              <button
                className="btn btn--ghost btn--sm"
                onClick={() =>
                  setTaskHistory({ taskId: t.id, evidenceId: t.lastEvidenceId })
                }
              >
                视觉历史
              </button>
            )}
            {(t.artifacts?.length ?? 0) > 0 && (
              <button
                className="btn btn--ghost btn--sm"
                onClick={() =>
                  void window.zhiliao.agentRollback(t.id).then((r) => {
                    flash(r.ok ? `已回滚 ${r.restored} 项文件改动` : r.error ?? '回滚失败')
                    refresh()
                  })
                }
              >
                回滚文件
              </button>
            )}
            <button
              className="btn btn--ghost btn--sm"
              onClick={() =>
                void window.zhiliao.agentExportTask(t.id).then((r) => {
                  if (r.ok && r.json) {
                    void window.zhiliao.copy(r.json).then(() => flash('任务诊断 JSON 已复制到剪贴板'))
                  } else flash(r.error ?? '导出失败')
                })
              }
            >
              导出 JSON
            </button>
            <button
              className="btn btn--ghost btn--sm"
              onClick={() =>
                void window.zhiliao.agentExportTask(t.id).then((r) => {
                  if (r.ok && r.markdown) {
                    void window.zhiliao.copy(r.markdown).then(() => flash('任务 Markdown 已复制到剪贴板'))
                  } else flash(r.error ?? '导出失败')
                })
              }
            >
              导出 MD
            </button>
          </div>
        ))}
      </section>

      {taskHistory && (
        <EvidenceHistory
          taskId={taskHistory.taskId}
          initialEvidenceId={taskHistory.evidenceId}
          onClose={() => setTaskHistory(null)}
        />
      )}
    </>
  )
}
