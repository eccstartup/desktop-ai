import crypto from 'node:crypto'
import {
  MAIN_AGENT_ID,
  type AgentIdentity,
  type PeerAgentSummary,
  type PeerConversationKind,
  type PeerDelivery,
  type PeerMessage,
  type PeerThread,
  type PeerThreadKind,
  type PeerThreadStatus,
  type PeerTrust
} from '../../shared/agents'
import { getSettings, readDataJson, writeDataJson } from '../store'
import { agentDisplayName, getAgent, listAgents } from './identity-registry'
import { presenceManager } from './presence'

const FILE = 'peer-threads.json'
const VERSION = 1
const MAX_THREADS = 200
const FINISHED_STATUSES: PeerThreadStatus[] = ['done', 'failed', 'stopped']
const RETENTION_CHECK_INTERVAL = 60 * 60 * 1000
let lastRetentionCheck = 0

/** 双人对话 id 只由两个参与者决定；同一个方向 / 反向的消息属于同一个逻辑会话。 */
export function directConversationId(a: string, b: string): string {
  return `dm_${pairKey(a, b).replace('|', '_')}`
}

export function peerConversationTitle(
  participants: readonly string[],
  kind: PeerConversationKind,
  title?: string
): string {
  const explicit = title?.trim()
  if (explicit) return explicit.slice(0, 120)
  const names = participants.map((id) => agentDisplayName(id))
  if (kind === 'group') return `群聊 · ${names.join('、')}`.slice(0, 120)
  return names.join(' ↔ ').slice(0, 120)
}

/** 用户也始终可以查看 / 插话，所以这里的“参与者”仅列智能体身份。 */
export function peerThreadForAgent(thread: PeerThread, agentId: string): boolean {
  return (
    thread.participantAgentIds.includes(agentId) ||
    thread.callerAgentId === agentId ||
    thread.targetAgentId === agentId
  )
}

export function listPeerThreadsForConversation(conversationId: string): PeerThread[] {
  return loadThreads()
    .filter((thread) => thread.conversationId === conversationId)
    .sort((a, b) => b.updatedAt - a.updatedAt)
}

/** 最近一个 session；调用方自己决定是否只取未停止 / 未超限的。 */
export function latestPeerThreadForConversation(conversationId: string): PeerThread | null {
  return listPeerThreadsForConversation(conversationId)[0] ?? null
}

/** 按参与者集合找最近的群聊（不看 session，一个群聊 id 下可以有多个 session）。 */
export function findPeerGroupConversation(participantIds: readonly string[]): string | null {
  const wanted = [...new Set(participantIds)].sort().join('|')
  const threads = loadThreads().sort((a, b) => b.updatedAt - a.updatedAt)
  const match = threads.find(
    (thread) =>
      thread.conversationKind === 'group' &&
      [...new Set(thread.participantAgentIds)].sort().join('|') === wanted
  )
  return match?.conversationId ?? null
}

interface ThreadsFile {
  version: number
  threads: PeerThread[]
}

function clone<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T
}

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return Boolean(v) && typeof v === 'object' && !Array.isArray(v)
}

function normalizeThread(raw: unknown): PeerThread | null {
  if (!isPlainObject(raw)) return null
  if (
    typeof raw['id'] !== 'string' ||
    typeof raw['callerAgentId'] !== 'string' ||
    typeof raw['targetAgentId'] !== 'string'
  ) {
    return null
  }
  const callerAgentId = raw['callerAgentId']
  const targetAgentId = raw['targetAgentId']
  const participantAgentIds = [
    ...new Set(
      (Array.isArray(raw['participantAgentIds'])
        ? raw['participantAgentIds'].filter((item): item is string => typeof item === 'string')
        : []
      ).concat([callerAgentId, targetAgentId])
    )
  ]
  const conversationKind: PeerConversationKind =
    raw['conversationKind'] === 'group' || participantAgentIds.length > 2 ? 'group' : 'direct'
  const conversationId =
    typeof raw['conversationId'] === 'string' && raw['conversationId']
      ? raw['conversationId']
      : conversationKind === 'direct'
        ? directConversationId(callerAgentId, targetAgentId)
        : `grp_${raw['id']}`
  const statuses: PeerThreadStatus[] = [
    'pending-confirm',
    'queued',
    'running',
    'waiting-user',
    'done',
    'failed',
    'stopped'
  ]
  const status = statuses.includes(raw['status'] as PeerThreadStatus)
    ? (raw['status'] as PeerThreadStatus)
    : 'queued'
  const messages: PeerMessage[] = []
  if (Array.isArray(raw['messages'])) {
    for (const m of raw['messages']) {
      if (!isPlainObject(m) || typeof m['text'] !== 'string') continue
      const kind = ['message', 'response', 'work', 'system'].includes(String(m['kind'] ?? ''))
        ? (m['kind'] as PeerMessage['kind'])
        : 'message'
      messages.push({
        id: typeof m['id'] === 'string' ? m['id'] : `pm_${crypto.randomBytes(4).toString('hex')}`,
        from: typeof m['from'] === 'string' ? m['from'] : MAIN_AGENT_ID,
        text: m['text'].slice(0, 12000),
        ts: typeof m['ts'] === 'number' ? m['ts'] : Date.now(),
        kind,
        ...(Array.isArray(m['recipients'])
          ? { recipients: m['recipients'].filter((x): x is string => typeof x === 'string') }
          : {}),
        ...(Array.isArray(m['contextRefs'])
          ? { contextRefs: m['contextRefs'].filter((x): x is string => typeof x === 'string') }
          : {})
      })
    }
  }
  const resultRaw = isPlainObject(raw['result']) ? raw['result'] : undefined
  return {
    id: raw['id'],
    conversationId,
    conversationKind,
    participantAgentIds,
    title:
      typeof raw['title'] === 'string' && raw['title'].trim()
        ? raw['title'].trim().slice(0, 120)
        : peerConversationTitle(participantAgentIds, conversationKind),
    sessionIndex:
      typeof raw['sessionIndex'] === 'number' && raw['sessionIndex'] > 0
        ? Math.floor(raw['sessionIndex'])
        : 1,
    ...(Array.isArray(raw['unreadForAgentIds'])
      ? {
          unreadForAgentIds: raw['unreadForAgentIds'].filter(
            (x): x is string => typeof x === 'string'
          )
        }
      : {}),
    ...(Array.isArray(raw['activeTaskIds'])
      ? {
          activeTaskIds: raw['activeTaskIds'].filter(
            (x): x is string => typeof x === 'string'
          )
        }
      : {}),
    callerAgentId,
    targetAgentId,
    originDesktopKey: typeof raw['originDesktopKey'] === 'string' ? raw['originDesktopKey'] : 'system',
    delivery: raw['delivery'] === 'queue' ? 'queue' : 'insert',
    kind: raw['kind'] === 'delegation' ? 'delegation' : 'message',
    status,
    ...(typeof raw['uiDesktopKey'] === 'string' ? { uiDesktopKey: raw['uiDesktopKey'] } : {}),
    ...(raw['sharedContext'] === true ? { sharedContext: true } : {}),
    messages,
    ...(Array.isArray(raw['workRefs'])
      ? { workRefs: raw['workRefs'].filter((x): x is string => typeof x === 'string') }
      : {}),
    ...(resultRaw
      ? {
          result: {
            ok: resultRaw['ok'] === true,
            ...(typeof resultRaw['summary'] === 'string' ? { summary: resultRaw['summary'] } : {}),
            ...(typeof resultRaw['error'] === 'string' ? { error: resultRaw['error'] } : {}),
            ...(typeof resultRaw['taskId'] === 'string' ? { taskId: resultRaw['taskId'] } : {})
          }
        }
      : {}),
    ...(typeof raw['taskId'] === 'string' ? { taskId: raw['taskId'] } : {}),
    ...(typeof raw['callerTaskId'] === 'string' ? { callerTaskId: raw['callerTaskId'] } : {}),
    ...(raw['deliverResult'] === true ? { deliverResult: true } : {}),
    ...(typeof raw['archivedAt'] === 'number' ? { archivedAt: raw['archivedAt'] } : {}),
    createdAt: typeof raw['createdAt'] === 'number' ? raw['createdAt'] : Date.now(),
    updatedAt: typeof raw['updatedAt'] === 'number' ? raw['updatedAt'] : Date.now()
  }
}

function loadThreads(): PeerThread[] {
  const raw = readDataJson<ThreadsFile | unknown[] | null>(FILE, null)
  const list = Array.isArray(raw)
    ? raw
    : isPlainObject(raw) && Array.isArray(raw['threads'])
      ? raw['threads']
      : []
  return list.flatMap((item) => {
    const t = normalizeThread(item)
    return t ? [t] : []
  })
}

function saveThreads(threads: PeerThread[]): void {
  const byUpdated = (a: PeerThread, b: PeerThread): number => b.updatedAt - a.updatedAt
  // 活动线程绝不因为条数上限被丢弃；超过上限时只淘汰最旧的已结束线程
  const active = threads.filter((t) => !FINISHED_STATUSES.includes(t.status)).sort(byUpdated)
  const finished = threads.filter((t) => FINISHED_STATUSES.includes(t.status)).sort(byUpdated)
  const kept = [...active, ...finished.slice(0, Math.max(0, MAX_THREADS - active.length))]
  kept.sort(byUpdated)
  writeDataJson(FILE, { version: VERSION, threads: kept } satisfies ThreadsFile)
}

export function listPeerThreads(): PeerThread[] {
  maybePrunePeerHistory()
  return loadThreads().sort((a, b) => b.updatedAt - a.updatedAt)
}

/** 清理超过指定时长的已结束线程；活动线程不受影响 */
export function pruneFinishedPeerThreads(maxAgeMs: number, now = Date.now()): number {
  if (!Number.isFinite(maxAgeMs) || maxAgeMs <= 0) return 0
  const cutoff = now - maxAgeMs
  const threads = loadThreads()
  const next = threads.filter((t) => {
    if (!FINISHED_STATUSES.includes(t.status)) return true
    const archivedAt = typeof t.archivedAt === 'number' ? t.archivedAt : t.updatedAt
    return archivedAt >= cutoff
  })
  const removed = threads.length - next.length
  if (removed > 0) saveThreads(next)
  return removed
}

/** 按设置中的保留天数清理已结束线程；0 表示不自动清理 */
export function prunePeerThreadsByRetention(now = Date.now()): number {
  const days = Number(getSettings().collaboration.finishedRetentionDays ?? 0)
  if (!Number.isFinite(days) || days <= 0) return 0
  return pruneFinishedPeerThreads(days * 24 * 60 * 60 * 1000, now)
}

/** 自动清理入口：启动后首次调用立即执行，之后每小时最多检查一次 */
export function maybePrunePeerHistory(now = Date.now()): number {
  if (now - lastRetentionCheck < RETENTION_CHECK_INTERVAL) return 0
  lastRetentionCheck = now
  return prunePeerThreadsByRetention(now)
}

export function getPeerThread(id: string): PeerThread | null {
  const thread = loadThreads().find((t) => t.id === id)
  return thread ? clone(thread) : null
}

export function savePeerThread(thread: PeerThread): PeerThread {
  const threads = loadThreads()
  const next: PeerThread = { ...thread, updatedAt: Date.now() }
  const idx = threads.findIndex((t) => t.id === thread.id)
  if (idx >= 0) threads[idx] = next
  else threads.push(next)
  saveThreads(threads)
  return clone(next)
}

export function deletePeerThread(id: string): boolean {
  const threads = loadThreads()
  const next = threads.filter((t) => t.id !== id)
  if (next.length === threads.length) return false
  saveThreads(next)
  return true
}

export function deletePeerThreadsForAgent(agentId: string): number {
  const threads = loadThreads()
  const next = threads.filter(
    (t) =>
      t.callerAgentId !== agentId &&
      t.targetAgentId !== agentId &&
      !t.participantAgentIds.includes(agentId)
  )
  const removed = threads.length - next.length
  if (removed) saveThreads(next)
  return removed
}

export function canUsePeerCollaboration(): boolean {
  return getSettings().collaboration.enabled !== false
}

export function isAgentActive(agentId: string): boolean {
  return presenceManager.isAgentActive(agentId)
}

export function agentPeerSummary(agent: AgentIdentity): PeerAgentSummary {
  return {
    id: agent.id,
    name: agent.name,
    description: agent.description,
    avatar: agent.avatar,
    color: agent.color,
    kind: agent.kind,
    callable: agent.callable,
    shareWork: agent.shareWork,
    active: presenceManager.isAgentActive(agent.id),
    currentDesktopKeys: presenceManager.currentDesktopKeysFor(agent.id)
  }
}

export function listPeerAgents(): PeerAgentSummary[] {
  return listAgents().map(agentPeerSummary)
}

export function listActivePeerAgents(): PeerAgentSummary[] {
  return listPeerAgents().filter((a) => a.active)
}

export function checkPeerSend(
  fromAgentId: string,
  targetAgentId: string
): { ok: boolean; error?: string; caller?: AgentIdentity; target?: AgentIdentity } {
  if (!canUsePeerCollaboration()) return { ok: false, error: '全局协作已关闭' }
  if (!fromAgentId || !targetAgentId) return { ok: false, error: '缺少发送方或目标身份' }
  if (fromAgentId === targetAgentId) return { ok: false, error: '不能给自己发消息' }
  const caller = getAgent(fromAgentId)
  if (!caller) return { ok: false, error: '发送方身份不存在' }
  const target = getAgent(targetAgentId)
  if (!target) return { ok: false, error: '目标身份不存在或已被删除' }
  if (!target.callable) return { ok: false, error: `「${target.name}」已关闭「可被呼叫」` }
  if (!presenceManager.isAgentActive(targetAgentId)) {
    return { ok: false, error: `「${target.name}」当前在所有桌面都隐藏，不能接收消息 / 请求` }
  }
  return { ok: true, caller, target }
}

/** 用户直接在智能体对话窗口插话时没有发送方智能体，只校验目标是否活跃 / 可呼叫。 */
export function checkPeerTarget(
  targetAgentId: string
): { ok: boolean; error?: string; target?: AgentIdentity } {
  if (!canUsePeerCollaboration()) return { ok: false, error: '全局协作已关闭' }
  const target = getAgent(targetAgentId)
  if (!target) return { ok: false, error: '目标身份不存在或已被删除' }
  if (!target.callable) return { ok: false, error: `「${target.name}」已关闭「可被呼叫」` }
  if (!presenceManager.isAgentActive(targetAgentId)) {
    return { ok: false, error: `「${target.name}」当前在所有桌面都隐藏，不能接收消息 / 请求` }
  }
  return { ok: true, target }
}

/** 某个智能体开始处理 / 打开会话后，清掉它对应的未读提醒。 */
export function markPeerThreadRead(threadId: string, agentId: string): PeerThread | null {
  const threads = loadThreads()
  const thread = threads.find((item) => item.id === threadId)
  if (!thread) return null
  if (!thread.unreadForAgentIds?.includes(agentId)) return clone(thread)
  thread.unreadForAgentIds = thread.unreadForAgentIds.filter((id) => id !== agentId)
  thread.updatedAt = Date.now()
  saveThreads(threads)
  return clone(thread)
}

export function checkWorkAccess(
  targetAgentId: string
): { ok: boolean; error?: string; target?: AgentIdentity } {
  if (!canUsePeerCollaboration()) return { ok: false, error: '全局协作已关闭' }
  if (getSettings().collaboration.allowWorkAccess === false) {
    return { ok: false, error: '全局工作内容读取已关闭' }
  }
  const target = getAgent(targetAgentId)
  if (!target) return { ok: false, error: '目标身份不存在或已被删除' }
  if (!target.shareWork) return { ok: false, error: `「${target.name}」已关闭「允许读取工作内容」` }
  if (!presenceManager.isAgentActive(targetAgentId)) {
    return { ok: false, error: `「${target.name}」当前在所有桌面都隐藏，不能读取工作内容` }
  }
  return { ok: true, target }
}

export interface CreateThreadInput {
  callerAgentId: string
  targetAgentId: string
  /** 省略时：双人对话使用两个成员的稳定 id；群聊按相同参与者集合复用 / 新建 */
  conversationId?: string
  conversationKind?: PeerConversationKind
  participantAgentIds?: string[]
  title?: string
  sessionIndex?: number
  originDesktopKey: string
  delivery?: PeerDelivery
  kind?: PeerThreadKind
  status?: PeerThreadStatus
  text?: string
  /** 只建一个空 session（对话窗口的「新会话」），第一条用户消息再由 append 写入 */
  allowEmpty?: boolean
  /** 第一条消息点名给谁处理；默认目标身份 */
  recipients?: string[]
  callerTaskId?: string
  deliverResult?: boolean
  sharedContext?: boolean
}

export function createPeerThread(input: CreateThreadInput): { ok: boolean; thread?: PeerThread; error?: string } {
  const check = checkPeerSend(input.callerAgentId, input.targetAgentId)
  if (!check.ok) return { ok: false, error: check.error }
  const text = (input.text ?? '').trim()
  if (!text && input.allowEmpty !== true) return { ok: false, error: '消息不能为空' }
  const settings = getSettings().collaboration
  maybePrunePeerHistory()
  const threads = loadThreads()
  const participantAgentIds = [
    ...new Set(
      (input.participantAgentIds?.length
        ? input.participantAgentIds
        : [input.callerAgentId, input.targetAgentId]
      ).filter(Boolean)
    )
  ]
  const conversationKind: PeerConversationKind =
    input.conversationKind === 'group' || participantAgentIds.length > 2 ? 'group' : 'direct'
  const participantKey = participantAgentIds.slice().sort().join('|')
  const conversationId =
    input.conversationId ||
    (conversationKind === 'direct'
      ? directConversationId(participantAgentIds[0], participantAgentIds[1])
      : threads.find(
          (thread) =>
            thread.conversationKind === 'group' &&
            thread.participantAgentIds.slice().sort().join('|') === participantKey
        )?.conversationId ??
        `grp_${crypto.randomBytes(5).toString('hex')}`)
  const sessionIndex =
    input.sessionIndex ??
    Math.max(
      0,
      ...threads
        .filter((thread) => thread.conversationId === conversationId)
        .map((thread) => thread.sessionIndex)
    ) + 1
  const activePair = threads.filter(
    (t) =>
      t.conversationId === conversationId &&
      !['done', 'failed', 'stopped'].includes(t.status)
  )
  if (activePair.length >= settings.maxThreadsPerPair) {
    return { ok: false, error: `这个对话未完成的 session 已达上限（${settings.maxThreadsPerPair}）` }
  }
  const now = Date.now()
  const firstRecipients = input.recipients?.length
    ? input.recipients
    : [input.targetAgentId]
  const thread: PeerThread = {
    id: `th_${crypto.randomBytes(5).toString('hex')}`,
    conversationId,
    conversationKind,
    participantAgentIds,
    title: peerConversationTitle(participantAgentIds, conversationKind, input.title),
    sessionIndex,
    unreadForAgentIds: [...new Set(firstRecipients)].filter(
      (id) => id !== input.callerAgentId
    ),
    callerAgentId: input.callerAgentId,
    targetAgentId: input.targetAgentId,
    originDesktopKey: input.originDesktopKey || 'system',
    delivery: input.delivery === 'queue' ? 'queue' : 'insert',
    kind: input.kind === 'delegation' ? 'delegation' : 'message',
    status: input.status ?? 'queued',
    ...(input.callerTaskId ? { callerTaskId: input.callerTaskId } : {}),
    ...(input.deliverResult ? { deliverResult: true } : {}),
    ...(input.sharedContext ? { sharedContext: true } : {}),
    messages: text
      ? [
          {
            id: `pm_${crypto.randomBytes(4).toString('hex')}`,
            from: input.callerAgentId,
            text: text.slice(0, 12000),
            ts: now,
            kind: 'message',
            ...(firstRecipients.length ? { recipients: [...new Set(firstRecipients)] } : {})
          }
        ]
      : [],
    createdAt: now,
    updatedAt: now
  }
  threads.push(thread)
  saveThreads(threads)
  return { ok: true, thread: clone(thread) }
}

export function appendPeerMessage(
  threadId: string,
  message: Omit<PeerMessage, 'id' | 'ts'> & { id?: string; ts?: number }
): { ok: boolean; thread?: PeerThread; error?: string } {
  const threads = loadThreads()
  const thread = threads.find((t) => t.id === threadId)
  if (!thread) return { ok: false, error: '线程不存在' }
  const limit = Math.max(1, Math.floor(getSettings().collaboration.maxMessagesPerThread || 24))
  if (thread.messages.length >= limit) {
    return { ok: false, error: `线程消息已达上限（${limit}），请新建线程` }
  }
  const text = (message.text ?? '').trim()
  if (!text) return { ok: false, error: '消息不能为空' }
  const recipients = (message.recipients ?? []).filter((id) => typeof id === 'string' && id)
  const impliedRecipients =
    message.from === 'system'
      ? []
      : recipients.length > 0
        ? recipients
        : message.from === 'user'
          ? thread.participantAgentIds
          : thread.participantAgentIds.filter((id) => id !== message.from)
  const unread = new Set(thread.unreadForAgentIds ?? [])
  if (message.from !== 'user' && message.from !== 'system') unread.delete(message.from)
  for (const id of impliedRecipients) {
    if (id !== message.from) unread.add(id)
  }
  thread.messages.push({
    id: message.id ?? `pm_${crypto.randomBytes(4).toString('hex')}`,
    from: message.from,
    text: text.slice(0, 12000),
    ts: message.ts ?? Date.now(),
    kind: message.kind ?? 'message',
    ...(recipients.length ? { recipients } : {}),
    ...(message.contextRefs ? { contextRefs: message.contextRefs } : {})
  })
  thread.unreadForAgentIds = [...unread]
  thread.updatedAt = Date.now()
  saveThreads(threads)
  return { ok: true, thread: clone(thread) }
}

export function updatePeerThread(
  threadId: string,
  patch: Partial<Omit<PeerThread, 'id' | 'createdAt' | 'messages'>>
): PeerThread | null {
  const threads = loadThreads()
  const idx = threads.findIndex((t) => t.id === threadId)
  if (idx < 0) return null
  const next: PeerThread = { ...threads[idx], ...patch, id: threads[idx].id, updatedAt: Date.now() }
  threads[idx] = next
  saveThreads(threads)
  return clone(next)
}

export function stopPeerThread(
  threadId: string,
  reason = '用户停止了对等线程'
): { ok: boolean; thread?: PeerThread; error?: string } {
  const threads = loadThreads()
  const thread = threads.find((t) => t.id === threadId)
  if (!thread) return { ok: false, error: '线程不存在' }
  if (thread.status === 'stopped') return { ok: true, thread: clone(thread) }
  thread.status = 'stopped'
  thread.activeTaskIds = []
  thread.result = { ok: false, error: reason }
  thread.archivedAt = Date.now()
  thread.updatedAt = Date.now()
  thread.messages.push({
    id: `pm_${crypto.randomBytes(4).toString('hex')}`,
    from: 'system',
    text: reason,
    ts: Date.now(),
    kind: 'system'
  })
  saveThreads(threads)
  return { ok: true, thread: clone(thread) }
}

export function deletePeerThreadSafe(threadId: string): { ok: boolean; thread?: PeerThread; error?: string } {
  const thread = getPeerThread(threadId)
  if (!thread) return { ok: false, error: '线程不存在' }
  if (['queued', 'running', 'pending-confirm', 'waiting-user'].includes(thread.status)) {
    return { ok: false, error: '线程还在进行中，先停止再删除' }
  }
  return { ok: deletePeerThread(threadId) }
}

/* ---------------------------- 委托信任 ---------------------------- */

const TRUST_FILE = 'peer-trust.json'

export type PeerTrustEntry = PeerTrust

interface PeerTrustFile {
  version: number
  trusts: PeerTrustEntry[]
}

function loadTrusts(): PeerTrustEntry[] {
  const raw = readDataJson<PeerTrustFile | unknown[] | null>(TRUST_FILE, null)
  const list = Array.isArray(raw)
    ? raw
    : isPlainObject(raw) && Array.isArray(raw['trusts'])
      ? raw['trusts']
      : []
  const out: PeerTrustEntry[] = []
  for (const item of list) {
    if (!isPlainObject(item)) continue
    if (typeof item['callerAgentId'] !== 'string' || typeof item['targetAgentId'] !== 'string') continue
    out.push({
      callerAgentId: item['callerAgentId'],
      targetAgentId: item['targetAgentId'],
      createdAt: typeof item['createdAt'] === 'number' ? item['createdAt'] : Date.now()
    })
  }
  return out
}

function saveTrusts(trusts: PeerTrustEntry[]): void {
  writeDataJson(TRUST_FILE, { version: 1, trusts } satisfies PeerTrustFile)
}

export function isPeerTrusted(callerAgentId: string, targetAgentId: string): boolean {
  if (!callerAgentId || !targetAgentId || callerAgentId === targetAgentId) return false
  return loadTrusts().some(
    (t) => t.callerAgentId === callerAgentId && t.targetAgentId === targetAgentId
  )
}

/** 首次委托被用户允许后记住这个方向；用户仍可在线程 / 设置里撤销 */
export function trustPeer(callerAgentId: string, targetAgentId: string): void {
  if (!callerAgentId || !targetAgentId || callerAgentId === targetAgentId) return
  const trusts = loadTrusts()
  if (trusts.some((t) => t.callerAgentId === callerAgentId && t.targetAgentId === targetAgentId)) return
  trusts.push({ callerAgentId, targetAgentId, createdAt: Date.now() })
  saveTrusts(trusts.slice(-200))
}

export function revokePeerTrust(callerAgentId: string, targetAgentId: string): boolean {
  const trusts = loadTrusts()
  const next = trusts.filter(
    (t) => !(t.callerAgentId === callerAgentId && t.targetAgentId === targetAgentId)
  )
  if (next.length === trusts.length) return false
  saveTrusts(next)
  return true
}

export function listPeerTrusts(): PeerTrustEntry[] {
  return loadTrusts()
}

export function deletePeerTrustsForAgent(agentId: string): number {
  const trusts = loadTrusts()
  const next = trusts.filter((t) => t.callerAgentId !== agentId && t.targetAgentId !== agentId)
  const removed = trusts.length - next.length
  if (removed) saveTrusts(next)
  return removed
}

export function pairKey(a: string, b: string): string {
  return a < b ? `${a}|${b}` : `${b}|${a}`
}
