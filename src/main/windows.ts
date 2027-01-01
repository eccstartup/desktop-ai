import { BrowserWindow, app, nativeTheme, screen } from 'electron'
import type { WebContents } from 'electron'
import {
  MAIN_AGENT_ID,
  isSynchronizedVisibility,
  type AgentUsageMode,
  type MessengerOpenTarget,
  type WindowContext
} from '../shared/agents'
import { getSettings, setSettings } from './store'
import { clamp, preloadPath, rendererUrl } from './util'
import { devShot } from './devshot'
import { hardenWebContents } from './security'
import { presenceManager } from './agents/presence'
import {
  activeDesktopKeys,
  displayForDesktopKey,
  knownDesktopKeys,
  targetDesktopKey
} from './agents/desktop'
import { displayIdsForSpace, parseSpaceDesktopKey } from './agents/desktop-space'
import {
  bindWindowToAllSpaces,
  bindWindowToDesktopSpace,
  disableWindowAnimations,
  isSpaceWindowBindingAvailable
} from './agents/space-window'
import { ABOUT_ICON_PNG_BASE64 } from './about-icon-data'
import { refreshTrayIcon } from './tray-icon'
import { normalizeSettingsTarget, type SettingsTarget } from '../shared/settings-registry'
import type { GreetingContent } from '../shared/nudge'
import type { ChatResizeEdge } from '../shared/types'
import { getPeerThread } from './agents/peer'
import type { MissionOpenTarget } from '../shared/mission'
import type { CodeOpenInput } from '../shared/code'
import { setCurrentCodeProject } from './code/projects'
import type { AppEvent, WindowControlResult, WindowControlState } from '../shared/api'

export const BUBBLE_W = 400
export const BUBBLE_H = 364
export const PANEL_W = 460
export const PANEL_H = 690
/** 完整面板拖拽缩放的下限；更窄时输入框和工具栏就放不下了 */
export const PANEL_MIN_W = 300
export const PANEL_MIN_H = 460
/** Skydive 收起后的小圆点窗口边长（圆形本体更小，留一圈透明给说话时的动画） */
export const COMPACT_BALL_SIZE = 104

const THEME_BACKGROUND = { dark: '#15161b', light: '#f6f4ef' }

/** 设置 / 关于窗口的原生背景色，跟随当前有效主题（含「跟随系统」） */
function themeBackground(): string {
  return nativeTheme.shouldUseDarkColors ? THEME_BACKGROUND.dark : THEME_BACKGROUND.light
}

/** 把设置里的 theme 同步给 Electron；渲染窗口通过 prefers-color-scheme 自动跟随 */
export function applyTheme(): void {
  const theme = getSettings().theme
  nativeTheme.themeSource = theme === 'light' || theme === 'dark' ? theme : 'system'
  syncThemeBackgrounds()
}

/** 系统外观切换时刷新原生窗口底色（不重复设置 themeSource） */
export function syncThemeBackgrounds(): void {
  const background = themeBackground()
  for (const win of [settingsWin, aboutWin, messagesWin, documentsWin, codeWin]) {
    if (win && !win.isDestroyed()) {
      try {
        win.setBackgroundColor(background)
      } catch {
        /* ignore */
      }
    }
  }
}

interface ChatSize {
  width: number
  height: number
}

const SINGLE_DESKTOP = 'single'

type ChatMode = 'bubble' | 'panel'

const petWindows = new Map<string, BrowserWindow>()
const chatWindows = new Map<string, BrowserWindow>()
const chatModes = new Map<string, ChatMode>()
const chatShown = new Map<string, boolean>()
const windowContexts = new Map<number, WindowContext>()
/** 正在拖拽调整聊天面板大小时：webContents id → 起始 bounds 与拖拽的边 / 角 */
const chatResizeStates = new Map<
  number,
  { win: BrowserWindow; start: Electron.Rectangle; edge: ChatResizeEdge }
>()
/** 当前正在语音 / Skydive 的对话窗口才置顶；普通聊天和 code 工作台不抢层级 */
const chatCallActive = new WeakSet<BrowserWindow>()
/** Skydive 全窗通话层期间锁定窗口尺寸：只能按住任意位置整体拖动，不提供缩放 */
const chatSkydiveActive = new WeakSet<BrowserWindow>()
/** Skydive 收起成小圆点时的窗口状态：webContents id → 展开时要恢复的模式与位置 */
const chatCompactStates = new Map<
  number,
  {
    prevMode: ChatMode
    prevBounds: Electron.Rectangle
    wasMaximized: boolean
    wasFullScreen: boolean
  }
>()
/** 用户把 Skydive 小圆点拖到哪；同一窗口下次收起 / 展开仍记得 */
const chatBallBounds = new Map<number, Electron.Rectangle>()
/** 拖拽 Skydive 小圆点时，指针相对窗口左上角的偏移 */
const chatCompactDragOffsets = new Map<number, { x: number; y: number }>()
/** 拖拽 Skydive 展开窗口时，指针相对窗口左上角的偏移 */
const chatWindowDragOffsets = new Map<number, { x: number; y: number }>()
/** 记住每个窗口创建时的 webContents id；窗口 closed 后 webContents 已销毁，不能再访问 win.webContents.id */
const windowContextIds = new WeakMap<BrowserWindow, number>()
const saveTimers = new Map<string, NodeJS.Timeout>()
const moveTimers = new Map<string, NodeJS.Timeout>()
const floatingListeners = new Set<() => void>()
/** 其它浮层（如智能体说话气泡）注册的截图前隐藏钩子，返回恢复函数 */
const captureHideHooks = new Set<() => () => void>()
let settingsWin: BrowserWindow | null = null
let aboutWin: BrowserWindow | null = null
/** 唯一的消息中心窗口：私聊、智能体协作、群聊和它们的多个 session 都在这个窗口里。 */
let messagesWin: BrowserWindow | null = null
let messagesLoaded = false
let pendingMessagesOpen: MessengerOpenTarget | null = null
/** 独立文稿阅读器：在当前窗口内切换文件，不随某个聊天气泡关闭。 */
let documentsWin: BrowserWindow | null = null
let documentsLoaded = false
let pendingDocumentPath: string | null = null
/** 独立的代码工作台窗口：项目、文件树、编辑器、Git、终端与聊天。 */
let codeWin: BrowserWindow | null = null
let codeLoaded = false
let pendingCodeOpen: CodeOpenInput | null = null
let quitting = false
/** 设置窗口还没加载完时暂存的目标，等窗口就绪后发送 / 被渲染进程取走 */
let pendingSettingsTarget: SettingsTarget | null = null
let greetingWin: BrowserWindow | null = null
let greetingContent: GreetingContent | null = null
let greetingShown = false

const GREETING_W = 348
const GREETING_H = 236
/** 设置窗口已存在时直接发送 settings:open 事件 */
function sendSettingsTarget(win: BrowserWindow, target: SettingsTarget): void {
  if (win.isDestroyed()) return
  win.webContents.send('app:event', { type: 'settings:open', target })
}

export function consumePendingSettingsTarget(): SettingsTarget | null {
  const target = pendingSettingsTarget
  pendingSettingsTarget = null
  return target
}

app.on('before-quit', () => {
  quitting = true
})

function windowKey(agentId: string, desktopKey: string): string {
  return `${desktopKey}|${agentId}`
}

function normalizeContext(ctx: Partial<WindowContext>): WindowContext {
  const role = ctx.role ?? 'pet'
  return {
    role,
    mode: presenceManager.mode,
    // 消息中心（含任务标签）没有自己的智能体身份：它只是用户查看、选择与管理的界面，
    // 不能把主身份默认塞进去，否则会挡住“和任意身份开始任务”。
    ...(role === 'messages' ? {} : { agentId: ctx.agentId ?? MAIN_AGENT_ID }),
    desktopKey: ctx.desktopKey ?? SINGLE_DESKTOP
  }
}

function contextForWindow(win: BrowserWindow | null): WindowContext | null {
  if (!win || win.isDestroyed()) return null
  return windowContexts.get(win.webContents.id) ?? null
}

function rememberContext(win: BrowserWindow, ctx: WindowContext): void {
  const id = win.webContents.id
  windowContextIds.set(win, id)
  windowContexts.set(id, normalizeContext(ctx))
}

function forgetContext(win: BrowserWindow): void {
  const remembered = windowContextIds.get(win)
  if (remembered !== undefined) {
    windowContextIds.delete(win)
    windowContexts.delete(remembered)
    return
  }
  // 兜底：万一窗口没有经过 rememberContext，也只在 webContents 还活着时读取 id
  try {
    if (!win.isDestroyed()) windowContexts.delete(win.webContents.id)
  } catch {
    /* webContents 已销毁，忽略 */
  }
}

/** 窗口 IPC 对应的当前桌面；全局窗口（单智能体 / 所有桌面一致）始终取此刻所在桌面 */
function presenceDesktopFor(ctx: WindowContext): string {
  if (isSynchronizedVisibility(presenceManager.mode)) return targetDesktopKey()
  return ctx.desktopKey && ctx.desktopKey !== SINGLE_DESKTOP ? ctx.desktopKey : targetDesktopKey()
}

function windowDesktopFor(ctx: WindowContext): string {
  return isSynchronizedVisibility(presenceManager.mode)
    ? SINGLE_DESKTOP
    : ctx.desktopKey ?? targetDesktopKey()
}

function refreshedContext(ctx: WindowContext): WindowContext {
  return { ...ctx, mode: presenceManager.mode }
}

export interface PetWindowBounds {
  agentId: string
  desktopKey: string
  x: number
  y: number
  width: number
  height: number
}

export function onFloatingChange(cb: () => void): () => void {
  floatingListeners.add(cb)
  return () => floatingListeners.delete(cb)
}

export function registerCaptureHider(hide: () => () => void): () => void {
  captureHideHooks.add(hide)
  return () => captureHideHooks.delete(hide)
}

function notifyFloatingChange(): void {
  for (const cb of floatingListeners) {
    try {
      cb()
    } catch {
      /* ignore */
    }
  }
}

export function listPetWindowBounds(): PetWindowBounds[] {
  const out: PetWindowBounds[] = []
  for (const win of petWindows.values()) {
    // 隐藏的宠物不算连线节点：只统计真正显示在桌面上的宠物
    if (win.isDestroyed() || !win.isVisible()) continue
    const ctx = contextForWindow(win)
    if (!ctx?.agentId) continue
    const b = win.getBounds()
    out.push({
      agentId: ctx.agentId,
      desktopKey: windowDesktopFor(ctx),
      x: b.x,
      y: b.y,
      width: b.width,
      height: b.height
    })
  }
  return out
}

/**
 * 只提升当前显示着的窗口。
 * macOS 的 moveTop() 底层是 orderWindow:relativeTo:，对隐藏窗口调用会把它重新排到屏幕上
 * （即把「已隐藏」的宠物 / 对话窗又显示出来），所以必须先确认 isVisible()。
 */
function raiseIfVisible(win: BrowserWindow): void {
  if (win.isDestroyed() || !win.isVisible()) return
  try {
    win.moveTop()
  } catch {
    /* ignore */
  }
}

export function raisePetWindows(): void {
  for (const win of petWindows.values()) raiseIfVisible(win)
}

export function raiseFloatingWindows(): void {
  raisePetWindows()
  for (const win of chatWindows.values()) raiseIfVisible(win)
}

/**
 * 普通对话窗不置顶，避免长期挡住别的应用；只有正在语音 / Skydive 的对话窗，
 * 以及收成小圆点继续通话的窗口才保持在最前。code 工作台和消息中心始终是普通窗口。
 */
function isChatCompact(win: BrowserWindow): boolean {
  const id = windowContextIds.get(win)
  return id !== undefined && chatCompactStates.has(id)
}

function chatShouldStayOnTop(win: BrowserWindow): boolean {
  return chatCallActive.has(win) || isChatCompact(win)
}

/** 按「是否正在通话 / 是否收起成小圆点」设置对话窗层级，并补全当前 Space 的归属 */
function applyChatPinPolicy(win: BrowserWindow): void {
  if (win.isDestroyed()) return
  try {
    win.setAlwaysOnTop(chatShouldStayOnTop(win), getSettings().topLevel)
  } catch {
    /* ignore */
  }
  const ctx = contextForWindow(win)
  applyWindowSpacePolicy(win, ctx?.desktopKey ?? SINGLE_DESKTOP)
}

function sendChatCompactEvent(win: BrowserWindow, compact: boolean): void {
  if (win.isDestroyed()) return
  try {
    win.webContents.send('app:event', { type: 'call:compact', compact } satisfies AppEvent)
  } catch {
    /* 渲染层尚未就绪或已销毁 */
  }
}

export function contextForSender(sender: WebContents): WindowContext | null {
  const ctx = windowContexts.get(sender.id)
  return ctx ? refreshedContext(ctx) : null
}

export function agentIdForSender(sender: WebContents): string | null {
  return windowContexts.get(sender.id)?.agentId ?? null
}

export function desktopKeyForSender(sender: WebContents): string | null {
  const ctx = windowContexts.get(sender.id)
  if (!ctx) return null
  const fresh = refreshedContext(ctx)
  return presenceDesktopFor(fresh)
}

export function targetContextForPoint(point?: { x: number; y: number }): WindowContext | null {
  const desktopKey = targetDesktopKey(point)
  const agentId = presenceManager.currentAgent(desktopKey)
  if (!agentId) return null
  return {
    role: 'pet',
    mode: presenceManager.mode,
    agentId,
    desktopKey: isSynchronizedVisibility(presenceManager.mode) ? SINGLE_DESKTOP : desktopKey
  }
}

export function emitChat(event: Record<string, unknown>, context?: WindowContext | null): void {
  const targetAgentId = typeof event['agentId'] === 'string' ? event['agentId'] : undefined
  const mirror = MESSENGER_LIST_EVENTS.has(String(event['type'] ?? ''))
  if (context?.agentId) {
    const key = windowKey(context.agentId, windowDesktopFor(context))
    const win = chatWindows.get(key)
    if (win && !win.isDestroyed()) win.webContents.send('app:event', event)
    if (mirror) emitMessages(event)
    return
  }
  for (const [key, win] of chatWindows) {
    if (win.isDestroyed()) continue
    const keyAgentId = key.slice(key.lastIndexOf('|') + 1)
    if (targetAgentId && keyAgentId !== targetAgentId) continue
    win.webContents.send('app:event', event)
  }
  if (mirror) emitMessages(event)
}

/** 消息中心的列表只关心低频变化：会话内容、身份、在线状态与 session 列表。 */
const MESSENGER_LIST_EVENTS = new Set([
  'peer:thread',
  'agents:changed',
  'presence:changed',
  'sessions:changed'
])

/** 消息中心里的 peer 任务卡片需要这些事件；它们都带 threadId（由 runtime 补上）。 */
const MESSENGER_RUNTIME_EVENTS = new Set([
  'agent:ask',
  'agent:confirm-request',
  'agent:budget-exceeded',
  'agent:done',
  'agent:stopped'
])

function emitMessages(event: Record<string, unknown>): void {
  if (!messagesWin || messagesWin.isDestroyed()) return
  messagesWin.webContents.send('app:event', event)
}

/** 协作任务现在嵌在消息中心里；只通知消息中心，避免其它窗口为任务面板刷新而醒来。 */
export function emitMission(event: Record<string, unknown>): void {
  if (!messagesWin || messagesWin.isDestroyed()) return
  messagesWin.webContents.send('app:event', event)
}

export function emitPet(event: Record<string, unknown>, context?: WindowContext | null): void {
  const targetAgentId = typeof event['agentId'] === 'string' ? event['agentId'] : undefined
  if (context?.agentId) {
    const key = windowKey(context.agentId, windowDesktopFor(context))
    const win = petWindows.get(key)
    if (win && !win.isDestroyed()) win.webContents.send('app:event', event)
    return
  }
  for (const [key, win] of petWindows) {
    if (win.isDestroyed()) continue
    const keyAgentId = key.slice(key.lastIndexOf('|') + 1)
    if (targetAgentId && keyAgentId !== targetAgentId) continue
    win.webContents.send('app:event', event)
  }
}

/** 代码工作台任务事件：只发给代码窗口，不串到聊天浮层或消息中心。 */
export function emitCodeWindow(event: Record<string, unknown>): boolean {
  if (!codeWin || codeWin.isDestroyed()) return false
  codeWin.webContents.send('app:event', event)
  return true
}

export function emitAll(
  event: Record<string, unknown>,
  owner?: { agentId: string; originDesktopKey: string; messages?: boolean } | null
): void {
  const ownerIsMessages = owner?.messages === true
  const routed = ownerIsMessages
    ? (emitMessages(event), true)
    : owner
      ? emitChatToTaskOwner(event, owner)
      : false
  if (!routed) emitChat(event)
  if (
    !ownerIsMessages &&
    MESSENGER_RUNTIME_EVENTS.has(String(event['type'] ?? ''))
  ) {
    emitMessages(event)
  }
  // 设置窗不在 chatWindows 里，但它新增了 capability / meeting 的实时订阅。
  // 不补发的话，设置页里的 capability:changed / meeting:changed 监听永远不会触发。
  if (
    (event['type'] === 'capability:changed' || event['type'] === 'meeting:changed') &&
    settingsWin &&
    !settingsWin.isDestroyed()
  ) {
    settingsWin.webContents.send('app:event', event)
  }
  // 桌宠只消费少量事件。以前所有 agent token / 工具输出 / 状态变化都整份广播给每个
  // 宠物窗和同身份的所有对话窗，窗口越多越浪费；这里按实际监听者过滤。
  if (typeof event['type'] === 'string' && PET_EVENT_TYPES.has(event['type'])) emitPet(event)
}

/** PetApp 实际会监听的事件；新增宠物事件时同步补这里。 */
const PET_EVENT_TYPES = new Set([
  'agents:changed',
  'scripts:changed',
  'briefing:new',
  'briefing:updated',
  'briefing:open'
])

/**
 * 任务事件只投给发起它的那个对话窗口（按 agentId + 发起桌面）；该窗口不在时返回 false，
 * 由调用方决定是否退回旧广播。流式 token、工具进度这类高频事件不应该发给同身份的
 * 其它桌面窗口或桌宠窗口。
 */
export function emitChatToTaskOwner(
  event: Record<string, unknown>,
  owner: { agentId: string; originDesktopKey: string }
): boolean {
  if (!owner.agentId || !owner.originDesktopKey) return false
  const key = windowKey(
    owner.agentId,
    windowDesktopFor({
      role: 'chat',
      mode: presenceManager.mode,
      agentId: owner.agentId,
      desktopKey: owner.originDesktopKey
    })
  )
  const win = chatWindows.get(key)
  if (!win || win.isDestroyed()) return false
  win.webContents.send('app:event', event)
  return true
}

/** 打开简报时如果目标对话窗口还没加载完，先记下来，ChatApp 挂载后主动取走 */
let pendingBriefingOpen: string | null = null

export function consumePendingBriefingOpen(): string | null {
  const id = pendingBriefingOpen
  pendingBriefingOpen = null
  return id
}

export function openBriefing(briefingId?: string): void {
  const id = briefingId?.trim() || 'latest'
  pendingBriefingOpen = id
  const ctx = currentContext()
  if (ctx) showChatFor({ ...ctx, role: 'chat' }, 'panel')
  else showChat('panel')
  emitAll({ type: 'briefing:open', briefingId: id })
}

export function openBriefingFor(context: WindowContext, briefingId?: string): void {
  const id = briefingId?.trim() || 'latest'
  pendingBriefingOpen = id
  showChatFor({ ...context, role: 'chat' }, 'panel')
  emitAll({ type: 'briefing:open', briefingId: id })
}

/** 待处理内容（收件箱）从设置里移出后统一从这个入口打开 */
let pendingInboxOpen = false

export function consumePendingInboxOpen(): boolean {
  const open = pendingInboxOpen
  pendingInboxOpen = false
  return open
}

export function openInbox(context?: WindowContext | null): void {
  pendingInboxOpen = true
  const ctx = context ?? currentContext()
  if (ctx) showChatFor({ ...ctx, role: 'chat' }, 'panel')
  else showChat('panel')
  emitChat({ type: 'inbox:open' })
}

/** 从宠物徽标 / 托盘打开「运行中的脚本」 */
let pendingScriptsOpen = false

export function consumePendingScriptsOpen(): boolean {
  const open = pendingScriptsOpen
  pendingScriptsOpen = false
  return open
}

export function openScripts(context?: WindowContext | null): void {
  pendingScriptsOpen = true
  const ctx = context ?? currentContext()
  if (ctx) showChatFor({ ...ctx, role: 'chat' }, 'panel')
  else showChat('panel')
  emitChat({ type: 'scripts:open' })
}

/** 在面板输入框里预填一句话（招呼卡的能力建议走这里，窗口还没加载完也不会丢） */
let pendingChatPrefill: string | null = null

export function consumePendingChatPrefill(): string | null {
  const text = pendingChatPrefill
  pendingChatPrefill = null
  return text
}

export function openChatWithPrefill(text: string, context?: WindowContext | null, preserveDraft = false): void {
  const value = text.slice(0, 4000)
  pendingChatPrefill = value
  const ctx = context ?? currentContext()
  if (ctx) showChatFor({ ...ctx, role: 'chat' }, 'panel')
  else showChat('panel')
  emitChat({ type: 'chat:prefill', text: value, preserveDraft }, ctx ?? undefined)
}

/* ---------------- 招呼卡（左上 / 右上角的小弹窗） ---------------- */

function greetingBounds(position: 'top-right' | 'top-left'): Electron.Rectangle {
  const display = screen.getDisplayNearestPoint(screen.getCursorScreenPoint())
  const wa = display.workArea
  const width = GREETING_W
  const height = GREETING_H
  const orb = getSettings().orbSize
  const margin = 16
  // 右上角时让招呼卡停在宠物左侧，避免盖住宠物本身。
  const x =
    position === 'top-left'
      ? wa.x + margin
      : wa.x + wa.width - width - margin - orb - 16
  return {
    x: clamp(x, wa.x + 8, Math.max(wa.x + 8, wa.x + wa.width - width - 8)),
    y: clamp(wa.y + 12, wa.y + 8, Math.max(wa.y + 8, wa.y + wa.height - height - 8)),
    width,
    height
  }
}

function createGreetingWindow(): BrowserWindow {
  if (greetingWin && !greetingWin.isDestroyed()) return greetingWin
  const settings = getSettings()
  const win = new BrowserWindow({
    ...greetingBounds(settings.greeting.position),
    show: false,
    frame: false,
    transparent: true,
    backgroundColor: '#00000000',
    hasShadow: false,
    resizable: false,
    movable: true,
    minimizable: false,
    maximizable: false,
    fullscreenable: false,
    skipTaskbar: true,
    acceptFirstMouse: true,
    alwaysOnTop: true,
    roundedCorners: false,
    ...panelWindowOptions(),
    webPreferences: baseWebPreferences()
  })
  disableWindowAnimations(win)
  greetingWin = win
  win.setAlwaysOnTop(true, settings.topLevel)
  applyWindowSpacePolicy(win, targetDesktopKey())
  void win.loadURL(rendererUrl('/greeting'))
  hardenWebContents(win.webContents)
  win.on('close', (e) => {
    if (!quitting) {
      e.preventDefault()
      win.hide()
      greetingShown = false
    }
  })
  win.on('closed', () => {
    greetingWin = null
    greetingShown = false
  })
  return win
}

export function showGreetingWindow(content: GreetingContent): boolean {
  try {
    greetingContent = content
    const win = createGreetingWindow()
    if (win.isDestroyed()) return false
    win.setBounds(greetingBounds(getSettings().greeting.position))
    applyWindowSpacePolicy(win, targetDesktopKey())
    if (!win.isVisible()) win.showInactive()
    greetingShown = true
    applyWindowSpacePolicy(win, targetDesktopKey())
    const wc = win.webContents as unknown as { isLoading?: () => boolean }
    const send = (): void => {
      if (!win.isDestroyed()) win.webContents.send('app:event', { type: 'greeting:show', content })
    }
    if (typeof wc.isLoading === 'function' && wc.isLoading()) {
      win.webContents.once('did-finish-load', send)
    } else {
      send()
    }
    return true
  } catch {
    return false
  }
}

export function hideGreetingWindow(): void {
  if (greetingWin && !greetingWin.isDestroyed()) greetingWin.hide()
  greetingShown = false
}

export function isGreetingVisible(): boolean {
  return Boolean(greetingShown && greetingWin && !greetingWin.isDestroyed() && greetingWin.isVisible())
}

export function getGreetingContent(): GreetingContent | null {
  return greetingContent
}

function currentContext(): WindowContext | null {
  const active = targetContextForPoint()
  if (active) return active
  if (presenceManager.mode === 'single') {
    const visible = presenceManager.activeAgentIds().includes(MAIN_AGENT_ID)
    if (visible) return normalizeContext({ role: 'pet', agentId: MAIN_AGENT_ID, desktopKey: SINGLE_DESKTOP })
  }
  return null
}

export function getPet(context?: WindowContext | null): BrowserWindow | null {
  if (context?.agentId) {
    const key = windowKey(context.agentId, windowDesktopFor(context))
    const win = petWindows.get(key)
    return win && !win.isDestroyed() ? win : null
  }
  for (const win of petWindows.values()) {
    if (!win.isDestroyed() && win.isVisible()) return win
  }
  const mainSingle = petWindows.get(windowKey(MAIN_AGENT_ID, SINGLE_DESKTOP))
  if (mainSingle && !mainSingle.isDestroyed()) return mainSingle
  const first = petWindows.values().next().value as BrowserWindow | undefined
  return first && !first.isDestroyed() ? first : null
}

export function getChat(context?: WindowContext | null): BrowserWindow | null {
  if (context?.agentId) {
    const key = windowKey(context.agentId, windowDesktopFor(context))
    const win = chatWindows.get(key)
    return win && !win.isDestroyed() ? win : null
  }
  for (const [key, win] of chatWindows) {
    if (!win.isDestroyed() && chatShown.get(key)) return win
  }
  const first = chatWindows.values().next().value as BrowserWindow | undefined
  return first && !first.isDestroyed() ? first : null
}

/** 当前代码工作台窗口；测试与窗口控制需要按窗口实例校验发送方。 */
export function getCodeWindow(): BrowserWindow | null {
  return codeWin && !codeWin.isDestroyed() ? codeWin : null
}

/**
 * 任务完成时，结果所在的界面是否正被用户看着。
 * 只认「可见且获得焦点」：窗口藏在后台、用户切到别的应用、或结果只在收件箱里，都属于还没看到。
 */
export function isTaskResultAttended(task: {
  agentId: string
  originDesktopKey?: string
  originSurface?: 'chat' | 'messages'
}): boolean {
  if (task.originSurface === 'messages') {
    return Boolean(
      messagesWin &&
        !messagesWin.isDestroyed() &&
        messagesWin.isVisible() &&
        (messagesWin as unknown as { isFocused?: () => boolean }).isFocused?.()
    )
  }
  const win = getChat({
    role: 'chat',
    mode: presenceManager.mode,
    agentId: task.agentId,
    desktopKey: task.originDesktopKey ?? targetDesktopKey()
  })
  return Boolean(
    win &&
      !win.isDestroyed() &&
      win.isVisible() &&
      (win as unknown as { isFocused?: () => boolean }).isFocused?.()
  )
}

export function isChatVisible(context?: WindowContext | null): boolean {
  if (context?.agentId) {
    const key = windowKey(context.agentId, windowDesktopFor(context))
    const win = chatWindows.get(key)
    return Boolean(chatShown.get(key) && win && !win.isDestroyed() && win.isVisible())
  }
  for (const [key, win] of chatWindows) {
    if (chatShown.get(key) && win && !win.isDestroyed() && win.isVisible()) return true
  }
  return false
}

export function getChatMode(context?: WindowContext | null): ChatMode {
  const ctx = context ?? currentContext()
  if (!ctx?.agentId) return 'bubble'
  return chatModes.get(windowKey(ctx.agentId, windowDesktopFor(ctx))) ?? 'bubble'
}

function panelWindowOptions(): { type?: string } {
  return process.platform === 'darwin' ? { type: 'panel' } : {}
}

function pinToAllSpaces(win: BrowserWindow): void {
  win.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true, skipTransformProcessType: true })
  // hide() 后 macOS 会把 panel 的 Space 归属收敛到当时所在的桌面，
  // setVisibleOnAllWorkspaces 无法恢复；每次显示后补全所有 Space 的成员关系。
  if (process.platform === 'darwin') bindWindowToAllSpaces(win)
}

/**
 * 多智能体模式下每个宠物 / 浮层属于具体 Space：优先真正绑定到该 Space；
 * 单智能体模式的全局窗口或无法绑定时，继续固定到所有 Space 并按活动 Space 显示 / 隐藏。
 */
export function applyWindowSpacePolicy(win: BrowserWindow, desktopKey?: string): void {
  if (!win || win.isDestroyed()) return
  if (process.env['ZHILIAO_SPACE_DEBUG'] === '1') {
    console.log('[知了] 窗口 Space 策略', { desktopKey })
  }
  if (desktopKey && desktopKey !== SINGLE_DESKTOP && bindWindowToDesktopSpace(win, desktopKey)) return
  pinToAllSpaces(win)
}

function baseWebPreferences(): Electron.WebPreferences {
  return {
    preload: preloadPath(),
    sandbox: true,
    contextIsolation: true,
    nodeIntegration: false,
    spellcheck: false
    // 不关 backgroundThrottling：隐藏/被遮挡的宠物窗和面板不应继续以 60fps 跑动画。
    // 需要边录边发数据的语音通话由 call:state 单独临时关掉节流（见 ipc.ts）。
  }
}

function petSize(): number {
  return getSettings().orbSize
}

function petPositionFor(agentId: string, desktopKey: string, size: number): { x: number; y: number; displayId?: string } {
  const slot = presenceDesktopFor(normalizeContext({ role: 'pet', agentId, desktopKey }))
  const saved = presenceManager.petPosition(agentId, slot)
  const old = agentId === MAIN_AGENT_ID && desktopKey === SINGLE_DESKTOP ? getSettings().position : null
  const anchor = saved ?? old
  const allDisplays = typeof (screen as unknown as { getAllDisplays?: () => Electron.Display[] }).getAllDisplays === 'function'
    ? screen.getAllDisplays()
    : [screen.getPrimaryDisplay()]
  const display = saved?.displayId
    ? allDisplays.find((d) => String(d.id) === saved.displayId) ?? displayForDesktopKey(desktopKey)
    : anchor
      ? screen.getDisplayNearestPoint({ x: anchor.x, y: anchor.y })
      : (() => {
          const cursorDisplay = screen.getDisplayNearestPoint(screen.getCursorScreenPoint())
          const spaceId = parseSpaceDesktopKey(desktopKey)
          const spaceDisplays = spaceId !== null ? displayIdsForSpace(spaceId) : []
          const cursorId = Number((cursorDisplay as unknown as { id?: number }).id ?? 0)
          if (spaceDisplays.includes(cursorId)) return cursorDisplay
          return displayForDesktopKey(desktopKey) ?? cursorDisplay
        })()
  const area = display?.workArea ?? screen.getPrimaryDisplay().workArea
  if (anchor) {
    return {
      x: clamp(anchor.x, area.x, area.x + area.width - size),
      y: clamp(anchor.y, area.y, area.y + area.height - size),
      ...(display ? { displayId: String(display.id) } : {})
    }
  }
  const state = presenceManager.effectiveDesktop(desktopKey)
  const index = state.visibleAgentIds.indexOf(agentId)
  const offset = index > 0 ? index * Math.round(size * 0.72) : 0
  return {
    x: clamp(
      Math.round(area.x + area.width - size - 40 - offset),
      area.x,
      area.x + area.width - size
    ),
    y: clamp(area.y + 8 + (index > 0 ? offset % Math.round(size * 0.5) : 0), area.y, area.y + area.height - size),
    ...(display ? { displayId: String(display.id) } : {})
  }
}

function shouldShowPet(ctx: WindowContext, desktopKey: string, agentId: string): boolean {
  if (presenceManager.mode === 'single') {
    return agentId === MAIN_AGENT_ID && presenceManager.activeAgentIds().includes(MAIN_AGENT_ID)
  }
  const key = desktopKey === SINGLE_DESKTOP ? targetDesktopKey() : desktopKey
  return presenceManager.isVisibleOn(agentId, key)
}

export function createPet(agentId: string = MAIN_AGENT_ID, desktopKey: string = SINGLE_DESKTOP): BrowserWindow {
  const key = windowKey(agentId, desktopKey)
  const existing = petWindows.get(key)
  if (existing && !existing.isDestroyed()) return existing
  const s = getSettings()
  const size = petSize()
  const pos = petPositionFor(agentId, desktopKey, size)
  const win = new BrowserWindow({
    width: size,
    height: size,
    x: pos.x,
    y: pos.y,
    show: false,
    frame: false,
    transparent: true,
    backgroundColor: '#00000000',
    hasShadow: false,
    resizable: false,
    movable: true,
    minimizable: false,
    maximizable: false,
    fullscreenable: false,
    skipTaskbar: true,
    acceptFirstMouse: true,
    alwaysOnTop: true,
    roundedCorners: false,
    ...panelWindowOptions(),
    webPreferences: baseWebPreferences()
  })
  disableWindowAnimations(win)
  petWindows.set(key, win)
  const ctx = normalizeContext({ role: 'pet', agentId, desktopKey })
  rememberContext(win, ctx)

  win.setAlwaysOnTop(true, s.topLevel)
  applyWindowSpacePolicy(win, desktopKey)
  void win.loadURL(rendererUrl('/pet'))
  hardenWebContents(win.webContents)

  win.once('ready-to-show', () => {
    const desktopActive =
      isSynchronizedVisibility(presenceManager.mode) || activeDesktopKeys().includes(desktopKey)
    if (desktopActive && shouldShowPet(ctx, desktopKey, agentId)) {
      win.showInactive()
      // NSPanel 每次 show 可能重新加入所有 Space，必须在显示后再绑一次
      applyWindowSpacePolicy(win, desktopKey)
    }
    devShot(win, 'pet', Number(process.env['ZHILIAO_SHOT_DELAY'] ?? 1600))
  })

  win.on('moved', () => {
    notifyFloatingChange()
    const existingMove = moveTimers.get(key)
    if (existingMove) clearTimeout(existingMove)
    moveTimers.set(
      key,
      setTimeout(() => {
        if (win.isDestroyed()) return
        for (const [chatKey, chatWin] of chatWindows) {
          if (chatKey !== key && chatKey !== windowKey(agentId, desktopKey)) continue
          positionChatFor(chatWin, chatModes.get(chatKey) ?? 'bubble', win)
        }
      }, 80)
    )
    const existingSave = saveTimers.get(key)
    if (existingSave) clearTimeout(existingSave)
    saveTimers.set(
      key,
      setTimeout(() => {
        if (win.isDestroyed()) return
        const b = win.getBounds()
        const display = screen.getDisplayMatching(b)
        presenceManager.setPetPosition(agentId, presenceDesktopFor(refreshedContext(ctx)), {
          x: b.x,
          y: b.y,
          displayId: String(display.id)
        })
      }, 300)
    )
  })

  win.on('close', (e) => {
    if (!quitting) {
      e.preventDefault()
      win.hide()
    }
  })

  win.on('closed', () => {
    petWindows.delete(key)
    forgetContext(win)
    notifyFloatingChange()
  })

  return win
}

function chatWindowKeyFor(agentId: string, desktopKey: string): string {
  return windowKey(agentId, desktopKey)
}

function createChat(agentId: string = MAIN_AGENT_ID, desktopKey: string = SINGLE_DESKTOP): BrowserWindow {
  const key = chatWindowKeyFor(agentId, desktopKey)
  const existing = chatWindows.get(key)
  if (existing && !existing.isDestroyed()) return existing
  const win = new BrowserWindow({
    width: BUBBLE_W,
    height: BUBBLE_H,
    show: false,
    frame: false,
    transparent: true,
    backgroundColor: '#00000000',
    hasShadow: false,
    resizable: false,
    movable: true,
    minimizable: false,
    // 保留原生 zoom 能力；气泡模式下由 applyChatModePolicy 关闭，
    // 主进程也会拒绝气泡窗口的最大化 / 最小化。
    maximizable: true,
    fullscreenable: false,
    skipTaskbar: true,
    acceptFirstMouse: true,
    alwaysOnTop: false,
    roundedCorners: false,
    ...panelWindowOptions(),
    webPreferences: baseWebPreferences()
  })
  disableWindowAnimations(win)
  chatWindows.set(key, win)
  chatModes.set(key, 'bubble')
  chatShown.set(key, false)
  const ctx = normalizeContext({ role: 'chat', agentId, desktopKey })
  rememberContext(win, ctx)

  applyChatPinPolicy(win)
  bindWindowControlState(win)
  void win.loadURL(rendererUrl('/chat'))
  hardenWebContents(win.webContents)

  win.on('close', (e) => {
    if (!quitting) {
      e.preventDefault()
      if (isChatCompact(win)) expandChatForCall(win)
      restoreChatWindowForHide(win)
      win.hide()
      if (chatShown.get(key)) emitChat({ type: 'ui:hidden' }, ctx)
      chatShown.set(key, false)
      presenceManager.closePanel(agentId, presenceDesktopFor(refreshedContext(ctx)))
    }
  })

  win.on('closed', () => {
    const id = windowContextIds.get(win)
    if (id !== undefined) {
      chatCompactStates.delete(id)
      chatBallBounds.delete(id)
      chatCompactDragOffsets.delete(id)
      chatWindowDragOffsets.delete(id)
    }
    chatWindows.delete(key)
    chatModes.delete(key)
    chatShown.delete(key)
    chatResizeStates.delete(windowContextIds.get(win) ?? -1)
    forgetContext(win)
  })

  win.on('moved', () => {
    if (win.isDestroyed() || win.isMaximized() || win.isMinimized() || isChatCompact(win)) return
    const b = win.getBounds()
    const display = screen.getDisplayMatching(b)
    presenceManager.movePanel(agentId, presenceDesktopFor(refreshedContext(ctx)), b.x, b.y, String(display.id))
  })

  // 拖拽窗口边缘（系统缩放）后记住新尺寸。setBounds 的程序化调整也会触发 resize，
  // 但同值写回无副作用；只在完整面板可见时记录，避免把气泡提醒的尺寸存成面板尺寸。
  let resizeTimer: NodeJS.Timeout | undefined
  win.on('resize', () => {
    if (win.isDestroyed()) return
    if (resizeTimer) clearTimeout(resizeTimer)
    resizeTimer = setTimeout(() => {
      if (win.isDestroyed()) return
      if (win.isMaximized() || win.isMinimized()) return
      if (isChatCompact(win)) return
      if (!chatShown.get(key) || chatModes.get(key) !== 'panel') return
      const b = win.getBounds()
      const wa = screen.getDisplayMatching(b).workArea
      const size = clampChatSize({ width: b.width, height: b.height }, 'panel', wa)
      rememberChatSize(ctx, size.width, size.height)
    }, 180)
  })
  win.on('closed', () => {
    if (resizeTimer) clearTimeout(resizeTimer)
  })

  return win
}

function cleanMessagesTarget(target?: MessengerOpenTarget | null): MessengerOpenTarget | null {
  if (!target || typeof target !== 'object') return null
  const out: MessengerOpenTarget = {}
  if (target.view === 'missions' || target.view === 'chats') out.view = target.view
  for (const key of ['conversationId', 'sessionId', 'threadId', 'agentId'] as const) {
    const value = target[key]
    if (typeof value === 'string' && value.trim()) out[key] = value.trim()
  }
  const missionId = target.missionId
  if (typeof missionId === 'string' && missionId.trim()) out.missionId = missionId.trim()
  if (target.newSession === true) out.newSession = true
  return Object.keys(out).length ? out : null
}

/** 把“打开消息中心并定位到…”排给渲染进程；加载完成前后都不会丢。 */
function queueMessagesTarget(target?: MessengerOpenTarget | null): void {
  const clean = cleanMessagesTarget(target)
  if (!clean) return
  // 新的定位目标整体替换旧目标；不要合并旧 threadId + 新 agentId，否则会定位到旧会话。
  pendingMessagesOpen = clean
  if (messagesLoaded && messagesWin && !messagesWin.isDestroyed()) {
    messagesWin.webContents.send('app:event', {
      type: 'messenger:open',
      target: pendingMessagesOpen
    })
  }
}

export function consumePendingMessagesOpen(): MessengerOpenTarget | null {
  const target = pendingMessagesOpen
  pendingMessagesOpen = null
  return target
}

export function consumePendingDocumentOpen(): { path?: string } | null {
  if (pendingDocumentPath === null) return null
  const path = pendingDocumentPath
  pendingDocumentPath = null
  return { path }
}

function presentDocumentsWindow(win: BrowserWindow, focus: boolean): void {
  if (win.isDestroyed()) return
  applyWindowSpacePolicy(win, SINGLE_DESKTOP)
  if (focus) {
    raiseWindowToFront(win)
  } else if (!win.isVisible()) {
    win.showInactive()
    applyWindowSpacePolicy(win, SINGLE_DESKTOP)
  }
}

/**
 * 打开独立文稿阅读器。path 可省略（用户随后在窗口内选文件）；
 * 窗口已存在时切换当前文稿，不重新创建窗口。
 */
export function showDocumentWindow(filePath?: string, focus = true): boolean {
  const cleanPath = typeof filePath === 'string' && filePath.trim() ? filePath.trim() : undefined
  if (documentsWin && !documentsWin.isDestroyed()) {
    if (cleanPath) {
      if (documentsLoaded) {
        documentsWin.webContents.send('app:event', { type: 'documents:open', path: cleanPath })
      } else {
        pendingDocumentPath = cleanPath
      }
    }
    presentDocumentsWindow(documentsWin, focus)
    return true
  }
  if (cleanPath) pendingDocumentPath = cleanPath
  const display = screen.getDisplayNearestPoint(screen.getCursorScreenPoint())
  const wa = display?.workArea ?? screen.getPrimaryDisplay().workArea
  const width = Math.min(1240, Math.max(880, wa.width - 24))
  const height = Math.min(860, Math.max(600, wa.height - 24))
  const win = new BrowserWindow({
    width,
    height,
    x: clamp(Math.round(wa.x + (wa.width - width) / 2), wa.x, wa.x + Math.max(0, wa.width - width)),
    y: clamp(Math.round(wa.y + (wa.height - height) / 2), wa.y, wa.y + Math.max(0, wa.height - height)),
    minWidth: Math.min(920, width),
    minHeight: Math.min(620, height),
    show: false,
    title: '知了 · 文稿',
    titleBarStyle: process.platform === 'darwin' ? 'hiddenInset' : 'default',
    ...(process.platform === 'darwin' ? { trafficLightPosition: { x: 16, y: 18 } } : {}),
    backgroundColor: themeBackground(),
    ...panelWindowOptions(),
    webPreferences: baseWebPreferences()
  })
  disableWindowAnimations(win)
  if (process.platform === 'darwin') {
    win.setAlwaysOnTop(false)
    pinToAllSpaces(win)
  }
  documentsWin = win
  documentsLoaded = false
  void win.loadURL(rendererUrl('/documents'))
  hardenWebContents(win.webContents)
  win.webContents.once('did-finish-load', () => {
    documentsLoaded = true
  })
  win.once('ready-to-show', () => {
    presentDocumentsWindow(win, focus)
    if (process.env['ZHILIAO_SHOT_DIR']) devShot(win, 'documents', 1800)
  })
  win.on('closed', () => {
    forgetContext(win)
    if (documentsWin === win) {
      documentsWin = null
      documentsLoaded = false
      pendingDocumentPath = null
    }
  })
  return true
}

/** 代码窗口启动 / 复用窗口时取一次待打开参数。 */
export function consumePendingCodeOpen(): CodeOpenInput | null {
  const input = pendingCodeOpen
  pendingCodeOpen = null
  return input
}

function presentCodeWindow(win: BrowserWindow, focus: boolean): void {
  if (win.isDestroyed()) return
  applyWindowSpacePolicy(win, SINGLE_DESKTOP)
  if (focus) {
    raiseWindowToFront(win)
  } else if (!win.isVisible()) {
    win.showInactive()
    applyWindowSpacePolicy(win, SINGLE_DESKTOP)
  }
}

/**
 * 打开代码工作台窗口。窗口本身不是权限：真正允许编辑由主进程就绪检查
 * （仓库已信任、权限档案允许、环境可写）决定；这里只负责显示与复用窗口。
 */
export function showCodeWindow(input: CodeOpenInput = {}, focus = true): boolean {
  const next: CodeOpenInput = { ...input, ...(focus ? { focus: true } : { focus: false }) }
  // 代码窗口是所有打开项目的唯一出口：无论来自对话、任务还是窗口内选择，
  // 都把真实目录登记为当前项目并写入最近项目，保证之后可以切回来。
  if (typeof next.root === 'string' && next.root.trim()) {
    try {
      next.root = setCurrentCodeProject(next.root)
    } catch {
      // 目录已不可用时不阻断窗口打开，由窗口内的阻断卡片说明原因。
    }
  }
  if (codeWin && !codeWin.isDestroyed()) {
    if (codeLoaded) {
      codeWin.webContents.send('app:event', { type: 'code:event', event: { type: 'code:open', input: next } })
    } else {
      pendingCodeOpen = next
    }
    presentCodeWindow(codeWin, focus)
    return true
  }
  pendingCodeOpen = next
  const display = screen.getDisplayNearestPoint(screen.getCursorScreenPoint())
  const wa = display?.workArea ?? screen.getPrimaryDisplay().workArea
  const width = Math.min(1500, Math.max(1040, wa.width - 24))
  const height = Math.min(940, Math.max(680, wa.height - 24))
  const win = new BrowserWindow({
    width,
    height,
    x: clamp(Math.round(wa.x + (wa.width - width) / 2), wa.x, wa.x + Math.max(0, wa.width - width)),
    y: clamp(Math.round(wa.y + (wa.height - height) / 2), wa.y, wa.y + Math.max(0, wa.height - height)),
    minWidth: Math.min(1000, width),
    minHeight: Math.min(660, height),
    show: false,
    title: '知了 · 代码',
    titleBarStyle: process.platform === 'darwin' ? 'hiddenInset' : 'default',
    ...(process.platform === 'darwin' ? { trafficLightPosition: { x: 16, y: 18 } } : {}),
    backgroundColor: themeBackground(),
    ...panelWindowOptions(),
    webPreferences: baseWebPreferences()
  })
  disableWindowAnimations(win)
  if (process.platform === 'darwin') {
    win.setAlwaysOnTop(false)
    pinToAllSpaces(win)
  }
  bindWindowControlState(win)
  codeWin = win
  codeLoaded = false
  void win.loadURL(rendererUrl('/code'))
  hardenWebContents(win.webContents)
  win.webContents.once('did-finish-load', () => {
    codeLoaded = true
  })
  win.once('ready-to-show', () => {
    presentCodeWindow(win, focus)
    if (process.env['ZHILIAO_SHOT_DIR']) devShot(win, 'code', 1800)
  })
  win.on('closed', () => {
    forgetContext(win)
    if (codeWin === win) {
      codeWin = null
      codeLoaded = false
      pendingCodeOpen = null
    }
  })
  return true
}

/**
 * 兼容旧入口：协作任务不再单独开窗，统一在消息中心的任务标签里展示。
 * target.missionId 仍可把任务列表定位到指定任务。
 */
export function showMissionsWindow(target?: MissionOpenTarget | null, focus = true): boolean {
  const missionId =
    target && typeof target.missionId === 'string' && target.missionId.trim()
      ? target.missionId.trim()
      : undefined
  return showMessagesWindow(
    { view: 'missions', ...(missionId ? { missionId } : {}) },
    focus
  )
}

function presentMessagesWindow(win: BrowserWindow, focus: boolean): void {
  if (win.isDestroyed()) return
  applyWindowSpacePolicy(win, SINGLE_DESKTOP)
  if (focus) {
    raiseWindowToFront(win)
  } else if (!win.isVisible()) {
    win.showInactive()
    applyWindowSpacePolicy(win, SINGLE_DESKTOP)
  }
}

/**
 * 唯一的消息中心窗口：左侧是会话与群聊，右侧是当前 session 的时间线。
 * 不再为每个 session 创建独立窗口；微信 / Telegram 式的对话切换都发生在这里。
 */
export function showMessagesWindow(target?: MessengerOpenTarget | null, focus = true): boolean {
  const clean = cleanMessagesTarget(target)
  if (clean) queueMessagesTarget(clean)
  if (messagesWin && !messagesWin.isDestroyed()) {
    presentMessagesWindow(messagesWin, focus)
    return true
  }
  const display = screen.getDisplayNearestPoint(screen.getCursorScreenPoint())
  const wa = display?.workArea ?? screen.getPrimaryDisplay().workArea
  const width = Math.min(1080, Math.max(720, wa.width - 24))
  const height = Math.min(740, Math.max(480, wa.height - 24))
  const win = new BrowserWindow({
    width,
    height,
    x: clamp(Math.round(wa.x + (wa.width - width) / 2), wa.x, wa.x + Math.max(0, wa.width - width)),
    y: clamp(Math.round(wa.y + (wa.height - height) / 2), wa.y, wa.y + Math.max(0, wa.height - height)),
    minWidth: Math.min(840, width),
    minHeight: Math.min(560, height),
    show: false,
    title: '知了 · 消息',
    titleBarStyle: process.platform === 'darwin' ? 'hiddenInset' : 'default',
    ...(process.platform === 'darwin' ? { trafficLightPosition: { x: 16, y: 18 } } : {}),
    backgroundColor: themeBackground(),
    ...panelWindowOptions(),
    webPreferences: baseWebPreferences()
  })
  disableWindowAnimations(win)
  if (process.platform === 'darwin') {
    win.setAlwaysOnTop(false)
    pinToAllSpaces(win)
  }
  messagesWin = win
  messagesLoaded = false
  rememberContext(win, normalizeContext({ role: 'messages' }))
  void win.loadURL(rendererUrl('/messages'))
  hardenWebContents(win.webContents)
  win.webContents.once('did-finish-load', () => {
    messagesLoaded = true
  })
  win.once('ready-to-show', () => {
    presentMessagesWindow(win, focus)
    if (process.env['ZHILIAO_SHOT_DIR']) devShot(win, 'messages', 2200)
  })
  win.on('closed', () => {
    forgetContext(win)
    if (messagesWin === win) messagesWin = null
    messagesLoaded = false
    pendingMessagesOpen = null
  })
  return true
}

/** 兼容旧调用：现在“打开智能体会话”统一落到唯一的消息中心窗口。 */
export function showPeerConversationWindow(threadId: string, focus = false): boolean {
  if (!getPeerThread(threadId)) return false
  return showMessagesWindow({ threadId }, focus)
}

function chatWindowForSender(sender: WebContents): BrowserWindow | null {
  for (const win of chatWindows.values()) {
    if (!win.isDestroyed() && win.webContents.id === sender.id) return win
  }
  return null
}

function chatContextKey(win: BrowserWindow): string | null {
  const ctx = contextForWindow(win)
  if (!ctx) return null
  return windowKey(ctx.agentId ?? MAIN_AGENT_ID, windowDesktopFor(ctx))
}

function chatModeForWindow(win: BrowserWindow): ChatMode {
  const key = chatContextKey(win)
  return (key ? chatModes.get(key) : undefined) ?? 'bubble'
}

function clampBallBounds(bounds: Electron.Rectangle): Electron.Rectangle {
  const size = COMPACT_BALL_SIZE
  const wa = screen.getDisplayMatching(bounds).workArea
  return {
    x: clamp(Math.round(bounds.x), wa.x, Math.max(wa.x, wa.x + wa.width - size)),
    y: clamp(Math.round(bounds.y), wa.y, Math.max(wa.y, wa.y + wa.height - size)),
    width: size,
    height: size
  }
}

function initialBallBounds(win: BrowserWindow, fallback: Electron.Rectangle): Electron.Rectangle {
  const id = windowContextIds.get(win)
  const remembered = id !== undefined ? chatBallBounds.get(id) : undefined
  if (remembered) return clampBallBounds(remembered)
  return clampBallBounds(fallback)
}

/** 收起成小圆点期间关掉缩放 / 最大化，窗口才能真的缩到 104×104 */
function applyChatCompactPolicy(win: BrowserWindow): void {
  if (win.isDestroyed()) return
  // Skydive 展开时会锁住缩放；收起 / 展开前先放开，最大化与全屏才能正常退出
  if (chatSkydiveActive.has(win)) win.setResizable(true)
  if (win.isFullScreen()) win.setFullScreen(false)
  if (win.isMaximized()) win.unmaximize()
  win.setMinimumSize(0, 0)
  win.setResizable(false)
  win.setMaximizable(false)
  win.setMinimizable(false)
  win.setFullScreenable(false)
  sendWindowControlState(win)
}

function collapseChatForCall(win: BrowserWindow): { ok: boolean; compact: boolean } {
  if (win.isDestroyed()) return { ok: false, compact: false }
  const id = windowContextIds.get(win)
  if (id === undefined) return { ok: false, compact: false }
  if (chatCompactStates.has(id)) return { ok: true, compact: true }
  if (win.isMinimized()) win.restore()
  const key = chatContextKey(win)
  const prevMode = (key ? chatModes.get(key) : undefined) ?? 'bubble'
  const prevBounds = win.getBounds()
  const wasMaximized = win.isMaximized()
  const wasFullScreen = win.isFullScreen()
  if (chatSkydiveActive.has(win)) win.setResizable(true)
  if (wasFullScreen) win.setFullScreen(false)
  if (wasMaximized) win.unmaximize()
  chatCompactStates.set(id, { prevMode, prevBounds, wasMaximized, wasFullScreen })
  applyChatCompactPolicy(win)
  const ball = initialBallBounds(win, prevBounds)
  chatBallBounds.set(id, ball)
  win.setBounds(ball)
  applyChatPinPolicy(win)
  sendChatCompactEvent(win, true)
  return { ok: true, compact: true }
}

function expandChatForCall(win: BrowserWindow): boolean {
  if (win.isDestroyed()) return false
  const id = windowContextIds.get(win)
  if (id === undefined) return false
  const state = chatCompactStates.get(id)
  if (!state) return false
  chatCompactStates.delete(id)
  applyChatModePolicy(win, state.prevMode)
  win.setBounds(state.prevBounds)
  const skydiveLocked = chatSkydiveActive.has(win)
  if (state.wasMaximized) {
    // 最大化需要窗口短暂恢复可缩放；进入最大化后立刻重新锁住
    if (skydiveLocked) win.setResizable(true)
    win.maximize()
    if (skydiveLocked && !win.isDestroyed()) win.setResizable(false)
  } else if (state.wasFullScreen) {
    if (skydiveLocked) win.setResizable(true)
    win.setFullScreen(true)
    if (skydiveLocked) {
      win.once('enter-full-screen', () => {
        if (!win.isDestroyed() && chatSkydiveActive.has(win)) win.setResizable(false)
      })
    }
  }
  applyChatPinPolicy(win)
  sendChatCompactEvent(win, false)
  return true
}

/**
 * 渲染层开始 / 结束语音（含 Skydive）时调用：通话期间对话窗保持在最前，
 * 结束后回到普通层级；若还处于收起小圆点状态（异常中断），顺手展开回对话窗口。
 */
export function setChatCallActive(sender: WebContents, active: boolean): boolean {
  const win = chatWindowForSender(sender)
  if (!win) return false
  if (active) chatCallActive.add(win)
  else {
    chatCallActive.delete(win)
    // 通话结束一定不能再锁着 Skydive 的尺寸
    const wasSkydive = chatSkydiveActive.delete(win)
    if (isChatCompact(win)) expandChatForCall(win)
    else if (wasSkydive) applyChatModePolicy(win, chatModeForWindow(win))
  }
  applyChatPinPolicy(win)
  return true
}

/** Skydive 收起 / 展开：只允许对话窗口自己调用，由发送方 webContents 校验归属 */
export function setChatCompactForSender(
  sender: WebContents,
  compact: boolean
): { ok: boolean; compact: boolean } {
  const win = chatWindowForSender(sender)
  if (!win) return { ok: false, compact: false }
  if (compact) return collapseChatForCall(win)
  expandChatForCall(win)
  return { ok: true, compact: isChatCompact(win) }
}

/** Skydive 全窗通话层开始 / 结束：期间不提供任何拖拽缩放，只能整体拖动 */
export function setChatSkydiveForSender(sender: WebContents, active: boolean): boolean {
  const win = chatWindowForSender(sender)
  if (!win || win.isDestroyed()) return false
  if (active) chatSkydiveActive.add(win)
  else chatSkydiveActive.delete(win)
  // 小圆点有自己的缩放策略；展开状态按 Skydive 锁定窗口尺寸
  if (!isChatCompact(win)) applyChatModePolicy(win, chatModeForWindow(win))
  return true
}

function moveChatWindowToPointer(
  win: BrowserWindow,
  offset: { x: number; y: number },
  x: number,
  y: number
): void {
  const { width, height } = win.getBounds()
  const wa = screen.getDisplayNearestPoint({ x, y }).workArea
  const nx = clamp(Math.round(x - offset.x), wa.x, Math.max(wa.x, wa.x + wa.width - width))
  const ny = clamp(Math.round(y - offset.y), wa.y, Math.max(wa.y, wa.y + wa.height - height))
  win.setPosition(nx, ny)
}

export function dragChatCompactStart(sender: WebContents, x: number, y: number): void {
  const win = chatWindowForSender(sender)
  if (!win || !isChatCompact(win)) return
  const b = win.getBounds()
  chatCompactDragOffsets.set(sender.id, { x: x - b.x, y: y - b.y })
}

export function dragChatCompactMove(sender: WebContents, x: number, y: number): void {
  const win = chatWindowForSender(sender)
  const offset = chatCompactDragOffsets.get(sender.id)
  if (!win || !offset || !isChatCompact(win)) return
  moveChatWindowToPointer(win, offset, x, y)
}

export function dragChatCompactEnd(sender: WebContents): void {
  chatCompactDragOffsets.delete(sender.id)
  const win = chatWindowForSender(sender)
  if (!win || !isChatCompact(win)) return
  const id = windowContextIds.get(win)
  if (id !== undefined) chatBallBounds.set(id, win.getBounds())
}

export function dragChatWindowStart(sender: WebContents, x: number, y: number): void {
  const win = chatWindowForSender(sender)
  if (
    !win ||
    win.isDestroyed() ||
    !chatSkydiveActive.has(win) ||
    isChatCompact(win) ||
    win.isMaximized() ||
    win.isFullScreen() ||
    win.isMinimized()
  ) {
    return
  }
  const b = win.getBounds()
  chatWindowDragOffsets.set(sender.id, { x: x - b.x, y: y - b.y })
}

export function dragChatWindowMove(sender: WebContents, x: number, y: number): void {
  const win = chatWindowForSender(sender)
  const offset = chatWindowDragOffsets.get(sender.id)
  if (
    !win ||
    win.isDestroyed() ||
    !offset ||
    !chatSkydiveActive.has(win) ||
    isChatCompact(win) ||
    win.isMaximized() ||
    win.isFullScreen()
  ) {
    return
  }
  moveChatWindowToPointer(win, offset, x, y)
}

export function dragChatWindowEnd(sender: WebContents): void {
  chatWindowDragOffsets.delete(sender.id)
}

function windowControlStateFor(win: BrowserWindow): WindowControlState {
  return {
    maximized: win.isMaximized(),
    fullscreen: win.isFullScreen(),
    minimizable: win.isMinimizable(),
    maximizable: win.isMaximizable()
  }
}

function sendWindowControlState(win: BrowserWindow): void {
  if (win.isDestroyed()) return
  try {
    win.webContents.send('app:event', {
      type: 'window:state',
      state: windowControlStateFor(win)
    } satisfies AppEvent)
  } catch {
    /* 渲染层尚未就绪或已销毁，挂载后会主动查询一次 */
  }
}

/** 原生最大化、还原、进出全屏和最小化都会改变标题栏按钮，统一通知渲染层 */
function bindWindowControlState(win: BrowserWindow): void {
  const notify = (): void => sendWindowControlState(win)
  win.on('maximize', notify)
  win.on('unmaximize', notify)
  win.on('enter-full-screen', notify)
  win.on('leave-full-screen', notify)
  win.on('minimize', notify)
  win.on('restore', notify)
}

function controlWindowForSender(
  sender: WebContents
): { win: BrowserWindow; kind: 'chat' | 'code' } | null {
  const chat = chatWindowForSender(sender)
  if (chat) return isChatCompact(chat) ? null : { win: chat, kind: 'chat' }
  if (codeWin && !codeWin.isDestroyed() && codeWin.webContents.id === sender.id) {
    return { win: codeWin, kind: 'code' }
  }
  return null
}

/** 当前发送方窗口的原生窗口能力；气泡模式、其它设置 / 消息窗口不在可控范围内 */
export function windowControlStateForSender(sender: WebContents): WindowControlState | null {
  const target = controlWindowForSender(sender)
  if (!target) return null
  if (target.kind === 'chat') {
    const ctx = contextForWindow(target.win)
    if (!ctx) return null
    const key = windowKey(ctx.agentId ?? MAIN_AGENT_ID, windowDesktopFor(ctx))
    if (chatModes.get(key) !== 'panel') return null
  }
  return windowControlStateFor(target.win)
}

/** 标题栏最小化：沿用系统最小化，聊天面板之后可从托盘 / 输入框重新唤回 */
export function minimizeWindowForSender(sender: WebContents): WindowControlResult {
  const target = controlWindowForSender(sender)
  if (!target) return { ok: false }
  if (target.kind === 'chat') {
    const ctx = contextForWindow(target.win)
    if (!ctx) return { ok: false }
    const key = windowKey(ctx.agentId ?? MAIN_AGENT_ID, windowDesktopFor(ctx))
    if (chatModes.get(key) !== 'panel') return { ok: false }
  }
  if (!target.win.isMinimizable()) return { ok: false }
  if (!target.win.isMinimized()) target.win.minimize()
  return { ok: true, state: windowControlStateFor(target.win) }
}

/**
 * 标题栏最大化按钮：调用 Electron 原生 maximize / unmaximize。
 * 与系统双击标题栏一致，是「最大化到工作区」而不是进入全屏 Space。
 */
export function toggleWindowMaximizeForSender(sender: WebContents): WindowControlResult {
  const target = controlWindowForSender(sender)
  if (!target) return { ok: false }
  if (target.kind === 'chat') {
    const ctx = contextForWindow(target.win)
    if (!ctx) return { ok: false }
    const key = windowKey(ctx.agentId ?? MAIN_AGENT_ID, windowDesktopFor(ctx))
    if (chatModes.get(key) !== 'panel') return { ok: false }
  }
  // 无边框 / 透明面板在 macOS 上不会报告 traffic light 的 maximizable 状态，
  // 但 zoom 仍然可用；是否处于完整面板已经由上面的模式检查决定。
  if (target.kind === 'code' && !target.win.isMaximizable()) return { ok: false }
  if (target.win.isFullScreen()) {
    // 代码窗口原生绿灯进入全屏后，再点自绘最大化按钮先退出全屏。
    target.win.setFullScreen(false)
  } else if (target.win.isMaximized()) {
    target.win.unmaximize()
  } else {
    target.win.maximize()
  }
  return { ok: true, state: windowControlStateFor(target.win) }
}

/** 关闭 / 隐藏前恢复成普通窗口，避免下次打开沿用最大化的 bounds 或停在最小化状态 */
function restoreChatWindowForHide(win: BrowserWindow): void {
  if (win.isDestroyed()) return
  try {
    if (win.isFullScreen()) win.setFullScreen(false)
    if (win.isMinimized()) win.restore()
    if (win.isMaximized()) win.unmaximize()
  } catch {
    /* 窗口正在销毁 */
  }
}

const CHAT_RESIZE_EDGES: readonly ChatResizeEdge[] = ['n', 's', 'e', 'w', 'ne', 'nw', 'se', 'sw']

function normalizeChatResizeEdge(edge: unknown): ChatResizeEdge {
  return typeof edge === 'string' && (CHAT_RESIZE_EDGES as readonly string[]).includes(edge)
    ? (edge as ChatResizeEdge)
    : 'se'
}

/** 渲染层边 / 角手柄按下：记下起始 bounds 与方向，后续按屏幕坐标增量缩放 */
export function startChatResize(sender: WebContents, edge: ChatResizeEdge = 'se'): boolean {
  const win = chatWindowForSender(sender)
  if (!win) return false
  const ctx = contextForWindow(win)
  if (!ctx) return false
  const key = windowKey(ctx.agentId ?? MAIN_AGENT_ID, windowDesktopFor(ctx))
  if (chatModes.get(key) !== 'panel') return false
  if (win.isMaximized() || win.isMinimized()) return false
  chatResizeStates.set(sender.id, {
    win,
    start: win.getBounds(),
    edge: normalizeChatResizeEdge(edge)
  })
  return true
}

/**
 * 根据起始 bounds 与拖拽方向计算新 bounds：抓住的边跟着指针走，对边不动；
 * 宽高限制在面板最小值与当前屏幕工作区之间。
 */
export function resizeChatBounds(
  start: Electron.Rectangle,
  edge: ChatResizeEdge,
  dx: number,
  dy: number,
  wa: Electron.Rectangle
): Electron.Rectangle {
  const margin = 8
  const widthLimit = Math.max(PANEL_MIN_W, wa.width - margin * 2)
  const heightLimit = Math.max(PANEL_MIN_H, wa.height - margin * 2)
  let { x, y, width, height } = start
  if (edge.includes('e')) {
    const maxWidth = Math.min(
      widthLimit,
      Math.max(PANEL_MIN_W, wa.x + wa.width - margin - start.x)
    )
    width = Math.round(clamp(start.width + dx, PANEL_MIN_W, maxWidth))
  } else if (edge.includes('w')) {
    const maxWidth = Math.min(
      widthLimit,
      Math.max(PANEL_MIN_W, start.x + start.width - (wa.x + margin))
    )
    width = Math.round(clamp(start.width - dx, PANEL_MIN_W, maxWidth))
    x = start.x + start.width - width
  }
  if (edge.includes('s')) {
    const maxHeight = Math.min(
      heightLimit,
      Math.max(PANEL_MIN_H, wa.y + wa.height - margin - start.y)
    )
    height = Math.round(clamp(start.height + dy, PANEL_MIN_H, maxHeight))
  } else if (edge.includes('n')) {
    const maxHeight = Math.min(
      heightLimit,
      Math.max(PANEL_MIN_H, start.y + start.height - (wa.y + margin))
    )
    height = Math.round(clamp(start.height - dy, PANEL_MIN_H, maxHeight))
    y = start.y + start.height - height
  }
  // 起始 bounds 正常都在工作区内；兜底避免损坏的坐标把窗口拖出屏幕。
  x = clamp(x, wa.x + margin, Math.max(wa.x + margin, wa.x + wa.width - margin - width))
  y = clamp(y, wa.y + margin, Math.max(wa.y + margin, wa.y + wa.height - margin - height))
  return { x, y, width, height }
}

/** 拖拽缩放中：按方向更新 bounds，并限制在当前屏幕工作区内 */
export function dragChatResize(sender: WebContents, dx: number, dy: number): void {
  const state = chatResizeStates.get(sender.id)
  if (!state || state.win.isDestroyed()) return
  const wa = screen.getDisplayMatching(state.start).workArea
  state.win.setBounds(resizeChatBounds(state.start, state.edge, dx, dy, wa))
}

/** 拖拽缩放结束：把最终尺寸写入 presence，下次打开仍保持 */
export function endChatResize(sender: WebContents): void {
  const state = chatResizeStates.get(sender.id)
  chatResizeStates.delete(sender.id)
  if (!state || state.win.isDestroyed()) return
  if (state.win.isMaximized()) return
  const ctx = contextForWindow(state.win)
  if (!ctx) return
  const b = state.win.getBounds()
  const wa = screen.getDisplayMatching(b).workArea
  const size = clampChatSize({ width: b.width, height: b.height }, 'panel', wa)
  rememberChatSize(ctx, size.width, size.height)
}

function computeChatBounds(
  anchor: BrowserWindow | null | undefined,
  mode: ChatMode,
  fallbackDesktopKey: string,
  size?: ChatSize
): Electron.Rectangle {
  const display = anchor && !anchor.isDestroyed()
    ? screen.getDisplayMatching(anchor.getBounds())
    : displayForDesktopKey(fallbackDesktopKey) ?? screen.getPrimaryDisplay()
  const wa = display.workArea
  const { width, height } = clampChatSize(
    size ?? (mode === 'panel' ? { width: PANEL_W, height: PANEL_H } : { width: BUBBLE_W, height: BUBBLE_H }),
    mode,
    wa
  )
  const anchorBounds = anchor && !anchor.isDestroyed()
    ? anchor.getBounds()
    : { x: wa.x + wa.width - width - 20, y: wa.y + 20, width: 0, height: 0 }
  const gap = 12
  let x = anchorBounds.x + anchorBounds.width + gap
  if (x + width > wa.x + wa.width - 8) x = anchorBounds.x - width - gap
  x = clamp(x, wa.x + 8, wa.x + wa.width - width - 8)
  const y = clamp(
    Math.round(anchorBounds.y + anchorBounds.height / 2 - height / 2),
    wa.y + 8,
    wa.y + wa.height - height - 8
  )
  return { x, y, width, height }
}

function clampChatSize(size: ChatSize, mode: ChatMode, wa: Electron.Rectangle): ChatSize {
  if (mode === 'bubble') {
    return { width: Math.min(size.width, Math.max(200, wa.width - 16)), height: Math.min(size.height, Math.max(200, wa.height - 16)) }
  }
  const maxWidth = Math.max(PANEL_MIN_W, wa.width - 16)
  const maxHeight = Math.max(PANEL_MIN_H, wa.height - 16)
  return {
    width: clamp(Math.round(size.width), PANEL_MIN_W, maxWidth),
    height: clamp(Math.round(size.height), PANEL_MIN_H, maxHeight)
  }
}

/** 完整面板记住用户拖拽后的尺寸；气泡提醒保持固定尺寸 */
function chatSizeFor(ctx: WindowContext, mode: ChatMode): ChatSize {
  if (mode === 'bubble') return { width: BUBBLE_W, height: BUBBLE_H }
  // 单智能体 / 所有桌面一致时只有一个全局聊天窗口（跨 Space 共用），尺寸也必须是全局的，
  // 否则换个 Space 或重启后就回到默认大小。所有桌面分别显示时才按「身份 + 桌面」记。
  if (windowDesktopFor(ctx) === SINGLE_DESKTOP) {
    const global = getSettings().chatPanelSize
    if (
      global &&
      typeof global.width === 'number' &&
      typeof global.height === 'number' &&
      Number.isFinite(global.width) &&
      Number.isFinite(global.height) &&
      global.width > 0 &&
      global.height > 0
    ) {
      return { width: global.width, height: global.height }
    }
  }
  const panel = presenceManager.panelState(ctx.agentId ?? MAIN_AGENT_ID, presenceDesktopFor(ctx))
  if (panel && typeof panel.width === 'number' && typeof panel.height === 'number') {
    return { width: panel.width, height: panel.height }
  }
  return { width: PANEL_W, height: PANEL_H }
}

/** 记住拖拽后的面板大小；同步模式写全局设置，多桌面模式写对应桌面的 presence */
function rememberChatSize(ctx: WindowContext, width: number, height: number): void {
  const size = { width, height }
  if (windowDesktopFor(ctx) === SINGLE_DESKTOP) {
    setSettings({ chatPanelSize: size })
  }
  presenceManager.setPanelSize(
    ctx.agentId ?? MAIN_AGENT_ID,
    presenceDesktopFor(refreshedContext(ctx)),
    width,
    height
  )
}

/** 完整面板允许从窗口边缘 / 右下角拖拽缩放；气泡提醒不能缩放 */
function applyChatModePolicy(win: BrowserWindow, mode: ChatMode): void {
  if (win.isDestroyed()) return
  if (mode === 'panel') {
    win.setResizable(!chatSkydiveActive.has(win))
    win.setMinimumSize(PANEL_MIN_W, PANEL_MIN_H)
    // 原生最大化 / 最小化只在完整面板启用；双击标题栏由系统按同样能力处理。
    win.setMinimizable(true)
    win.setMaximizable(true)
    // macOS 的 frameless 面板即使可缩放，也必须开启 fullscreenable 才会响应标题栏双击缩放；
    // 面板没有交通灯，最大化按钮仍只调用 maximize()，不会进入全屏 Space。
    win.setFullScreenable(true)
  } else {
    if (win.isMaximized()) win.unmaximize()
    if (win.isFullScreen()) win.setFullScreen(false)
    // 先把下限放开，再关掉缩放，否则气泡模式无法 setBounds 到较小的尺寸
    win.setMinimumSize(0, 0)
    win.setResizable(false)
    win.setMaximizable(false)
    win.setMinimizable(false)
    win.setFullScreenable(false)
  }
  sendWindowControlState(win)
}

function positionChatFor(win: BrowserWindow, mode: ChatMode, anchor?: BrowserWindow | null): void {
  if (win.isDestroyed()) return
  if (win.isMaximized() || win.isFullScreen() || win.isMinimized() || isChatCompact(win)) return
  const ctx = contextForWindow(win)
  if (!ctx) return
  const pet = anchor ?? petWindows.get(windowKey(ctx.agentId ?? MAIN_AGENT_ID, windowDesktopFor(ctx)))
  const bounds = computeChatBounds(pet, mode, presenceDesktopFor(ctx), chatSizeFor(ctx, mode))
  win.setBounds(bounds)
}

function showChatForContext(context: WindowContext, mode: ChatMode): void {
  const ctx = refreshedContext(context)
  const agentId = ctx.agentId ?? MAIN_AGENT_ID
  const desktopKey = windowDesktopFor(ctx)
  // 已隐藏的身份不能再被旧窗口上下文（残留窗口的点击、过期 IPC）重新弹出对话窗 / 宠物窗
  if (!shouldShowPet(ctx, desktopKey, agentId)) return
  const pet = createPet(agentId, desktopKey)
  const chat = createChat(agentId, desktopKey)
  const key = windowKey(agentId, desktopKey)
  // 点击宠物 / 托盘重新展开时，先从小圆点恢复原来的窗口尺寸与模式，再按本次请求显示。
  if (isChatCompact(chat)) expandChatForCall(chat)
  const previousMode = chatModes.get(key)
  const wasVisible = chat.isVisible() && chatShown.get(key) === true
  if (chat.isMinimized()) chat.restore()
  if (chat.isMaximized() && (mode === 'bubble' || previousMode !== 'panel')) chat.unmaximize()
  chatModes.set(key, mode)
  // 已经是最大化 / 全屏时只更新模式与显示状态，不能再用普通面板尺寸 setBounds，
  // 否则会打断原生 zoom，并把工作区大小误记成用户拖出来的面板大小。
  const keepNativeBounds = chat.isMaximized() || chat.isFullScreen()
  const bounds = keepNativeBounds
    ? chat.getBounds()
    : computeChatBounds(pet, mode, presenceDesktopFor(ctx), chatSizeFor(ctx, mode))
  applyChatModePolicy(chat, mode)
  if (!keepNativeBounds) chat.setBounds(bounds)
  if (mode === 'panel') {
    chat.show()
    chat.focus()
    presenceManager.setCurrent(agentId, presenceDesktopFor(ctx))
    refreshTrayIcon()
  } else {
    chat.showInactive()
  }
  applyWindowSpacePolicy(chat, desktopKey)
  chatShown.set(key, true)
  if (!keepNativeBounds) {
    presenceManager.openPanel(agentId, presenceDesktopFor(ctx), {
      x: bounds.x,
      y: bounds.y,
      ...(mode === 'panel' ? { width: bounds.width, height: bounds.height } : {})
    })
  }
  emitChat({ type: 'ui:mode', mode }, ctx)
  if (mode === 'panel' && (!wasVisible || previousMode !== 'panel')) {
    // 展开 / 重新显示完整面板后，主进程的 focus 可能仍停在关闭按钮上；
    // 通知渲染进程把输入框接回焦点（否则只能点一下输入框或改用语音）。
    emitChat({ type: 'ui:focus-composer' }, ctx)
  }
  if (process.env['ZHILIAO_SHOT_DIR']) devShot(chat, `chat-${mode}`, 1200)
}

export function showChat(mode: ChatMode): void {
  const ctx = currentContext()
  if (!ctx) return
  showChatForContext(ctx, mode)
}

export function showChatFor(context: WindowContext, mode: ChatMode): void {
  showChatForContext(context, mode)
}

function hideChatForContext(context: WindowContext): void {
  const ctx = refreshedContext(context)
  const agentId = ctx.agentId ?? MAIN_AGENT_ID
  const key = windowKey(agentId, windowDesktopFor(ctx))
  const chat = chatWindows.get(key)
  if (!chat || chat.isDestroyed()) return
  if (isChatCompact(chat)) expandChatForCall(chat)
  restoreChatWindowForHide(chat)
  chat.hide()
  chatShown.set(key, false)
  presenceManager.closePanel(agentId, presenceDesktopFor(ctx))
  emitChat({ type: 'ui:hidden' }, ctx)
}

export function hideChat(context?: WindowContext | null): void {
  if (context?.agentId) {
    hideChatForContext(context)
    return
  }
  const active = currentContext()
  if (active) {
    hideChatForContext(active)
    return
  }
  for (const [key, win] of chatWindows) {
    if (!win.isDestroyed()) {
      if (isChatCompact(win)) expandChatForCall(win)
      restoreChatWindowForHide(win)
      win.hide()
    }
    chatShown.set(key, false)
    const ctx = contextForWindow(win)
    if (ctx) presenceManager.closePanel(ctx.agentId ?? MAIN_AGENT_ID, presenceDesktopFor(ctx))
  }
}

export function hideChatFor(context: WindowContext): void {
  hideChatForContext(context)
}

export function togglePanel(): void {
  const ctx = currentContext()
  if (!ctx) return
  togglePanelForContext(ctx)
}

export function togglePanelFor(context: WindowContext): void {
  togglePanelForContext(context)
}

function togglePanelForContext(context: WindowContext): void {
  const ctx = refreshedContext(context)
  const agentId = ctx.agentId ?? MAIN_AGENT_ID
  const key = windowKey(agentId, windowDesktopFor(ctx))
  const chat = chatWindows.get(key)
  // 面板被系统最小化后仍会保留 chatShown，但托盘 / 输入框再次唤出时应恢复它，
  // 而不是误判为「已打开」再隐藏一次。
  if (
    chatShown.get(key) &&
    chatModes.get(key) === 'panel' &&
    !(chat && !chat.isDestroyed() && (chat.isMinimized() || isChatCompact(chat)))
  ) {
    hideChatForContext(ctx)
  } else {
    showChatForContext(ctx, 'panel')
  }
}

export function closeAgentWindows(agentId: string): void {
  for (const [key, win] of [...petWindows]) {
    const ctx = contextForWindow(win)
    if (ctx?.agentId !== agentId) continue
    petWindows.delete(key)
    if (!win.isDestroyed()) win.destroy()
  }
  for (const [key, win] of [...chatWindows]) {
    const ctx = contextForWindow(win)
    if (ctx?.agentId !== agentId) continue
    chatWindows.delete(key)
    chatModes.delete(key)
    chatShown.delete(key)
    if (!win.isDestroyed()) win.destroy()
  }
}

export function hideAgentWindows(agentId: string, desktopKey?: string): void {
  for (const [key, win] of petWindows) {
    const ctx = contextForWindow(win)
    if (!ctx || ctx.agentId !== agentId) continue
    if (
      desktopKey &&
      !isSynchronizedVisibility(presenceManager.mode) &&
      winKeyDesktop(key) !== desktopKey
    )
      continue
    if (!win.isDestroyed()) win.hide()
  }
  for (const [key, win] of chatWindows) {
    const ctx = contextForWindow(win)
    if (!ctx || ctx.agentId !== agentId) continue
    if (
      desktopKey &&
      !isSynchronizedVisibility(presenceManager.mode) &&
      winKeyDesktop(key) !== desktopKey
    )
      continue
    if (!win.isDestroyed()) win.hide()
    chatShown.set(key, false)
  }
}

function winKeyDesktop(key: string): string {
  return key.slice(0, key.lastIndexOf('|'))
}

/** 按 presence 状态调和每只宠物与每个对话浮层；不销毁身份/布局 */
export function reconcileWindows(): void {
  const mode = presenceManager.mode
  const desiredPets = new Map<string, { agentId: string; desktopKey: string }>()
  const desiredChats = new Map<string, { context: WindowContext; open: boolean }>()

  if (mode === 'single') {
    const active = presenceManager.activeAgentIds()
    if (active.includes(MAIN_AGENT_ID)) {
      const desktopKey = SINGLE_DESKTOP
      desiredPets.set(windowKey(MAIN_AGENT_ID, desktopKey), { agentId: MAIN_AGENT_ID, desktopKey })
      const slot = presenceDesktopFor(normalizeContext({ role: 'chat', agentId: MAIN_AGENT_ID }))
      const panel = presenceManager.panelState(MAIN_AGENT_ID, slot)
      desiredChats.set(windowKey(MAIN_AGENT_ID, desktopKey), {
        context: normalizeContext({ role: 'chat', agentId: MAIN_AGENT_ID, desktopKey }),
        open: panel?.open === true
      })
    }
  } else if (mode === 'multi-sync') {
    // 所有桌面一致模式使用同一组全局窗口并固定到所有 Space：
    // 切换 Space 时不需要隐藏 / 重建窗口，也不会留下上一个桌面的宠物残影。
    for (const agentId of presenceManager.activeAgentIds()) {
      desiredPets.set(windowKey(agentId, SINGLE_DESKTOP), { agentId, desktopKey: SINGLE_DESKTOP })
      const panel = presenceManager.panelState(agentId, SINGLE_DESKTOP)
      desiredChats.set(windowKey(agentId, SINGLE_DESKTOP), {
        context: normalizeContext({ role: 'chat', agentId, desktopKey: SINGLE_DESKTOP }),
        open: panel?.open === true
      })
    }
  } else {
    const active = activeDesktopKeys()
    const known = knownDesktopKeys()
    // 只有能真正把窗口绑定到单个 Space 时，才提前为所有已知桌面准备好宠物窗口；
    // 没有绑定能力时仍按活动桌面显示 / 隐藏，避免固定到所有 Space 的窗口同时出现。
    const bindAllSpaces =
      isSpaceWindowBindingAvailable() &&
      known.length > 0 &&
      known.every((key) => key.startsWith('space:'))
    const petDesktops = bindAllSpaces ? known : active
    for (const desktopKey of petDesktops) {
      if (!desktopKey || desktopKey === '__known__') continue
      const d = presenceManager.effectiveDesktop(desktopKey)
      for (const agentId of d.visibleAgentIds) {
        desiredPets.set(windowKey(agentId, desktopKey), { agentId, desktopKey })
      }
    }
    for (const desktopKey of active) {
      if (!desktopKey || desktopKey === '__known__') continue
      const d = presenceManager.effectiveDesktop(desktopKey)
      for (const agentId of d.visibleAgentIds) {
        const panel = d.panels[agentId]
        desiredChats.set(windowKey(agentId, desktopKey), {
          context: normalizeContext({ role: 'chat', agentId, desktopKey }),
          open: panel?.open === true
        })
      }
    }
  }

  for (const [key, win] of petWindows) {
    if (desiredPets.has(key)) continue
    if (!win.isDestroyed() && win.isVisible()) win.hide()
    const ctx = contextForWindow(win)
    if (ctx) {
      const chat = chatWindows.get(key)
      if (chat && !chat.isDestroyed()) chat.hide()
      chatShown.set(key, false)
    }
  }

  for (const info of desiredPets.values()) {
    const win = createPet(info.agentId, info.desktopKey)
    if (!win.isVisible() && shouldShowPet(normalizeContext({ role: 'pet', agentId: info.agentId, desktopKey: info.desktopKey }), info.desktopKey, info.agentId)) {
      win.showInactive()
      applyWindowSpacePolicy(win, info.desktopKey)
    }
  }

  for (const [key, info] of desiredChats) {
    if (info.open) {
      showChatForContext(info.context, chatModes.get(key) ?? 'bubble')
    } else {
      const chat = chatWindows.get(key)
      if (chat && !chat.isDestroyed()) chat.hide()
      chatShown.set(key, false)
      const ctx = contextForWindow(chat ?? null)
      if (ctx) presenceManager.closePanel(ctx.agentId ?? MAIN_AGENT_ID, presenceDesktopFor(ctx))
    }
  }
  for (const [key, win] of chatWindows) {
    if (!desiredChats.has(key)) {
      if (!win.isDestroyed()) win.hide()
      chatShown.set(key, false)
    }
  }

  // 拔掉显示器 / 桌面消失后清理属于已不存在桌面的隐藏窗口，避免留下孤儿宠物 / 浮层
  if (mode === 'multi') {
    const known = new Set(presenceManager.knownDesktopKeys())
    for (const [key, win] of [...petWindows]) {
      if (known.has(winKeyDesktop(key))) continue
      petWindows.delete(key)
      forgetContext(win)
      if (!win.isDestroyed()) win.destroy()
    }
    for (const [key, win] of [...chatWindows]) {
      if (known.has(winKeyDesktop(key))) continue
      chatWindows.delete(key)
      chatModes.delete(key)
      chatShown.delete(key)
      forgetContext(win)
      if (!win.isDestroyed()) win.destroy()
    }
  }
  notifyFloatingChange()
}

export function applyOrbSize(): void {
  const s = getSettings()
  for (const win of petWindows.values()) {
    if (win.isDestroyed()) continue
    const b = win.getBounds()
    const wa = screen.getDisplayMatching(b).workArea
    win.setBounds({
      x: clamp(b.x, wa.x, wa.x + wa.width - s.orbSize),
      y: clamp(b.y, wa.y, wa.y + wa.height - s.orbSize),
      width: s.orbSize,
      height: s.orbSize
    })
    for (const chatWin of chatWindows.values()) {
      const ctx = contextForWindow(chatWin)
      if (ctx && ctx.agentId) positionChatFor(chatWin, chatModes.get(windowKey(ctx.agentId, windowDesktopFor(ctx))) ?? 'bubble', win)
    }
  }
  if (greetingWin && !greetingWin.isDestroyed()) {
    greetingWin.setBounds(greetingBounds(s.greeting.position))
  }
}

export function applyTopLevel(): void {
  const s = getSettings()
  for (const win of petWindows.values()) {
    if (win.isDestroyed()) continue
    win.setAlwaysOnTop(true, s.topLevel)
    const ctx = contextForWindow(win)
    applyWindowSpacePolicy(win, ctx?.desktopKey ?? SINGLE_DESKTOP)
  }
  for (const win of chatWindows.values()) {
    if (win.isDestroyed()) continue
    win.setAlwaysOnTop(chatShouldStayOnTop(win), s.topLevel)
    const ctx = contextForWindow(win)
    applyWindowSpacePolicy(win, ctx?.desktopKey ?? SINGLE_DESKTOP)
  }
  if (greetingWin && !greetingWin.isDestroyed()) {
    greetingWin.setAlwaysOnTop(true, s.topLevel)
    applyWindowSpacePolicy(greetingWin, targetDesktopKey())
  }
}

/** 截图 / 录屏 / 自动化前隐藏本应用所有宠物、浮层与调用方处理舞台 */
export function hideAllFloatingForCapture(): () => void {
  const restoreExtra = [...captureHideHooks].map((hide) => hide())
  const shownPets: BrowserWindow[] = []
  const shownChats: Array<{ key: string; win: BrowserWindow }> = []
  const greetingWasVisible = Boolean(
    greetingWin && !greetingWin.isDestroyed() && greetingWin.isVisible()
  )
  const messagesWasVisible = Boolean(
    messagesWin && !messagesWin.isDestroyed() && messagesWin.isVisible()
  )
  for (const win of petWindows.values()) {
    if (!win.isDestroyed() && win.isVisible()) {
      shownPets.push(win)
      win.hide()
    }
  }
  for (const [key, win] of chatWindows) {
    if (!win.isDestroyed() && chatShown.get(key) && win.isVisible()) {
      shownChats.push({ key, win })
      win.hide()
    }
  }
  if (messagesWasVisible && messagesWin && !messagesWin.isDestroyed()) messagesWin.hide()
  if (greetingWasVisible && greetingWin && !greetingWin.isDestroyed()) greetingWin.hide()
  return () => {
    for (const win of shownPets) {
      if (win.isDestroyed()) continue
      const ctx = contextForWindow(win)
      // 截图期间用户可能已经把这只宠物隐藏了：恢复时再按 presence 确认一次
      if (ctx && !shouldShowPet(ctx, ctx.desktopKey ?? SINGLE_DESKTOP, ctx.agentId ?? MAIN_AGENT_ID)) {
        continue
      }
      win.showInactive()
      applyWindowSpacePolicy(win, ctx?.desktopKey ?? SINGLE_DESKTOP)
    }
    for (const { key, win } of shownChats) {
      if (win.isDestroyed() || !chatShown.get(key)) continue
      const ctx = contextForWindow(win)
      if (ctx && !shouldShowPet(ctx, ctx.desktopKey ?? SINGLE_DESKTOP, ctx.agentId ?? MAIN_AGENT_ID)) {
        continue
      }
      win.showInactive()
      applyWindowSpacePolicy(win, ctx?.desktopKey ?? SINGLE_DESKTOP)
    }
    if (messagesWasVisible && messagesWin && !messagesWin.isDestroyed()) {
      messagesWin.showInactive()
      applyWindowSpacePolicy(messagesWin, SINGLE_DESKTOP)
    }
    if (greetingWasVisible && greetingWin && !greetingWin.isDestroyed()) {
      greetingWin.showInactive()
      applyWindowSpacePolicy(greetingWin, targetDesktopKey())
    }
    for (const restore of restoreExtra) restore()
  }
}

/**
 * 从托盘 / 菜单栏这类非激活入口唤起的窗口：打开时必须先在最前面，否则用户找不到。
 * macOS 不激活应用（激活会把当前桌面切走），只把窗口临时提到同级最前，失焦后恢复普通层级。
 */
function raiseWindowToFront(win: BrowserWindow): void {
  if (win.isDestroyed()) return
  if (process.platform !== 'darwin') {
    // macOS 上激活应用会把当前桌面切走（面板窗口本来就是非激活面板），只用层级把窗口提到最前
    try {
      app.focus({ steal: true })
    } catch {
      /* 某些平台不支持 steal */
    }
  }
  if (win.isMinimized()) win.restore()
  try {
    win.setAlwaysOnTop(true, getSettings().topLevel)
  } catch {
    /* ignore */
  }
  win.show()
  win.focus()
  win.moveTop()
  if (process.platform === 'darwin') {
    // 只在打开 / 唤起的当下浮到最前；失去焦点后恢复普通窗口，不常驻置顶
    win.once('blur', () => {
      if (!win.isDestroyed()) {
        try {
          win.setAlwaysOnTop(false)
        } catch {
          /* ignore */
        }
      }
    })
  }
}

export function openSettings(target?: SettingsTarget): void {
  const safeTarget = normalizeSettingsTarget(target)
  if (settingsWin && !settingsWin.isDestroyed()) {
    raiseWindowToFront(settingsWin)
    if (safeTarget) {
      // 窗口可能还在加载，先把 target 暂存；渲染进程挂载时会取走并清空
      pendingSettingsTarget = safeTarget
      sendSettingsTarget(settingsWin, safeTarget)
    }
    return
  }
  pendingSettingsTarget = safeTarget ?? null
  const win = new BrowserWindow({
    width: 840,
    height: 820,
    minWidth: 720,
    minHeight: 600,
    title: '知了 · 设置',
    show: false,
    titleBarStyle: 'hiddenInset',
    trafficLightPosition: { x: 14, y: 16 },
    backgroundColor: themeBackground(),
    ...panelWindowOptions(),
    webPreferences: baseWebPreferences()
  })
  disableWindowAnimations(win)
  if (process.platform === 'darwin') {
    win.setAlwaysOnTop(false)
    pinToAllSpaces(win)
  }
  rememberContext(win, normalizeContext({ role: 'settings' }))
  void win.loadURL(rendererUrl('/settings'))
  hardenWebContents(win.webContents)
  settingsWin = win
  win.once('ready-to-show', () => {
    raiseWindowToFront(win)
    if (process.env['ZHILIAO_SHOT_DIR']) devShot(win, 'settings', 2600)
  })
  win.webContents.once('did-finish-load', () => {
    if (pendingSettingsTarget) sendSettingsTarget(win, pendingSettingsTarget)
  })
  win.on('closed', () => {
    forgetContext(win)
    settingsWin = null
    pendingSettingsTarget = null
  })
}

function aboutHtml(): string {
  const version = app.getVersion()
  return `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; style-src 'unsafe-inline'">
<title>关于知了</title>
<style>
html, body { margin: 0; height: 100%; }
body {
  position: relative;
  background: radial-gradient(circle at 50% 10%, #27323c 0, #15161b 62%);
  color: #ececf1;
  font-family: -apple-system, BlinkMacSystemFont, 'PingFang SC', 'Hiragino Sans GB', sans-serif;
  display: flex;
  flex-direction: column;
  align-items: center;
  padding: 58px 28px 22px;
  box-sizing: border-box;
  user-select: none;
  -webkit-user-select: none;
}
.drag { position: fixed; inset: 0 0 auto 0; height: 42px; -webkit-app-region: drag; }
.icon { width: 112px; height: 112px; border-radius: 26px; box-shadow: 0 18px 44px rgba(0,0,0,.5); }
h1 { margin: 20px 0 3px; font-size: 24px; letter-spacing: .04em; }
.version { color: #99a0ab; font-size: 12px; }
.tagline { margin-top: 18px; color: #c3c8d0; font-size: 13px; line-height: 1.7; text-align: center; }
.about-card {
  margin-top: 22px;
  padding: 12px 18px;
  border: 1px solid rgba(255,255,255,.09);
  border-radius: 12px;
  background: rgba(255,255,255,.04);
  color: #99a0ab;
  font-size: 11.5px;
  line-height: 1.85;
  text-align: center;
}
a { color: #ffb257; text-decoration: none; }
.footer { margin-top: auto; padding-top: 18px; color: #6f7680; font-size: 10.5px; text-align: center; }
@media (prefers-color-scheme: light) {
  body { background: radial-gradient(circle at 50% 10%, #fff8ec 0, #f6f4ef 62%); color: #20242c; }
  .version { color: #667080; }
  .tagline { color: #3b4250; }
  .about-card { border-color: rgba(24,28,36,.12); background: rgba(24,28,36,.04); color: #667080; }
  a { color: #b45f06; }
  .footer { color: #7a8290; }
}
</style>
</head>
<body>
<div class="drag"></div>
<img class="icon" src="data:image/png;base64,${ABOUT_ICON_PNG_BASE64}" alt="小美">
<h1>知了</h1>
<div class="version">版本 ${version}</div>
<div class="tagline">看得懂你在看什么，<br>也能替你把事情做完。</div>
<div class="about-card">
  <div>小美（三花猫）· 桌面 AI 助手</div>
  <div>多个智能体伙伴 · 本地可控</div>
  <div><a href="https://github.com/eccstartup/desktop-ai" target="_blank">github.com/eccstartup/desktop-ai</a></div>
</div>
<div class="footer">Copyright © 2026 eccstartup · MIT License</div>
</body>
</html>`
}

export function openAbout(): void {
  if (aboutWin && !aboutWin.isDestroyed()) {
    raiseWindowToFront(aboutWin)
    return
  }
  const win = new BrowserWindow({
    width: 380,
    height: 540,
    resizable: false,
    minimizable: false,
    maximizable: false,
    fullscreenable: false,
    title: '关于知了',
    show: false,
    titleBarStyle: 'hiddenInset',
    trafficLightPosition: { x: 14, y: 16 },
    backgroundColor: themeBackground(),
    ...panelWindowOptions(),
    webPreferences: {
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      spellcheck: false
    }
  })
  disableWindowAnimations(win)
  if (process.platform === 'darwin') pinToAllSpaces(win)
  void win.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(aboutHtml()))
  hardenWebContents(win.webContents)
  aboutWin = win
  win.webContents.on('before-input-event', (event, input) => {
    if (input.type === 'keyDown' && input.key === 'Escape') {
      event.preventDefault()
      win.close()
    }
  })
  win.once('ready-to-show', () => raiseWindowToFront(win))
  win.on('closed', () => {
    if (aboutWin === win) aboutWin = null
  })
}

export function notifySettings(): void {
  emitChat({ type: 'settings:changed', settings: getSettings() })
}

export function notifySkillsChanged(): void {
  const event = { type: 'skills:changed' }
  emitChat(event)
  if (settingsWin && !settingsWin.isDestroyed()) settingsWin.webContents.send('app:event', event)
}

export function markPetFocused(context: WindowContext, mode: AgentUsageMode = presenceManager.mode): void {
  const desktopKey = presenceDesktopFor(context)
  presenceManager.setCurrent(context.agentId ?? MAIN_AGENT_ID, desktopKey)
  refreshTrayIcon()
  void mode
  void desktopKey
}

/** 启动 / 显示器变化后，把所有已知显示器登记为 presence 桌面 */
export function registerDisplayDesktops(): void {
  try {
    for (const key of [...knownDesktopKeys(), ...activeDesktopKeys()]) {
      presenceManager.registerDesktop(key)
    }
  } catch {
    /* ignore */
  }
}

export function petDesktopKeysForAgent(agentId: string): string[] {
  const keys: string[] = []
  for (const win of petWindows.values()) {
    const ctx = contextForWindow(win)
    if (ctx?.agentId === agentId && ctx.desktopKey) keys.push(ctx.desktopKey)
  }
  return keys
}
