import { globalShortcut } from 'electron'

export interface ShortcutMap {
  ask: string
  vision: string
  voice: string
  panel: string
  screen: string
}

export const SHORTCUTS: ShortcutMap = {
  ask: 'Alt+Space',
  vision: 'Alt+Shift+Space',
  voice: 'Alt+V',
  panel: 'Alt+Z',
  screen: 'Alt+A'
}

export interface ShortcutHandlers {
  ask: () => void
  vision: () => void
  voice: () => void
  panel: () => void
  screen: () => void
}

export function registerShortcuts(handlers: ShortcutHandlers): Record<string, boolean> {
  const defs: Array<[string, () => void]> = [
    [SHORTCUTS.ask, handlers.ask],
    [SHORTCUTS.vision, handlers.vision],
    [SHORTCUTS.voice, handlers.voice],
    [SHORTCUTS.panel, handlers.panel],
    [SHORTCUTS.screen, handlers.screen]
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
