/**
 * 身份镜像的图片消息编码。
 *
 * 自我模型里的身份镜像由真实身份配置渲染为 SVG；多模态模型请求需要位图。
 * 这里用 @napi-rs/canvas 把 SVG 栅格化为 PNG data URL，作为独立图片消息
 * 与带用途说明的文字一起进入模型请求。它只用于认识自己与同伴，
 * 不提供可点击坐标，也不参与桌面截图的操作判断。
 */

import crypto from 'node:crypto'
import { createCanvas, loadImage } from '@napi-rs/canvas'

const cache = new Map<string, IdentityMirrorImage>()
const MAX_CACHE = 4

export interface IdentityMirrorImage {
  dataUrl: string
  mimeType: 'image/png'
  width: number
  height: number
  sha256: string
}

function sha256(buffer: Buffer): string {
  return crypto.createHash('sha256').update(buffer).digest('hex')
}

/** 把 SVG（或已是位图的 data URL）转成多模态请求可用的 PNG。失败返回 null。 */
export async function identityMirrorToPng(dataUrl: string): Promise<IdentityMirrorImage | null> {
  if (typeof dataUrl !== 'string') return null
  const match = /^data:image\/svg\+xml(;base64)?,(.*)$/is.exec(dataUrl)
  if (!match) {
    // 已经是 PNG / JPEG / WebP：直接使用，只记录摘要。
    if (/^data:image\/(png|jpeg|jpg|webp);base64,/i.test(dataUrl)) {
      const buffer = Buffer.from(dataUrl.split(',', 2)[1] ?? '', 'base64')
      return { dataUrl, mimeType: 'image/png', width: 0, height: 0, sha256: sha256(buffer) }
    }
    return null
  }
  let svg: Buffer
  try {
    svg = match[1]
      ? Buffer.from(match[2] ?? '', 'base64')
      : Buffer.from(decodeURIComponent(match[2] ?? ''), 'utf8')
  } catch {
    return null
  }
  const key = sha256(svg)
  const cached = cache.get(key)
  if (cached) return cached
  try {
    const image = await loadImage(svg)
    const width = Math.max(1, Math.round(image.width))
    const height = Math.max(1, Math.round(image.height))
    const canvas = createCanvas(width, height)
    const ctx = canvas.getContext('2d')
    ctx.drawImage(image, 0, 0, width, height)
    const png = canvas.toBuffer('image/png')
    const result: IdentityMirrorImage = {
      dataUrl: `data:image/png;base64,${png.toString('base64')}`,
      mimeType: 'image/png',
      width,
      height,
      sha256: sha256(png)
    }
    cache.set(key, result)
    while (cache.size > MAX_CACHE) {
      const first = cache.keys().next().value
      if (first === undefined) break
      cache.delete(first)
    }
    return result
  } catch {
    return null
  }
}

/** 测试用：清空栅格化缓存。 */
export function clearIdentityMirrorCache(): void {
  cache.clear()
}
