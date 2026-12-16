import type { AgentUsageMode } from '../../shared/agents'

export interface StageGroupable {
  desktopKey?: string
}

/**
 * 子智能体舞台的分组键：
 * - 单智能体模式下只有一只全局宠物，所有子智能体共用一个舞台；
 * - 多智能体模式下按父任务所在桌面拆分，每个桌面一个舞台，互不锚定到别的桌面。
 */
export function stageGroupKey(mode: AgentUsageMode, desktopKey?: string | null): string {
  if (mode === 'single') return 'single'
  const key = typeof desktopKey === 'string' ? desktopKey.trim() : ''
  return key || 'system'
}

/** 把子智能体按当前模式 + 父任务桌面分组；用于模式切换后的重新分组 */
export function groupStageSubagents<T extends StageGroupable>(
  mode: AgentUsageMode,
  subagents: Iterable<T>
): Map<string, T[]> {
  const groups = new Map<string, T[]>()
  for (const sub of subagents) {
    const key = stageGroupKey(mode, sub.desktopKey)
    const list = groups.get(key)
    if (list) list.push(sub)
    else groups.set(key, [sub])
  }
  return groups
}
