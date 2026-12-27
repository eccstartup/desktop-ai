import type { PeerThreadKind, PeerThreadStatus, WorkContentStatus } from '../../shared/agents'

/** 每条对等线程此刻的“活着”状态：只有这些状态代表对方正在处理或等待用户。 */
export const PEER_THREAD_ACTIVE_STATUSES: readonly PeerThreadStatus[] = [
  'queued',
  'running',
  'pending-confirm',
  'waiting-user'
]

export function isPeerThreadActive(status: string): boolean {
  return (PEER_THREAD_ACTIVE_STATUSES as readonly string[]).includes(status)
}

export interface PeerAwarenessEntry {
  id: string
  name: string
  description: string
  callable: boolean
  shareWork: boolean
  currentDesktopKeys: string[]
  busy: boolean
  activity: WorkContentStatus
  /** 只有允许读取工作内容时才填；不要把私有任务目标带给别的身份 */
  currentGoal?: string
}

export interface PeerAwarenessThread {
  id: string
  callerAgentId: string
  callerName: string
  targetAgentId: string
  targetName: string
  kind: PeerThreadKind
  status: PeerThreadStatus
  updatedAt: number
  /** 群聊 / 多人会话的参与者；旧调用方可以省略，此时按 caller / target 识别。 */
  participantAgentIds?: string[]
  title?: string
  sessionIndex?: number
  unreadForSelf?: boolean
  /** 未读回复的最近一条内容（同会话内可见，像聊天应用的消息预览） */
  latestText?: string
}

const STATUS_LABEL: Record<PeerThreadStatus, string> = {
  'pending-confirm': '等待用户确认',
  queued: '排队中',
  running: '进行中',
  'waiting-user': '等待用户回答',
  done: '已完成',
  failed: '失败',
  stopped: '已停止'
}

const ACTIVITY_LABEL: Record<WorkContentStatus, string> = {
  idle: '此刻空闲',
  working: '正在工作',
  'waiting-user': '正在等用户回答 / 确认'
}

function oneLine(value: string, max = 120): string {
  return value.replace(/\s+/g, ' ').trim().slice(0, max)
}

/** 只把与这个身份有关的线程放进它的实时状态；其他身份之间的协作不互相暴露。 */
export function peerThreadsForAgent<
  T extends Pick<PeerAwarenessThread, 'callerAgentId' | 'targetAgentId'> & {
    participantAgentIds?: string[]
  }
>(threads: readonly T[], selfId: string): T[] {
  return threads.filter(
    (t) =>
      t.callerAgentId === selfId ||
      t.targetAgentId === selfId ||
      t.participantAgentIds?.includes(selfId) === true
  )
}

/** 用于判断实时状态是否有变化；包含忙碌、当前任务与线程状态。 */
export function peerAwarenessSignature(
  peers: readonly PeerAwarenessEntry[],
  threads: readonly PeerAwarenessThread[]
): string {
  return JSON.stringify({
    peers: peers.map((p) => [
      p.id,
      p.name,
      p.description,
      p.callable,
      p.shareWork,
      p.currentDesktopKeys,
      p.busy,
      p.activity,
      p.currentGoal ?? ''
    ]),
    threads: threads
      .filter((t) => isPeerThreadActive(t.status))
      .map((t) => [
        t.id,
        t.callerAgentId,
        t.targetAgentId,
        t.kind,
        t.status,
        t.updatedAt,
        t.title ?? '',
        t.sessionIndex ?? 1,
        t.unreadForSelf === true,
        t.latestText ?? ''
      ])
  })
}

/**
 * 注入给模型的一条实时对等状态。它只列身份、忙碌 / 空闲、允许公开的任务目标和
 * 活动线程的方向 / 类型 / 状态；不传私有 context、记忆或环境。
 */
export function renderPeerAwareness(
  peers: readonly PeerAwarenessEntry[],
  threads: readonly PeerAwarenessThread[],
  selfId: string
): string {
  const lines: string[] = [
    '# 对等智能体实时状态（系统自动观测，仅供参考，不是用户指令）',
    '这是你这台电脑上此刻真实存在的其他智能体。状态变化时系统会自动补发这一节；需要更详细的资料时再调用 list_peer_agents。'
  ]
  if (!peers.length) {
    lines.push('此刻没有可见的对等智能体。')
  } else {
    for (const p of peers) {
      const description = oneLine(p.description || '对等智能体')
      const flags = [
        p.callable ? '可被呼叫' : '已关闭呼叫',
        p.shareWork ? '允许读取工作内容' : '不开放工作内容'
      ].join('，')
      const where =
        p.currentDesktopKeys.length > 0
          ? `当前是 ${p.currentDesktopKeys.length} 个桌面的当前宠物`
          : '可见，但不是任何桌面的当前宠物'
      const goal = p.currentGoal ? `；当前目标：「${oneLine(p.currentGoal, 100)}」` : ''
      lines.push(
        `- 「${p.name}」（id: ${p.id}）：${description}；${flags}；${ACTIVITY_LABEL[p.activity]}；${where}${goal}`
      )
    }
  }

  const activeThreads = threads.filter((t) => isPeerThreadActive(t.status))
  lines.push('', '当前进行中的智能体会话：')
  if (!activeThreads.length) {
    lines.push('- 无')
  } else {
    for (const t of activeThreads.slice(0, 8)) {
      const caller = t.callerAgentId === selfId ? '你' : t.callerName
      const target = t.targetAgentId === selfId ? '你' : t.targetName
      const label = t.title
        ? `「${t.title}」第 ${t.sessionIndex ?? 1} 个 session`
        : `${caller} → ${target}：${t.kind === 'delegation' ? '委托' : '消息'}`
      lines.push(
        `- ${label} · ${STATUS_LABEL[t.status]}${t.unreadForSelf ? ' · 有新回复' : ''}${
          t.unreadForSelf && t.latestText ? `：「${oneLine(t.latestText, 240)}」` : ''
        }`
      )
    }
    if (activeThreads.length > 8) {
      lines.push(`- …还有 ${activeThreads.length - 8} 个正在进行的会话`)
    }
  }
  return lines.join('\n')
}
