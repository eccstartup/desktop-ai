import { BrowserWindow, app, screen, shell } from 'electron'
import { getSettings, setSettings } from './store'
import { clamp, preloadPath, rendererUrl } from './util'
import { devShot } from './devshot'

export const BUBBLE_W = 400
export const BUBBLE_H = 364
export const PANEL_W = 460
export const PANEL_H = 690

let pet: BrowserWindow | null = null
let chat: BrowserWindow | null = null
let chatMode: 'bubble' | 'panel' = 'bubble'
let chatShown = false
let saveTimer: NodeJS.Timeout | null = null
let moveTimer: NodeJS.Timeout | null = null
let quitting = false
let settingsWin: BrowserWindow | null = null

app.on('before-quit', () => {
  quitting = true
})

export function emitChat(event: Record<string, unknown>): void {
  if (chat && !chat.isDestroyed()) chat.webContents.send('app:event', event)
}

export function emitPet(event: Record<string, unknown>): void {
  if (pet && !pet.isDestroyed()) pet.webContents.send('app:event', event)
}

export function emitAll(event: Record<string, unknown>): void {
  emitChat(event)
  emitPet(event)
}

export function getPet(): BrowserWindow | null {
  return pet
}

export function getChat(): BrowserWindow | null {
  return chat
}

export function isChatVisible(): boolean {
  return chatShown
}

export function getChatMode(): 'bubble' | 'panel' {
  return chatMode
}

function workAreaOf(x: number, y: number): Electron.Rectangle {
  return screen.getDisplayNearestPoint({ x, y }).workArea
}

function petPosition(size: number): { x: number; y: number } {
  const saved = getSettings().position
  const area = saved ? workAreaOf(saved.x, saved.y) : screen.getPrimaryDisplay().workArea
  if (saved) {
    return {
      x: clamp(saved.x, area.x, area.x + area.width - size),
      y: clamp(saved.y, area.y, area.y + area.height - size)
    }
  }
  return {
    x: Math.round(area.x + (area.width - size) / 2),
    y: Math.round(area.y + 8)
  }
}

function baseWebPreferences(): Electron.WebPreferences {
  return {
    preload: preloadPath(),
    sandbox: false,
    contextIsolation: true,
    nodeIntegration: false,
    spellcheck: false,
    backgroundThrottling: false
  }
}

export function createPet(): BrowserWindow {
  const s = getSettings()
  const size = s.orbSize
  const pos = petPosition(size)

  pet = new BrowserWindow({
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
    webPreferences: baseWebPreferences()
  })

  pet.setAlwaysOnTop(true, s.topLevel)
  pet.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true })
  void pet.loadURL(rendererUrl('/pet'))

  pet.once('ready-to-show', () => {
    pet?.showInactive()
    devShot(pet as BrowserWindow, 'pet', Number(process.env['ZHILIAO_SHOT_DELAY'] ?? 1600))
  })

  pet.on('moved', () => {
    if (chatShown) {
      if (moveTimer) clearTimeout(moveTimer)
      moveTimer = setTimeout(() => positionChat(), 80)
    }
    if (saveTimer) clearTimeout(saveTimer)
    saveTimer = setTimeout(() => {
      if (!pet) return
      const b = pet.getBounds()
      setSettings({ position: { x: b.x, y: b.y } })
    }, 500)
  })

  pet.on('close', (e) => {
    if (!quitting) {
      e.preventDefault()
      pet?.hide()
    }
  })

  pet.on('closed', () => {
    pet = null
  })

  pet.webContents.setWindowOpenHandler(({ url }) => {
    void shell.openExternal(url)
    return { action: 'deny' }
  })

  return pet
}

export function createChat(): BrowserWindow {
  chat = new BrowserWindow({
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
    maximizable: false,
    fullscreenable: false,
    skipTaskbar: true,
    acceptFirstMouse: true,
    alwaysOnTop: true,
    roundedCorners: false,
    webPreferences: baseWebPreferences()
  })

  const s = getSettings()
  chat.setAlwaysOnTop(true, s.topLevel)
  chat.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true })
  void chat.loadURL(rendererUrl('/chat'))

  chat.on('close', (e) => {
    if (!quitting) {
      e.preventDefault()
      chat?.hide()
      if (chatShown) emitChat({ type: 'ui:hidden' })
      chatShown = false
    }
  })

  chat.on('closed', () => {
    chat = null
    chatShown = false
  })

  chat.webContents.setWindowOpenHandler(({ url }) => {
    void shell.openExternal(url)
    return { action: 'deny' }
  })

  return chat
}

function computeChatBounds(mode: 'bubble' | 'panel'): Electron.Rectangle | null {
  if (!pet) return null
  const width = mode === 'panel' ? PANEL_W : BUBBLE_W
  const height = mode === 'panel' ? PANEL_H : BUBBLE_H
  const anchor = pet.getBounds()
  const wa = screen.getDisplayMatching(anchor).workArea
  const gap = 12

  let x = anchor.x + anchor.width + gap
  if (x + width > wa.x + wa.width - 8) x = anchor.x - width - gap
  x = clamp(x, wa.x + 8, wa.x + wa.width - width - 8)

  const y = clamp(
    Math.round(anchor.y + anchor.height / 2 - height / 2),
    wa.y + 8,
    wa.y + wa.height - height - 8
  )
  return { x, y, width, height }
}

export function positionChat(): void {
  if (!chat || !chatShown) return
  const bounds = computeChatBounds(chatMode)
  if (bounds) chat.setBounds(bounds)
}

export function showChat(mode: 'bubble' | 'panel'): void {
  if (!pet) createPet()
  if (!chat) createChat()
  if (!chat || !pet) return
  chatMode = mode
  const bounds = computeChatBounds(mode)
  if (!bounds) return
  chat.setBounds(bounds)
  if (mode === 'panel') {
    chat.show()
    chat.focus()
  } else {
    chat.showInactive()
  }
  chatShown = true
  emitChat({ type: 'ui:mode', mode })
  if (process.env['ZHILIAO_SHOT_DIR']) devShot(chat, `chat-${mode}`, 1200)
}

export function hideChat(): void {
  if (!chat) return
  chat.hide()
  chatShown = false
  emitChat({ type: 'ui:hidden' })
}

export function togglePanel(): void {
  if (chatShown && chatMode === 'panel') hideChat()
  else showChat('panel')
}

export function applyOrbSize(): void {
  if (!pet) return
  const s = getSettings()
  const b = pet.getBounds()
  const wa = screen.getDisplayMatching(b).workArea
  pet.setBounds({
    x: clamp(b.x, wa.x, wa.x + wa.width - s.orbSize),
    y: clamp(b.y, wa.y, wa.y + wa.height - s.orbSize),
    width: s.orbSize,
    height: s.orbSize
  })
  if (chatShown) positionChat()
}

export function applyTopLevel(): void {
  const s = getSettings()
  for (const win of [pet, chat]) {
    if (!win || win.isDestroyed()) continue
    win.setAlwaysOnTop(true, s.topLevel)
    win.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true })
  }
}

export function openSettings(): void {
  if (settingsWin && !settingsWin.isDestroyed()) {
    app.focus({ steal: true })
    settingsWin.show()
    settingsWin.focus()
    return
  }
  const win = new BrowserWindow({
    width: 660,
    height: 780,
    minWidth: 560,
    minHeight: 560,
    title: '知了 · 设置',
    show: false,
    titleBarStyle: 'hiddenInset',
    trafficLightPosition: { x: 14, y: 16 },
    backgroundColor: '#15161b',
    webPreferences: baseWebPreferences()
  })
  void win.loadURL(rendererUrl('/settings'))
  settingsWin = win
  win.once('ready-to-show', () => {
    app.focus({ steal: true })
    win.show()
    win.focus()
    if (process.env['ZHILIAO_SHOT_DIR']) devShot(win, 'settings', 2600)
  })
  win.on('closed', () => {
    settingsWin = null
  })
  win.webContents.setWindowOpenHandler(({ url }) => {
    void shell.openExternal(url)
    return { action: 'deny' }
  })
}

export function notifySettings(): void {
  emitChat({ type: 'settings:changed' })
}
