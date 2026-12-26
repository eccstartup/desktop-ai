import { BrowserWindow, screen } from 'electron'
import { isSynchronizedVisibility, type WindowContext } from '../shared/agents'
import {
  normalizeSpeechBubbleText,
  type SpeechBubbleContent,
  type SpeechBubbleSide
} from '../shared/speech'
import { activeDesktopKeys, displayForDesktopKey } from './agents/desktop'
import { getAgentOrMain } from './agents/identity-registry'
import { presenceManager } from './agents/presence'
import { disableWindowAnimations } from './agents/space-window'
import { getSettings } from './store'
import { hardenWebContents } from './security'
import { clamp, preloadPath, rendererUrl } from './util'
import {
  applyWindowSpacePolicy,
  registerCaptureHider,
  showChatFor
} from './windows'

/** 说话气泡的窗口尺寸；CSS 的 .speech-window 按这个尺寸排版。 */
export const SPEECH_BUBBLE_WIDTH = 392
export const SPEECH_BUBBLE_HEIGHT = 172
const GAP = 10
const MARGIN = 16

interface SpeechWindow {
  key: string
  content: SpeechBubbleContent
  context: WindowContext
  win?: BrowserWindow
  senderId?: number
  loaded: boolean
}

const bubbles = new Map<string, SpeechWindow>()
const bySender = new Map<number, SpeechWindow>()
let captureHides = 0

function bubbleKey(agentId: string, desktopKey: string): string {
  return `${desktopKey}|${agentId}`
}

function prefs(): Electron.WebPreferences {
  return {
    preload: preloadPath(),
    sandbox: true,
    contextIsolation: true,
    nodeIntegration: false,
    spellcheck: false
  }
}

/** 左上 / 右上；招呼卡在同一侧时放到另一侧，避免两个弹窗互相盖住。 */
function speechSide(): SpeechBubbleSide {
  const greeting = getSettings().greeting
  if (!greeting.enabled) return 'top-right'
  return greeting.position === 'top-right' ? 'top-left' : 'top-right'
}

/** 给屏幕类浮层（说话气泡 / 屏幕文字）找一个当前可见的身份桌面上下文。 */
export function overlayContextForAgent(
  agentId: string,
  originDesktopKey?: string
): WindowContext | null {
  if (!presenceManager.isAgentActive(agentId)) return null
  const mode = presenceManager.mode
  if (isSynchronizedVisibility(mode)) {
    return { role: 'chat', mode, agentId, desktopKey: 'single' }
  }
  const origin =
    originDesktopKey && originDesktopKey !== 'system' ? originDesktopKey : undefined
  if (origin && presenceManager.isVisibleOn(agentId, origin)) {
    return { role: 'chat', mode, agentId, desktopKey: origin }
  }
  const visible = activeDesktopKeys().find((key) => presenceManager.isVisibleOn(agentId, key))
  return visible
    ? { role: 'chat', mode, agentId, desktopKey: visible }
    : null
}

function sendState(entry: SpeechWindow): void {
  if (!entry.win || entry.win.isDestroyed() || !entry.loaded) return
  try {
    entry.win.webContents.send('app:event', { type: 'speech:show', bubble: entry.content })
  } catch {
    /* ignore */
  }
}

function showWindow(entry: SpeechWindow): void {
  const win = entry.win
  if (!win || win.isDestroyed() || captureHides > 0) return
  if (!win.isVisible()) win.showInactive()
  applyWindowSpacePolicy(win, entry.context.desktopKey ?? 'single')
}

function layoutSpeechGroup(desktopKey: string): void {
  const group = [...bubbles.values()]
    .filter((entry) => (entry.context.desktopKey ?? 'single') === desktopKey)
    .sort((a, b) => a.content.createdAt - b.content.createdAt)
  if (!group.length) return
  const display =
    desktopKey === 'single'
      ? screen.getDisplayNearestPoint(screen.getCursorScreenPoint())
      : displayForDesktopKey(desktopKey) ?? screen.getDisplayNearestPoint(screen.getCursorScreenPoint())
  const wa = display.workArea
  const side = group[0].content.side
  const orbInset = side === 'top-right' ? getSettings().orbSize + 16 : 0
  let column = 0
  let y = wa.y + 12
  for (const entry of group) {
    if (y + SPEECH_BUBBLE_HEIGHT + MARGIN > wa.y + wa.height) {
      column += 1
      y = wa.y + 12
    }
    const x =
      side === 'top-left'
        ? wa.x + MARGIN + column * (SPEECH_BUBBLE_WIDTH + GAP)
        : wa.x + wa.width - MARGIN - orbInset - SPEECH_BUBBLE_WIDTH - column * (SPEECH_BUBBLE_WIDTH + GAP)
    if (!entry.win || entry.win.isDestroyed()) continue
    entry.win.setBounds({
      x: clamp(x, wa.x + 8, Math.max(wa.x + 8, wa.x + wa.width - SPEECH_BUBBLE_WIDTH - 8)),
      y,
      width: SPEECH_BUBBLE_WIDTH,
      height: SPEECH_BUBBLE_HEIGHT
    })
    y += SPEECH_BUBBLE_HEIGHT + GAP
  }
}

function createSpeechWindow(entry: SpeechWindow): void {
  const display =
    (entry.context.desktopKey ?? 'single') === 'single'
      ? screen.getDisplayNearestPoint(screen.getCursorScreenPoint())
      : displayForDesktopKey(entry.context.desktopKey ?? '') ??
        screen.getDisplayNearestPoint(screen.getCursorScreenPoint())
  const wa = display.workArea
  const side = entry.content.side
  const x =
    side === 'top-left'
      ? wa.x + MARGIN
      : wa.x + wa.width - MARGIN - getSettings().orbSize - 16 - SPEECH_BUBBLE_WIDTH
  const win = new BrowserWindow({
    x,
    y: wa.y + 12,
    width: SPEECH_BUBBLE_WIDTH,
    height: SPEECH_BUBBLE_HEIGHT,
    show: false,
    frame: false,
    transparent: true,
    backgroundColor: '#00000000',
    hasShadow: false,
    resizable: false,
    movable: false,
    minimizable: false,
    maximizable: false,
    fullscreenable: false,
    skipTaskbar: true,
    acceptFirstMouse: true,
    alwaysOnTop: true,
    roundedCorners: false,
    ...(process.platform === 'darwin' ? { type: 'panel' } : {}),
    webPreferences: prefs()
  })
  disableWindowAnimations(win)
  entry.win = win
  entry.loaded = false
  entry.senderId = win.webContents.id
  bySender.set(entry.senderId, entry)
  try {
    win.setAlwaysOnTop(true, getSettings().topLevel)
  } catch {
    /* ignore */
  }
  hardenWebContents(win.webContents)
  win.webContents.on('did-finish-load', () => {
    entry.loaded = true
    sendState(entry)
  })
  win.on('closed', () => {
    if (entry.senderId !== undefined) bySender.delete(entry.senderId)
    if (bubbles.get(entry.key) === entry) bubbles.delete(entry.key)
  })
  void win.loadURL(rendererUrl('/speech'))
}

function removeSpeechWindow(entry: SpeechWindow): void {
  const key = entry.key
  if (bubbles.get(key) === entry) bubbles.delete(key)
  if (!entry.win || entry.win.isDestroyed()) return
  const id = entry.win.webContents.id
  bySender.delete(id)
  entry.win.destroy()
  layoutSpeechGroup(entry.context.desktopKey ?? 'single')
}

/**
 * 给一个智能体弹出一条说话气泡。同一身份、同一桌面上只保留最新一条；
 * 一直留到用户点击（点击后会打开这个身份的完整对话框并移除气泡）。
 */
export function showSpeechBubble(
  agentId: string,
  rawText: string,
  originDesktopKey?: string
): { ok: boolean; error?: string } {
  const text = normalizeSpeechBubbleText(rawText)
  if (!text) return { ok: false, error: '说话气泡的内容不能为空' }
  const context = overlayContextForAgent(agentId, originDesktopKey)
  if (!context) return { ok: false, error: '这个身份当前在所有桌面都隐藏，不能显示说话气泡' }
  const agent = getAgentOrMain(agentId)
  const key = bubbleKey(agent.id, context.desktopKey ?? 'single')
  const existing = bubbles.get(key)
  if (existing && existing.context.mode !== context.mode) removeSpeechWindow(existing)
  const current = bubbles.get(key)
  const content: SpeechBubbleContent = {
    agentId: agent.id,
    agentName: agent.name,
    agentAvatar: agent.avatar,
    agentColor: agent.color,
    text,
    createdAt: Date.now(),
    side: current?.content.side ?? speechSide()
  }
  if (current && current.win && !current.win.isDestroyed()) {
    current.content = content
    current.context = context
    sendState(current)
  } else {
    const entry: SpeechWindow = {
      key,
      content,
      context,
      loaded: false
    }
    bubbles.set(key, entry)
    createSpeechWindow(entry)
  }
  const entry = bubbles.get(key)
  if (entry) {
    layoutSpeechGroup(context.desktopKey ?? 'single')
    showWindow(entry)
  }
  return { ok: true }
}

export function speechBubbleForSender(senderId: number): SpeechBubbleContent | null {
  return bySender.get(senderId)?.content ?? null
}

/** 所有还留在桌面上的说话气泡，供诊断 / 测试 / 后续线程面板使用。 */
export function listSpeechBubbles(): SpeechBubbleContent[] {
  return [...bubbles.values()].map((entry) => entry.content)
}

/** 点击说话气泡：收起气泡并展开这个智能体的完整对话面板。 */
export function openSpeechBubbleForSender(senderId: number): { ok: boolean; error?: string } {
  const entry = bySender.get(senderId)
  if (!entry) return { ok: false, error: '这条说话气泡已经不存在' }
  const context = entry.context
  const agentId = entry.content.agentId
  removeSpeechWindow(entry)
  if (!presenceManager.isAgentActive(agentId)) {
    return { ok: false, error: '这个身份当前已隐藏，无法展开对话' }
  }
  showChatFor({ ...context, role: 'chat' }, 'panel')
  return { ok: true }
}

/** 身份隐藏、模式切换后：不在当前桌面的说话气泡一起收起。 */
export function pruneSpeechBubbles(): void {
  const affected = new Set<string>()
  for (const entry of [...bubbles.values()]) {
    const agentId = entry.content.agentId
    const desktopKey = entry.context.desktopKey ?? 'single'
    const mode = presenceManager.mode
    const stillVisible =
      entry.context.mode === mode &&
      presenceManager.isAgentActive(agentId) &&
      (isSynchronizedVisibility(mode) || presenceManager.isVisibleOn(agentId, desktopKey))
    if (!stillVisible) {
      affected.add(desktopKey)
      removeSpeechWindow(entry)
    }
  }
  for (const key of affected) layoutSpeechGroup(key)
}

function hideSpeechBubblesForCapture(): () => void {
  captureHides += 1
  for (const entry of bubbles.values()) {
    if (entry.win && !entry.win.isDestroyed() && entry.win.isVisible()) entry.win.hide()
  }
  return () => {
    captureHides = Math.max(0, captureHides - 1)
    if (captureHides > 0) return
    for (const entry of bubbles.values()) {
      if (entry.win && !entry.win.isDestroyed()) showWindow(entry)
    }
  }
}

registerCaptureHider(hideSpeechBubblesForCapture)

/** 仅为测试提供：清掉所有气泡窗口状态。 */
export function resetSpeechBubblesForTest(): void {
  for (const entry of [...bubbles.values()]) {
    if (entry.win && !entry.win.isDestroyed()) entry.win.destroy()
  }
  bubbles.clear()
  bySender.clear()
  captureHides = 0
}
