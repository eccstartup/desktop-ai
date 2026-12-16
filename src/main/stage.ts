import { BrowserWindow, screen } from 'electron'
import type { StageSubagent } from '../shared/agent'
import { getSettings } from './store'
import { getPet } from './windows'
import { clamp, preloadPath, rendererUrl } from './util'
import { hardenWebContents } from './security'

interface StageMessage {
  from: string
  to: string
  kind: string
  preview: string
  ts: number
}

let stage: BrowserWindow | null = null
let subagents = new Map<string, StageSubagent & { taskId?: string }>()
let messages: StageMessage[] = []
let petPosition = { x: 0, y: 0 }
let visible = false
let followPet: (() => void) | null = null

function prefs(): Electron.WebPreferences {
  return {
    preload: preloadPath(),
    sandbox: true,
    contextIsolation: true,
    nodeIntegration: false,
    spellcheck: false,
    backgroundThrottling: false
  }
}

function computeBounds(): Electron.Rectangle | null {
  const pet = getPet()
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

function updatePetPosition(): void {
  if (!stage || stage.isDestroyed()) return
  const pet = getPet()
  if (!pet) return
  const sb = stage.getBounds()
  const pb = pet.getBounds()
  petPosition = {
    x: pb.x + pb.width / 2 - sb.x,
    y: pb.y + pb.height / 2 - sb.y
  }
  send('stage:pet-position', petPosition)
}

function send(type: string, payload: Record<string, unknown> = {}): void {
  if (!stage || stage.isDestroyed()) return
  try {
    stage.webContents.send('app:event', { type, ...payload })
  } catch {
    /* ignore */
  }
}

function ensureStage(): BrowserWindow | null {
  const settings = getSettings()
  if (!settings.petNet.enabled) return null
  if (stage && !stage.isDestroyed()) return stage
  const bounds = computeBounds()
  if (!bounds) return null
  stage = new BrowserWindow({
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
    webPreferences: prefs()
  })
  try {
    stage.setIgnoreMouseEvents(true, { forward: true })
    stage.setAlwaysOnTop(true, settings.topLevel)
    stage.setVisibleOnAllWorkspaces(true, {
      visibleOnFullScreen: true,
      skipTransformProcessType: true
    })
  } catch {
    /* ignore */
  }
  void stage.loadURL(rendererUrl('/stage'))
  hardenWebContents(stage.webContents)
  stage.on('closed', () => {
    const pet = getPet()
    if (pet && followPet) {
      pet.removeListener('move', followPet)
      pet.removeListener('moved', followPet)
    }
    followPet = null
    stage = null
    visible = false
  })
  const pet = getPet()
  if (pet) {
    const follow = (): void => {
      if (!stage || stage.isDestroyed()) return
      const b = computeBounds()
      if (b) stage.setBounds(b)
      updatePetPosition()
    }
    followPet = follow
    pet.on('move', follow)
    pet.on('moved', follow)
  }
  stage.webContents.on('did-finish-load', () => {
    updatePetPosition()
    send('stage:state', stageState() as unknown as Record<string, unknown>)
  })
  return stage
}

export function stageState(): {
  subagents: StageSubagent[]
  messages: StageMessage[]
  petPosition: { x: number; y: number }
  settings: { nodeSize: number; showAnimations: boolean; stageWidth: number; stageHeight: number }
} {
  const s = getSettings()
  return {
    subagents: [...subagents.values()],
    messages,
    petPosition,
    settings: {
      nodeSize: s.petNet.nodeSize,
      showAnimations: s.petNet.showAnimations,
      stageWidth: s.petNet.stageWidth,
      stageHeight: s.petNet.stageHeight
    }
  }
}

export function isStageVisible(): boolean {
  return visible && Boolean(stage && !stage.isDestroyed() && stage.isVisible())
}

export function showStage(inactive = true): void {
  if (!subagents.size) return
  const win = ensureStage()
  if (!win) return
  if (!win.isVisible()) {
    if (inactive) win.showInactive()
    else win.show()
  }
  visible = true
  const pet = getPet()
  if (pet && !pet.isDestroyed()) {
    try {
      pet.moveTop()
    } catch {
      /* ignore */
    }
  }
  const b = computeBounds()
  if (b) win.setBounds(b)
  updatePetPosition()
}

export function hideStage(): void {
  if (stage && !stage.isDestroyed() && stage.isVisible()) stage.hide()
  visible = false
}

export function setStageMouseInteractive(interactive: boolean): void {
  if (!stage || stage.isDestroyed()) return
  try {
    stage.setIgnoreMouseEvents(!interactive, { forward: true })
  } catch {
    /* ignore */
  }
}

export function stageHandleEvent(evt: Record<string, unknown>): void {
  const type = String(evt['type'] ?? '')
  if (!type.startsWith('agent:subagent-')) return
  const settings = getSettings()
  if (!settings.petNet.enabled) return
  const id = String(evt['subagentId'] ?? '')
  if (type === 'agent:subagent-spawned' && id) {
    const sub: StageSubagent & { taskId?: string } = {
      subagentId: id,
      parentId: String(evt['parentId'] ?? 'root'),
      role: String(evt['role'] ?? 'research'),
      avatar: String(evt['avatar'] ?? 'xiaoyi'),
      title: String(evt['title'] ?? '子代理'),
      taskLabel: String(evt['taskLabel'] ?? ''),
      state: 'spawning',
      label: '来了…',
      taskId: evt['taskId'] ? String(evt['taskId']) : undefined
    }
    subagents.set(id, sub)
    showStage()
    send('agent:subagent-spawned', evt)
    // 给渲染层补上 taskId
    send('stage:state', stageState() as unknown as Record<string, unknown>)
    return
  }
  if (type === 'agent:subagent-status' && id) {
    const s = subagents.get(id)
    if (s) {
      s.state = (String(evt['state'] ?? 'working') || 'working') as StageSubagent['state']
      s.label = evt['label'] ? String(evt['label']) : s.label
      s.tool = evt['tool'] ? String(evt['tool']) : s.tool
      s.step = typeof evt['step'] === 'number' ? (evt['step'] as number) : s.step
    }
    send('agent:subagent-status', evt)
    return
  }
  if (type === 'agent:subagent-message') {
    const msg: StageMessage = {
      from: String(evt['from'] ?? ''),
      to: String(evt['to'] ?? ''),
      kind: String(evt['kind'] ?? 'status'),
      preview: String(evt['preview'] ?? ''),
      ts: Number(evt['ts'] ?? Date.now())
    }
    messages.push(msg)
    if (messages.length > 100) messages = messages.slice(-100)
    send('agent:subagent-message', evt)
    return
  }
  if (type === 'agent:subagent-done' && id) {
    const s = subagents.get(id)
    if (s) {
      s.state = evt['ok'] ? 'done' : 'failed'
      s.label = evt['ok'] ? '完成' : '失败 !'
    }
    send('agent:subagent-done', evt)
    return
  }
  if (type === 'agent:subagent-removed' && id) {
    subagents.delete(id)
    send('agent:subagent-removed', evt)
    if (!subagents.size) {
      send('stage:empty')
      hideStage()
    }
    return
  }
}

export function applyStageSettings(): void {
  const settings = getSettings()
  if (!settings.petNet.enabled) {
    hideStage()
    if (stage && !stage.isDestroyed()) stage.hide()
    return
  }
  if (subagents.size) {
    showStage()
    send('stage:state', stageState() as unknown as Record<string, unknown>)
    const win = ensureStage()
    if (win) {
      const b = computeBounds()
      if (b) win.setBounds(b)
    }
  }
}

export function clearStage(): void {
  subagents = new Map()
  messages = []
  hideStage()
}

export function closeStage(): void {
  if (stage && !stage.isDestroyed()) stage.close()
  stage = null
  visible = false
}
