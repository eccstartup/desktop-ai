import { beforeEach, describe, expect, it } from 'vitest'
import { MAIN_AGENT_ID, type WindowContext } from '../src/shared/agents'
import { presenceManager } from '../src/main/agents/presence'
import {
  COMPACT_BALL_SIZE,
  dragChatCompactEnd,
  dragChatCompactMove,
  dragChatCompactStart,
  getChat,
  setChatCallActive,
  setChatCompactForSender,
  showChatFor
} from '../src/main/windows'
import { setSettings } from '../src/main/store'

const CHAT: WindowContext = {
  role: 'chat',
  mode: 'single',
  agentId: MAIN_AGENT_ID,
  desktopKey: 'single'
}

describe('chat window pinning and Skydive compact ball', () => {
  beforeEach(() => {
    presenceManager.setMode('single')
    presenceManager.setSingleVisible(true)
    setSettings({ chatPanelSize: null })
    showChatFor(CHAT, 'panel')
    const win = getChat(CHAT)!
    setChatCompactForSender(win.webContents, false)
    setChatCallActive(win.webContents, false)
    showChatFor(CHAT, 'panel')
    win.setBounds({ x: 160, y: 140, width: 520, height: 620 })
  })

  it('普通聊天不置顶，只有语音 / Skydive 通话期间置顶', () => {
    const win = getChat(CHAT)!
    expect(win.isAlwaysOnTop()).toBe(false)
    expect(setChatCallActive(win.webContents, true)).toBe(true)
    expect(win.isAlwaysOnTop()).toBe(true)
    expect(setChatCallActive(win.webContents, false)).toBe(true)
    expect(win.isAlwaysOnTop()).toBe(false)
  })

  it('收起成带宠物的小圆点窗口，展开后恢复原位置与面板能力', () => {
    const win = getChat(CHAT)!
    const before = win.getBounds()
    setChatCallActive(win.webContents, true)

    expect(setChatCompactForSender(win.webContents, true)).toEqual({ ok: true, compact: true })
    const ball = win.getBounds()
    expect(ball).toMatchObject({
      x: before.x,
      y: before.y,
      width: COMPACT_BALL_SIZE,
      height: COMPACT_BALL_SIZE
    })
    expect(win.isResizable()).toBe(false)
    expect(win.isMaximizable()).toBe(false)
    expect(win.isMinimizable()).toBe(false)
    // 收起后继续通话，小圆点必须留在最前
    expect(win.isAlwaysOnTop()).toBe(true)

    expect(setChatCompactForSender(win.webContents, false)).toEqual({ ok: true, compact: false })
    expect(win.getBounds()).toEqual(before)
    expect(win.isResizable()).toBe(true)
    expect(win.isMaximizable()).toBe(true)
    expect(win.isAlwaysOnTop()).toBe(true)
    setChatCallActive(win.webContents, false)
    expect(win.isAlwaysOnTop()).toBe(false)
  })

  it('小圆点可以拖动并记住位置，下次收起仍在原地', () => {
    const win = getChat(CHAT)!
    setChatCallActive(win.webContents, true)
    setChatCompactForSender(win.webContents, true)
    const start = win.getBounds()

    dragChatCompactStart(win.webContents, start.x + 12, start.y + 12)
    dragChatCompactMove(win.webContents, 512, 412)
    dragChatCompactEnd(win.webContents)
    expect(win.getBounds()).toMatchObject({ x: 500, y: 400 })

    setChatCompactForSender(win.webContents, false)
    setChatCompactForSender(win.webContents, true)
    expect(win.getBounds()).toMatchObject({ x: 500, y: 400, width: COMPACT_BALL_SIZE })
  })

  it('结束通话时自动从小圆点展开，避免窗口卡在 104×104', () => {
    const win = getChat(CHAT)!
    setChatCallActive(win.webContents, true)
    setChatCompactForSender(win.webContents, true)
    expect(setChatCallActive(win.webContents, false)).toBe(true)
    expect(win.getBounds().width).toBeGreaterThan(COMPACT_BALL_SIZE)
    expect(win.isResizable()).toBe(true)
    expect(win.isAlwaysOnTop()).toBe(false)
  })
})
