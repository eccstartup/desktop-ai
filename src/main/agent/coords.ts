import type { ScreenMap } from '../../shared/types'

export type PointStep = {
  rx?: number
  ry?: number
  x?: number
  y?: number
}

function finite(value: number | undefined): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined
}

function clampToView(value: number, origin: number, size: number): number {
  // Cursor coordinates are integers. Clamp to the last point inside this view so
  // rx/ry = 1 does not land on the neighbouring display or past the screen edge.
  const first = Math.round(origin)
  const last = Math.max(first, Math.round(origin + Math.max(1, size)) - 1)
  return Math.max(first, Math.min(last, Math.round(value)))
}

/** 把 0~1 的相对坐标换成全局屏幕点坐标（点，不是物理像素）。 */
export function relativeToPoint(rx: number, ry: number, map: ScreenMap): [number, number] {
  const nx = Math.min(1, Math.max(0, finite(rx) ?? 0))
  const ny = Math.min(1, Math.max(0, finite(ry) ?? 0))
  return [
    clampToView(map.originX + nx * map.screenWidth, map.originX, map.screenWidth),
    clampToView(map.originY + ny * map.screenHeight, map.originY, map.screenHeight)
  ]
}

/** 把最新观察图里的像素坐标换成屏幕点坐标；像素值按图的实际大小换算。 */
export function pixelToPoint(x: number, y: number, map: ScreenMap): [number, number] {
  const nx = finite(x) ?? 0
  const ny = finite(y) ?? 0
  const px = (nx * map.screenWidth) / Math.max(1, map.pixelWidth)
  const py = (ny * map.screenHeight) / Math.max(1, map.pixelHeight)
  return [
    clampToView(map.originX + px, map.originX, map.screenWidth),
    clampToView(map.originY + py, map.originY, map.screenHeight)
  ]
}

/** 坐标优先用相对坐标（0~1）；旧的 x/y 是相对观察图像素的坐标。 */
export function toPoints(step: PointStep, map: ScreenMap): [number, number] {
  const rx = finite(step.rx)
  const ry = finite(step.ry)
  if (rx !== undefined && ry !== undefined) return relativeToPoint(rx, ry, map)
  return pixelToPoint(step.x ?? 0, step.y ?? 0, map)
}
