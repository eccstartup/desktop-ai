import { globalShortcut } from 'electron'
import { PLATFORM_INFO } from './platform'

export interface ShortcutMap {
  ask: string
  vision: string
  voice: string
  panel: string
  screen: string
  stop: string
  menu: string
}

export const SHORTCUTS: ShortcutMap = { ...PLATFORM_INFO.shortcuts }

export interface ShortcutHandlers {
  ask: () => void
  vision: () => void
  voice: () => void
  panel: () => void
  screen: () => void
  stop: () => void
  menu: () => void
}

export function registerShortcuts(handlers: ShortcutHandlers): Record<string, boolean> {
  const defs: Array<[string, () => void]> = [
    [SHORTCUTS.ask, handlers.ask],
    [SHORTCUTS.vision, handlers.vision],
    [SHORTCUTS.voice, handlers.voice],
    [SHORTCUTS.panel, handlers.panel],
    [SHORTCUTS.screen, handlers.screen],
    [SHORTCUTS.stop, handlers.stop],
    [SHORTCUTS.menu, handlers.menu]
  ]
  const result: Record<string, boolean> = {}
  for (const [accelerator, fn] of defs) {
    try {
      result[accelerator] = globalShortcut.register(accelerator, fn)
    } catch {
      result[accelerator] = false
    }
  }
  return result
}

export function unregisterShortcuts(): void {
  globalShortcut.unregisterAll()
}
