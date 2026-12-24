import type { PointStep } from '../../agent/coords'
import type { ScreenMap } from '../../../shared/types'

export interface PhysicalRect {
  x: number
  y: number
  width: number
  height: number
}

function finite(value: number | undefined): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined
}

function unitOf(step: PointStep, map: ScreenMap): [number, number] {
  const rx = finite(step.rx)
  const ry = finite(step.ry)
  if (rx !== undefined && ry !== undefined) {
    return [Math.min(1, Math.max(0, rx)), Math.min(1, Math.max(0, ry))]
  }
  return [
    Math.min(1, Math.max(0, (finite(step.x) ?? 0) / Math.max(1, map.pixelWidth))),
    Math.min(1, Math.max(0, (finite(step.y) ?? 0) / Math.max(1, map.pixelHeight)))
  ]
}

/**
 * Windows 鼠标事件要的是物理像素。不要先把相对坐标取整成 DIP 再转换——
 * 在 125% / 150% 这类非整数缩放下，那一步取整会丢掉半像素并表现为「总差一点」。
 * 这里直接在物理矩形里做一次比例换算。
 */
export function toPhysicalPoint(step: PointStep, map: ScreenMap, rect: PhysicalRect): [number, number] {
  const [ux, uy] = unitOf(step, map)
  const left = Math.round(rect.x)
  const top = Math.round(rect.y)
  const right = Math.max(left, Math.round(rect.x + rect.width) - 1)
  const bottom = Math.max(top, Math.round(rect.y + rect.height) - 1)
  return [
    Math.max(left, Math.min(right, Math.round(rect.x + ux * rect.width))),
    Math.max(top, Math.min(bottom, Math.round(rect.y + uy * rect.height)))
  ]
}
