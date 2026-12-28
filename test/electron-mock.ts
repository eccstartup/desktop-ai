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
  setActivationPolicy: () => undefined,
  getAppPath: () => process.cwd(),
  setPath: () => undefined,
  setAppUserModelId: () => undefined
}

export const clipboard = {
  readText: async () => '',
  writeText: async () => undefined,
  read: async () => [],
  write: async () => undefined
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
  getCursorScreenPoint: () => ({ x: 0, y: 0 }),
  getAllDisplays: () => [
    {
      id: 0,
      bounds: { x: 0, y: 0, width: 1440, height: 900 },
      workArea: { x: 0, y: 0, width: 1440, height: 900 },
      size: { width: 1440, height: 900 },
      scaleFactor: 1
    }
  ],
  screenToDipRect: (_win: unknown, rect: { x: number; y: number; width: number; height: number }) => rect,
  dipToScreenRect: (_win: unknown, rect: { x: number; y: number; width: number; height: number }) => rect,
  screenToDipPoint: (point: { x: number; y: number }) => point,
  dipToScreenPoint: (point: { x: number; y: number }) => point
}

let nextWebContentsId = 1

export class BrowserWindow {
  private bounds = { x: 0, y: 0, width: 400, height: 400 }
  private visible = false
  private resizable = true
  private minimum = { width: 0, height: 0 }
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
    return false
  }
  restore(): void {
    /* ignore */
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
  setAlwaysOnTop(): void {
    /* ignore */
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

export const safeStorage = {
  isEncryptionAvailable: () => false,
  encryptString: (text: string) => Buffer.from(text, 'utf8'),
  decryptString: (buffer: Buffer) => buffer.toString('utf8')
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
