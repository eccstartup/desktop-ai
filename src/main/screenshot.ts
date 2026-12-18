import { BrowserWindow, desktopCapturer, nativeImage, screen, systemPreferences } from 'electron'
import { execFile } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { promisify } from 'node:util'
import type { ShotResult } from '../shared/types'
import { preloadPath, rendererUrl } from './util'
import { hardenWebContents } from './security'
import { IS_MAC, IS_WINDOWS } from './platform'
import { grabScreenWindows } from './platform/win/screen'

const execFileAsync = promisify(execFile)
const SCREENCAPTURE = '/usr/sbin/screencapture'

export class ScreenPermissionError extends Error {
  detail: string
  constructor(detail = '') {
    super('SCREEN_PERMISSION')
    this.name = 'ScreenPermissionError'
    this.detail = detail
  }
}

interface Grabbed {
  dataUrl: string
  pixelWidth: number
  pixelHeight: number
  how: 'electron' | 'screencapture' | 'gdi'
}

/** 抓一块屏幕。两条路：Electron 的 desktopCapturer，抓不到就用系统 screencapture。 */
export async function grabDisplay(display: Electron.Display): Promise<Grabbed | null> {
  const dsf = display.scaleFactor
  const size = display.size

  try {
    const sources = await desktopCapturer.getSources({
      types: ['screen'],
      thumbnailSize: { width: Math.round(size.width * dsf), height: Math.round(size.height * dsf) },
      fetchWindowIcons: false
    })
    const source =
      sources.find((s) => String(s.display_id) === String(display.id)) ?? sources[0]
    if (source && !source.thumbnail.isEmpty()) {
      const px = source.thumbnail.getSize()
      if (px.width > 1 && px.height > 1) {
        return {
          dataUrl: source.thumbnail.toDataURL(),
          pixelWidth: px.width,
          pixelHeight: px.height,
          how: 'electron'
        }
      }
    }
  } catch {
    /* 换 screencapture */
  }

  if (!IS_MAC) {
    if (IS_WINDOWS) {
      try {
        const rect = screen.dipToScreenRect(null, display.bounds)
        const shot = await grabScreenWindows(rect.x, rect.y, rect.width, rect.height)
        if (shot?.dataUrl && shot.width > 1 && shot.height > 1) {
          return {
            dataUrl: shot.dataUrl,
            pixelWidth: shot.width,
            pixelHeight: shot.height,
            how: 'gdi'
          }
        }
      } catch {
        /* helper 还没启动或 GDI 抓屏不可用；由上层报抓屏失败 */
      }
    }
    return null
  }

  let tmpDir: string | null = null
  try {
    const displays = screen.getAllDisplays()
    const index = displays.findIndex((d) => d.id === display.id)
    const n = index >= 0 ? index + 1 : 1
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'zhiliao-shot-'))
    const tmp = path.join(tmpDir, 'shot.png')
    await execFileAsync(SCREENCAPTURE, ['-x', '-D', String(n), tmp], { timeout: 8000 })
    const img = nativeImage.createFromPath(tmp)
    if (!img.isEmpty()) {
      const px = img.getSize()
      if (px.width > 1 && px.height > 1) {
        return {
          dataUrl: img.toDataURL(),
          pixelWidth: px.width,
          pixelHeight: px.height,
          how: 'screencapture'
        }
      }
    }
  } catch {
    /* 两条路都不行 */
  } finally {
    if (tmpDir) {
      try {
        fs.rmSync(tmpDir, { recursive: true, force: true })
      } catch {
        /* ignore */
      }
    }
  }

  return null
}

interface OverlayState {
  win: BrowserWindow
  resolve: (r: ShotResult | null) => void
  image: string
  cssWidth: number
  cssHeight: number
  pixelWidth: number
  pixelHeight: number
  timer: NodeJS.Timeout
}

let state: OverlayState | null = null

export async function captureRegion(): Promise<ShotResult | null> {
  if (state) return null

  const display = screen.getDisplayNearestPoint(screen.getCursorScreenPoint())
  const { width, height } = display.size

  // 不再用 getMediaAccessStatus 提前拦截（那个状态经常是错的），直接抓；
  // 抓不到就等 800ms 再试一次，两次都失败才提示用户。
  let grabbed = await grabDisplay(display)
  if (!grabbed) {
    await new Promise((r) => setTimeout(r, 800))
    grabbed = await grabDisplay(display)
  }
  if (!grabbed) {
    throw new ScreenPermissionError(IS_MAC ? '两种抓屏方式都失败了' : '抓屏失败')
  }
  const shot = grabbed
  const image = shot.dataUrl
  const win = new BrowserWindow({
    x: display.bounds.x,
    y: display.bounds.y,
    width,
    height,
    frame: false,
    transparent: false,
    backgroundColor: '#000000',
    resizable: false,
    movable: false,
    minimizable: false,
    maximizable: false,
    fullscreenable: false,
    skipTaskbar: true,
    hasShadow: false,
    enableLargerThanScreen: true,
    show: false,
    webPreferences: {
      preload: preloadPath(),
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false
    }
  })

  win.setAlwaysOnTop(true, 'screen-saver')
  if (IS_MAC) {
    win.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true, skipTransformProcessType: true })
  }
  win.webContents.on('before-input-event', (_e, input) => {
    if (input.type === 'keyDown' && input.key === 'Escape') cancelOverlay()
  })
  void win.loadURL(rendererUrl('/overlay'))
  hardenWebContents(win.webContents)

  return new Promise<ShotResult | null>((resolve) => {
    const timer = setTimeout(() => cancelOverlay(), 120_000)
    state = {
      win,
      resolve,
      image,
      cssWidth: width,
      cssHeight: height,
      pixelWidth: shot.pixelWidth,
      pixelHeight: shot.pixelHeight,
      timer
    }
    win.once('ready-to-show', () => win.show())
    win.on('closed', () => {
      const s = state
      if (s?.win === win) {
        state = null
        clearTimeout(s.timer)
        s.resolve(null)
      }
    })
  })
}

function settle(result: ShotResult | null): void {
  const s = state
  if (!s) return
  state = null
  clearTimeout(s.timer)
  s.resolve(result)
  if (!s.win.isDestroyed()) s.win.close()
}

export function overlayReady(): {
  image: string
  cssWidth: number
  cssHeight: number
  pixelWidth: number
  pixelHeight: number
} | null {
  if (!state) return null
  const { image, cssWidth, cssHeight, pixelWidth, pixelHeight } = state
  return { image, cssWidth, cssHeight, pixelWidth, pixelHeight }
}

export function overlayConfirm(result: ShotResult): void {
  settle(result)
}

export function cancelOverlay(): void {
  settle(null)
}

export function isCapturing(): boolean {
  return state !== null
}

/** 设置页自检：走和正式截图完全相同的两条路，抓不到就告诉用户 */
export async function diagScreen(): Promise<{
  status: string
  ok: boolean
  size: string
  method: string
}> {
  const status = IS_MAC ? systemPreferences.getMediaAccessStatus('screen') : 'granted'
  const display = screen.getPrimaryDisplay()
  const grabbed = await grabDisplay(display)
  return {
    status,
    ok: Boolean(grabbed),
    size: grabbed ? `${grabbed.pixelWidth}×${grabbed.pixelHeight}` : '—',
    method: grabbed
      ? grabbed.how === 'electron'
        ? 'Electron'
        : IS_MAC
          ? 'screencapture'
          : '系统抓屏'
      : '都没成功'
  }
}
