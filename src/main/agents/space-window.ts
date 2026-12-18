import { app, type BrowserWindow } from 'electron'
import fs from 'node:fs'
import path from 'node:path'
import { createRequire } from 'node:module'
import { parseSpaceDesktopKey } from './desktop-space'
import { IS_MAC } from '../platform'

export interface SpaceWindowAddon {
  available(): boolean
  /** 把窗口的 Space 成员关系收窄到目标 Space（会移除其它 Space） */
  bindToSpace(handle: Buffer, spaceId: number): boolean
}

const ADDON_NAME = 'zhiliao-space-window.node'
const DEBUG = process.env['ZHILIAO_SPACE_DEBUG'] === '1'

let addon: SpaceWindowAddon | null = null
let attempted = false
let warned = false

function candidatePaths(): string[] {
  const out: string[] = []
  const env = process.env['ZHILIAO_SPACE_WINDOW_ADDON']
  if (env) out.push(env)
  try {
    if (process.resourcesPath) out.push(path.join(process.resourcesPath, ADDON_NAME))
  } catch {
    /* ignore */
  }
  try {
    const appPath = app.getAppPath()
    if (appPath) {
      out.push(path.join(appPath, 'native', 'bin', ADDON_NAME))
      out.push(path.join(appPath, '..', 'native', 'bin', ADDON_NAME))
    }
  } catch {
    /* 测试 / 非 Electron 环境 */
  }
  out.push(path.join(process.cwd(), 'native', 'bin', ADDON_NAME))
  return [...new Set(out)]
}

function loadAddon(): SpaceWindowAddon | null {
  // 非 macOS 不加载原生 addon；允许测试注入假实现
  if (!IS_MAC) return addon
  if (attempted) return addon
  attempted = true
  const file = candidatePaths().find((candidate) => {
    try {
      return Boolean(candidate) && fs.existsSync(candidate)
    } catch {
      return false
    }
  })
  if (!file) {
    if (!warned) {
      warned = true
      console.warn('[知了] 找不到逐 Space 窗口绑定 addon，回退到按活动 Space 显示 / 隐藏')
    }
    return null
  }
  try {
    const requireNative = createRequire(__filename)
    const mod = requireNative(file) as Partial<SpaceWindowAddon>
    if (!mod || typeof mod.bindToSpace !== 'function' || typeof mod.available !== 'function') {
      throw new Error('addon 导出不完整')
    }
    if (!mod.available()) throw new Error('私有 Space API 不可用')
    addon = mod as SpaceWindowAddon
    return addon
  } catch (err) {
    if (!warned) {
      warned = true
      console.warn(
        '[知了] 逐 Space 窗口绑定 addon 不可用，回退到按活动 Space 显示 / 隐藏：',
        err instanceof Error ? err.message : String(err)
      )
    }
    addon = null
    return null
  }
}

export function setSpaceWindowAddonForTests(next: SpaceWindowAddon | null): void {
  addon = next
  attempted = true
  warned = true
}

export function isSpaceWindowBindingAvailable(): boolean {
  return Boolean(loadAddon())
}

/**
 * 把窗口真正绑定到它所属的 Space。
 * 只处理 `space:<ManagedSpaceID>` 键；single 模式、display 回退键或无 addon 时返回 false，
 * 调用方继续用 setVisibleOnAllWorkspaces + 按活动 Space 显示/隐藏。
 */
export function bindWindowToDesktopSpace(win: BrowserWindow, desktopKey: string): boolean {
  if (!desktopKey || desktopKey === 'single') return false
  const spaceId = parseSpaceDesktopKey(desktopKey)
  if (spaceId === null) return false
  const mod = loadAddon()
  if (!mod) {
    if (DEBUG) console.log('[知了] 绑定窗口失败：addon 不可用', { desktopKey, spaceId })
    return false
  }
  try {
    if (win.isDestroyed()) {
      if (DEBUG) console.log('[知了] 绑定窗口失败：窗口已销毁', { desktopKey, spaceId })
      return false
    }
    const handle = win.getNativeWindowHandle()
    if (!handle || handle.length < 8) {
      if (DEBUG) console.log('[知了] 绑定窗口失败：native handle 无效', { desktopKey, spaceId })
      return false
    }
    const bound = mod.bindToSpace(handle, spaceId) === true
    if (DEBUG) console.log('[知了] 绑定窗口到 Space', { desktopKey, spaceId, bound })
    return bound
  } catch (err) {
    if (DEBUG) {
      console.log('[知了] 绑定窗口异常', {
        desktopKey,
        spaceId,
        error: err instanceof Error ? err.message : String(err)
      })
    }
    if (!warned) {
      warned = true
      console.warn(
        '[知了] 绑定窗口到 Space 失败，回退到按活动 Space 显示 / 隐藏：',
        err instanceof Error ? err.message : String(err)
      )
    }
    return false
  }
}
