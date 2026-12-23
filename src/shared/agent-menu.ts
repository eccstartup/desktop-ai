/**
 * 托盘「智能体」菜单里的常驻直达项：主身份 + 最初三个默认对等身份。
 * 其余身份统一收进「更多智能体」二级菜单，避免十几只猫把所有顶层操作挤满。
 */
export const PRIMARY_MENU_AGENT_IDS = ['zhiliao', 'xiaomei', 'xiaogong', 'xiaomi'] as const
export const PRIMARY_MENU_AGENT_LIMIT = 4

/**
 * 按调用方已经排好的顺序拆分菜单项。
 * - 优先保留四个常驻身份；
 * - 若其中某个被删除，就从剩余身份里按原顺序补足四个（总数不足四个时全放顶层）；
 * - 其余全部进 more，顺序保持不变。
 */
export function partitionAgentMenu<T extends { id: string }>(
  sorted: T[]
): { primary: T[]; more: T[] } {
  const pinned = new Set<string>(PRIMARY_MENU_AGENT_IDS)
  const primary = sorted.filter((agent) => pinned.has(agent.id)).slice(0, PRIMARY_MENU_AGENT_LIMIT)
  if (primary.length < PRIMARY_MENU_AGENT_LIMIT) {
    const chosen = new Set(primary.map((agent) => agent.id))
    for (const agent of sorted) {
      if (primary.length >= PRIMARY_MENU_AGENT_LIMIT) break
      if (chosen.has(agent.id)) continue
      primary.push(agent)
      chosen.add(agent.id)
    }
  }
  const primaryIds = new Set(primary.map((agent) => agent.id))
  return {
    primary,
    more: sorted.filter((agent) => !primaryIds.has(agent.id))
  }
}
