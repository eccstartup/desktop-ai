import { app, Menu, Tray, nativeImage } from 'electron'
import { getStats } from './store'
import { askFromScreen, askFromSelection, toggleVoice, triggerLookAtScreen } from './actions'
import { openSettings, showChat, togglePanel } from './windows'
import { notificationManager } from './proactive/notify'

let tray: Tray | null = null
let refreshTimer: NodeJS.Timeout | null = null

function trayIcon(): Electron.NativeImage {
  const size = 36
  const buf = Buffer.alloc(size * size * 4)
  const c = (size - 1) / 2
  const edge = 12.5
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const d = Math.hypot(x - c, y - c)
      let a = 0
      if (d <= edge) a = 255
      else if (d <= edge + 1.5) a = Math.round(((edge + 1.5 - d) / 1.5) * 255)
      const i = (y * size + x) * 4
      buf[i] = 0
      buf[i + 1] = 0
      buf[i + 2] = 0
      buf[i + 3] = Math.max(0, Math.min(255, a))
    }
  }
  const img = nativeImage.createFromBitmap(buf, { width: size, height: size, scaleFactor: 2 })
  img.setTemplateImage(true)
  return img
}

function money(usd: number): string {
  return `¥${(usd * 7.2).toFixed(usd * 7.2 < 1 ? 3 : 2)}`
}

function buildMenu(): Menu {
  const stats = getStats()
  const unread = notificationManager.list(1000).filter((n) => !n.read).length
  return Menu.buildFromTemplate([
    { label: '打开面板', accelerator: 'Alt+Z', click: () => togglePanel() },
    { label: '对话气泡', click: () => showChat('bubble') },
    { type: 'separator' },
    { label: '划词提问', accelerator: 'Alt+Space', click: () => void askFromSelection() },
    { label: '框选提问', accelerator: 'Alt+Shift+Space', click: () => void askFromScreen() },
    { label: '看屏幕（给建议/操作）', accelerator: 'Alt+A', click: () => triggerLookAtScreen() },
    { label: '语音通话', accelerator: 'Alt+V', click: () => toggleVoice() },
    { type: 'separator' },
    { label: `今天花了 ${money(stats.today.costUsd)} · ${stats.today.count} 次`, enabled: false },
    { label: `任务收件箱 · ${unread} 条未读`, click: () => openSettings() },
    { label: '设置…', accelerator: 'Command+,', click: () => openSettings() },
    { type: 'separator' },
    { label: '退出知了', accelerator: 'Command+Q', click: () => app.quit() }
  ])
}

export function createTray(): Tray {
  if (tray) return tray
  const img = trayIcon()
  tray = new Tray(img)
  tray.setToolTip('知了 · 划词问 AI')
  tray.setContextMenu(buildMenu())
  if (refreshTimer) clearInterval(refreshTimer)
  refreshTimer = setInterval(() => {
    try {
      tray?.setContextMenu(buildMenu())
    } catch {
      /* ignore */
    }
  }, 60_000)
  return tray
}

export function destroyTray(): void {
  if (refreshTimer) clearInterval(refreshTimer)
  refreshTimer = null
  tray?.destroy()
  tray = null
}

export function refreshTray(): void {
  try {
    tray?.setContextMenu(buildMenu())
  } catch {
    /* ignore */
  }
}
