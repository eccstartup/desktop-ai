import os from 'node:os'
import path from 'node:path'

function userDataDir(): string {
  // 故障注入测试需要父进程与被杀的子进程共用持久文件；默认仍按进程隔离。
  return (
    process.env['ZHILIAO_TEST_USER_DATA'] ||
    path.join(os.tmpdir(), `zhiliao-vitest-${process.pid}`)
  )
}

export const app = {
  getVersion: () => '0.11.3',
  getAppPath: () => process.cwd(),
  getPath: (name?: string) => {
    const dir = userDataDir()
    return name ? path.join(dir, name) : dir
  },
  on: () => undefined,
  once: () => undefined,
  setName: () => undefined,
  setLoginItemSettings: () => undefined,
  relistener: () => undefined,
  quit: () => undefined,
  relaunch: () => undefined,
  focus: () => undefined,
  whenReady: () => Promise.resolve(),
  requestSingleInstanceLock: () => true,
  setActivationPolicy: () => undefined
}

export const clipboard = {
  readText: async () => '',
  writeText: async () => undefined
}

export const Notification = class {
  static isSupported(): boolean {
    return false
  }
  on(): void {
    /* ignore */
  }
  show(): void {
    /* ignore */
  }
  constructor(_opts?: unknown) {
    /* ignore */
  }
}

export const screen = {
  getPrimaryDisplay: () => ({
    bounds: { x: 0, y: 0, width: 1440, height: 900 },
    workArea: { x: 0, y: 0, width: 1440, height: 900 },
    size: { width: 1440, height: 900 }
  }),
  getDisplayNearestPoint: () => ({
    bounds: { x: 0, y: 0, width: 1440, height: 900 },
    workArea: { x: 0, y: 0, width: 1440, height: 900 },
    size: { width: 1440, height: 900 }
  }),
  getDisplayMatching: () => ({
    bounds: { x: 0, y: 0, width: 1440, height: 900 },
    workArea: { x: 0, y: 0, width: 1440, height: 900 },
    size: { width: 1440, height: 900 }
  }),
  getCursorScreenPoint: () => ({ x: 0, y: 0 })
}

let nextWebContentsId = 1

export class BrowserWindow {
  private bounds = { x: 0, y: 0, width: 400, height: 400 }
  private visible = false
  private resizable = true
  private minimum = { width: 0, height: 0 }
  private minimized = false
  private maximized = false
  private fullscreen = false
  private fullscreenable = true
  private minimizable = true
  private maximizable = true
  private alwaysOnTop = false
  private normalBounds: { x: number; y: number; width: number; height: number } | null = null
  webContents = {
    id: nextWebContentsId++,
    send: () => undefined,
    on: () => undefined,
    once: () => undefined,
    isDestroyed: () => false,
    setWindowOpenHandler: () => undefined
  }
  constructor(_opts?: unknown) {
    /* ignore */
  }
  static getFocusedWindow(): BrowserWindow | null {
    return null
  }
  static fromWebContents(_webContents: unknown): BrowserWindow | null {
    return null
  }
  loadURL(): Promise<void> {
    return Promise.resolve()
  }
  show(): void {
    this.visible = true
  }
  hide(): void {
    this.visible = false
  }
  showInactive(): void {
    this.visible = true
  }
  focus(): void {
    /* ignore */
  }
  close(): void {
    /* ignore */
  }
  destroy(): void {
    /* ignore */
  }
  isDestroyed(): boolean {
    return false
  }
  isVisible(): boolean {
    return this.visible
  }
  isMinimized(): boolean {
    return this.minimized
  }
  minimize(): void {
    this.minimized = true
  }
  isMaximized(): boolean {
    return this.maximized
  }
  maximize(): void {
    if (this.maximized) return
    this.normalBounds = { ...this.bounds }
    this.bounds = { ...screen.getPrimaryDisplay().workArea }
    this.maximized = true
  }
  unmaximize(): void {
    if (!this.maximized) return
    this.maximized = false
    if (this.normalBounds) this.bounds = this.normalBounds
  }
  isFullScreen(): boolean {
    return this.fullscreen
  }
  setFullScreen(value: boolean): void {
    this.fullscreen = value
  }
  setFullScreenable(value: boolean): void {
    this.fullscreenable = value
  }
  isFullScreenable(): boolean {
    return this.fullscreenable
  }
  setMinimizable(value: boolean): void {
    this.minimizable = value
  }
  isMinimizable(): boolean {
    return this.minimizable
  }
  setMaximizable(value: boolean): void {
    this.maximizable = value
  }
  isMaximizable(): boolean {
    return this.maximizable
  }
  restore(): void {
    this.minimized = false
  }
  on(): void {
    /* ignore */
  }
  once(): void {
    /* ignore */
  }
  getBounds(): { x: number; y: number; width: number; height: number } {
    return this.bounds
  }
  setBounds(b: { x: number; y: number; width: number; height: number }): void {
    this.bounds = b
  }
  setResizable(value: boolean): void {
    this.resizable = value
  }
  isResizable(): boolean {
    return this.resizable
  }
  setMinimumSize(width: number, height: number): void {
    this.minimum = { width, height }
  }
  getMinimumSize(): { width: number; height: number } {
    return this.minimum
  }
  setPosition(x: number, y: number): void {
    this.bounds = { ...this.bounds, x, y }
  }
  setAlwaysOnTop(value: boolean): void {
    this.alwaysOnTop = value
  }
  isAlwaysOnTop(): boolean {
    return this.alwaysOnTop
  }
  setBackgroundColor(_color: string): void {
    /* ignore */
  }
  setVisibleOnAllWorkspaces(): void {
    /* ignore */
  }
  setIgnoreMouseEvents(): void {
    /* ignore */
  }
  moveTop(): void {
    // macOS 的 moveTop() 底层是 orderWindow:relativeTo:，会把隐藏窗口重新排回屏幕。
    // 测试按同样语义模拟，避免「对隐藏窗口 moveTop」的回归被 mock 吞掉。
    this.visible = true
  }
  setFocusable(): void {
    /* ignore */
  }
}

export const globalShortcut = {
  register: () => true,
  unregister: () => undefined,
  unregisterAll: () => undefined
}

export const shell = {
  openExternal: async (_url: string) => undefined,
  openPath: async (_path: string) => '',
  showItemInFolder: (_path: string) => undefined
}

export const ipcMain = {
  handle: () => undefined,
  on: () => undefined
}

export const dialog = {
  showOpenDialog: async () => ({ canceled: true, filePaths: [] })
}

export const systemPreferences = {
  isTrustedAccessibilityClient: () => true,
  getMediaAccessStatus: () => 'granted'
}

export const powerMonitor = {
  on: () => undefined
}

export const Tray = class {
  setToolTip(): void {
    /* ignore */
  }
  setContextMenu(): void {
    /* ignore */
  }
  on(): void {
    /* ignore */
  }
  destroy(): void {
    /* ignore */
  }
}

export const Menu = {
  buildFromTemplate: () => ({})
}

export const nativeImage = {
  createFromDataURL: () => ({})
}

export const nativeTheme = {
  themeSource: 'system',
  shouldUseDarkColors: false,
  on: () => undefined,
  once: () => undefined,
  removeListener: () => undefined
}

export default {
  app,
  clipboard,
  Notification,
  screen,
  BrowserWindow,
  shell,
  globalShortcut,
  ipcMain,
  dialog,
  systemPreferences,
  powerMonitor,
  Tray,
  Menu,
  nativeImage,
  nativeTheme
}

// 测试用安全存储替身：只保留可逆的带前缀变换，验证宿主不会把明文写进文件 / 返回值。
export const safeStorage = {
  isEncryptionAvailable: () => true,
  encryptString: (value: string) => Buffer.from(`zhiliao-test-encrypted:${Buffer.from(value, 'utf8').toString('base64')}`, 'utf8'),
  decryptString: (value: Buffer) => {
    const text = value.toString('utf8')
    const prefix = 'zhiliao-test-encrypted:'
    if (!text.startsWith(prefix)) throw new Error('invalid ciphertext')
    return Buffer.from(text.slice(prefix.length), 'base64').toString('utf8')
  }
}
