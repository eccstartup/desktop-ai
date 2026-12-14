import path from 'node:path'

export const isDev = !!process.env['ELECTRON_RENDERER_URL']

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
