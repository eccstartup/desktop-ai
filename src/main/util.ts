import path from 'node:path'
import { fileURLToPath } from 'node:url'

export const isDev = !!process.env['ELECTRON_RENDERER_URL']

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
    const expected = path.resolve(__dirname, '../renderer/index.html')
    return path.resolve(fileURLToPath(u)) === expected
  } catch {
    return false
  }
}

export function rendererUrl(hash: string): string {
  const dev = process.env['ELECTRON_RENDERER_URL']
  if (dev) return `${dev}#${hash}`
  return `file://${path.join(__dirname, '../renderer/index.html')}#${hash}`
}

export function preloadPath(): string {
  return path.join(__dirname, '../preload/index.js')
}

export function clamp(v: number, min: number, max: number): number {
  return Math.min(Math.max(v, min), max)
}
