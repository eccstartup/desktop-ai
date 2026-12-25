import { BrowserWindow, screen } from 'electron'
import { isSynchronizedVisibility, type WindowContext } from '../shared/agents'
import {
  normalizeScreenText,
  normalizeScreenTextDuration,
  screenTextDurationFromSetting,
  type ScreenTextContent
} from '../shared/screenText'
import { displayForDesktopKey } from './agents/desktop'
import { getAgentOrMain } from './agents/identity-registry'
import { presenceManager } from './agents/presence'
import { disableWindowAnimations } from './agents/space-window'
import { overlayContextForAgent } from './speech'
import { hardenWebContents } from './security'
import { getSettings } from './store'
import { preloadPath, rendererUrl } from './util'
import { applyWindowSpacePolicy, registerCaptureHider } from './windows'

interface ScreenTextWindow {
  desktopKey: string
  content: ScreenTextContent
  context: WindowContext
  win?: BrowserWindow
  loaded: boolean
  senderId?: number
  timer?: NodeJS.Timeout
}

/** 同一桌面只保留最新一条屏幕文字；桌面键为 single 时表示所有桌面一致。 */
const texts = new Map<string, ScreenTextWindow>()
const bySender = new Map<number, ScreenTextWindow>()
let captureHides = 0

function prefs(): Electron.WebPreferences {
  return {
    preload: preloadPath(),
    sandbox: true,
    contextIsolation: true,
    nodeIntegration: false,
    spellcheck: false
  }
}

function desktopDisplay(desktopKey: string): Electron.Display {
  if (desktopKey === 'single') {
    return screen.getDisplayNearestPoint(screen.getCursorScreenPoint())
  }
  return displayForDesktopKey(desktopKey) ?? screen.getDisplayNearestPoint(screen.getCursorScreenPoint())
}

function sendState(entry: ScreenTextWindow): void {
  if (!entry.win || entry.win.isDestroyed() || !entry.loaded) return
  try {
    entry.win.webContents.send('app:event', {
      type: 'screen-text:show',
      screenText: entry.content
    })
  } catch {
    /* ignore */
  }
}

function showWindow(entry: ScreenTextWindow): void {
  const win = entry.win
  if (!win || win.isDestroyed() || captureHides > 0) return
  if (!win.isVisible()) win.showInactive()
  applyWindowSpacePolicy(win, entry.desktopKey)
}

function createScreenTextWindow(entry: ScreenTextWindow): void {
  const area = desktopDisplay(entry.desktopKey).workArea
  const win = new BrowserWindow({
    x: area.x,
    y: area.y,
    width: area.width,
    height: area.height,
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
    focusable: false,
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
    // 只是贴在屏幕上的字：鼠标可以穿透，不抢当前应用的焦点。
    win.setIgnoreMouseEvents(true, { forward: true })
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
    if (texts.get(entry.desktopKey) === entry) texts.delete(entry.desktopKey)
    if (entry.timer) clearTimeout(entry.timer)
  })
  void win.loadURL(rendererUrl('/screen-text'))
}

function armTimer(entry: ScreenTextWindow): void {
  if (entry.timer) clearTimeout(entry.timer)
  entry.timer = undefined
  if (!entry.content.durationMs) return
  entry.timer = setTimeout(() => {
    removeScreenTextWindow(entry)
  }, entry.content.durationMs)
  entry.timer.unref?.()
}

function removeScreenTextWindow(entry: ScreenTextWindow): void {
  if (entry.timer) clearTimeout(entry.timer)
  entry.timer = undefined
  if (texts.get(entry.desktopKey) === entry) texts.delete(entry.desktopKey)
  if (entry.senderId !== undefined) bySender.delete(entry.senderId)
  if (entry.win && !entry.win.isDestroyed()) entry.win.destroy()
}

/**
 * 在屏幕中央显示一条大字回答（黑底白字、点击穿透、不抢焦点）。
 * 同一桌面只保留最新一条；传入空字符串会清除这一桌面的屏幕文字。
 */
export function showScreenText(
  agentId: string,
  rawText: string,
  originDesktopKey?: string,
  opts?: { durationMs?: number }
): { ok: boolean; error?: string } {
  const context = overlayContextForAgent(agentId, originDesktopKey)
  if (!context) return { ok: false, error: '这个身份当前在所有桌面都隐藏，不能显示屏幕文字' }
  const desktopKey = context.desktopKey ?? 'single'
  const existing = texts.get(desktopKey)
  if (existing && existing.context.mode !== context.mode) removeScreenTextWindow(existing)

  const text = normalizeScreenText(rawText)
  if (!text) {
    const current = texts.get(desktopKey)
    if (current) removeScreenTextWindow(current)
    return { ok: true }
  }

  const agent = getAgentOrMain(agentId)
  const content: ScreenTextContent = {
    agentId: agent.id,
    agentName: agent.name,
    agentColor: agent.color,
    text,
    createdAt: Date.now(),
    durationMs:
      opts?.durationMs === undefined
        ? screenTextDurationFromSetting(getSettings().screenTextDurationSec, text)
        : normalizeScreenTextDuration(opts.durationMs, text),
    showAuthor: !isSynchronizedVisibility(context.mode)
  }
  let entry = texts.get(desktopKey)
  if (entry && entry.win && !entry.win.isDestroyed()) {
    entry.content = content
    entry.context = context
    sendState(entry)
  } else {
    entry = {
      desktopKey,
      content,
      context,
      loaded: false
    }
    texts.set(desktopKey, entry)
    createScreenTextWindow(entry)
  }
  armTimer(entry)
  showWindow(entry)
  return { ok: true }
}

export function screenTextForSender(senderId: number): ScreenTextContent | null {
  return bySender.get(senderId)?.content ?? null
}

/** 用户点了屏幕文字卡片右上角的 ×：收起这一条（不关闭整个窗口宿主）。 */
export function closeScreenTextForSender(senderId: number): boolean {
  const entry = bySender.get(senderId)
  if (!entry) return false
  removeScreenTextWindow(entry)
  return true
}

/**
 * 屏幕文字窗口默认整屏点击穿透；鼠标移到右上角 × 上时临时接收鼠标，
 * 这样 × 能点，移开后又不挡住用户正在操作的应用。
 */
export function setScreenTextMouseInteractiveForSender(senderId: number, interactive: boolean): void {
  const win = bySender.get(senderId)?.win
  if (!win || win.isDestroyed()) return
  try {
    win.setIgnoreMouseEvents(!interactive, { forward: true })
  } catch {
    /* ignore */
  }
}

/** 所有当前屏幕文字，供诊断与测试使用。 */
export function listScreenTexts(): ScreenTextContent[] {
  return [...texts.values()].map((entry) => entry.content)
}

/** 身份隐藏、模式切换后：清掉这个身份 / 桌面不该再显示的屏幕文字。 */
export function pruneScreenTexts(): void {
  for (const entry of [...texts.values()]) {
    const agentId = entry.content.agentId
    const mode = presenceManager.mode
    const stillVisible =
      entry.context.mode === mode &&
      presenceManager.isAgentActive(agentId) &&
      (isSynchronizedVisibility(mode) || presenceManager.isVisibleOn(agentId, entry.desktopKey))
    if (!stillVisible) removeScreenTextWindow(entry)
  }
}

function hideScreenTextsForCapture(): () => void {
  captureHides += 1
  for (const entry of texts.values()) {
    if (entry.win && !entry.win.isDestroyed() && entry.win.isVisible()) {
      entry.win.hide()
      // 截图恢复后重新从点击穿透开始，避免残留的「可点」状态挡住用户
      try {
        entry.win.setIgnoreMouseEvents(true, { forward: true })
      } catch {
        /* ignore */
      }
    }
  }
  return () => {
    captureHides = Math.max(0, captureHides - 1)
    if (captureHides > 0) return
    for (const entry of texts.values()) {
      if (entry.win && !entry.win.isDestroyed()) showWindow(entry)
    }
  }
}

registerCaptureHider(hideScreenTextsForCapture)

/** 仅为测试提供：清掉所有屏幕文字窗口状态。 */
export function resetScreenTextsForTest(): void {
  for (const entry of [...texts.values()]) {
    if (entry.timer) clearTimeout(entry.timer)
    if (entry.win && !entry.win.isDestroyed()) entry.win.destroy()
  }
  texts.clear()
  bySender.clear()
  captureHides = 0
}
