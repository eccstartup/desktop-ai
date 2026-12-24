import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { app } from 'electron'

export const isDev = !!process.env['ELECTRON_RENDERER_URL']

/**
 * 主进程会被拆成 out/main/index.js 与 out/main/chunks/* 等多个 chunk，
 * `__dirname` 在 chunk 里是 out/main/chunks，不能再用来推 out/ 的位置。
 * 开发时 app.getAppPath() 是项目根，打包后是 app.asar 的根，二者都指向 out/ 的上一级。
 */
function rendererFile(): string {
  return path.join(app.getAppPath(), 'out', 'renderer', 'index.html')
}

/** 是否是本应用自己的页面（开发服务器或打包后的 renderer/index.html） */
export function isAppUrl(url: string): boolean {
  const dev = process.env['ELECTRON_RENDERER_URL']
  if (dev) {
    const base = dev.replace(/\/+$/, '')
    return url === base || url.startsWith(`${base}/`) || url.startsWith(`${base}#`)
  }
  try {
    const u = new URL(url)
    if (u.protocol !== 'file:') return false
    return path.resolve(fileURLToPath(u)) === path.resolve(rendererFile())
  } catch {
    return false
  }
}

export function rendererUrl(hash: string): string {
  const dev = process.env['ELECTRON_RENDERER_URL']
  if (dev) return `${dev}#${hash}`
  return `${pathToFileURL(rendererFile()).href}#${hash}`
}

export function preloadPath(): string {
  return path.join(app.getAppPath(), 'out', 'preload', 'index.js')
}

export function clamp(v: number, min: number, max: number): number {
  return Math.min(Math.max(v, min), max)
}
