import type { AgentSettings, DesktopMode } from './types'

/** 解析桌面操作方式；兼容旧配置里只有 cuaEnabled 的情况。 */
export function resolveDesktopMode(
  agent: Pick<AgentSettings, 'desktopMode' | 'cuaEnabled'>
): DesktopMode {
  if (agent.desktopMode === 'legacy') return 'legacy'
  if (agent.desktopMode === 'off' || agent.cuaEnabled === false) return 'off'
  return 'cua'
}
