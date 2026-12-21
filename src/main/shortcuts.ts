import { globalShortcut } from 'electron'
import { getSettings } from './store'

export interface ShortcutMap {
  ask: string
  vision: string
  voice: string
  panel: string
  screen: string
  stop: string
  menu: string
}

export const SHORTCUTS: ShortcutMap = {
  ask: 'Alt+Space',
  vision: 'Alt+Shift+Space',
  voice: 'Alt+V',
  panel: 'Alt+Z',
  screen: 'Alt+A',
  stop: 'Alt+Shift+Escape',
  menu: 'Alt+Shift+M'
}

export interface ShortcutHandlers {
  ask: () => void
  vision: () => void
  voice: () => void
  panel: () => void
  screen: () => void
  stop: () => void
  menu: () => void
}

let currentHandlers: ShortcutHandlers | null = null
let ownAccelerators = new Set<string>()
let effectiveStop = SHORTCUTS.stop

function registerOne(
  result: Record<string, boolean>,
  accelerator: string,
  fn: () => void
): boolean {
  try {
    if (globalShortcut.register(accelerator, fn)) {
      ownAccelerators.add(accelerator)
      result[accelerator] = true
      return true
    }
  } catch {
    /* 无效 accelerator 或被系统拒绝 */
  }
  result[accelerator] = false
  return false
}

function registerConfigured(): Record<string, boolean> {
  const handlers = currentHandlers
  if (!handlers) return {}
  const configured = getSettings().stopShortcut?.trim()
  const map: ShortcutMap = {
    ...SHORTCUTS,
    ...(configured ? { stop: configured } : {})
  }
  const defs: Array<[string, () => void]> = [
    [map.ask, handlers.ask],
    [map.vision, handlers.vision],
    [map.voice, handlers.voice],
    [map.panel, handlers.panel],
    [map.screen, handlers.screen],
    [map.stop, handlers.stop],
    [map.menu, handlers.menu]
  ]
  const result: Record<string, boolean> = {}
  for (const [accelerator, fn] of defs) {
    registerOne(result, accelerator, fn)
  }
  effectiveStop = map.stop
  // 自定义停止键失效时退回默认键，保证至少有一个能打断工作的快捷键。
  if (map.stop !== SHORTCUTS.stop && !result[map.stop]) {
    const fallback = registerOne(result, SHORTCUTS.stop, handlers.stop)
    if (fallback) {
      effectiveStop = SHORTCUTS.stop
      console.warn(
        `[知了] 自定义停止快捷键「${map.stop}」不可用，已回退到「${SHORTCUTS.stop}」`
      )
    }
  } else if (map.stop === SHORTCUTS.stop && !result[map.stop]) {
    console.warn(`[知了] 停止快捷键「${SHORTCUTS.stop}」被别的应用占用了`)
  }
  return result
}

function unregisterOwn(): void {
  for (const accelerator of ownAccelerators) {
    try {
      globalShortcut.unregister(accelerator)
    } catch {
      /* ignore */
    }
  }
  ownAccelerators = new Set()
}

/** 首次启动：注册全局快捷键。 */
export function startShortcuts(handlers: ShortcutHandlers): Record<string, boolean> {
  currentHandlers = handlers
  unregisterOwn()
  return registerConfigured()
}

/** 兼容旧调用；行为与 startShortcuts 相同。 */
export function registerShortcuts(handlers: ShortcutHandlers): Record<string, boolean> {
  return startShortcuts(handlers)
}

/** 设置里的停止快捷键变化后，只重注册知了自己的快捷键，不碰自动化热键。 */
export function refreshShortcuts(): Record<string, boolean> {
  if (!currentHandlers) return {}
  unregisterOwn()
  return registerConfigured()
}

/** 当前实际生效的停止快捷键（自定义失效时可能是默认键）。 */
export function effectiveStopShortcut(): string {
  return effectiveStop
}

export function unregisterShortcuts(): void {
  unregisterOwn()
  currentHandlers = null
}
