import { BrowserWindow, screen } from 'electron'
import { isMultiAgentMode, type LinesState, type LineEdge, type LineNode } from '../shared/agents'
import { listPeerThreads } from './agents/peer'
import { presenceManager } from './agents/presence'
import { activeDesktopKeys, displayForDesktopKey, parseDesktopKey } from './agents/desktop'
import { displayIdsForSpace, parseSpaceDesktopKey } from './agents/desktop-space'
import { getSettings } from './store'
import { preloadPath, rendererUrl } from './util'
import { hardenWebContents } from './security'
import { applyWindowSpacePolicy, listPetWindowBounds, onFloatingChange, raiseFloatingWindows } from './windows'

interface Overlay {
  win: BrowserWindow
  state: LinesState
  bounds: Electron.Rectangle
  loaded: boolean
}

const overlays = new Map<string, Overlay>()
let updateTimer: NodeJS.Timeout | null = null
let pollTimer: NodeJS.Timeout | null = null
let unsubFloating: (() => void) | null = null

function panelWindowOptions(): { type?: string } {
  return process.platform === 'darwin' ? { type: 'panel' } : {}
}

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

function desktopBounds(key: string): Electron.Rectangle | null {
  const spaceId = parseSpaceDesktopKey(key)
  const ids = spaceId !== null ? displayIdsForSpace(spaceId) : (() => {
    const { displayId } = parseDesktopKey(key)
    const n = Number(displayId ?? 0)
    return n > 0 ? [n] : []
  })()
  let displays: Electron.Display[] = []
  try {
    displays = screen.getAllDisplays().filter((d) => ids.includes(Number((d as unknown as { id?: number }).id)))
  } catch {
    displays = []
  }
  if (!displays.length) {
    const d = displayForDesktopKey(key)
    if (d) displays = [d]
  }
  if (!displays.length) return null
  const x = Math.min(...displays.map((d) => d.bounds.x))
  const y = Math.min(...displays.map((d) => d.bounds.y))
  const right = Math.max(...displays.map((d) => d.bounds.x + d.bounds.width))
  const bottom = Math.max(...displays.map((d) => d.bounds.y + d.bounds.height))
  return { x, y, width: right - x, height: bottom - y }
}

function activeEdgesFor(nodeIds: Set<string>): LineEdge[] {
  const edges = new Map<string, LineEdge & { count: number }>()
  for (const thread of listPeerThreads()) {
    if (!['queued', 'running', 'pending-confirm', 'waiting-user'].includes(thread.status)) continue
    if (!nodeIds.has(thread.callerAgentId) || !nodeIds.has(thread.targetAgentId)) continue
    const pair = [thread.callerAgentId, thread.targetAgentId].sort().join('|')
    const edgeKind = thread.kind === 'delegation' ? 'delegation' : thread.sharedContext ? 'shared' : 'message'
    const key = `${pair}|${edgeKind}`
    const existing = edges.get(key)
    if (existing) {
      existing.count += 1
      if (thread.status === 'running') existing.status = 'running'
      continue
    }
    edges.set(key, {
      id: key,
      from: thread.callerAgentId,
      to: thread.targetAgentId,
      kind: edgeKind,
      status: thread.status,
      label: edgeKind === 'delegation' ? '委托' : edgeKind === 'shared' ? '共享' : '消息',
      count: 1
    })
  }
  return [...edges.values()].map(({ count, ...edge }) =>
    count > 1 ? { ...edge, label: `${edge.label} ×${count}` } : edge
  )
}

function buildStates(): Map<string, LinesState & { bounds: Electron.Rectangle }> {
  const out = new Map<string, LinesState & { bounds: Electron.Rectangle }>()
  if (!isMultiAgentMode(presenceManager.mode)) return out
  const petBounds = listPetWindowBounds()
  const syncedWindows = presenceManager.mode === 'multi-sync'
  for (const desktopKey of activeDesktopKeys()) {
    if (!desktopKey || desktopKey === 'single' || desktopKey === '__known__') continue
    const bounds = desktopBounds(desktopKey)
    if (!bounds) continue
    const nodes: LineNode[] = petBounds
      .filter((p) => syncedWindows || p.desktopKey === desktopKey)
      .map((p) => ({
        agentId: p.agentId,
        x: p.x - bounds.x,
        y: p.y - bounds.y,
        width: p.width,
        height: p.height
      }))
    if (nodes.length < 2) continue
    const edges = activeEdgesFor(new Set(nodes.map((n) => n.agentId)))
    if (!edges.length) continue
    out.set(desktopKey, {
      desktopKey,
      width: bounds.width,
      height: bounds.height,
      originX: bounds.x,
      originY: bounds.y,
      nodes,
      edges,
      bounds
    })
  }
  return out
}

function sendState(overlay: Overlay): void {
  if (overlay.win.isDestroyed()) return
  try {
    overlay.win.webContents.send('app:event', { type: 'lines:state', state: overlay.state })
  } catch {
    /* ignore */
  }
}

function createOverlay(key: string, state: LinesState & { bounds: Electron.Rectangle }): Overlay {
  const settings = getSettings()
  const win = new BrowserWindow({
    ...state.bounds,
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
    ...panelWindowOptions(),
    webPreferences: prefs()
  })
  try {
    win.setIgnoreMouseEvents(true, { forward: true })
    win.setAlwaysOnTop(true, settings.topLevel)
  } catch {
    /* ignore */
  }
  applyWindowSpacePolicy(win, state.desktopKey)
  void win.loadURL(rendererUrl('/lines'))
  hardenWebContents(win.webContents)
  const overlay: Overlay = {
    win,
    state: {
      desktopKey: state.desktopKey,
      width: state.width,
      height: state.height,
      originX: state.originX,
      originY: state.originY,
      nodes: state.nodes,
      edges: state.edges
    },
    bounds: state.bounds,
    loaded: false
  }
  win.webContents.on('did-finish-load', () => {
    overlay.loaded = true
    sendState(overlay)
  })
  win.on('closed', () => {
    overlays.delete(key)
  })
  overlays.set(key, overlay)
  return overlay
}

function destroyOverlay(key: string): void {
  const overlay = overlays.get(key)
  if (!overlay) return
  overlays.delete(key)
  if (!overlay.win.isDestroyed()) overlay.win.destroy()
}

export function updateLines(): void {
  const states = buildStates()
  let needRaise = false
  for (const key of [...overlays.keys()]) {
    if (!states.has(key)) destroyOverlay(key)
  }
  for (const [key, state] of states) {
    let overlay = overlays.get(key)
    if (!overlay || overlay.win.isDestroyed()) {
      overlay = createOverlay(key, state)
      needRaise = true
    }
    const boundsChanged =
      overlay.bounds.x !== state.bounds.x ||
      overlay.bounds.y !== state.bounds.y ||
      overlay.bounds.width !== state.bounds.width ||
      overlay.bounds.height !== state.bounds.height
    if (boundsChanged) {
      overlay.bounds = state.bounds
      overlay.win.setBounds(state.bounds)
    }
    overlay.state = {
      desktopKey: state.desktopKey,
      width: state.width,
      height: state.height,
      originX: state.originX,
      originY: state.originY,
      nodes: state.nodes,
      edges: state.edges
    }
    if (overlay.loaded) sendState(overlay)
    if (!overlay.win.isVisible()) {
      overlay.win.showInactive()
      applyWindowSpacePolicy(overlay.win, overlay.state.desktopKey)
      needRaise = true
    }
  }
  if (needRaise) raiseFloatingWindows()
}

export function scheduleLinesUpdate(): void {
  if (updateTimer) return
  updateTimer = setTimeout(() => {
    updateTimer = null
    try {
      updateLines()
    } catch {
      /* ignore */
    }
  }, 80)
  updateTimer.unref?.()
}

export function startLinesManager(): void {
  if (!unsubFloating) {
    unsubFloating = onFloatingChange(() => scheduleLinesUpdate())
  }
  if (!pollTimer) {
    pollTimer = setInterval(() => scheduleLinesUpdate(), 1000)
    pollTimer.unref?.()
  }
  scheduleLinesUpdate()
}

export function stopLinesManager(): void {
  if (unsubFloating) unsubFloating()
  unsubFloating = null
  if (pollTimer) clearInterval(pollTimer)
  pollTimer = null
  if (updateTimer) clearTimeout(updateTimer)
  updateTimer = null
  for (const key of [...overlays.keys()]) destroyOverlay(key)
}

export function hideLinesForCapture(): () => void {
  const shown: Array<{ win: BrowserWindow; desktopKey: string }> = []
  for (const overlay of overlays.values()) {
    if (!overlay.win.isDestroyed() && overlay.win.isVisible()) {
      shown.push({ win: overlay.win, desktopKey: overlay.state.desktopKey })
      overlay.win.hide()
    }
  }
  return () => {
    for (const item of shown) {
      if (item.win.isDestroyed()) continue
      item.win.showInactive()
      applyWindowSpacePolicy(item.win, item.desktopKey)
    }
  }
}
