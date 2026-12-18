import { nativeImage } from 'electron'
import { MAIN_AGENT_ID } from '../shared/agents'
import { targetDesktopKey } from './agents/desktop'
import { presenceManager } from './agents/presence'
import { TRAY_ICON_PNG_BASE64 } from './tray-icon-data'

/**
 * 状态栏图标跟随「当前桌面的当前宠物」：
 * 宠物窗口渲染完头像后把 36px PNG 上报到这里，主进程按 agentId 缓存。
 * 还没有拿到头像时退回默认的小美图标。
 */
const icons = new Map<string, Electron.NativeImage>()
let fallback: Electron.NativeImage | null = null
let applyIcon: ((image: Electron.NativeImage) => void) | null = null
let applied: Electron.NativeImage | null = null

function fallbackIcon(): Electron.NativeImage {
  if (!fallback) {
    fallback = nativeImage.createFromBuffer(Buffer.from(TRAY_ICON_PNG_BASE64, 'base64'), {
      scaleFactor: 2
    })
  }
  return fallback
}

function currentAgentId(): string {
  const desktop = targetDesktopKey()
  return (
    presenceManager.currentAgent(desktop) ??
    presenceManager.currentAgent(presenceManager.lastFocusedDesktop() ?? '') ??
    MAIN_AGENT_ID
  )
}

export function currentTrayIcon(): Electron.NativeImage {
  return icons.get(currentAgentId()) ?? fallbackIcon()
}

export function refreshTrayIcon(): void {
  if (!applyIcon) return
  const image = currentTrayIcon()
  if (image === applied) return
  applied = image
  try {
    applyIcon(image)
  } catch {
    /* 托盘还没准备好或已销毁 */
  }
}

export function registerTrayIconTarget(apply: (image: Electron.NativeImage) => void): void {
  applyIcon = apply
  applied = null
  refreshTrayIcon()
}

/** 宠物窗口上报自己的头像；只接受 PNG data URL，尺寸由调用方生成（36px @2x） */
export function setPetIcon(agentId: string, dataUrl: string): boolean {
  if (!agentId) return false
  const match = /^data:image\/png;base64,(.+)$/s.exec(String(dataUrl ?? ''))
  if (!match) return false
  if (match[1].length > 400_000) return false
  try {
    const image = nativeImage.createFromBuffer(Buffer.from(match[1], 'base64'), {
      scaleFactor: 2
    })
    if (image.isEmpty()) return false
    icons.set(agentId, image)
    // 同一个 agent 的头像也可能换（换品种 / 颜色），引用变化后必须重新 setImage
    refreshTrayIcon()
    return true
  } catch {
    return false
  }
}
