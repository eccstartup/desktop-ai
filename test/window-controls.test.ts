import { beforeEach, describe, expect, it } from 'vitest'
import { MAIN_AGENT_ID, type WindowContext } from '../src/shared/agents'
import { presenceManager } from '../src/main/agents/presence'
import {
  desktopKeyForSender,
  getChat,
  getCodeWindow,
  isChatVisible,
  minimizeWindowForSender,
  showChatFor,
  showCodeWindow,
  startChatResize,
  togglePanelFor,
  toggleWindowMaximizeForSender,
  windowControlStateForSender
} from '../src/main/windows'
import { getSettings, setSettings } from '../src/main/store'

const CHAT: WindowContext = {
  role: 'chat',
  mode: 'single',
  agentId: MAIN_AGENT_ID,
  desktopKey: 'single'
}

describe('native chat panel window controls', () => {
  beforeEach(() => {
    presenceManager.setMode('single')
    presenceManager.setSingleVisible(true)
    setSettings({ chatPanelSize: null })
    showChatFor(CHAT, 'panel')
    const win = getChat(CHAT)!
    if (win.isMaximized()) win.unmaximize()
    if (win.isMinimized()) win.restore()
  })

  it('offers native minimize / maximize only in the full panel and restores the same bounds', () => {
    const win = getChat(CHAT)!
    expect(win.isResizable()).toBe(true)
    expect(win.isMinimizable()).toBe(true)
    expect(win.isMaximizable()).toBe(true)
    // macOS frameless 面板响应原生标题栏双击缩放的前置条件。
    expect(win.isFullScreenable()).toBe(true)
    expect(windowControlStateForSender(win.webContents)).toMatchObject({
      maximized: false,
      minimizable: true,
      maximizable: true
    })

    const before = win.getBounds()
    const maximized = toggleWindowMaximizeForSender(win.webContents)
    expect(maximized).toMatchObject({ ok: true, state: { maximized: true } })
    expect(win.isMaximized()).toBe(true)
    // 最大化后不再接受边 / 角拖拽，避免把工作区尺寸当成用户拖出来的面板尺寸。
    expect(startChatResize(win.webContents)).toBe(false)

    const restored = toggleWindowMaximizeForSender(win.webContents)
    expect(restored).toMatchObject({ ok: true, state: { maximized: false } })
    expect(win.isMaximized()).toBe(false)
    expect(win.getBounds()).toEqual(before)
    // 最大化 / 还原不改写完整面板记住的尺寸。
    expect(getSettings().chatPanelSize).toBeNull()
  })

  it('minimizes to the system and restores instead of hiding when the panel is toggled again', () => {
    const win = getChat(CHAT)!
    expect(minimizeWindowForSender(win.webContents)).toMatchObject({
      ok: true,
      state: { minimizable: true }
    })
    expect(win.isMinimized()).toBe(true)

    togglePanelFor(CHAT)
    expect(win.isMinimized()).toBe(false)
    expect(isChatVisible(CHAT)).toBe(true)
    expect(win.isVisible()).toBe(true)
  })

  it('does not break native zoom or overwrite the saved size when the panel is shown again', () => {
    const win = getChat(CHAT)!
    const desktopKey = desktopKeyForSender(win.webContents)!
    const saved = presenceManager.panelState(MAIN_AGENT_ID, desktopKey)
    expect(toggleWindowMaximizeForSender(win.webContents).ok).toBe(true)
    const maximizedBounds = win.getBounds()
    expect(maximizedBounds).toEqual({ x: 0, y: 0, width: 1440, height: 900 })

    showChatFor(CHAT, 'panel')
    expect(win.isMaximized()).toBe(true)
    expect(win.getBounds()).toEqual(maximizedBounds)
    expect(presenceManager.panelState(MAIN_AGENT_ID, desktopKey)).toMatchObject({
      width: saved?.width,
      height: saved?.height
    })
    expect(getSettings().chatPanelSize).toBeNull()
  })

  it('turns window controls off and drops maximize state when switching to the bubble', () => {
    const win = getChat(CHAT)!
    expect(toggleWindowMaximizeForSender(win.webContents).ok).toBe(true)
    const bubble = (() => {
      showChatFor(CHAT, 'bubble')
      return getChat(CHAT)!
    })()
    expect(bubble).toBe(win)
    expect(bubble.isMaximized()).toBe(false)
    expect(bubble.isResizable()).toBe(false)
    expect(bubble.isMinimizable()).toBe(false)
    expect(bubble.isMaximizable()).toBe(false)
    expect(bubble.isFullScreenable()).toBe(false)
    expect(toggleWindowMaximizeForSender(bubble.webContents).ok).toBe(false)
    expect(minimizeWindowForSender(bubble.webContents).ok).toBe(false)

    showChatFor(CHAT, 'panel')
    expect(win.isResizable()).toBe(true)
    expect(win.isMaximizable()).toBe(true)
    expect(win.isMinimizable()).toBe(true)
    expect(win.isFullScreenable()).toBe(true)
  })
})

describe('native code workbench window controls', () => {
  it('uses the same maximize / restore operation', () => {
    showCodeWindow({}, true)
    const win = getCodeWindow()
    expect(win).not.toBeNull()
    if (!win) return
    expect(win.isAlwaysOnTop()).toBe(false)
    expect(windowControlStateForSender(win.webContents)).toMatchObject({ maximized: false })
    expect(toggleWindowMaximizeForSender(win.webContents)).toMatchObject({
      ok: true,
      state: { maximized: true }
    })
    expect(win.isMaximized()).toBe(true)
    expect(toggleWindowMaximizeForSender(win.webContents)).toMatchObject({
      ok: true,
      state: { maximized: false }
    })
    expect(win.isMaximized()).toBe(false)
  })
})
