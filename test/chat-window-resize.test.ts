import { beforeEach, describe, expect, it } from 'vitest'
import { MAIN_AGENT_ID, type WindowContext } from '../src/shared/agents'
import { PresenceManager, defaultPresenceSettings } from '../src/main/agents/presence'
import {
  BUBBLE_H,
  BUBBLE_W,
  PANEL_H,
  PANEL_MIN_H,
  PANEL_MIN_W,
  PANEL_W,
  desktopKeyForSender,
  dragChatResize,
  endChatResize,
  getChat,
  showChatFor,
  startChatResize
} from '../src/main/windows'
import { presenceManager } from '../src/main/agents/presence'
import { getSettings, setSettings } from '../src/main/store'

const CONTEXT: WindowContext = {
  role: 'chat',
  mode: 'single',
  agentId: MAIN_AGENT_ID,
  desktopKey: 'single'
}

function open(mode: 'panel' | 'bubble') {
  showChatFor({ ...CONTEXT, role: 'chat' }, mode)
  return getChat({ ...CONTEXT, role: 'chat' })!
}

describe('resizable chat panel', () => {
  beforeEach(() => {
    presenceManager.setMode('single')
    presenceManager.setSingleVisible(true)
    setSettings({ chatPanelSize: null })
    const win = open('panel')
    // 单智能体模式的 presence 桌面键跟当前显示器走，不是固定的 'single'
    presenceManager.setPanelSize(
      MAIN_AGENT_ID,
      desktopKeyForSender(win.webContents)!,
      PANEL_W,
      PANEL_H
    )
  })

  it('enables resizing only in full panel mode and remembers the dragged size', () => {
    const win = open('panel')
    expect(win.isResizable()).toBe(true)
    expect(win.getMinimumSize()).toEqual({ width: PANEL_MIN_W, height: PANEL_MIN_H })
    expect(win.getBounds()).toMatchObject({ width: PANEL_W, height: PANEL_H })

    const sender = win.webContents
    expect(startChatResize(sender)).toBe(true)
    dragChatResize(sender, 120, 80)
    endChatResize(sender)
    expect(win.getBounds()).toMatchObject({ width: PANEL_W + 120, height: PANEL_H + 80 })

    const key = desktopKeyForSender(win.webContents)!
    const saved = presenceManager.panelState(MAIN_AGENT_ID, key)
    expect(saved?.width).toBe(PANEL_W + 120)
    expect(saved?.height).toBe(PANEL_H + 80)
    // 单智能体 / 所有桌面一致的窗口跨 Space 共用，尺寸写全局设置
    expect(getSettings().chatPanelSize).toEqual({ width: PANEL_W + 120, height: PANEL_H + 80 })

    // 气泡提醒保持固定尺寸，也不覆盖完整面板记下的宽高
    const bubble = open('bubble')
    expect(bubble.isResizable()).toBe(false)
    expect(bubble.getBounds()).toMatchObject({ width: BUBBLE_W, height: BUBBLE_H })
    expect(presenceManager.panelState(MAIN_AGENT_ID, key)?.width).toBe(PANEL_W + 120)

    // 再次打开完整面板，恢复上次拖拽的尺寸
    const panel = open('panel')
    expect(panel.getBounds()).toMatchObject({ width: PANEL_W + 120, height: PANEL_H + 80 })
  })

  it('clamps the drag size to the minimum and to the display work area', () => {
    const win = open('panel')
    const sender = win.webContents
    expect(startChatResize(sender)).toBe(true)
    dragChatResize(sender, -10_000, -10_000)
    expect(win.getBounds()).toMatchObject({ width: PANEL_MIN_W, height: PANEL_MIN_H })
    dragChatResize(sender, 10_000, 10_000)
    // mock 屏幕工作区是 1440×900，留出 16px 边距
    expect(win.getBounds().width).toBeLessThanOrEqual(1440 - 16)
    expect(win.getBounds().height).toBeLessThanOrEqual(900 - 16)
    endChatResize(sender)

    // 记住的尺寸被夹在可用范围内，损坏 / 过大的记录不会撑出屏幕
    presenceManager.setPanelSize(
      MAIN_AGENT_ID,
      desktopKeyForSender(sender)!,
      99_999,
      99_999
    )
    const panel = open('panel')
    expect(panel.getBounds().width).toBeLessThanOrEqual(1440 - 16)
    expect(panel.getBounds().height).toBeLessThanOrEqual(900 - 16)
  })
})

describe('presence panel size persistence', () => {
  it('keeps width / height across normalize, move and reopen', () => {
    const manager = new PresenceManager(defaultPresenceSettings(), { knownDesktops: ['d1'] })
    manager.setMode('multi')
    manager.showAgent('a', 'd1')
    manager.openPanel('a', 'd1', { x: 30, y: 40, width: 640, height: 720 })
    manager.movePanel('a', 'd1', 50, 60)
    expect(manager.panelState('a', 'd1')).toMatchObject({ x: 50, y: 60, width: 640, height: 720 })
    manager.setPanelSize('a', 'd1', 660, 740)
    expect(manager.panelState('a', 'd1')).toMatchObject({ width: 660, height: 740 })
    // 关闭再打开不丢：openPanel 未传宽高时保留原值
    manager.closePanel('a', 'd1')
    expect(manager.panelState('a', 'd1')).toMatchObject({ width: 660, height: 740 })
    manager.openPanel('a', 'd1', { x: 50, y: 60 })
    expect(manager.panelState('a', 'd1')).toMatchObject({ open: true, width: 660, height: 740 })

    // normalize 读取快照：非法的宽高被忽略
    const fromSnapshot = new PresenceManager(
      {
        ...manager.snapshot(),
        desktops: {
          d1: {
            ...manager.snapshot().desktops['d1']!,
            panels: { a: { open: true, x: 1, y: 2, width: -5, height: Number.NaN } }
          }
        }
      },
      { knownDesktops: ['d1'] }
    )
    expect(fromSnapshot.panelState('a', 'd1')?.width).toBeUndefined()
    expect(fromSnapshot.panelState('a', 'd1')?.height).toBeUndefined()
  })
})
