import type { LineEdge, PeerThread } from '../../shared/agents'
import { isPeerThreadActive } from '../agent/runtime-peer-awareness'

/** 智能体会话结束后连线短暂停留，避免 1~2 秒的消息往来完全看不见。 */
export const LINE_AFTERGLOW_MS = 12_000

const STATUS_PRIORITY: Record<string, number> = {
  running: 4,
  'waiting-user': 3,
  'pending-confirm': 2,
  queued: 1
}

interface Group extends LineEdge {
  count: number
  active: boolean
  latestAt: number
  priority: number
}

/**
 * 把对等线程变成同桌面宠物之间的连线。
 * - 正在进行的线程一定画；
 * - 刚结束的线程保留一段时间（afterglow），随后自动消失；
 * - 两个端点必须都在当前桌面可见，跨桌面的关系不画线。
 */
export function buildLineEdges(
  threads: readonly PeerThread[],
  nodeIds: ReadonlySet<string>,
  now = Date.now(),
  lingerMs = LINE_AFTERGLOW_MS
): LineEdge[] {
  const edges = new Map<string, Group>()
  for (const thread of threads) {
    if (!nodeIds.has(thread.callerAgentId) || !nodeIds.has(thread.targetAgentId)) continue
    const active = isPeerThreadActive(thread.status)
    if (!active && (lingerMs <= 0 || now - thread.updatedAt > lingerMs)) continue
    const pair = [thread.callerAgentId, thread.targetAgentId].sort().join('|')
    const kind: LineEdge['kind'] =
      thread.kind === 'delegation' ? 'delegation' : thread.sharedContext ? 'shared' : 'message'
    const key = `${pair}|${kind}`
    const priority = active ? STATUS_PRIORITY[thread.status] ?? 0 : 0
    const existing = edges.get(key)
    if (existing) {
      existing.count += 1
      existing.active = existing.active || active
      if (priority > existing.priority || (priority === existing.priority && thread.updatedAt > existing.latestAt)) {
        existing.status = thread.status
        existing.priority = priority
      }
      latestUpdate(existing, thread.updatedAt)
      continue
    }
    const base = kind === 'delegation' ? '委托' : kind === 'shared' ? '共享' : '消息'
    edges.set(key, {
      id: key,
      from: thread.callerAgentId,
      to: thread.targetAgentId,
      kind,
      status: thread.status,
      label: base,
      count: 1,
      active,
      latestAt: thread.updatedAt,
      priority
    })
  }
  return [...edges.values()].map((group) => {
    const edge: LineEdge = {
      id: group.id,
      from: group.from,
      to: group.to,
      kind: group.kind,
      status: group.status,
      label: group.count > 1 ? `${group.label} ×${group.count}` : group.label
    }
    return edge
  })
}

function latestUpdate(group: Group, updatedAt: number): void {
  if (updatedAt > group.latestAt) group.latestAt = updatedAt
}
