import type {
  AppNotification,
  CommitmentCandidate,
  NotificationStatus
} from './agent'
/**
 * 旧版按智能体分收件箱留下的记录（recipient 以 agent: 开头）。
 * 新版本只保留用户收件箱，读取时一律隐藏这些遗留记录。
 */
export function isLegacyAgentInbox(row: { recipient?: string }): boolean {
  return typeof row.recipient === 'string' && row.recipient.startsWith('agent:')
}

/** 新模型用 status，旧数据只有 read；统一成界面和计数都能用的状态。 */
export function notificationStatus(n: AppNotification): NotificationStatus {
  return n.status ?? (n.observed ? 'candidate' : n.read ? 'seen' : 'new')
}

export type InboxAskType = 'question' | 'confirm'

/** 这条提醒是不是在等用户回答 / 确认；普通的 notify_user 不是。 */
export function askTypeOf(n: AppNotification): InboxAskType | undefined {
  if (n.kind !== 'ask') return undefined
  return n.askType ?? (n.callId ? 'confirm' : n.questionId ? 'question' : undefined)
}

const SOURCE_NAMES: Record<string, string> = {
  watch: '关注任务',
  task: '后台任务',
  automation: '自动化',
  chat: '对话',
  notification: '收件箱任务',
  im: 'IM',
  commitment: '对话里的承诺',
  'inbox-api': '外部消息',
  activity: '活动',
  news: '新闻'
}

/** 给界面显示的来源名：优先用投递方写的 sourceName，否则把内部 source 翻成人话。 */
export function inboxSourceName(
  n: Pick<AppNotification, 'source' | 'sourceName'>
): string | undefined {
  const explicit = n.sourceName?.trim()
  if (explicit) return explicit
  const source = n.source?.trim()
  if (!source) return undefined
  return SOURCE_NAMES[source] ?? source
}

const PRIORITY_RANK: Record<string, number> = { high: 2, normal: 1, low: 0 }

function byPriorityThenTime(a: AppNotification, b: AppNotification): number {
  const priority =
    (PRIORITY_RANK[b.priority ?? 'normal'] ?? 1) - (PRIORITY_RANK[a.priority ?? 'normal'] ?? 1)
  if (priority) return priority
  return b.ts - a.ts
}

export interface InboxBuckets {
  /** 等你回答 / 确认。回答或确认后，原来的任务会继续 */
  asks: AppNotification[]
  /** 普通提醒：处理完点完成 / 忽略，或者让它继续去做 */
  reminders: AppNotification[]
  /** 已设成稍后的提醒；到点会自己回到待处理 */
  snoozed: AppNotification[]
  /** 观察模式记下的候选，不算待处理 */
  observed: AppNotification[]
  /** 已完成 / 已忽略，留作回看 */
  archived: AppNotification[]
  /** 待确认的承诺候选，确认后才创建关注任务 */
  pendingCommitments: CommitmentCandidate[]
}

/**
 * 收件箱的唯一分组入口。
 *
 * 几条容易让数量和内容对不上的规则都在这里处理：
 * - 每日简报有自己的入口和历史，它的「简报已生成」提醒不在收件箱里当待办；
 * - 待确认承诺下面已经单独列了，不再把同一条 commitment 提醒重复当普通提醒；
 * - 稍后提醒（snoozed）不算「待处理」，到点后 notificationManager 会把它放回来；
 * - 观察候选也不算待处理，它们只供翻看。
 */
export function inboxBuckets(
  notifications: AppNotification[],
  commitments: CommitmentCandidate[]
): InboxBuckets {
  const pendingCommitments = commitments
    .filter((c) => c.status === 'pending')
    .slice()
    .sort((a, b) => b.createdAt - a.createdAt)
  const pendingCommitmentIds = new Set(pendingCommitments.map((c) => c.id))

  const asks: AppNotification[] = []
  const reminders: AppNotification[] = []
  const snoozed: AppNotification[] = []
  const observed: AppNotification[] = []
  const archived: AppNotification[] = []

  for (const n of notifications) {
    if (isLegacyAgentInbox(n)) continue
    const status = notificationStatus(n)
    if (n.source === 'digest') continue
    if (status === 'candidate') {
      observed.push(n)
      continue
    }
    if (status === 'done' || status === 'dismissed') {
      archived.push(n)
      continue
    }
    if (
      n.kind === 'commitment' &&
      n.commitmentId &&
      pendingCommitmentIds.has(n.commitmentId)
    ) {
      continue
    }
    if (status === 'snoozed') {
      snoozed.push(n)
      continue
    }
    if (askTypeOf(n)) asks.push(n)
    else reminders.push(n)
  }

  asks.sort(byPriorityThenTime)
  reminders.sort(byPriorityThenTime)
  snoozed.sort((a, b) => (a.snoozedUntil ?? 0) - (b.snoozedUntil ?? 0) || b.ts - a.ts)
  observed.sort((a, b) => b.ts - a.ts)
  archived.sort((a, b) => (b.resolvedAt ?? b.ts) - (a.resolvedAt ?? a.ts))

  return { asks, reminders, snoozed, observed, archived, pendingCommitments }
}

/**
 * 面板 / 设置 / 托盘统一的「待处理」数量：等你回答 + 普通提醒 + 待确认承诺。
 * 与收件箱页面里的分组保持一致，不再把 Promise 重复计两次。
 */
export function inboxPendingCount(
  notifications: AppNotification[],
  commitments: CommitmentCandidate[]
): number {
  const pendingCommitmentIds = new Set(
    commitments.filter((c) => c.status === 'pending').map((c) => c.id)
  )
  let count = pendingCommitmentIds.size
  for (const n of notifications) {
    if (isLegacyAgentInbox(n)) continue
    if (n.source === 'digest') continue
    const status = notificationStatus(n)
    if (status !== 'new' && status !== 'seen') continue
    if (
      n.kind === 'commitment' &&
      n.commitmentId &&
      pendingCommitmentIds.has(n.commitmentId)
    ) {
      continue
    }
    count += 1
  }
  return count
}
