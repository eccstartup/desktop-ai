import type {
  MessengerConversationSummary,
  MessengerSessionSummary,
  MessengerSnapshot,
  PeerGroup,
  PeerThread,
  PeerThreadStatus
} from '../../shared/agents'
import { readDataJson, writeDataJson, listSessionRecords, getSession } from '../store'
import { getPeerThread, listPeerGroups, listPeerThreads, peerConversationTitle } from './peer'
import { getAgent, listAgents } from './identity-registry'

const STATE_FILE = 'messenger-state.json'
const ACTIVE_STATUSES: PeerThreadStatus[] = ['pending-confirm', 'queued', 'running', 'waiting-user']
const MAX_PREVIEW = 180

interface MessengerStateFile {
  version: number
  initialized: boolean
  /** 每个 session 最后已读时间（毫秒） */
  read: Record<string, number>
}

function loadState(): MessengerStateFile {
  const raw = readDataJson<MessengerStateFile | null>(STATE_FILE, null)
  const read =
    raw && typeof raw === 'object' && raw.read && typeof raw.read === 'object'
      ? Object.fromEntries(
          Object.entries(raw.read).filter(
            (entry): entry is [string, number] =>
              typeof entry[1] === 'number' && Number.isFinite(entry[1])
          )
        )
      : {}
  return {
    version: 1,
    initialized: raw?.initialized === true,
    read
  }
}

function saveState(state: MessengerStateFile): void {
  writeDataJson(STATE_FILE, state)
}

export function messengerSessionKey(
  kind: 'chat' | 'peer',
  id: string,
  agentId?: string
): string {
  return kind === 'chat' ? `chat:${agentId ?? ''}:${id}` : `peer:${id}`
}

function previewOf(text: string): string {
  return text
    .replace(/```[\s\S]*?```/g, ' [代码] ')
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
    .replace(/[*_`~>#]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, MAX_PREVIEW)
}

function peerUnread(thread: PeerThread, readAt: number): number {
  return thread.messages.filter(
    (message) =>
      message.ts > readAt &&
      message.from !== 'user' &&
      message.kind !== 'system'
  ).length
}

function peerLatestVisible(thread: PeerThread): number {
  let latest = 0
  for (const message of thread.messages) latest = Math.max(latest, message.ts)
  return latest
}

type InternalSession = MessengerSessionSummary & { lastFrom?: string; lastText?: string }

function finishConversation(
  conversation: Omit<
    MessengerConversationSummary,
    'updatedAt' | 'unread' | 'active' | 'lastMessage' | 'sessions'
  > & { sessions: InternalSession[] }
): MessengerConversationSummary {
  const sessions = conversation.sessions.slice().sort((a, b) => b.updatedAt - a.updatedAt)
  const latest = sessions[0]
  // 新建的空白 session 不能把整条对话的“最近消息”覆盖成空白——用户会以为历史不见了。
  const latestWithMessages = sessions.find((session) => session.messageCount > 0) ?? latest
  const unread = sessions.reduce((sum, session) => sum + session.unread, 0)
  return {
    ...conversation,
    sessions,
    // 排序跟着最近一次会话活动（包括刚建好的空白群聊）；列表预览仍使用最近一条真实消息。
    updatedAt: sessions.reduce((max, session) => Math.max(max, session.updatedAt), 0),
    unread,
    active: sessions.some((session) => session.active),
    ...(latestWithMessages && latestWithMessages.messageCount > 0
      ? {
          lastMessage: {
            from: latestWithMessages.lastFrom ?? latestWithMessages.agentId ?? 'assistant',
            text:
              latestWithMessages.lastText ??
              latestWithMessages.preview.replace(/^[^：]*：/, ''),
            ts: latestWithMessages.updatedAt
          }
        }
      : {})
  }
}

/**
 * 汇总消息中心的所有对话：用户 ↔ 智能体的日常对话（ChatSession）和智能体之间 /
 * 群聊的共享会话（PeerThread）。只做聚合，不复制任何内容。
 */
export function buildMessengerSnapshot(now = Date.now()): MessengerSnapshot {
  const state = loadState()
  const wasInitialized = state.initialized
  let stateDirty = false
  const conversations: MessengerConversationSummary[] = []

  const markSeed = (key: string, latest: number): number => {
    if (state.read[key] !== undefined) return state.read[key] as number
    if (wasInitialized) return 0
    state.read[key] = latest
    stateDirty = true
    return latest
  }

  /* ---------- 用户 ↔ 每个智能体的日常对话（复用现有 ChatSession 历史） ---------- */
  const finalHuman: MessengerConversationSummary[] = []
  for (const agent of listAgents()) {
    const records = listSessionRecords(agent.id)
    if (!records.length) continue
    const sessions: InternalSession[] = records.map((session) => {
      const key = messengerSessionKey('chat', session.id, agent.id)
      const lastTurn = session.turns.at(-1)
      const latest = session.updatedAt || now
      const readAt = markSeed(key, latest)
      const lastRole = lastTurn?.role
      const unread = lastRole === 'assistant' && latest > readAt ? 1 : 0
      const agentName = getAgent(agent.id)?.name ?? agent.name
      const lastText = lastTurn
        ? previewOf(lastTurn.text || (lastTurn.error ? '回复失败' : '…'))
        : ''
      return {
        key,
        id: session.id,
        kind: 'chat',
        agentId: agent.id,
        title: session.title?.trim() || '新对话',
        preview: lastTurn
          ? `${lastTurn.role === 'user' ? '你' : agentName}：${lastText}`
          : '空白会话',
        updatedAt: latest,
        unread,
        active: false,
        messageCount: session.turns.length,
        lastFrom: lastTurn?.role === 'user' ? 'user' : agent.id,
        lastText
      }
    })
    const base = finishConversation({
      id: `human:${agent.id}`,
      kind: 'human-agent',
      title: agent.name,
      participantAgentIds: [agent.id],
      createdBy: 'user',
      sessions
    })
    finalHuman.push(base)
  }
  conversations.push(...finalHuman)

  /* ---------- 智能体之间的私聊 + 群聊（共享 session 时间线） ---------- */
  const groups = new Map<string, PeerGroup>(
    listPeerGroups().map((group) => [group.id, group])
  )
  const byConversation = new Map<string, InternalSession[]>()
  const conversationMeta = new Map<
    string,
    {
      kind: 'agent-agent' | 'group'
      title: string
      participantAgentIds: string[]
      createdBy?: string
    }
  >()

  for (const thread of listPeerThreads()) {
    const group = groups.get(thread.conversationId)
    const isGroup = thread.conversationKind === 'group' || Boolean(group)
    const kind = isGroup ? 'group' : 'agent-agent'
    const participants = isGroup
      ? group?.participantAgentIds ?? thread.participantAgentIds
      : thread.participantAgentIds
    const title = isGroup
      ? group?.title ?? thread.title
      : peerConversationTitle(participants, 'direct')
    if (!conversationMeta.has(thread.conversationId)) {
      conversationMeta.set(thread.conversationId, {
        kind,
        title,
        participantAgentIds: participants,
        ...(isGroup && group?.createdBy ? { createdBy: group.createdBy } : {})
      })
    }
    const key = messengerSessionKey('peer', thread.id)
    const latest = Math.max(peerLatestVisible(thread), thread.updatedAt)
    const readAt = markSeed(key, latest)
    const lastMessage = thread.messages.at(-1)
    const preview = lastMessage
      ? `${
          lastMessage.from === 'user' ? '你' : lastMessage.from === 'system' ? '系统' : getAgent(lastMessage.from)?.name ?? lastMessage.from
        }：${previewOf(lastMessage.text)}`
      : '空白会话'
    const session: InternalSession = {
      key,
      id: thread.id,
      kind: 'peer',
      title: `第 ${thread.sessionIndex} 次会话`,
      preview,
      updatedAt: latest,
      unread: peerUnread(thread, readAt),
      active: ACTIVE_STATUSES.includes(thread.status),
      status: thread.status,
      messageCount: thread.messages.length,
      sessionIndex: thread.sessionIndex,
      lastFrom: lastMessage?.from,
      lastText: lastMessage ? previewOf(lastMessage.text) : ''
    }
    const sessions = byConversation.get(thread.conversationId) ?? []
    sessions.push(session)
    byConversation.set(thread.conversationId, sessions)
  }

  for (const [conversationId, meta] of conversationMeta) {
    const sessions = byConversation.get(conversationId) ?? []
    // 群聊可能有空 session；至少有一个会话才列出来，避免死链。
    if (!sessions.length) continue
    conversations.push(
      finishConversation({
        id: conversationId,
        kind: meta.kind,
        title: meta.title,
        participantAgentIds: meta.participantAgentIds,
        ...(meta.createdBy ? { createdBy: meta.createdBy } : {}),
        sessions
      })
    )
  }

  if (!wasInitialized) {
    state.initialized = true
    stateDirty = true
  }
  if (stateDirty) saveState(state)

  conversations.sort((a, b) => {
    if (a.active !== b.active) return a.active ? -1 : 1
    return b.updatedAt - a.updatedAt
  })
  return { conversations, generatedAt: now }
}

export function messengerUnreadCount(): number {
  return buildMessengerSnapshot().conversations.reduce(
    (sum, conversation) => sum + conversation.unread,
    0
  )
}

/** 用户看过某个 session（或窗口位于前台自动刷新）后清除未读。 */
export function markMessengerRead(input: {
  kind: 'chat' | 'peer'
  id: string
  agentId?: string
}): { ok: boolean; error?: string } {
  if (!input?.id) return { ok: false, error: '缺少会话 id' }
  const state = loadState()
  const key = messengerSessionKey(
    input.kind === 'peer' ? 'peer' : 'chat',
    input.id,
    input.agentId
  )
  if (input.kind === 'peer') {
    if (!getPeerThread(input.id)) return { ok: false, error: '会话不存在或已删除' }
  } else {
    if (!input.agentId || !getAgent(input.agentId)) {
      return { ok: false, error: '找不到这个智能体身份' }
    }
    if (!getSession(input.id, input.agentId)) return { ok: false, error: '会话不存在或已删除' }
  }
  state.read[key] = Date.now()
  // 第一次读取即建立后续未读基线。
  state.initialized = true
  saveState(state)
  return { ok: true }
}
