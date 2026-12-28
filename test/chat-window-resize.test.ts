import { beforeEach, describe, expect, it } from 'vitest'
import { MAIN_AGENT_ID, type WindowContext } from '../src/shared/agents'
import type { ChatResizeEdge } from '../src/shared/types'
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
  isChatVisible,
  reconcileWindows,
  resizeChatBounds,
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

  it('resizes from each edge and corner with the opposite edge anchored', () => {
    const wa = { x: 0, y: 0, width: 1440, height: 900 }
    const start = { x: 100, y: 100, width: 460, height: 690 }
    const moved = (edge: ChatResizeEdge, dx: number, dy: number) =>
      resizeChatBounds(start, edge, dx, dy, wa)

    // 左 / 上边：抓住的边跟着指针走，右 / 下边不动。
    expect(moved('w', -80, 0)).toEqual({ x: 20, y: 100, width: 540, height: 690 })
    expect(moved('n', 0, -60)).toEqual({ x: 100, y: 40, width: 460, height: 750 })
    // 右 / 下边：左上角不动。
    expect(moved('e', 80, 0)).toEqual({ x: 100, y: 100, width: 540, height: 690 })
    expect(moved('s', 0, 40)).toEqual({ x: 100, y: 100, width: 460, height: 730 })
    // 四角同时改两个方向。
    expect(moved('ne', 70, -50)).toEqual({ x: 100, y: 50, width: 530, height: 740 })
    expect(moved('sw', -40, 30)).toEqual({ x: 60, y: 100, width: 500, height: 720 })

    // 左侧拖到最小宽度时，右边缘保持不动。
    expect(moved('w', 10_000, 0)).toEqual({ x: 260, y: 100, width: 300, height: 690 })
    // 往工作区外拖：不会越过屏幕边缘（保留 8px 边距）。
    expect(moved('e', 10_000, 0).width).toBe(1440 - 8 - start.x)
    expect(moved('s', 0, 10_000).height).toBe(900 - 8 - start.y)
    expect(moved('n', 0, -10_000)).toEqual({ x: 100, y: 8, width: 460, height: 782 })
  })

  it('passes the grabbed edge to the main-process resize state', () => {
    const win = open('panel')
    const sender = win.webContents
    const start = win.getBounds()
    expect(startChatResize(sender, 'w')).toBe(true)
    dragChatResize(sender, -80, 0)
    expect(win.getBounds()).toEqual({
      x: start.x - 80,
      y: start.y,
      width: start.width + 80,
      height: start.height
    })
    endChatResize(sender)
  })

  it('keeps windows hidden after clearing panels left open by the previous run', () => {
    const win = open('panel')
    expect(isChatVisible(CONTEXT)).toBe(true)
    presenceManager.closeAllPanels()
    reconcileWindows()
    expect(isChatVisible(CONTEXT)).toBe(false)
    expect(getChat(CONTEXT)?.isVisible()).toBe(false)
    expect(win.isVisible()).toBe(false)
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

  it('does not restore panels left open by the previous run', () => {
    const manager = new PresenceManager(defaultPresenceSettings(), { knownDesktops: ['d1'] })
    manager.setMode('multi')
    manager.showAgent('a', 'd1')
    manager.openPanel('a', 'd1', { x: 30, y: 40, width: 640, height: 720 })
    manager.closeAllPanels()
    // 启动时不自动打开；位置和尺寸保留，下次手动打开仍可沿用。
    expect(manager.panelState('a', 'd1')).toMatchObject({
      open: false,
      x: 30,
      y: 40,
      width: 640,
      height: 720
    })
  })

  it('clears open flags in the multi-sync shared panel state too', () => {
    const manager = new PresenceManager(defaultPresenceSettings())
    manager.setMode('multi-sync')
    manager.openPanel(MAIN_AGENT_ID, 'd1', { x: 10, y: 20, width: 640, height: 720 })
    expect(manager.panelState(MAIN_AGENT_ID, 'd1')?.open).toBe(true)
    manager.closeAllPanels()
    expect(manager.panelState(MAIN_AGENT_ID, 'd1')).toMatchObject({
      open: false,
      width: 640,
      height: 720
    })
  })
})
