import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type {
  AgentIdentity,
  MessengerConversationSummary,
  MessengerGroupInput,
  MessengerOpenTarget,
  MessengerSessionSummary,
  MessengerSnapshot,
  PeerThread
} from '../../../shared/agents'
import type { AskRequest, ConfirmRequest } from '../../../shared/agent'
import type { ChatSession, StoredTurn } from '../../../shared/types'
import { isMissionTerminal } from '../../../shared/mission'
import { PetAvatar } from '../components/Avatar'
import { Markdown } from '../components/Markdown'
import {
  ChevronIcon,
  CloseIcon,
  GearIcon,
  MissionIcon,
  MessagesIcon,
  NewChatIcon,
  RefreshIcon,
  SendIcon,
  StopIcon
} from '../components/Icons'
import {
  filterSessions,
  groupSessionsByDay,
  sessionLabel
} from '../lib/messenger-sessions'
import { MissionsApp } from './MissionsApp'

type Filter = 'all' | 'human' | 'agent' | 'group'
const ALL_TARGETS = '__all__'

interface ChatStream {
  id: string
  mode: 'chat' | 'task'
  sessionKey: string
  sessionId: string
  agentId: string
  text: string
  userTurnId: string
}

interface PendingTaskStream {
  sessionKey: string
  sessionId: string
  agentId: string
  userTurnId: string
}

const FILTERS: Array<{ id: Filter; label: string }> = [
  { id: 'all', label: '全部' },
  { id: 'human', label: '私聊' },
  { id: 'agent', label: '协作' },
  { id: 'group', label: '群聊' }
]

function filterMatches(kind: MessengerConversationSummary['kind'], filter: Filter): boolean {
  if (filter === 'all') return true
  if (filter === 'human') return kind === 'human-agent'
  if (filter === 'agent') return kind === 'agent-agent'
  return kind === 'group'
}

function agentOf(agents: AgentIdentity[], id: string): AgentIdentity | undefined {
  return agents.find((agent) => agent.id === id)
}

function nameOf(agents: AgentIdentity[], id: string): string {
  if (id === 'user') return '你'
  if (id === 'system') return '系统'
  return agentOf(agents, id)?.name ?? id
}

function shortTime(ts: number): string {
  const d = new Date(ts)
  const now = new Date()
  const hm = `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`
  if (d.toDateString() === now.toDateString()) return hm
  const yest = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1).toDateString()
  if (d.toDateString() === yest) return `昨天`
  if (d.getFullYear() === now.getFullYear()) return `${d.getMonth() + 1}/${d.getDate()}`
  return `${d.getFullYear()}/${d.getMonth() + 1}/${d.getDate()}`
}

function fullTime(ts: number): string {
  const d = new Date(ts)
  return `${d.getMonth() + 1}月${d.getDate()}日 ${String(d.getHours()).padStart(2, '0')}:${String(
    d.getMinutes()
  ).padStart(2, '0')}`
}

function kindLabel(kind: MessengerConversationSummary['kind']): string {
  if (kind === 'human-agent') return '我和智能体'
  if (kind === 'agent-agent') return '智能体之间'
  return '群聊'
}

function SessionSwitcher({
  sessions,
  activeSessionKey,
  onSelect,
  onNew
}: {
  sessions: MessengerSessionSummary[]
  activeSessionKey: string
  onSelect: (key: string) => void
  onNew: () => void
}) {
  const [query, setQuery] = useState('')
  const searchRef = useRef<HTMLInputElement>(null)
  const searchable = sessions.length > 4
  const groups = groupSessionsByDay(filterSessions(sessions, query))

  useEffect(() => {
    if (searchable) window.setTimeout(() => searchRef.current?.focus(), 30)
  }, [searchable])

  return (
    <div
      className="msgr-session-popover"
      role="dialog"
      aria-label="会话记录"
      onMouseDown={(event) => event.stopPropagation()}
    >
      <div className="msgr-session-popover-head">
        <div>
          <b>会话记录</b>
          <span>每个会话都有独立的上下文</span>
        </div>
        <span className="msgr-session-total">{sessions.length}</span>
      </div>
      {searchable ? (
        <label className="msgr-session-search">
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round">
            <circle cx="10.5" cy="10.5" r="6.5" />
            <path d="m16 16 4.5 4.5" />
          </svg>
          <input
            ref={searchRef}
            value={query}
            placeholder="搜索标题或最近消息"
            aria-label="搜索会话"
            onChange={(event) => setQuery(event.target.value)}
          />
          {query ? (
            <button type="button" aria-label="清除搜索" onClick={() => setQuery('')}>
              <CloseIcon size={12} />
            </button>
          ) : null}
        </label>
      ) : null}
      <div className="msgr-session-list" role="listbox" aria-label="会话">
        {groups.map((group) => (
          <div className="msgr-session-group" role="group" aria-label={group.label} key={group.label}>
            <div className="msgr-session-group-label">{group.label}</div>
            {group.items.map((session) => {
              const active = session.key === activeSessionKey
              const preview =
                session.messageCount > 0 && session.preview ? session.preview : '还没有消息'
              return (
                <button
                  type="button"
                  key={session.key}
                  role="option"
                  aria-selected={active}
                  className={`msgr-session-item${active ? ' msgr-session-item--on' : ''}`}
                  onClick={() => onSelect(session.key)}
                >
                  <span className="msgr-session-item-mark" aria-hidden="true">
                    {session.active ? (
                      <i className="msgr-live-dot" />
                    ) : active ? (
                      <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                        <path d="m5 12.5 4.2 4.2L19 7" />
                      </svg>
                    ) : (
                      <span>{session.kind === 'chat' ? '私' : '协'}</span>
                    )}
                  </span>
                  <span className="msgr-session-item-main">
                    <span className="msgr-session-item-top">
                      <b>{sessionLabel(session)}</b>
                      <time>{shortTime(session.updatedAt)}</time>
                    </span>
                    <span className="msgr-session-item-preview">{preview}</span>
                  </span>
                  {session.unread > 0 ? (
                    <span className="msgr-session-unread">{session.unread > 9 ? '9+' : session.unread}</span>
                  ) : null}
                </button>
              )
            })}
          </div>
        ))}
        {!groups.length ? <div className="msgr-session-list-empty">没有找到匹配的会话</div> : null}
      </div>
      <button type="button" className="msgr-session-popover-new" onClick={onNew}>
        <span>＋</span>
        <span>新开一个会话</span>
        <small>与原会话上下文隔离</small>
      </button>
    </div>
  )
}

function senderOfConversation(
  conversation: MessengerConversationSummary,
  agents: AgentIdentity[]
): string {
  if (conversation.kind === 'human-agent') {
    return `你与 ${nameOf(agents, conversation.participantAgentIds[0] ?? '')} · 私聊`
  }
  if (conversation.kind === 'agent-agent') {
    return conversation.participantAgentIds.map((id) => nameOf(agents, id)).join(' ↔ ')
  }
  return `${conversation.participantAgentIds.length} 位智能体 · 你也在群里`
}

function conversationSearchText(
  conversation: MessengerConversationSummary,
  agents: AgentIdentity[]
): string {
  return [
    conversation.title,
    ...conversation.participantAgentIds.map((id) => nameOf(agents, id)),
    ...conversation.sessions.flatMap((session) => [session.title, session.preview])
  ]
    .join(' ')
    .toLowerCase()
}

/** 与 ChatApp 一致：默认交给 Agent Runtime；关闭「启用主进程 Agent 循环」后才走轻量问答。 */
async function shouldUseRuntime(): Promise<boolean> {
  try {
    const settings = await window.zhiliao.getSettings()
    return settings.agent.enabled !== false
  } catch {
    return false
  }
}

function AvatarStack({
  agentIds,
  agents,
  size = 42
}: {
  agentIds: string[]
  agents: AgentIdentity[]
  size?: number
}) {
  const ids = agentIds.filter((id) => id && id !== 'user' && id !== 'system')
  if (!ids.length) {
    return (
      <span className="msgr-avatar msgr-avatar--empty" style={{ width: size, height: size }}>
        <MessagesIcon size={Math.round(size * 0.5)} />
      </span>
    )
  }
  if (ids.length === 1) {
    const agent = agentOf(agents, ids[0] as string)
    return (
      <span className="msgr-avatar" style={{ width: size, height: size }}>
        {agent ? (
          <PetAvatar avatar={agent.avatar} size={size - 4} animate={false} />
        ) : (
          <span className="msgr-avatar-letter">{ids[0]?.slice(0, 1).toUpperCase()}</span>
        )}
      </span>
    )
  }
  const shown = ids.slice(0, 2)
  return (
    <span className={`msgr-avatar-stack msgr-avatar-stack--${Math.min(ids.length, 3)}`} style={{ width: size + 8, height: size }}>
      {shown.map((id, index) => {
        const agent = agentOf(agents, id)
        return (
          <span
            className="msgr-avatar msgr-avatar--mini"
            key={id}
            style={{
              width: Math.round(size * 0.72),
              height: Math.round(size * 0.72),
              left: index * Math.round(size * 0.27)
            }}
          >
            {agent ? (
              <PetAvatar avatar={agent.avatar} size={Math.round(size * 0.68)} animate={false} />
            ) : (
              <span className="msgr-avatar-letter">{id.slice(0, 1).toUpperCase()}</span>
            )}
          </span>
        )
      })}
      {ids.length > 2 ? (
        <span className="msgr-avatar-more">+{Math.min(ids.length - 2, 9)}</span>
      ) : null}
    </span>
  )
}

function NavIcon({ filter }: { filter: Filter }) {
  if (filter === 'human') {
    return (
      <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round">
        <circle cx="9" cy="8" r="3.2" />
        <path d="M3.5 19c.7-3 2.6-4.6 5.5-4.6s4.8 1.6 5.5 4.6" />
        <path d="M17 8.5h4M19 6.5v4" />
      </svg>
    )
  }
  if (filter === 'agent') {
    return (
      <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round">
        <circle cx="7" cy="8" r="2.5" />
        <circle cx="17" cy="16" r="2.5" />
        <path d="M9 9.6c2.4.8 4.3 2.4 6 4.7M7 10.5v3.2c0 2.4 2 4.3 4.5 4.3h2.8" />
      </svg>
    )
  }
  if (filter === 'group') {
    return (
      <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round">
        <circle cx="8" cy="8.5" r="2.4" />
        <circle cx="16" cy="8.5" r="2.4" />
        <circle cx="12" cy="16" r="2.4" />
        <path d="M4 18c.5-2.5 2-4 4-4M20 18c-.5-2.5-2-4-4-4M10 9.3c.6-.3 1.3-.5 2-.5s1.4.2 2 .5" />
      </svg>
    )
  }
  return <MessagesIcon size={20} />
}

function StartChatDialog({
  agents,
  initialTab = 'direct',
  onClose,
  onPickAgent,
  onCreateGroup
}: {
  agents: AgentIdentity[]
  initialTab?: 'direct' | 'group'
  onClose: () => void
  onPickAgent: (agentId: string) => Promise<string | null>
  onCreateGroup: (input: MessengerGroupInput) => Promise<string | null>
}) {
  const [tab, setTab] = useState<'direct' | 'group'>(initialTab)
  const [search, setSearch] = useState('')
  const [title, setTitle] = useState('')
  const [selected, setSelected] = useState<Set<string>>(new Set())
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  useEffect(() => {
    const onKey = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') {
        event.preventDefault()
        onClose()
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose])

  const list = useMemo(() => {
    const q = search.trim().toLowerCase()
    return agents
      .slice()
      .sort((a, b) => a.name.localeCompare(b.name, 'zh-CN'))
      .filter((agent) => !q || `${agent.name} ${agent.description}`.toLowerCase().includes(q))
  }, [agents, search])

  const toggle = (id: string): void => {
    setSelected((prev) => {
      const next = new Set(prev)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  }

  const pickAgent = async (id: string): Promise<void> => {
    if (busy) return
    setBusy(true)
    setError('')
    const message = await onPickAgent(id)
    setBusy(false)
    if (message) setError(message)
    else onClose()
  }

  const createGroup = async (): Promise<void> => {
    if (busy || selected.size < 2) return
    setBusy(true)
    setError('')
    const message = await onCreateGroup({ title: title.trim(), participantAgentIds: [...selected] })
    setBusy(false)
    if (message) setError(message)
    else onClose()
  }

  return (
    <div className="msgr-modal-backdrop" role="presentation" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose() }}>
      <div className="msgr-modal" role="dialog" aria-modal="true" aria-label="发起聊天">
        <header className="msgr-modal-head">
          <div>
            <div className="msgr-modal-title">发起聊天</div>
            <div className="msgr-modal-sub">和一位智能体私聊，或者拉上几位一起建群。</div>
          </div>
          <button className="icon-btn" onClick={onClose} aria-label="关闭">
            <CloseIcon size={17} />
          </button>
        </header>
        <div className="msgr-modal-tabs" role="tablist">
          <button
            role="tab"
            aria-selected={tab === 'direct'}
            className={`msgr-modal-tab${tab === 'direct' ? ' msgr-modal-tab--on' : ''}`}
            onClick={() => setTab('direct')}
          >
            私聊智能体
          </button>
          <button
            role="tab"
            aria-selected={tab === 'group'}
            className={`msgr-modal-tab${tab === 'group' ? ' msgr-modal-tab--on' : ''}`}
            onClick={() => setTab('group')}
          >
            创建群聊
          </button>
        </div>
        {tab === 'group' && (
          <div className="msgr-modal-field">
            <label htmlFor="msgr-group-title">群聊名称</label>
            <input
              id="msgr-group-title"
              className="input"
              value={title}
              maxLength={40}
              placeholder="留空会自动用成员名字命名"
              onChange={(event) => setTitle(event.target.value)}
            />
          </div>
        )}
        <div className="msgr-modal-search">
          <input
            className="input"
            value={search}
            placeholder={tab === 'group' ? '搜索要拉进群里的成员…' : '搜索智能体…'}
            onChange={(event) => setSearch(event.target.value)}
          />
        </div>
        <div className="msgr-agent-pick-list">
          {list.map((agent) => {
            const checked = selected.has(agent.id)
            return (
              <button
                key={agent.id}
                className={`msgr-agent-pick${checked ? ' msgr-agent-pick--on' : ''}`}
                onClick={() => {
                  if (tab === 'group') toggle(agent.id)
                  else void pickAgent(agent.id)
                }}
                disabled={busy}
              >
                <span className="msgr-agent-pick-avatar">
                  <PetAvatar avatar={agent.avatar} size={38} animate={false} />
                </span>
                <span className="msgr-agent-pick-main">
                  <b>{agent.name}</b>
                  <small>{agent.description || '还没有写简介'}</small>
                </span>
                {tab === 'group' ? (
                  <span className={`msgr-check${checked ? ' msgr-check--on' : ''}`}>{checked ? '✓' : ''}</span>
                ) : (
                  <span className="msgr-agent-pick-go">聊天</span>
                )}
              </button>
            )
          })}
          {!list.length && <div className="msgr-modal-empty">没有匹配的智能体</div>}
        </div>
        {error && <div className="msgr-modal-error">{error}</div>}
        {tab === 'group' && (
          <footer className="msgr-modal-foot">
            <span className="msgr-modal-foot-hint">{selected.size ? `已选 ${selected.size} 位成员` : '至少选择 2 位智能体成员'}</span>
            <button className="btn btn--primary btn--sm" disabled={busy || selected.size < 2} onClick={() => void createGroup()}>
              {busy ? '正在创建…' : '创建群聊'}
            </button>
          </footer>
        )}
      </div>
    </div>
  )
}

function GroupSettingsDialog({
  conversation,
  agents,
  onClose,
  onSave
}: {
  conversation: MessengerConversationSummary
  agents: AgentIdentity[]
  onClose: () => void
  onSave: (input: { conversationId: string; title: string; participantAgentIds: string[] }) => Promise<string | null>
}) {
  const [title, setTitle] = useState(conversation.title)
  const [selected, setSelected] = useState<Set<string>>(new Set(conversation.participantAgentIds))
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  useEffect(() => {
    const onKey = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') {
        event.preventDefault()
        onClose()
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose])

  const toggle = (id: string): void => {
    setSelected((prev) => {
      const next = new Set(prev)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  }

  const save = async (): Promise<void> => {
    if (busy || selected.size < 2) return
    setBusy(true)
    setError('')
    const message = await onSave({
      conversationId: conversation.id,
      title: title.trim(),
      participantAgentIds: [...selected]
    })
    setBusy(false)
    if (message) setError(message)
    else onClose()
  }

  return (
    <div className="msgr-modal-backdrop" role="presentation" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose() }}>
      <div className="msgr-modal" role="dialog" aria-modal="true" aria-label="群聊设置">
        <header className="msgr-modal-head">
          <div>
            <div className="msgr-modal-title">群聊设置</div>
            <div className="msgr-modal-sub">改群名、拉人、移人；已有消息和会话都会被保留。</div>
          </div>
          <button className="icon-btn" onClick={onClose} aria-label="关闭">
            <CloseIcon size={17} />
          </button>
        </header>
        <div className="msgr-modal-field">
          <label htmlFor="msgr-group-rename">群聊名称</label>
          <input
            id="msgr-group-rename"
            className="input"
            value={title}
            maxLength={40}
            onChange={(event) => setTitle(event.target.value)}
          />
        </div>
        <div className="msgr-modal-sub msgr-group-pick-title">成员（至少 2 位）</div>
        <div className="msgr-agent-pick-list">
          {agents.map((agent) => {
            const checked = selected.has(agent.id)
            return (
              <button
                key={agent.id}
                className={`msgr-agent-pick${checked ? ' msgr-agent-pick--on' : ''}`}
                onClick={() => toggle(agent.id)}
                disabled={busy}
              >
                <span className="msgr-agent-pick-avatar">
                  <PetAvatar avatar={agent.avatar} size={38} animate={false} />
                </span>
                <span className="msgr-agent-pick-main">
                  <b>{agent.name}</b>
                  <small>{agent.description || '还没有写简介'}</small>
                </span>
                <span className={`msgr-check${checked ? ' msgr-check--on' : ''}`}>{checked ? '✓' : ''}</span>
              </button>
            )
          })}
        </div>
        {error && <div className="msgr-modal-error">{error}</div>}
        <footer className="msgr-modal-foot">
          <span className="msgr-modal-foot-hint">已选 {selected.size} 位成员</span>
          <button className="btn btn--primary btn--sm" disabled={busy || selected.size < 2 || !title.trim()} onClick={() => void save()}>
            {busy ? '保存中…' : '保存修改'}
          </button>
        </footer>
      </div>
    </div>
  )
}

export function MessengerApp() {
  const [snapshot, setSnapshot] = useState<MessengerSnapshot | null>(null)
  const [agents, setAgents] = useState<AgentIdentity[]>([])
  /** 会话与协作任务是同一个消息窗口里的两个标签，不再为任务另开窗口。 */
  const [workspace, setWorkspace] = useState<'chats' | 'missions'>('chats')
  const [missionTargetId, setMissionTargetId] = useState<string | undefined>(undefined)
  const [missionActiveCount, setMissionActiveCount] = useState(0)
  const [filter, setFilter] = useState<Filter>('all')
  const [query, setQuery] = useState('')
  const [activeConvId, setActiveConvId] = useState<string | null>(null)
  const [activeSessionKey, setActiveSessionKey] = useState<string | null>(null)
  const [chatSession, setChatSession] = useState<ChatSession | null>(null)
  const [peerThread, setPeerThread] = useState<PeerThread | null>(null)
  const [drafts, setDrafts] = useState<Record<string, string>>({})
  const [sending, setSending] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [focused, setFocused] = useState(() => document.hasFocus())
  const [startOpen, setStartOpen] = useState(false)
  const [startTab, setStartTab] = useState<'direct' | 'group'>('direct')
  const [groupEditOpen, setGroupEditOpen] = useState(false)
  const [asks, setAsks] = useState<AskRequest[]>([])
  const [confirms, setConfirms] = useState<ConfirmRequest[]>([])
  const [budget, setBudget] = useState<{
    taskId: string
    kind: string
    used: number
    limit: number
    message?: string
  } | null>(null)
  const [askDrafts, setAskDrafts] = useState<Record<string, string>>({})
  const [targetChoice, setTargetChoice] = useState('')
  const [streams, setStreams] = useState<Record<string, ChatStream>>({})
  /** 已交给当前任务、还没生效的插话 / 排队；只显示当前会话任务的那几条。 */
  const [pendingInstructions, setPendingInstructions] = useState<
    Array<{ id: string; taskId: string; text: string; mode: 'steer' | 'followup' }>
  >([])
  const [loadingSession, setLoadingSession] = useState(false)
  const [sessionMenuOpen, setSessionMenuOpen] = useState(false)

  const snapshotRef = useRef<MessengerSnapshot | null>(snapshot)
  snapshotRef.current = snapshot
  const streamsRef = useRef<Record<string, ChatStream>>(streams)
  streamsRef.current = streams
  /** 已发起、但还没收到 agent:start（或已经收到了）的任务；按 chat session id 索引。 */
  const pendingTasksRef = useRef<Map<string, PendingTaskStream>>(new Map())
  const peerRef = useRef<PeerThread | null>(peerThread)
  peerRef.current = peerThread
  const focusedRef = useRef(focused)
  focusedRef.current = focused
  const refreshSeqRef = useRef(0)
  const refreshTimerRef = useRef<number | null>(null)
  const scrollRef = useRef<HTMLDivElement>(null)
  const sessionMenuRef = useRef<HTMLDivElement>(null)
  const atBottomRef = useRef(true)
  const inputRef = useRef<HTMLTextAreaElement>(null)

  const activeConversation = useMemo(
    () => snapshot?.conversations.find((conversation) => conversation.id === activeConvId) ?? null,
    [snapshot, activeConvId]
  )
  const activeSession = useMemo(
    () => activeConversation?.sessions.find((session) => session.key === activeSessionKey) ?? null,
    [activeConversation, activeSessionKey]
  )
  const activeConversationRef = useRef<MessengerConversationSummary | null>(activeConversation)
  activeConversationRef.current = activeConversation
  const activeSessionRef = useRef<MessengerSessionSummary | null>(activeSession)
  activeSessionRef.current = activeSession
  const activeStream = activeSession
    ? Object.values(streams).find((stream) => stream.sessionKey === activeSession.key) ?? null
    : null
  const draft = activeSession ? drafts[activeSession.key] ?? '' : ''

  const setStreamsBoth = useCallback(
    (updater: (previous: Record<string, ChatStream>) => Record<string, ChatStream>) => {
      const next = updater(streamsRef.current)
      streamsRef.current = next
      setStreams(next)
    },
    []
  )

  const refreshSnapshot = useCallback(async (): Promise<MessengerSnapshot | null> => {
    const seq = ++refreshSeqRef.current
    try {
      const [next, list] = await Promise.all([
        window.zhiliao.messengerSnapshot(),
        window.zhiliao.agentsList()
      ])
      if (seq !== refreshSeqRef.current) return next
      setSnapshot(next)
      setAgents(list)
      return next
    } catch (err) {
      setError(`读取消息失败：${err instanceof Error ? err.message : String(err)}`)
      return null
    }
  }, [])

  const scheduleRefresh = useCallback(() => {
    if (refreshTimerRef.current !== null) return
    refreshTimerRef.current = window.setTimeout(() => {
      refreshTimerRef.current = null
      void refreshSnapshot()
    }, 90)
  }, [refreshSnapshot])

  const refreshMissionCount = useCallback(async (): Promise<void> => {
    try {
      const snapshot = await window.zhiliao.missionSnapshot()
      setMissionActiveCount(
        snapshot.missions.filter((mission) => !isMissionTerminal(mission.status)).length
      )
    } catch {
      /* 任务数量只是标签角标，取不到不影响消息中心 */
    }
  }, [])

  useEffect(() => {
    void refreshMissionCount()
  }, [refreshMissionCount])

  const loadPendingForTaskIds = useCallback(async (taskIds: Set<string>) => {
    if (!taskIds.size) {
      setAsks([])
      setConfirms([])
      return
    }
    try {
      const pending = await window.zhiliao.agentPending()
      setAsks(pending.asks.filter((item) => taskIds.has(item.taskId)))
      setConfirms(pending.confirms.filter((item) => taskIds.has(item.taskId)))
    } catch {
      /* 待处理卡片取不到时不影响聊天 */
    }
  }, [])

  const loadPendingForThread = useCallback(
    async (thread: PeerThread | null) => {
      if (!thread) {
        await loadPendingForTaskIds(new Set())
        return
      }
      const taskIds = new Set(thread.activeTaskIds ?? [])
      if (thread.taskId) taskIds.add(thread.taskId)
      await loadPendingForTaskIds(taskIds)
    },
    [loadPendingForTaskIds]
  )

  const newSessionForConversation = useCallback(
    async (conversation: MessengerConversationSummary): Promise<string | null> => {
      if (conversation.kind === 'human-agent') {
        const agentId = conversation.participantAgentIds[0]
        if (!agentId) return null
        const res = await window.zhiliao.messengerNewChatSession(agentId)
        if (!res.ok || !res.sessionId) {
          setError(res.error ?? '创建新会话失败')
          return null
        }
        await refreshSnapshot()
        return `chat:${agentId}:${res.sessionId}`
      }
      const baseThread = conversation.sessions[0]?.id
      if (!baseThread) {
        setError('这个对话还没有可用的会话')
        return null
      }
      const res = await window.zhiliao.peerNewSession(baseThread)
      if (!res.ok || !res.threadId) {
        setError(res.error ?? '创建新会话失败')
        return null
      }
      await refreshSnapshot()
      return `peer:${res.threadId}`
    },
    [refreshSnapshot]
  )

  const selectConversation = useCallback((conversation: MessengerConversationSummary) => {
    setActiveConvId(conversation.id)
    const next =
      conversation.sessions.find((session) => session.unread > 0) ??
      conversation.sessions.find((session) => session.messageCount > 0) ??
      conversation.sessions[0]
    setActiveSessionKey(next?.key ?? null)
    setError('')
    setNotice('')
  }, [])

  const applyOpenTarget = useCallback(
    async (input?: MessengerOpenTarget | null): Promise<void> => {
      let target = input
      if (!target) target = await window.zhiliao.messengerTakeOpen()
      if (!target) return
      if (target.view === 'missions') {
        setWorkspace('missions')
        setMissionTargetId(
          typeof target.missionId === 'string' && target.missionId.trim()
            ? target.missionId.trim()
            : undefined
        )
        setSessionMenuOpen(false)
        setError('')
        setNotice('')
        return
      }
      setWorkspace('chats')
      setSessionMenuOpen(false)
      let snap = await refreshSnapshot()
      if (!snap) return
      let conversationId = target.conversationId ?? ''
      let sessionId = target.sessionId ?? ''
      if (target.threadId) {
        const thread = await window.zhiliao.peerThreadGet(target.threadId)
        if (thread) {
          conversationId = thread.conversationId
          sessionId = thread.id
        }
      }
      let conversation = conversationId
        ? snap.conversations.find((item) => item.id === conversationId) ?? null
        : null
      if (!conversation && target.agentId) {
        conversation =
          snap.conversations.find(
            (item) =>
              item.kind === 'human-agent' && item.participantAgentIds[0] === target?.agentId
          ) ?? null
        if (!conversation) {
          const res = await window.zhiliao.messengerNewChatSession(target.agentId)
          if (!res.ok) {
            setError(res.error ?? '找不到这个智能体身份')
            return
          }
          const refreshed = await refreshSnapshot()
          if (!refreshed) return
          snap = refreshed
          conversation = snap.conversations.find((item) => item.kind === 'human-agent' && item.participantAgentIds[0] === target?.agentId) ?? null
        }
      }
      if (!conversation && sessionId) {
        const found = snap.conversations.find((item) =>
          item.sessions.some((session) => session.id === sessionId)
        )
        conversation = found ?? null
      }
      if (!conversation) return
      if (target.newSession) {
        const key = await newSessionForConversation(conversation)
        if (key) {
          setActiveConvId(conversation.id)
          setActiveSessionKey(key)
        }
        return
      }
      let session: MessengerSessionSummary | null = null
      if (sessionId) {
        session = conversation.sessions.find((item) => item.id === sessionId) ?? null
      }
      if (!session) {
        session =
          conversation.sessions.find((item) => item.unread > 0) ??
          conversation.sessions.find((item) => item.messageCount > 0) ??
          conversation.sessions[0] ??
          null
      }
      setActiveConvId(conversation.id)
      setActiveSessionKey(session?.key ?? null)
      setError('')
    },
    [newSessionForConversation, refreshSnapshot]
  )

  const finalizeChat = useCallback(
    async (
      id: string,
      errorText?: string,
      usage?: unknown,
      fallbackText?: string
    ): Promise<void> => {
      const stream = streamsRef.current[id]
      if (!stream) return
      setStreamsBoth((prev) => {
        const next = { ...prev }
        delete next[id]
        return next
      })
      try {
        const assistant: StoredTurn = {
          id,
          role: 'assistant',
          text: fallbackText || stream.text || '',
          ts: Date.now(),
          ...(errorText ? { error: errorText } : {}),
          ...(usage ? { usage: usage as StoredTurn['usage'] } : {})
        }
        // Agent 已由主进程交付；轻量问答只追加自己这条回复。
        const next = stream.mode === 'task'
          ? await window.zhiliao.messengerChatGet(stream.sessionId, stream.agentId)
          : await window.zhiliao.messengerChatSave({
              id: stream.sessionId,
              agentId: stream.agentId,
              changes: [{ after: assistant, replyTo: stream.userTurnId }]
            })
        if (activeSessionRef.current?.key === stream.sessionKey) setChatSession(next)
        await refreshSnapshot()
      } catch (err) {
        setError(`保存回复失败：${err instanceof Error ? err.message : String(err)}`)
      }
    },
    [refreshSnapshot, setStreamsBoth]
  )

  /* 首次打开 + 事件订阅 */
  useEffect(() => {
    let alive = true
    void (async () => {
      await refreshSnapshot()
      const target = await window.zhiliao.messengerTakeOpen()
      if (alive && target) await applyOpenTarget(target)
    })()
    return () => {
      alive = false
    }
  }, [applyOpenTarget, refreshSnapshot])

  useEffect(() => {
    const off = window.zhiliao.onEvent((evt) => {
      const streamForActiveSession = (taskId: string): ChatStream | null => {
        const stream = streamsRef.current[taskId]
        return stream && activeSessionRef.current?.key === stream.sessionKey ? stream : null
      }
      switch (evt.type) {
        case 'messenger:open':
          void applyOpenTarget(evt.target)
          break
        case 'peer:thread': {
          scheduleRefresh()
          const thread = evt.thread
          if (thread && activeSessionRef.current?.kind === 'peer' && activeSessionRef.current.id === thread.id) {
            setPeerThread(thread)
            void loadPendingForThread(thread)
          }
          break
        }
        case 'agents:changed':
          if (evt.agents) setAgents(evt.agents)
          scheduleRefresh()
          break
        case 'presence:changed':
          scheduleRefresh()
          break
        case 'sessions:changed': {
          scheduleRefresh()
          const active = activeSessionRef.current
          if (
            active?.kind === 'chat' &&
            evt.sessionId === active.id &&
            (!evt.agentId || evt.agentId === active.agentId) &&
            !Object.values(streamsRef.current).some((stream) => stream.sessionKey === active.key)
          ) {
            void window.zhiliao.messengerChatGet(active.id, active.agentId ?? '').then((session) => {
              if (session && activeSessionRef.current?.key === active.key) setChatSession(session)
            })
          }
          break
        }
        case 'chat:delta': {
          const stream = streamsRef.current[evt.id]
          if (!stream) break
          setStreamsBoth((prev) => ({
            ...prev,
            [evt.id]: { ...stream, text: stream.text + evt.text }
          }))
          break
        }
        case 'chat:done':
          void finalizeChat(evt.id, evt.error, evt.usage)
          break
        case 'agent:start': {
          if (evt.originSurface !== 'messages' || !evt.sessionId) break
          const pending = pendingTasksRef.current.get(evt.sessionId)
          if (pending && !streamsRef.current[evt.taskId]) {
            pendingTasksRef.current.delete(evt.sessionId)
            setStreamsBoth((prev) => ({
              ...prev,
              [evt.taskId]: {
                id: evt.taskId,
                mode: 'task',
                ...pending,
                text: ''
              }
            }))
            break
          }
          // 排队指令在上一个任务结束后自动开成新任务：没有新的本地 pending，也要接上这一轮。
          if (!streamsRef.current[evt.taskId] && evt.agentId && evt.source === 'chat') {
            const sessionId = evt.sessionId
            const agentId = evt.agentId
            const sessionKey = `chat:${agentId}:${sessionId}`
            setStreamsBoth((prev) => ({
              ...prev,
              [evt.taskId]: {
                id: evt.taskId,
                mode: 'task',
                sessionKey,
                sessionId,
                agentId,
                text: '',
                userTurnId: ''
              }
            }))
            void window.zhiliao.messengerChatGet(sessionId, agentId).then((session) => {
              if (session && activeSessionRef.current?.key === sessionKey) setChatSession(session)
            })
            scheduleRefresh()
          }
          break
        }
        case 'agent:steered': {
          if (!streamsRef.current[evt.taskId]) break
          setPendingInstructions((prev) => [
            ...prev.slice(-9),
            {
              id: `${evt.taskId}-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
              taskId: evt.taskId,
              text: evt.text,
              mode: evt.mode
            }
          ])
          break
        }
        case 'agent:round': {
          if (!evt.steers) break
          setPendingInstructions((prev) => {
            let remaining = evt.steers ?? 0
            return prev.filter((item) => {
              if (item.taskId === evt.taskId && remaining > 0 && item.mode === 'steer') {
                remaining -= 1
                return false
              }
              return true
            })
          })
          break
        }
        case 'agent:message-delta': {
          const stream = streamsRef.current[evt.taskId]
          if (!stream) break
          setStreamsBoth((prev) => ({
            ...prev,
            [evt.taskId]: { ...stream, text: stream.text + evt.text }
          }))
          break
        }
        case 'agent:ask':
        case 'agent:confirm-request': {
          const current = peerRef.current
          const belongsToPeer = Boolean(
            current &&
              (evt.taskId === current.taskId || current.activeTaskIds?.includes(evt.taskId))
          )
          if (!belongsToPeer && !streamForActiveSession(evt.taskId)) break
          if (evt.type === 'agent:ask') {
            setAsks((prev) => prev.some((item) => item.questionId === evt.request.questionId) ? prev : [...prev, evt.request])
          } else {
            const request = evt.request as ConfirmRequest
            setConfirms((prev) => prev.some((item) => item.callId === request.callId) ? prev : [...prev, request])
          }
          break
        }
        case 'agent:done': {
          if (streamsRef.current[evt.taskId]) {
            void finalizeChat(
              evt.taskId,
              evt.status === 'failed' ? evt.error || evt.summary : undefined,
              evt.usage,
              evt.summary
            )
          }
          setAsks((prev) => prev.filter((item) => item.taskId !== evt.taskId))
          setConfirms((prev) => prev.filter((item) => item.taskId !== evt.taskId))
          setBudget((current) => (current?.taskId === evt.taskId ? null : current))
          setPendingInstructions((prev) => prev.filter((item) => item.taskId !== evt.taskId))
          break
        }
        case 'agent:stopped': {
          // 运行时随后发送 agent:done，等最终结果写入后再结束流。
          setAsks((prev) => prev.filter((item) => item.taskId !== evt.taskId))
          setConfirms((prev) => prev.filter((item) => item.taskId !== evt.taskId))
          setBudget((current) => (current?.taskId === evt.taskId ? null : current))
          setPendingInstructions((prev) => prev.filter((item) => item.taskId !== evt.taskId))
          break
        }
        case 'agent:budget-exceeded': {
          const current = peerRef.current
          const belongsToPeer = Boolean(
            current &&
              (evt.taskId === current.taskId || current.activeTaskIds?.includes(evt.taskId))
          )
          if (belongsToPeer || streamForActiveSession(evt.taskId)) {
            setBudget({
              taskId: evt.taskId,
              kind: evt.kind,
              used: evt.used,
              limit: evt.limit,
              ...(evt.message ? { message: evt.message } : {})
            })
          }
          break
        }
        case 'agent:ui-waiting': {
          if (streamForActiveSession(evt.taskId)) {
            setError(
              `任务在等待：${evt.reason ?? `请先在桌面点击「${evt.agentName}」把它设为当前宠物。`}`
            )
          }
          break
        }
        case 'agent:ui-resumed': {
          if (streamForActiveSession(evt.taskId)) setError('')
          break
        }
        case 'agent:paused': {
          if (streamForActiveSession(evt.taskId)) setNotice('任务已暂停；可以停止它，或稍后继续。')
          break
        }
        case 'agent:resumed': {
          if (streamForActiveSession(evt.taskId)) setNotice('任务已继续。')
          break
        }
        case 'mission:changed':
          void refreshMissionCount()
          break
        default:
          break
      }
    })
    return off
  }, [
    applyOpenTarget,
    finalizeChat,
    loadPendingForThread,
    refreshMissionCount,
    scheduleRefresh,
    setStreamsBoth
  ])

  /* 快照刷新时保持当前选择合法 */
  useEffect(() => {
    if (!snapshot) return
    if (activeConvId) {
      const conversation = snapshot.conversations.find((item) => item.id === activeConvId)
      if (!conversation) {
        setActiveConvId(null)
        setActiveSessionKey(null)
        return
      }
      if (!activeSessionKey || !conversation.sessions.some((session) => session.key === activeSessionKey)) {
        const next =
          conversation.sessions.find((session) => session.unread > 0) ??
          conversation.sessions.find((session) => session.messageCount > 0) ??
          conversation.sessions[0] ??
          null
        setActiveSessionKey(next?.key ?? null)
      }
    } else if (snapshot.conversations.length) {
      selectConversation(snapshot.conversations[0] as MessengerConversationSummary)
    }
  }, [snapshot, activeConvId, activeSessionKey, selectConversation])

  /* 载入当前 session 的时间线 */
  useEffect(() => {
    setAsks([])
    setConfirms([])
    setBudget(null)
    setError('')
    if (!activeSession) {
      setChatSession(null)
      setPeerThread(null)
      return
    }
    let cancelled = false
    setLoadingSession(true)
    void (async () => {
      try {
        if (activeSession.kind === 'chat') {
          const session = await window.zhiliao.messengerChatGet(activeSession.id, activeSession.agentId ?? '')
          if (cancelled) return
          setChatSession(session)
          setPeerThread(null)
          const taskIds = new Set(
            Object.values(streamsRef.current)
              .filter((stream) => stream.sessionKey === activeSession.key && stream.mode === 'task')
              .map((stream) => stream.id)
          )
          void loadPendingForTaskIds(taskIds)
        } else {
          const thread = await window.zhiliao.peerThreadGet(activeSession.id)
          if (cancelled) return
          setPeerThread(thread)
          setChatSession(null)
          void loadPendingForThread(thread)
        }
      } catch (err) {
        if (!cancelled) setError(err instanceof Error ? err.message : String(err))
      } finally {
        if (!cancelled) setLoadingSession(false)
      }
    })()
    return () => {
      cancelled = true
    }
  }, [
    activeSession?.key,
    activeSession?.kind,
    activeSession?.agentId,
    loadPendingForTaskIds,
    loadPendingForThread
  ])

  /* 只有窗口真正在前台时才自动清未读；后台打开的新群聊不会吞掉角标。 */
  useEffect(() => {
    if (!focused || !activeSession) return
    let cancelled = false
    void window.zhiliao
      .messengerMarkRead({
        kind: activeSession.kind,
        id: activeSession.id,
        ...(activeSession.agentId ? { agentId: activeSession.agentId } : {})
      })
      .then((res) => {
        if (cancelled) return
        if (res.ok && activeSession.unread > 0) scheduleRefresh()
      })
    return () => {
      cancelled = true
    }
  }, [focused, activeSession?.key, activeSession?.updatedAt, activeSession?.unread, scheduleRefresh])

  useEffect(() => {
    const onFocus = (): void => {
      setFocused(true)
      scheduleRefresh()
    }
    const onBlur = (): void => setFocused(false)
    window.addEventListener('focus', onFocus)
    window.addEventListener('blur', onBlur)
    return () => {
      window.removeEventListener('focus', onFocus)
      window.removeEventListener('blur', onBlur)
    }
  }, [scheduleRefresh])

  useEffect(() => {
    if (!sessionMenuOpen) return
    const onPointerDown = (event: PointerEvent): void => {
      if (event.target instanceof Node && !sessionMenuRef.current?.contains(event.target)) {
        setSessionMenuOpen(false)
      }
    }
    window.addEventListener('pointerdown', onPointerDown)
    return () => window.removeEventListener('pointerdown', onPointerDown)
  }, [sessionMenuOpen])

  useEffect(() => {
    const onKey = (event: KeyboardEvent): void => {
      if (event.key !== 'Escape') return
      if (sessionMenuOpen) {
        event.preventDefault()
        setSessionMenuOpen(false)
        return
      }
      if (!startOpen && !groupEditOpen) {
        event.preventDefault()
        window.close()
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [startOpen, groupEditOpen, sessionMenuOpen])

  useEffect(() => {
    setSessionMenuOpen(false)
  }, [activeConvId, activeSessionKey])

  useEffect(() => {
    if (!activeSession) return
    atBottomRef.current = true
    const el = scrollRef.current
    if (el) el.scrollTop = el.scrollHeight
    window.setTimeout(() => inputRef.current?.focus(), 30)
  }, [activeSession?.key])

  useEffect(() => {
    if (!atBottomRef.current) return
    const el = scrollRef.current
    if (!el) return
    const frame = window.requestAnimationFrame(() => {
      el.scrollTop = el.scrollHeight
    })
    return () => window.cancelAnimationFrame(frame)
  }, [peerThread?.messages.length, chatSession?.turns.length, activeStream?.text, asks.length, confirms.length])

  useEffect(() => {
    if (!peerThread) {
      setTargetChoice('')
      return
    }
    setTargetChoice((current) => {
      if (current === ALL_TARGETS && peerThread.conversationKind === 'group') return current
      if (peerThread.participantAgentIds.includes(current)) return current
      return peerThread.targetAgentId && peerThread.participantAgentIds.includes(peerThread.targetAgentId)
        ? peerThread.targetAgentId
        : peerThread.participantAgentIds[0] ?? ''
    })
  }, [peerThread?.id, peerThread?.conversationKind, peerThread?.participantAgentIds?.join('|'), peerThread?.targetAgentId])

  const counts = useMemo(() => {
    const all = snapshot?.conversations ?? []
    return {
      all: all.length,
      human: all.filter((item) => item.kind === 'human-agent').length,
      agent: all.filter((item) => item.kind === 'agent-agent').length,
      group: all.filter((item) => item.kind === 'group').length
    }
  }, [snapshot])

  const visibleConversations = useMemo(() => {
    const list = snapshot?.conversations ?? []
    const q = query.trim().toLowerCase()
    return list.filter(
      (conversation) =>
        filterMatches(conversation.kind, filter) &&
        (!q || conversationSearchText(conversation, agents).includes(q))
    )
  }, [snapshot, filter, query, agents])

  const changeFilter = (next: Filter): void => {
    setWorkspace('chats')
    setSessionMenuOpen(false)
    setFilter(next)
    if (activeConversation && !filterMatches(activeConversation.kind, next)) {
      const first = snapshot?.conversations.find((conversation) =>
        filterMatches(conversation.kind, next)
      )
      if (first) selectConversation(first)
    }
  }

  const openStartDialog = (initialTab: 'direct' | 'group' = 'direct'): void => {
    setWorkspace('chats')
    setSessionMenuOpen(false)
    setStartTab(initialTab)
    setStartOpen(true)
  }

  const startDirectChat = async (agentId: string): Promise<string | null> => {
    const snap = snapshotRef.current
    const existing = snap?.conversations.find(
      (conversation) =>
        conversation.kind === 'human-agent' && conversation.participantAgentIds[0] === agentId
    )
    if (existing) {
      selectConversation(existing)
      return null
    }
    const res = await window.zhiliao.messengerNewChatSession(agentId)
    if (!res.ok || !res.sessionId) return res.error ?? '创建会话失败'
    const next = await refreshSnapshot()
    const conversation = next?.conversations.find((item) => item.id === `human:${agentId}`)
    if (!conversation) return '没有找到新会话'
    setActiveConvId(conversation.id)
    setActiveSessionKey(`chat:${agentId}:${res.sessionId}`)
    return null
  }

  const createGroup = async (input: MessengerGroupInput): Promise<string | null> => {
    const res = await window.zhiliao.messengerCreateGroup(input)
    if (!res.ok) return res.error ?? '创建群聊失败'
    const next = await refreshSnapshot()
    const conversation = next?.conversations.find((item) => item.id === res.conversationId)
    if (conversation) {
      setActiveConvId(conversation.id)
      setActiveSessionKey(res.threadId ? `peer:${res.threadId}` : conversation.sessions[0]?.key ?? null)
    }
    return null
  }

  const saveGroup = async (input: {
    conversationId: string
    title: string
    participantAgentIds: string[]
  }): Promise<string | null> => {
    const res = await window.zhiliao.messengerUpdateGroup(input)
    if (!res.ok) return res.error ?? '保存群聊失败'
    await refreshSnapshot()
    setNotice('群聊信息已更新')
    window.setTimeout(() => setNotice(''), 2200)
    return null
  }

  const newSession = async (): Promise<void> => {
    if (!activeConversation) return
    const currentEmpty =
      activeSession?.kind === 'chat'
        ? chatSession?.id === activeSession.id && chatSession.turns.length === 0
        : Boolean(
            peerThread && peerThread.id === activeSession?.id && peerThread.messages.length === 0
          )
    if (currentEmpty) {
      setNotice('当前已经是空白会话；发一条消息就会开始。')
      window.setTimeout(() => setNotice(''), 2400)
      inputRef.current?.focus()
      return
    }
    const key = await newSessionForConversation(activeConversation)
    if (key) setActiveSessionKey(key)
  }

  const setDraft = (value: string): void => {
    if (!activeSession) return
    setDrafts((prev) => ({ ...prev, [activeSession.key]: value }))
    setError('')
  }

  const sendHuman = async (
    session: MessengerSessionSummary,
    text: string
  ): Promise<void> => {
    const agentId = session.agentId
    if (!agentId) return
    if (Object.values(streamsRef.current).some((stream) => stream.sessionKey === session.key)) return
    if (sending) return
    setSending(true)
    setError('')
    try {
      const assistantId = `a_${crypto.randomUUID()}`
      const userTurn: StoredTurn = { id: `u_${crypto.randomUUID()}`, role: 'user', text, ts: Date.now() }
      const saved = await window.zhiliao.messengerChatSave({
        id: session.id,
        agentId,
        changes: [{ after: userTurn }]
      })
      if (!saved) {
        setError('这个会话已经不存在了')
        return
      }
      if (activeSessionRef.current?.key === session.key) setChatSession(saved)
      setDrafts((prev) => prev[session.key] === draft ? { ...prev, [session.key]: '' } : prev)
      const history = saved.turns.slice(0, -1)
        .filter((turn) => turn.text.trim())
        .slice(-8)
        .map((turn) => ({ role: turn.role, text: turn.text.slice(0, 2000) }))

      if (await shouldUseRuntime()) {
        pendingTasksRef.current.set(session.id, {
          sessionKey: session.key,
          sessionId: session.id,
          agentId,
          userTurnId: userTurn.id
        })
        let started: { taskId: string; error?: string }
        try {
          started = await window.zhiliao.agentStart(text, {
            agentId,
            source: 'chat',
            sessionId: session.id,
            chatSession: { userTurnId: userTurn.id },
            history,
            displayText: text,
            observe: false
          })
        } catch (err) {
          started = { taskId: '', error: err instanceof Error ? err.message : String(err) }
        }
        if (started.error || !started.taskId) {
          pendingTasksRef.current.delete(session.id)
          const message = started.error ?? '任务未启动'
          const failed = await window.zhiliao.messengerChatSave({
            id: session.id,
            agentId,
            changes: [{
              replyTo: userTurn.id,
              after: { id: assistantId, role: 'assistant', text: '', ts: Date.now(), error: message }
            }]
          })
          if (activeSessionRef.current?.key === session.key) setChatSession(failed)
          setError(message)
          void refreshSnapshot()
          return
        }
        const taskId = started.taskId
        if (!streamsRef.current[taskId]) {
          const pending = pendingTasksRef.current.get(session.id)
          if (pending) {
            pendingTasksRef.current.delete(session.id)
            setStreamsBoth((prev) => ({
              ...prev,
              [taskId]: { id: taskId, mode: 'task', ...pending, text: '' }
            }))
          }
        }
        // 极短的 mock 任务可能在 IPC 返回前就结束：补查一次终态，避免界面停在“正在回复”。
        const task = await window.zhiliao.agentTaskGet(taskId)
        if (task && ['done', 'failed', 'stopped'].includes(task.status)) {
          void finalizeChat(
            taskId,
            task.status === 'failed' ? task.summary : undefined,
            task.usage,
            task.summary
          )
        }
        return
      }

      const stream: ChatStream = {
        id: assistantId,
        mode: 'chat',
        sessionKey: session.key,
        sessionId: session.id,
        agentId,
        text: '',
        userTurnId: userTurn.id
      }
      setStreamsBoth((prev) => ({ ...prev, [assistantId]: stream }))
      void window.zhiliao
        .chat({ id: assistantId, text, source: 'typed', history, agentId })
        .then((res) => {
          if (!res.ok && streamsRef.current[assistantId]) {
            return finalizeChat(assistantId, res.error ?? '发送失败')
          }
          return undefined
        })
        .catch((err) => {
          if (streamsRef.current[assistantId]) {
            return finalizeChat(
              assistantId,
              err instanceof Error ? err.message : String(err)
            )
          }
          return undefined
        })
    } catch (err) {
      setError(err instanceof Error ? err.message : '发送消息失败')
    } finally {
      setSending(false)
    }
  }

  const sendPeer = async (thread: PeerThread, text: string): Promise<void> => {
    if (sending) return
    setSending(true)
    setError('')
    try {
      const targetIds =
        targetChoice === ALL_TARGETS && thread.conversationKind === 'group'
          ? thread.participantAgentIds
          : undefined
      const targetId =
        targetChoice && targetChoice !== ALL_TARGETS ? targetChoice : undefined
      const res = await window.zhiliao.peerUserSend(thread.id, text, targetId, targetIds)
      if (!res.ok) {
        setError(res.error ?? '发送失败')
        return
      }
      setDrafts((prev) => ({ ...prev, [`peer:${thread.id}`]: '' }))
      const updated = await window.zhiliao.peerThreadGet(thread.id)
      if (updated) setPeerThread(updated)
      scheduleRefresh()
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setSending(false)
    }
  }

  /** 当前会话的智能体任务正在运行：按设置把输入插入当前任务，或排在它完成之后。 */
  const steerActive = async (
    stream: ChatStream,
    text: string,
    invertMode: boolean
  ): Promise<void> => {
    if (sending) return
    setSending(true)
    setError('')
    try {
      const settings = await window.zhiliao.getSettings()
      const preferred = settings.agent.busySend === 'queue' ? 'followup' : 'steer'
      const mode = invertMode
        ? preferred === 'followup'
          ? 'steer'
          : 'followup'
        : preferred
      const res = await window.zhiliao.agentSteer(stream.id, text, mode)
      if (!res.ok) {
        setError(res.error ?? '发送失败')
        return
      }
      setDrafts((prev) =>
        prev[stream.sessionKey] === draft ? { ...prev, [stream.sessionKey]: '' } : prev
      )
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setSending(false)
    }
  }

  const send = async (invertMode = false): Promise<void> => {
    const text = draft.trim()
    if (!text || !activeConversation || !activeSession) return
    if (sending) return
    if (activeSession.kind === 'chat') {
      if (activeStream && activeStream.mode === 'task') {
        await steerActive(activeStream, text, invertMode)
      } else {
        await sendHuman(activeSession, text)
      }
    } else if (peerThread) {
      await sendPeer(peerThread, text)
    }
  }

  const stopActive = async (): Promise<void> => {
    if (activeSession?.kind === 'chat') {
      if (activeStream?.mode === 'task') await window.zhiliao.agentStop(activeStream.id)
      else if (activeStream) await window.zhiliao.cancelChat(activeStream.id)
    } else if (peerThread) {
      await window.zhiliao.peerThreadStop(peerThread.id)
      scheduleRefresh()
    }
  }

  const decideConfirm = async (request: ConfirmRequest, allow: boolean): Promise<void> => {
    const res = await window.zhiliao.agentConfirm(request.callId, allow, undefined, request.taskId)
    if (res.ok) setConfirms((prev) => prev.filter((item) => item.callId !== request.callId))
    else setError('这条确认已经失效')
  }

  const answerAsk = async (request: AskRequest, text: string): Promise<void> => {
    const answer = text.trim()
    if (!answer) return
    const res = await window.zhiliao.agentAnswer(request.questionId, answer, request.taskId)
    if (res.ok) {
      setAsks((prev) => prev.filter((item) => item.questionId !== request.questionId))
      setAskDrafts((prev) => {
        const next = { ...prev }
        delete next[request.questionId]
        return next
      })
    } else {
      setError('这条提问已经失效')
    }
  }

  const renderRequestCards = () => (
    <>
      {budget && (
        <div className="msgr-request" key={`budget-${budget.taskId}`}>
          <div className="msgr-request-title">预算达到上限</div>
          <div className="msgr-request-meta">
            {budget.message ?? `${budget.kind}：已用 ${budget.used} / 上限 ${budget.limit}`}
          </div>
          <div className="msgr-request-actions">
            <button
              className="btn btn--primary btn--sm"
              onClick={() => {
                void window.zhiliao.agentBudgetDecision(budget.taskId, 'continue')
                setBudget(null)
              }}
            >
              继续
            </button>
            <button
              className="btn btn--danger btn--sm"
              onClick={() => {
                void window.zhiliao.agentBudgetDecision(budget.taskId, 'stop')
                setBudget(null)
              }}
            >
              停止
            </button>
          </div>
        </div>
      )}
      {confirms.map((request) => (
        <div className="msgr-request" key={request.callId}>
          <div className="msgr-request-title">需要你确认：{request.title}</div>
          <div className="msgr-request-meta">
            {request.tool} · {request.risk}
          </div>
          <div className="msgr-request-actions">
            <button className="btn btn--primary btn--sm" onClick={() => void decideConfirm(request, true)}>
              允许
            </button>
            <button className="btn btn--ghost btn--sm" onClick={() => void decideConfirm(request, false)}>
              拒绝
            </button>
          </div>
        </div>
      ))}
      {asks.map((request) => (
        <div className="msgr-request" key={request.questionId}>
          <div className="msgr-request-title">需要你回答</div>
          <p>{request.question}</p>
          {request.options?.length ? (
            <div className="msgr-request-options">
              {request.options.map((option) => (
                <button key={option} className="chip" onClick={() => void answerAsk(request, option)}>
                  {option}
                </button>
              ))}
            </div>
          ) : null}
          {request.allowFreeText !== false && (
            <div className="msgr-request-actions">
              <input
                className="input"
                value={askDrafts[request.questionId] ?? ''}
                placeholder="输入你的回答"
                onChange={(event) =>
                  setAskDrafts((prev) => ({
                    ...prev,
                    [request.questionId]: event.target.value
                  }))
                }
                onKeyDown={(event) => {
                  if (event.key === 'Enter' && !event.nativeEvent.isComposing) {
                    event.preventDefault()
                    void answerAsk(request, askDrafts[request.questionId] ?? '')
                  }
                }}
              />
              <button
                className="btn btn--primary btn--sm"
                onClick={() => void answerAsk(request, askDrafts[request.questionId] ?? '')}
              >
                回答
              </button>
            </div>
          )}
        </div>
      ))}
    </>
  )

  const onTimelineScroll = (): void => {
    const el = scrollRef.current
    if (!el) return
    atBottomRef.current = el.scrollHeight - el.scrollTop - el.clientHeight < 90
  }

  const activeRunning =
    activeSession?.kind === 'peer'
      ? Boolean(peerThread && ['pending-confirm', 'queued', 'running', 'waiting-user'].includes(peerThread.status))
      : Boolean(activeStream)

  const participants =
    activeConversation?.kind === 'human-agent'
      ? activeConversation.participantAgentIds
      : activeThreadParticipants(activeConversation, peerThread)
  const canChooseTarget = activeConversation?.kind !== 'human-agent' && Boolean(peerThread)
  const switchWorkspace = (next: 'chats' | 'missions'): void => {
    setWorkspace(next)
    setSessionMenuOpen(false)
    setError('')
    setNotice('')
  }

  return (
    <div className="msgr">
      <div className="msgr-titlebar" aria-hidden="true">知了 · 消息</div>
      <nav className="msgr-tabs" role="tablist" aria-label="消息中心">
        <button
          type="button"
          role="tab"
          aria-selected={workspace === 'chats'}
          className={`msgr-tab${workspace === 'chats' ? ' msgr-tab--on' : ''}`}
          onClick={() => switchWorkspace('chats')}
        >
          <MessagesIcon size={15} />
          <span>会话</span>
          <span className="msgr-tab-count">{counts.all}</span>
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={workspace === 'missions'}
          className={`msgr-tab${workspace === 'missions' ? ' msgr-tab--on' : ''}`}
          onClick={() => switchWorkspace('missions')}
        >
          <MissionIcon size={15} />
          <span>任务</span>
          {missionActiveCount > 0 ? (
            <span className="msgr-tab-count msgr-tab-count--live">{missionActiveCount}</span>
          ) : null}
        </button>
      </nav>
      <div className="msgr-body">
        <aside className="msgr-rail">
          <div className="msgr-brand">
            <span className="msgr-brand-orb"><MessagesIcon size={22} /></span>
            <span>消息</span>
          </div>
          <nav className="msgr-nav" aria-label="消息筛选">
            {FILTERS.map((item) => (
              <button
                key={item.id}
                className={`msgr-nav-btn${filter === item.id && workspace === 'chats' ? ' msgr-nav-btn--on' : ''}`}
                onClick={() => changeFilter(item.id)}
                title={item.label}
              >
                <span className="msgr-nav-icon"><NavIcon filter={item.id} /></span>
                <span>{item.label}</span>
                {counts[item.id] > 0 ? <span className="msgr-nav-count">{counts[item.id] > 99 ? '99+' : counts[item.id]}</span> : null}
              </button>
            ))}
            <button
              className={`msgr-nav-btn msgr-nav-btn--missions${workspace === 'missions' ? ' msgr-nav-btn--on' : ''}`}
              onClick={() => switchWorkspace('missions')}
              title="协作任务"
            >
              <span className="msgr-nav-icon"><MissionIcon size={17} /></span>
              <span>任务</span>
              {missionActiveCount > 0 ? (
                <span className="msgr-nav-count">{missionActiveCount > 99 ? '99+' : missionActiveCount}</span>
              ) : null}
            </button>
          </nav>
          <div className="msgr-rail-spacer" />
          <button className="msgr-rail-action" onClick={() => openStartDialog('direct')} title="发起私聊或创建群聊">
            <span className="msgr-rail-action-icon"><NewChatIcon size={20} /></span>
            <span>发起</span>
          </button>
          <button className="msgr-rail-small" onClick={() => void window.zhiliao.openSettings()} title="设置">
            <GearIcon size={18} />
          </button>
        </aside>

        {workspace === 'missions' ? (
          <div className="msgr-missions-pane">
            <MissionsApp
              embedded
              initialMissionId={missionTargetId}
              onMissionSelect={(id) => setMissionTargetId(id)}
              onBackToChats={() => switchWorkspace('chats')}
            />
          </div>
        ) : (
          <>
        <section className="msgr-list-pane" aria-label="对话列表">
          <header className="msgr-list-head">
            <div>
              <div className="msgr-list-title">
                {FILTERS.find((item) => item.id === filter)?.label ?? '全部'}
              </div>
              <div className="msgr-list-sub">{visibleConversations.length} 个对话</div>
            </div>
            <button className="msgr-plus" onClick={() => openStartDialog('direct')} title="发起私聊或创建群聊" aria-label="发起聊天">
              <NewChatIcon size={19} />
            </button>
          </header>
          <div className="msgr-search">
            <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round">
              <circle cx="10.5" cy="10.5" r="6.5" />
              <path d="m16 16 4.5 4.5" />
            </svg>
            <input
              value={query}
              placeholder="搜索对话、成员或最近消息"
              onChange={(event) => setQuery(event.target.value)}
              aria-label="搜索对话"
            />
            {query ? (
              <button onClick={() => setQuery('')} title="清除搜索" aria-label="清除搜索">
                <CloseIcon size={13} />
              </button>
            ) : null}
          </div>
          <div className="msgr-conv-list">
            {visibleConversations.map((conversation) => {
              const selected = conversation.id === activeConvId
              const lastPreview = conversation.lastMessage
                ? `${conversation.lastMessage.from === 'user' ? '你' : nameOf(agents, conversation.lastMessage.from)}：${conversation.lastMessage.text}`
                : '还没有消息'
              return (
                <button
                  key={conversation.id}
                  className={`msgr-conv${selected ? ' msgr-conv--on' : ''}`}
                  onClick={() => selectConversation(conversation)}
                  title={`${conversation.title} · ${kindLabel(conversation.kind)}`}
                >
                  <AvatarStack
                    agentIds={conversation.participantAgentIds}
                    agents={agents}
                    size={42}
                  />
                  <span className="msgr-conv-main">
                    <span className="msgr-conv-top">
                      <span className="msgr-conv-title">{conversation.title}</span>
                      <time>{shortTime(conversation.updatedAt)}</time>
                    </span>
                    <span className="msgr-conv-kind">{kindLabel(conversation.kind)}</span>
                    <span className="msgr-conv-preview">
                      {conversation.active ? <i className="msgr-live-dot" /> : null}
                      {conversation.active ? '正在处理 · ' : ''}
                      {lastPreview}
                    </span>
                  </span>
                  {conversation.unread > 0 ? (
                    <span className="msgr-unread">{conversation.unread > 99 ? '99+' : conversation.unread}</span>
                  ) : conversation.active ? (
                    <span className="msgr-conv-running" aria-label="处理中" />
                  ) : null}
                </button>
              )
            })}
            {!visibleConversations.length && (
              <div className="msgr-list-empty">
                <MessagesIcon size={30} />
                <b>{query ? '没有找到相关对话' : '还没有对话'}</b>
                <p>{query ? '换个关键词试试。' : '和智能体说句话，或者拉几位智能体建个群聊。'}</p>
                {!query && (
                  <button className="btn btn--primary btn--sm" onClick={() => openStartDialog('direct')}>
                    发起聊天
                  </button>
                )}
              </div>
            )}
          </div>
        </section>

        <main className="msgr-thread-pane" aria-label="消息内容">
          {!activeConversation || !activeSession ? (
            <div className="msgr-thread-empty">
              <div className="msgr-thread-empty-art"><MessagesIcon size={40} /></div>
              <h2>选择一个对话</h2>
              <p>所有私聊、智能体协作和群聊都在这里；每个对话都可以有多个独立 session。</p>
              <button className="btn btn--primary btn--sm" onClick={() => openStartDialog('direct')}>发起聊天</button>
            </div>
          ) : (
            <>
              <header className="msgr-thread-head">
                <AvatarStack agentIds={participants} agents={agents} size={40} />
                <div className="msgr-thread-head-main">
                  <div className="msgr-thread-title">{activeConversation.title}</div>
                  <div className="msgr-thread-sub">
                    {senderOfConversation(activeConversation, agents)}
                    {activeConversation.createdBy === 'user' && activeConversation.kind === 'group' ? ' · 你建的群' : ''}
                    {activeConversation.createdBy && activeConversation.createdBy !== 'user' && activeConversation.kind === 'group' ? ` · ${nameOf(agents, activeConversation.createdBy)} 拉的群` : ''}
                  </div>
                </div>
                <div className="msgr-thread-actions">
                  {activeConversation.kind === 'group' && (
                    <button className="btn btn--ghost btn--sm" onClick={() => setGroupEditOpen(true)}>
                      群管理
                    </button>
                  )}
                  <button className="icon-btn" onClick={() => void refreshSnapshot()} title="刷新">
                    <RefreshIcon size={16} />
                  </button>
                </div>
              </header>

              <div className="msgr-session-bar" ref={sessionMenuRef}>
                <button
                  type="button"
                  className="msgr-session-trigger"
                  aria-haspopup="dialog"
                  aria-expanded={sessionMenuOpen}
                  onClick={() => setSessionMenuOpen((open) => !open)}
                >
                  <span className="msgr-session-trigger-icon"><MessagesIcon size={16} /></span>
                  <span className="msgr-session-trigger-main">
                    <small>当前会话</small>
                    <b>
                      {activeSession.active ? <i className="msgr-live-dot" /> : null}
                      {sessionLabel(activeSession)}
                    </b>
                  </span>
                  {activeSession.unread > 0 ? (
                    <span className="msgr-session-unread">{activeSession.unread > 9 ? '9+' : activeSession.unread}</span>
                  ) : null}
                  <span className="msgr-session-trigger-count">{activeConversation.sessions.length} 个</span>
                  <ChevronIcon size={14} className={`msgr-session-trigger-chevron${sessionMenuOpen ? ' msgr-session-trigger-chevron--open' : ''}`} />
                </button>
                <div className="msgr-session-bar-actions">
                  <span className="msgr-session-context">独立上下文</span>
                  <button
                    type="button"
                    className="msgr-session-new"
                    onClick={() => {
                      setSessionMenuOpen(false)
                      void newSession()
                    }}
                    title="新开一个上下文隔离的会话"
                  >
                    <span className="msgr-session-new-plus">＋</span>
                    <span>新会话</span>
                  </button>
                </div>
                {sessionMenuOpen ? (
                  <SessionSwitcher
                    sessions={activeConversation.sessions}
                    activeSessionKey={activeSession.key}
                    onSelect={(key) => {
                      setActiveSessionKey(key)
                      setError('')
                      setNotice('')
                      setSessionMenuOpen(false)
                    }}
                    onNew={() => {
                      setSessionMenuOpen(false)
                      void newSession()
                    }}
                  />
                ) : null}
              </div>

              <div className="msgr-timeline" ref={scrollRef} onScroll={onTimelineScroll}>
                {error && <div className="msgr-inline-error">{error}</div>}
                {notice && <div className="msgr-inline-notice">{notice}</div>}
                {loadingSession && !chatSession && !peerThread && <div className="msgr-loading">正在打开会话…</div>}

                {activeSession.kind === 'chat' && chatSession && (
                  <>
                    {chatSession.turns.map((turn) => (
                      <div key={turn.id} className={`msgr-msg ${turn.role === 'user' ? 'msgr-msg--user' : 'msgr-msg--agent'}`}>
                        {turn.role === 'assistant' && (
                          <span className="msgr-msg-avatar">
                            <AvatarStack agentIds={[activeSession.agentId ?? '']} agents={agents} size={32} />
                          </span>
                        )}
                        <div className="msgr-msg-main">
                          <div className="msgr-msg-meta">
                            <span>{turn.role === 'user' ? '你' : nameOf(agents, activeSession.agentId ?? '')}</span>
                            {turn.ts ? <time title={fullTime(turn.ts)}>{fullTime(turn.ts)}</time> : null}
                          </div>
                          <div className="msgr-msg-bubble">
                            {turn.role === 'assistant' ? <Markdown text={turn.text} /> : turn.text}
                            {turn.error && <div className="msgr-turn-error">{turn.error === 'NO_KEY' ? '先连接主模型，再重试这条消息。' : turn.error}</div>}
                          </div>
                        </div>
                      </div>
                    ))}
                    {activeStream && (
                      <div className="msgr-msg msgr-msg--agent">
                        <span className="msgr-msg-avatar">
                          <AvatarStack agentIds={[activeSession.agentId ?? '']} agents={agents} size={32} />
                        </span>
                        <div className="msgr-msg-main">
                          <div className="msgr-msg-meta">
                            <span>{nameOf(agents, activeSession.agentId ?? '')}</span>
                            <time>正在回复…</time>
                          </div>
                          <div className="msgr-msg-bubble msgr-msg-bubble--streaming">
                            {activeStream.text ? <Markdown text={activeStream.text} streaming /> : <span className="dots"><span /><span /><span /></span>}
                          </div>
                        </div>
                      </div>
                    )}
                    {!chatSession.turns.length && !activeStream && (
                      <div className="msgr-timeline-empty">
                        <AvatarStack agentIds={[activeSession.agentId ?? '']} agents={agents} size={52} />
                        <b>和 {nameOf(agents, activeSession.agentId ?? '')} 开始一段新对话</b>
                        <p>这段对话只属于当前 session；在下面发一条消息就会开始。</p>
                      </div>
                    )}
                  </>
                )}

                {activeSession.kind === 'peer' && (
                  <>
                    {(peerThread?.messages ?? []).map((message) => {
                      const system = message.from === 'system' || message.kind === 'system'
                      const mine = message.from === 'user'
                      return (
                        <div
                          key={message.id}
                          className={`msgr-msg ${system ? 'msgr-msg--system' : mine ? 'msgr-msg--user' : 'msgr-msg--agent'}`}
                        >
                          {!system && !mine && (
                            <span className="msgr-msg-avatar">
                              <AvatarStack agentIds={[message.from]} agents={agents} size={32} />
                            </span>
                          )}
                          <div className="msgr-msg-main">
                            {!system && (
                              <div className="msgr-msg-meta">
                                <span>{nameOf(agents, message.from)}</span>
                                {message.recipients?.length ? (
                                  <span className="msgr-msg-to">→ {message.recipients.map((id) => nameOf(agents, id)).join('、')}</span>
                                ) : null}
                                <time title={fullTime(message.ts)}>{fullTime(message.ts)}</time>
                              </div>
                            )}
                            <div className="msgr-msg-bubble">
                              {system ? message.text : <Markdown text={message.text} />}
                            </div>
                          </div>
                        </div>
                      )
                    })}
                    {peerThread && !peerThread.messages.length && (
                      <div className="msgr-timeline-empty">
                        <AvatarStack agentIds={activeConversation.participantAgentIds} agents={agents} size={52} />
                        <b>这是一个全新的 session</b>
                        <p>它和其他 session 上下文互相隔离。发一条消息，或用 @成员 点名回复。</p>
                      </div>
                    )}
                    {renderRequestCards()}
                    {peerThread && activeRunning && (
                      <div className="msgr-working">
                        <span className="dots"><span /><span /><span /></span>
                        成员正在处理…
                      </div>
                    )}
                  </>
                )}
                {activeSession.kind === 'chat' && renderRequestCards()}
              </div>

              <footer className="msgr-composer">
                {canChooseTarget && (
                  <div className="msgr-target-row">
                    <span>默认由</span>
                    <select
                      value={targetChoice}
                      onChange={(event) => setTargetChoice(event.target.value)}
                      aria-label="这条消息默认由谁回复"
                    >
                      {activeConversation.kind === 'group' && (
                        <option value={ALL_TARGETS}>全部成员</option>
                      )}
                      {participants.map((id) => (
                        <option key={id} value={id}>{nameOf(agents, id)}</option>
                      ))}
                    </select>
                    <span>回复</span>
                    <span className="msgr-target-hint">正文里 @成员 也能点名</span>
                  </div>
                )}
                {canChooseTarget && activeConversation.kind === 'agent-agent' && (
                  <div className="msgr-composer-hint">这是智能体之间的对话，你可以用自己的身份插话。</div>
                )}
                {activeConversation.kind === 'human-agent' && (
                  <div className="msgr-composer-hint">
                    正在和 {nameOf(agents, activeConversation.participantAgentIds[0] ?? '')} 对话 · 当前 session 独立于其日常工作。
                  </div>
                )}
                {activeStream &&
                  activeStream.mode === 'task' &&
                  pendingInstructions.filter((item) => item.taskId === activeStream.id).length > 0 && (
                    <div className="pending-instructions" aria-label="等待生效的指令">
                      {pendingInstructions
                        .filter((item) => item.taskId === activeStream.id)
                        .map((item) => (
                          <div
                            key={item.id}
                            className={`pending-instruction pending-instruction--${item.mode}`}
                          >
                            <span className="pending-instruction-kind">
                              {item.mode === 'followup' ? '排队' : '插话'}
                            </span>
                            <span className="pending-instruction-text">{item.text}</span>
                            <span className="pending-instruction-state">
                              {item.mode === 'followup' ? '完成后执行' : '下个安全点生效'}
                            </span>
                          </div>
                        ))}
                    </div>
                  )}
                <div className="msgr-input-row">
                  <textarea
                    ref={inputRef}
                    className="msgr-input"
                    rows={1}
                    value={draft}
                    placeholder={
                      activeConversation.kind === 'human-agent'
                        ? `发消息给 ${nameOf(agents, activeConversation.participantAgentIds[0] ?? '')}…`
                        : activeConversation.kind === 'group'
                          ? '在群里说点什么…'
                          : '以你的身份加入这段对话…'
                    }
                    onChange={(event) => setDraft(event.target.value)}
                    onKeyDown={(event) => {
                      if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
                        event.preventDefault()
                        void send(event.metaKey || event.ctrlKey)
                      }
                    }}
                  />
                  {activeRunning && (
                    <button className="msgr-send msgr-send--stop" onClick={() => void stopActive()} title="停止">
                      <StopIcon size={17} />
                    </button>
                  )}
                  <button
                    className="msgr-send"
                    disabled={
                      !draft.trim() ||
                      sending ||
                      (activeSession.kind === 'chat' &&
                        Boolean(activeStream) &&
                        activeStream?.mode !== 'task')
                    }
                    onClick={() => void send()}
                    title="发送"
                  >
                    <SendIcon size={18} />
                  </button>
                </div>
                <div className="msgr-composer-foot">
                  <span>Enter 发送 · Shift+Enter 换行</span>
                  {activeSession.kind === 'chat' && activeStream ? (
                    <span>
                      {activeStream.mode === 'task'
                        ? '任务执行中 · Enter 按设置插话或排队 · ⌘/Ctrl+Enter 相反行为'
                        : '正在接收回复…'}
                    </span>
                  ) : null}
                  {activeSession.kind === 'peer' && activeRunning ? <span>成员正在处理，可继续等待或插话</span> : null}
                </div>
              </footer>
            </>
          )}
        </main>
          </>
        )}
      </div>

      {startOpen && (
        <StartChatDialog
          agents={agents}
          initialTab={startTab}
          onClose={() => setStartOpen(false)}
          onPickAgent={startDirectChat}
          onCreateGroup={createGroup}
        />
      )}
      {groupEditOpen && activeConversation?.kind === 'group' && (
        <GroupSettingsDialog
          conversation={activeConversation}
          agents={agents}
          onClose={() => setGroupEditOpen(false)}
          onSave={saveGroup}
        />
      )}
    </div>
  )
}

function activeThreadParticipants(
  conversation: MessengerConversationSummary | null,
  thread: PeerThread | null
): string[] {
  if (!conversation) return []
  return thread?.participantAgentIds.length ? thread.participantAgentIds : conversation.participantAgentIds
}
