import { screen } from 'electron'
import {
  activeSpaceDesktopKeys,
  currentSpaceIdForDisplay,
  displayIdsForSpace,
  knownSpaceDesktopKeys,
  parseSpaceDesktopKey,
  spaceDesktopKey,
  spaceIdsForDisplay
} from './desktop-space'

export interface DesktopInfo {
  key: string
  displayId: string
  /** 原生 helper 提供的稳定 Space id；缺失时退回 Electron 显示器键 */
  spaceId?: string
}

function displayIdOf(display: Electron.Display): string {
  const id = (display as unknown as { id?: number }).id
  return id === undefined ? '0' : String(id)
}

/** 有原生 Space 信息时用稳定的 ManagedSpaceID；跨显示器的 Space 共享同一个桌面键 */
export function desktopKeyForDisplay(display: Electron.Display, spaceId?: string): string {
  const id = displayIdOf(display)
  const numeric = Number(id)
  const sid = spaceId ?? (Number.isFinite(numeric) && numeric > 0 ? currentSpaceIdForDisplay(numeric) : null)
  if (sid) return spaceDesktopKey(Number(sid))
  return `display:${id}`
}

export function desktopInfoForDisplay(display: Electron.Display, spaceId?: string): DesktopInfo {
  const key = desktopKeyForDisplay(display, spaceId)
  const space = parseSpaceDesktopKey(key)
  return { key, displayId: displayIdOf(display), ...(space ? { spaceId: String(space) } : {}) }
}

export function desktopKeyForDisplayId(displayId: string, spaceId?: string): string {
  const numeric = Number(displayId)
  const sid = spaceId ?? (Number.isFinite(numeric) && numeric > 0 ? currentSpaceIdForDisplay(numeric) : null)
  if (sid) return spaceDesktopKey(Number(sid))
  return `display:${displayId}`
}

export function parseDesktopKey(key: string): { displayId?: string; spaceId?: string } {
  const space = parseSpaceDesktopKey(key)
  if (space !== null) {
    const display = displayIdsForSpace(space)[0]
    return { ...(display ? { displayId: String(display) } : {}), spaceId: String(space) }
  }
  const m = /^display:([^:]+)(?::space:(.+))?$/.exec(key)
  if (!m) return {}
  return { displayId: m[1], ...(m[2] ? { spaceId: m[2] } : {}) }
}

function allDisplays(): Electron.Display[] {
  try {
    const anyScreen = screen as unknown as { getAllDisplays?: () => Electron.Display[] }
    if (typeof anyScreen.getAllDisplays === 'function') {
      const list = anyScreen.getAllDisplays()
      if (Array.isArray(list) && list.length) return list
    }
  } catch {
    /* ignore */
  }
  try {
    return [screen.getPrimaryDisplay()]
  } catch {
    return []
  }
}

function displayById(displayId: string): Electron.Display | null {
  if (!displayId || displayId === '0') return null
  return allDisplays().find((d) => displayIdOf(d) === displayId) ?? null
}

export function displayForDesktopKey(key: string): Electron.Display | null {
  const spaceId = parseSpaceDesktopKey(key)
  if (spaceId !== null) {
    const ids = displayIdsForSpace(spaceId)
    const preferred = ids.find((id) => displayById(String(id))) ?? ids[0]
    const found = preferred ? displayById(String(preferred)) : null
    if (found) return found
  }
  const { displayId } = parseDesktopKey(key)
  const byId = displayById(displayId ?? '')
  if (byId) return byId
  try {
    return screen.getDisplayNearestPoint(screen.getCursorScreenPoint())
  } catch {
    return allDisplays()[0] ?? null
  }
}

export function displayAtPoint(point?: { x: number; y: number }): Electron.Display | null {
  try {
    const p = point ?? screen.getCursorScreenPoint()
    return screen.getDisplayNearestPoint(p)
  } catch {
    return null
  }
}

export function desktopKeyAtPoint(point?: { x: number; y: number }): string {
  const display = displayAtPoint(point)
  if (!display) return 'display:0'
  return desktopKeyForDisplay(display)
}

/** 光标所在显示器当前桌面；全局快捷键与顶部菜单按这个目标解析 */
export function targetDesktopKey(point?: { x: number; y: number }): string {
  return desktopKeyAtPoint(point)
}

/** 所有已知桌面（含当前未显示的 Space），用于持久化与新桌面默认布局 */
export function knownDesktopKeys(): string[] {
  const spaceKeys = knownSpaceDesktopKeys()
  if (spaceKeys.length) return spaceKeys
  return allDisplays().map((d) => `display:${displayIdOf(d)}`)
}

/** 此刻实际显示的桌面键；窗口调和只展示这些桌面上的宠物 / 浮层 */
export function activeDesktopKeys(): string[] {
  const spaceKeys = activeSpaceDesktopKeys()
  if (spaceKeys.length) return spaceKeys
  return allDisplays().map((d) => `display:${displayIdOf(d)}`)
}

export function desktopSpaceIds(displayId: number): number[] {
  return spaceIdsForDisplay(displayId)
}

export function desktopKeyForBounds(bounds: Electron.Rectangle): string {
  try {
    return desktopKeyForDisplay(screen.getDisplayMatching(bounds))
  } catch {
    return targetDesktopKey()
  }
}
