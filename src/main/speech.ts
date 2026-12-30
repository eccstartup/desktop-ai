import { BrowserWindow, screen } from 'electron'
import {
  isSynchronizedVisibility,
  type PeerThread,
  type WindowContext
} from '../shared/agents'
import {
  normalizeSpeechBubbleText,
  type SpeechBubbleContent
} from '../shared/speech'
import { activeDesktopKeys } from './agents/desktop'
import { getAgentOrMain } from './agents/identity-registry'
import { presenceManager } from './agents/presence'
import { disableWindowAnimations } from './agents/space-window'
import { hardenWebContents } from './security'
import { getSettings } from './store'
import { clamp, preloadPath, rendererUrl } from './util'
import {
  applyWindowSpacePolicy,
  getPet,
  onFloatingChange,
  registerCaptureHider,
  showChatFor,
  showMessagesWindow
} from './windows'

/** 说话气泡的窗口尺寸；CSS 的 .speech-window 按这个尺寸排版。 */
export const SPEECH_BUBBLE_WIDTH = 392
export const SPEECH_BUBBLE_HEIGHT = 172
const MARGIN = 8
const TAIL_INSET = 34

interface SpeechWindow {
  key: string
  content: SpeechBubbleContent
  context: WindowContext
  win?: BrowserWindow
  senderId?: number
  loaded: boolean
}

interface SpeechBubbleOptions {
  threadId?: string
  recipientNames?: string[]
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

function petForEntry(entry: SpeechWindow): BrowserWindow | null {
  return getPet({
    role: 'pet',
    mode: entry.context.mode,
    agentId: entry.content.agentId,
    desktopKey: entry.context.desktopKey ?? 'single'
  })
}

/** 气泡贴在发言者头顶；窗口靠近屏幕边缘时只移动窗，不把尾巴移离发言者。 */
function positionOverPet(entry: SpeechWindow): boolean {
  const win = entry.win
  const pet = petForEntry(entry)
  if (!win || win.isDestroyed() || !pet || pet.isDestroyed()) return false
  const pb = pet.getBounds()
  const display = screen.getDisplayMatching(pb)
  const wa = display.workArea
  const x = clamp(
    Math.round(pb.x + pb.width / 2 - SPEECH_BUBBLE_WIDTH / 2),
    wa.x + MARGIN,
    Math.max(wa.x + MARGIN, wa.x + wa.width - SPEECH_BUBBLE_WIDTH - MARGIN)
  )
  const y = clamp(
    Math.round(pb.y - SPEECH_BUBBLE_HEIGHT - 2),
    wa.y + MARGIN,
    Math.max(wa.y + MARGIN, wa.y + wa.height - SPEECH_BUBBLE_HEIGHT - MARGIN)
  )
  entry.content.tailX = clamp(
    Math.round(pb.x + pb.width / 2 - x),
    TAIL_INSET,
    SPEECH_BUBBLE_WIDTH - TAIL_INSET
  )
  win.setBounds({ x, y, width: SPEECH_BUBBLE_WIDTH, height: SPEECH_BUBBLE_HEIGHT })
  return true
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
  if (!positionOverPet(entry)) return
  if (!win.isVisible()) win.showInactive()
  applyWindowSpacePolicy(win, entry.context.desktopKey ?? 'single')
  sendState(entry)
}

function createSpeechWindow(entry: SpeechWindow, pet: BrowserWindow): void {
  const pb = pet.getBounds()
  const display = screen.getDisplayMatching(pb)
  const wa = display.workArea
  const x = clamp(
    Math.round(pb.x + pb.width / 2 - SPEECH_BUBBLE_WIDTH / 2),
    wa.x + MARGIN,
    Math.max(wa.x + MARGIN, wa.x + wa.width - SPEECH_BUBBLE_WIDTH - MARGIN)
  )
  const y = clamp(
    Math.round(pb.y - SPEECH_BUBBLE_HEIGHT - 2),
    wa.y + MARGIN,
    Math.max(wa.y + MARGIN, wa.y + wa.height - SPEECH_BUBBLE_HEIGHT - MARGIN)
  )
  const win = new BrowserWindow({
    x,
    y,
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
  if (!positionOverPet(entry)) {
    win.destroy()
    return
  }
  void win.loadURL(rendererUrl('/speech'))
}

function removeSpeechWindow(entry: SpeechWindow): void {
  if (bubbles.get(entry.key) === entry) bubbles.delete(entry.key)
  if (!entry.win || entry.win.isDestroyed()) return
  const id = entry.win.webContents.id
  bySender.delete(id)
  entry.win.destroy()
}

/**
 * 给一个智能体弹出一条说话气泡。同一身份、同一桌面上只保留最新一条，
 * 显示在发言智能体头顶；一直留到用户点击（点击后会打开对应会话并移除气泡）。
 */
export function showSpeechBubble(
  agentId: string,
  rawText: string,
  originDesktopKey?: string,
  options: SpeechBubbleOptions = {}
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
    ...(options.threadId ? { threadId: options.threadId } : {}),
    ...(options.recipientNames?.length ? { recipientNames: options.recipientNames } : {})
  }
  const entry: SpeechWindow = current ?? {
    key,
    content,
    context,
    loaded: false
  }
  entry.context = context
  entry.content = content
  const pet = petForEntry(entry)
  if (!pet) {
    if (current) removeSpeechWindow(current)
    return { ok: false, error: '发言的智能体当前没有显示在桌面上' }
  }
  if (current?.win && !current.win.isDestroyed()) {
    positionOverPet(current)
    showWindow(current)
  } else {
    if (current) bubbles.delete(key)
    bubbles.set(key, entry)
    createSpeechWindow(entry, pet)
    if (!entry.win) {
      return { ok: false, error: '说话气泡窗口创建失败' }
    }
  }
  const shown = bubbles.get(key)
  if (shown) showWindow(shown)
  return { ok: true }
}

/** 智能体对话里出现新发言时，在发言者头顶显示气泡。 */
export function showThreadSpeechBubble(thread: PeerThread): boolean {
  const message = thread.messages.at(-1)
  if (!message || message.from === 'user' || message.from === 'system') return false
  const recipientIds = message.recipients?.length
    ? message.recipients
    : thread.participantAgentIds.filter((id) => id !== message.from)
  const recipientNames = [
    ...new Set(
      recipientIds
        .filter((id) => id !== 'user' && id !== 'system' && id !== message.from)
        .map((id) => getAgentOrMain(id).name)
    )
  ]
  return showSpeechBubble(message.from, message.text, thread.originDesktopKey, {
    threadId: thread.id,
    ...(recipientNames.length ? { recipientNames } : {})
  }).ok
}

export function speechBubbleForSender(senderId: number): SpeechBubbleContent | null {
  return bySender.get(senderId)?.content ?? null
}

/** 所有还留在桌面上的说话气泡，供诊断 / 测试 / 后续线程面板使用。 */
export function listSpeechBubbles(): SpeechBubbleContent[] {
  return [...bubbles.values()].map((entry) => entry.content)
}

/** 点击说话气泡：收起气泡并打开对应的智能体会话；没有会话时展开发言者的完整对话面板。 */
export function openSpeechBubbleForSender(senderId: number): { ok: boolean; error?: string } {
  const entry = bySender.get(senderId)
  if (!entry) return { ok: false, error: '这条说话气泡已经不存在' }
  const context = entry.context
  const agentId = entry.content.agentId
  const threadId = entry.content.threadId
  removeSpeechWindow(entry)
  if (threadId) {
    showMessagesWindow({ threadId }, true)
    return { ok: true }
  }
  if (!presenceManager.isAgentActive(agentId)) {
    return { ok: false, error: '这个身份当前已隐藏，无法展开对话' }
  }
  showChatFor({ ...context, role: 'chat' }, 'panel')
  return { ok: true }
}

/** 身份隐藏、模式切换后：不在当前桌面的说话气泡一起收起。 */
export function pruneSpeechBubbles(): void {
  for (const entry of [...bubbles.values()]) {
    const agentId = entry.content.agentId
    const desktopKey = entry.context.desktopKey ?? 'single'
    const mode = presenceManager.mode
    const stillVisible =
      entry.context.mode === mode &&
      presenceManager.isAgentActive(agentId) &&
      (isSynchronizedVisibility(mode) || presenceManager.isVisibleOn(agentId, desktopKey))
    if (!stillVisible) removeSpeechWindow(entry)
  }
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

onFloatingChange(() => {
  for (const entry of bubbles.values()) {
    if (entry.win && !entry.win.isDestroyed()) positionOverPet(entry)
  }
})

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
