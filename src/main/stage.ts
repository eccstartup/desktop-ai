import { BrowserWindow, screen } from 'electron'
import type { AgentUsageMode } from '../shared/agents'
import type { StageAnchor, StageSubagent } from '../shared/agent'
import { getSettings } from './store'
import { applyWindowSpacePolicy, getPet, onFloatingChange } from './windows'
import { clamp, preloadPath, rendererUrl } from './util'
import { hardenWebContents } from './security'
import { presenceManager } from './agents/presence'
import { activeDesktopKeys } from './agents/desktop'
import { onSpaceTopologyChange } from './agents/desktop-space'
import { getAgent } from './agents/identity-registry'
import { groupStageSubagents, stageGroupKey } from './agents/stage-groups'
import { disableWindowAnimations } from './agents/space-window'

interface StageMessage {
  from: string
  to: string
  kind: string
  preview: string
  ts: number
}

type StageSub = StageSubagent & { taskId?: string; order: number }

interface StageGroup {
  key: string
  subagents: Map<string, StageSub>
  messages: StageMessage[]
  petPosition: { x: number; y: number }
  win: BrowserWindow | null
}

export interface StageRenderState {
  subagents: StageSubagent[]
  messages: StageMessage[]
  petPosition: { x: number; y: number }
  settings: { nodeSize: number; showAnimations: boolean; stageWidth: number; stageHeight: number }
  anchor?: StageAnchor
}

/**
 * 子智能体舞台按桌面分组：
 * - single 模式：只有一只全局宠物，所有子智能体共用一个舞台；
 * - multi 模式：每个父任务所在桌面一个舞台窗口，避免锚定到最近一个父任务所在桌面。
 */
const groups = new Map<string, StageGroup>()
let orderSeq = 0
let lastMode: AgentUsageMode = presenceManager.mode
let stageListenersRegistered = false

function ensureGroup(key: string): StageGroup {
  let group = groups.get(key)
  if (!group) {
    group = {
      key,
      subagents: new Map(),
      messages: [],
      petPosition: { x: 300, y: 200 },
      win: null
    }
    groups.set(key, group)
  }
  return group
}

function hasStageSubagents(): boolean {
  for (const group of groups.values()) {
    if (group.subagents.size) return true
  }
  return false
}

function groupForSubagent(subagentId: string): StageGroup | null {
  if (!subagentId) return null
  for (const group of groups.values()) {
    if (group.subagents.has(subagentId)) return group
  }
  return null
}

function newestFirst(group: StageGroup): StageSub[] {
  return [...group.subagents.values()].sort((a, b) => b.order - a.order)
}

function latestAnchorSub(group: StageGroup): StageSub | undefined {
  return newestFirst(group).find((s) => Boolean(s.agentId))
}

function anchorUsable(sub: StageSub): boolean {
  if (!sub.agentId) return false
  if (!presenceManager.isAgentActive(sub.agentId)) return false
  if (presenceManager.mode === 'single') return true
  if (!sub.desktopKey || sub.desktopKey === 'system') return false
  if (!activeDesktopKeys().includes(sub.desktopKey)) return false
  return presenceManager.isVisibleOn(sub.agentId, sub.desktopKey)
}

/** 优先锚定当前可见的父身份；父任务被隐藏时，同一个舞台可以回退到该桌面另一个可见父任务 */
function activeAnchor(group: StageGroup): StageSub | undefined {
  return newestFirst(group).find(anchorUsable)
}

function anchorInfo(group: StageGroup): StageAnchor | undefined {
  const sub = activeAnchor(group) ?? latestAnchorSub(group)
  if (!sub?.agentId) return undefined
  const agent = getAgent(sub.agentId)
  return {
    agentId: sub.agentId,
    name: agent?.name ?? sub.agentId,
    avatar: agent?.avatar ?? 'zhiliao',
    color: agent?.color ?? '#2bb6a3'
  }
}

function petForAnchor(group: StageGroup): ReturnType<typeof getPet> {
  const anchor = activeAnchor(group)
  if (!anchor?.agentId) return null
  return getPet({
    role: 'pet',
    mode: presenceManager.mode,
    agentId: anchor.agentId,
    desktopKey: presenceManager.mode === 'single' ? 'single' : group.key
  })
}

function stageSettings(): StageRenderState['settings'] {
  const s = getSettings()
  return {
    nodeSize: s.petNet.nodeSize,
    showAnimations: s.petNet.showAnimations,
    stageWidth: s.petNet.stageWidth,
    stageHeight: s.petNet.stageHeight
  }
}

function emptyStageState(): StageRenderState {
  return {
    subagents: [],
    messages: [],
    petPosition: { x: 300, y: 200 },
    settings: stageSettings()
  }
}

function stageStateForGroup(group: StageGroup): StageRenderState {
  const anchor = anchorInfo(group)
  return {
    subagents: [...group.subagents.values()].sort((a, b) => a.order - b.order),
    messages: group.messages,
    petPosition: group.petPosition,
    settings: stageSettings(),
    ...(anchor ? { anchor } : {})
  }
}

function send(group: StageGroup, type: string, payload: Record<string, unknown> = {}): void {
  const win = group.win
  if (!win || win.isDestroyed()) return
  try {
    win.webContents.send('app:event', { type, ...payload })
  } catch {
    /* ignore */
  }
}

function sendStageState(group: StageGroup): void {
  send(group, 'stage:state', stageStateForGroup(group) as unknown as Record<string, unknown>)
}

function computeBounds(group: StageGroup): Electron.Rectangle | null {
  const pet = petForAnchor(group)
  if (!pet) return null
  const settings = getSettings()
  const width = Math.max(400, settings.petNet.stageWidth || 900)
  const height = Math.max(300, settings.petNet.stageHeight || 620)
  const pb = pet.getBounds()
  const cx = pb.x + pb.width / 2
  const cy = pb.y + pb.height / 2
  const display = screen.getDisplayNearestPoint({ x: Math.round(cx), y: Math.round(cy) })
  const wa = display.workArea
  const x = clamp(Math.round(cx - width / 2), wa.x, wa.x + wa.width - width)
  const y = clamp(Math.round(cy - height / 2), wa.y, wa.y + wa.height - height)
  return { x, y, width, height }
}

function updatePetPosition(group: StageGroup): void {
  const win = group.win
  if (!win || win.isDestroyed()) return
  const pet = petForAnchor(group)
  if (!pet) return
  const sb = win.getBounds()
  const pb = pet.getBounds()
  group.petPosition = {
    x: pb.x + pb.width / 2 - sb.x,
    y: pb.y + pb.height / 2 - sb.y
  }
  send(group, 'stage:pet-position', group.petPosition)
}

function raiseAnchorPet(group: StageGroup): void {
  const pet = petForAnchor(group)
  // 只提升显示着的锚点宠物；macOS 上 moveTop() 会把隐藏窗口重新排回屏幕
  if (!pet || pet.isDestroyed() || !pet.isVisible()) return
  try {
    pet.moveTop()
  } catch {
    /* ignore */
  }
}

function hideGroup(group: StageGroup): void {
  const win = group.win
  if (win && !win.isDestroyed() && win.isVisible()) win.hide()
}

function registerStageListeners(): void {
  if (stageListenersRegistered) return
  stageListenersRegistered = true
  lastMode = presenceManager.mode
  const onChange = (): void => {
    syncStageMode()
    if (hasStageSubagents()) refreshStage()
  }
  onFloatingChange(onChange)
  onSpaceTopologyChange(onChange)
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

function createStageWindow(group: StageGroup, bounds: Electron.Rectangle): BrowserWindow | null {
  registerStageListeners()
  const settings = getSettings()
  if (!settings.petNet.enabled) return null
  if (group.win && !group.win.isDestroyed()) return group.win
  const win = new BrowserWindow({
    ...bounds,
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
    // 与宠物 / 浮层一样用非激活面板，才能在父任务所在的全屏 Space 上显示；
    // 面板会加入所有 Space，所以 showGroup 每次显示后都会重新绑定到 group.key。
    ...(process.platform === 'darwin' ? { type: 'panel' } : {}),
    webPreferences: prefs()
  })
  disableWindowAnimations(win)
  group.win = win
  try {
    win.setIgnoreMouseEvents(true, { forward: true })
    win.setAlwaysOnTop(true, settings.topLevel)
  } catch {
    /* ignore */
  }
  applyWindowSpacePolicy(win, group.key)
  void win.loadURL(rendererUrl('/stage'))
  hardenWebContents(win.webContents)
  win.on('closed', () => {
    if (group.win === win) group.win = null
  })
  win.webContents.on('did-finish-load', () => {
    updatePetPosition(group)
    sendStageState(group)
  })
  return win
}

function ensureStageWindow(group: StageGroup, bounds?: Electron.Rectangle | null): BrowserWindow | null {
  if (group.win && !group.win.isDestroyed()) return group.win
  const next = bounds ?? computeBounds(group)
  if (!next) return null
  return createStageWindow(group, next)
}

/** 显示或重新锚定一个舞台分组；锚点失效（父宠物隐藏 / 桌面不活跃）时隐藏该分组 */
export function refreshStage(): void {
  for (const group of groups.values()) showGroup(group, true)
}

function showGroup(group: StageGroup, inactive = true): void {
  if (!group.subagents.size) {
    hideGroup(group)
    return
  }
  const bounds = computeBounds(group)
  if (!bounds) {
    hideGroup(group)
    return
  }
  const win = ensureStageWindow(group, bounds)
  if (!win) return
  win.setBounds(bounds)
  if (!win.isVisible()) {
    if (inactive) win.showInactive()
    else win.show()
  }
  // NSPanel / 窗口重新显示后可能丢失单 Space 成员关系，显示后重新绑定
  applyWindowSpacePolicy(win, group.key)
  updatePetPosition(group)
  raiseAnchorPet(group)
}

/** 父任务桌面切换 / 宠物移动 / 显示器变化后，把现有子智能体按当前模式重新分组 */
function regroupStages(mode: AgentUsageMode): void {
  const all: StageSub[] = []
  const messages: StageMessage[] = []
  for (const group of groups.values()) {
    all.push(...group.subagents.values())
    messages.push(...group.messages)
  }
  for (const group of groups.values()) {
    if (group.win && !group.win.isDestroyed()) group.win.destroy()
    group.win = null
  }
  groups.clear()
  all.sort((a, b) => a.order - b.order)
  const grouped = groupStageSubagents(mode, all)
  for (const [key, list] of grouped) {
    const group = ensureGroup(key)
    for (const sub of list) group.subagents.set(sub.subagentId, sub)
  }
  for (const message of messages) {
    const group = groupForSubagent(message.from) ?? groupForSubagent(message.to)
    if (!group) continue
    group.messages.push(message)
    if (group.messages.length > 100) group.messages = group.messages.slice(-100)
  }
}

function syncStageMode(): void {
  const mode = presenceManager.mode
  if (mode === lastMode) return
  lastMode = mode
  regroupStages(mode)
}

export function stageStateForSender(webContentsId?: number): StageRenderState {
  if (typeof webContentsId === 'number') {
    for (const group of groups.values()) {
      const win = group.win
      if (win && !win.isDestroyed() && win.webContents.id === webContentsId) {
        return stageStateForGroup(group)
      }
    }
  }
  return emptyStageState()
}

export function isStageVisible(): boolean {
  for (const group of groups.values()) {
    if (!group.subagents.size) continue
    const win = group.win
    if (win && !win.isDestroyed() && win.isVisible()) return true
  }
  return false
}

export function showStage(inactive = true): void {
  for (const group of groups.values()) showGroup(group, inactive)
}

export function hideStage(): void {
  for (const group of groups.values()) hideGroup(group)
}

export function setStageMouseInteractiveForSender(webContentsId: number | undefined, interactive: boolean): void {
  if (typeof webContentsId !== 'number') return
  for (const group of groups.values()) {
    const win = group.win
    if (!win || win.isDestroyed() || win.webContents.id !== webContentsId) continue
    try {
      win.setIgnoreMouseEvents(!interactive, { forward: true })
    } catch {
      /* ignore */
    }
    return
  }
}

export function stageHandleEvent(evt: Record<string, unknown>): void {
  const type = String(evt['type'] ?? '')
  if (!type.startsWith('agent:subagent-')) return
  const settings = getSettings()
  if (!settings.petNet.enabled) return
  // 即使父宠物此刻不可见也要监听桌面 / 模式变化，之后显示出来时舞台才能自动出现
  registerStageListeners()
  const id = String(evt['subagentId'] ?? '')
  if (type === 'agent:subagent-spawned' && id) {
    const desktopKey = typeof evt['desktopKey'] === 'string' ? evt['desktopKey'] : undefined
    const group = ensureGroup(stageGroupKey(presenceManager.mode, desktopKey))
    const sub: StageSub = {
      subagentId: id,
      parentId: String(evt['parentId'] ?? 'root'),
      role: String(evt['role'] ?? 'research'),
      avatar: String(evt['avatar'] ?? 'xiaoyi'),
      title: String(evt['title'] ?? '子代理'),
      taskLabel: String(evt['taskLabel'] ?? ''),
      state: 'spawning',
      label: '来了…',
      taskId: evt['taskId'] ? String(evt['taskId']) : undefined,
      agentId: typeof evt['agentId'] === 'string' ? evt['agentId'] : undefined,
      desktopKey,
      order: ++orderSeq
    }
    group.subagents.set(id, sub)
    showGroup(group)
    send(group, 'agent:subagent-spawned', evt)
    // 给渲染层补上 taskId / 父身份和当前锚点
    sendStageState(group)
    return
  }
  if (type === 'agent:subagent-status' && id) {
    const group = groupForSubagent(id)
    const s = group?.subagents.get(id)
    if (s) {
      s.state = (String(evt['state'] ?? 'working') || 'working') as StageSubagent['state']
      s.label = evt['label'] ? String(evt['label']) : s.label
      s.tool = evt['tool'] ? String(evt['tool']) : s.tool
      s.step = typeof evt['step'] === 'number' ? (evt['step'] as number) : s.step
    }
    if (group) send(group, type, evt)
    return
  }
  if (type === 'agent:subagent-message') {
    const group =
      groupForSubagent(String(evt['from'] ?? '')) ?? groupForSubagent(String(evt['to'] ?? ''))
    if (!group) return
    const msg: StageMessage = {
      from: String(evt['from'] ?? ''),
      to: String(evt['to'] ?? ''),
      kind: String(evt['kind'] ?? 'status'),
      preview: String(evt['preview'] ?? ''),
      ts: Number(evt['ts'] ?? Date.now())
    }
    group.messages.push(msg)
    if (group.messages.length > 100) group.messages = group.messages.slice(-100)
    send(group, type, evt)
    return
  }
  if (type === 'agent:subagent-done' && id) {
    const group = groupForSubagent(id)
    const s = group?.subagents.get(id)
    if (s) {
      s.state = evt['ok'] ? 'done' : 'failed'
      s.label = evt['ok'] ? '完成' : '失败 !'
    }
    if (group) send(group, type, evt)
    return
  }
  if (type === 'agent:subagent-removed' && id) {
    const group = groupForSubagent(id)
    if (!group) return
    group.subagents.delete(id)
    send(group, type, evt)
    if (!group.subagents.size) {
      group.messages = []
      send(group, 'stage:empty')
      hideGroup(group)
    } else {
      showGroup(group)
    }
    return
  }
}

export function applyStageSettings(): void {
  const settings = getSettings()
  if (!settings.petNet.enabled) {
    hideStage()
    return
  }
  for (const group of groups.values()) {
    if (!group.subagents.size) continue
    showGroup(group)
    sendStageState(group)
  }
}

function destroyAllGroups(): void {
  for (const group of groups.values()) {
    if (group.win && !group.win.isDestroyed()) group.win.destroy()
    group.win = null
    group.subagents.clear()
    group.messages = []
  }
  groups.clear()
  lastMode = presenceManager.mode
}

export function clearStage(): void {
  destroyAllGroups()
}

export function closeStage(): void {
  destroyAllGroups()
}
