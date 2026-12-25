import { BrowserWindow, nativeImage } from 'electron'

/** 发送给模型的最长边像素。观察和点击用相对坐标，缩放不会改变 0~1 坐标的含义。 */
export const MODEL_IMAGE_MAX_SIDE = 1600
const MODEL_IMAGE_JPEG_QUALITY = 82
/** 没超长边、但 PNG 本身已经很重的窗口/区域截图也值得转 JPEG。 */
const MODEL_IMAGE_JPEG_BYTES = 320 * 1024

export interface MarkLabel {
  id: number
  x: number
  y: number
  width: number
  height: number
}

export interface MarkedImage {
  dataUrl: string
  pixelWidth: number
  pixelHeight: number
}

function dataUrlToBuffer(dataUrl: string): Buffer {
  const idx = dataUrl.indexOf(',')
  return Buffer.from(idx >= 0 ? dataUrl.slice(idx + 1) : dataUrl, 'base64')
}

/** 等比缩放到 maxSide 以内，返回模型图片的新尺寸。 */
export function fitImageSize(
  width: number,
  height: number,
  maxSide = MODEL_IMAGE_MAX_SIDE
): { width: number; height: number; scaled: boolean } {
  const w = Math.max(1, Math.round(width))
  const h = Math.max(1, Math.round(height))
  const longest = Math.max(w, h)
  if (longest <= maxSide) return { width: w, height: h, scaled: false }
  const scale = maxSide / longest
  return {
    width: Math.max(1, Math.round(w * scale)),
    height: Math.max(1, Math.round(h * scale)),
    scaled: true
  }
}

/**
 * 模型看图前按最长边缩放并用 JPEG 重新编码；证据库里仍保留原始 PNG。
 * 图片不可解码时返回 null，由调用方保留原图继续，不能因为压缩失败打断操作。
 */
export function prepareModelImage(
  dataUrl: string,
  maxSide = MODEL_IMAGE_MAX_SIDE
): MarkedImage | null {
  try {
    const buffer = dataUrlToBuffer(dataUrl)
    const img = nativeImage.createFromBuffer(buffer)
    if (!img || img.isEmpty()) return null
    const size = img.getSize()
    if (!size.width || !size.height) return null
    const target = fitImageSize(size.width, size.height, maxSide)
    if (!target.scaled && buffer.length <= MODEL_IMAGE_JPEG_BYTES) {
      return { dataUrl, pixelWidth: size.width, pixelHeight: size.height }
    }
    const resized = target.scaled
      ? img.resize({ width: target.width, height: target.height, quality: 'best' })
      : img
    const jpeg = resized.toJPEG(MODEL_IMAGE_JPEG_QUALITY)
    if (!jpeg?.length) return null
    return {
      dataUrl: `data:image/jpeg;base64,${jpeg.toString('base64')}`,
      pixelWidth: target.width,
      pixelHeight: target.height
    }
  } catch {
    return null
  }
}

/** 从完整截图里裁剪一个区域（像素坐标）并可选放大 */
export function cropImage(
  dataUrl: string,
  rect: { x: number; y: number; width: number; height: number },
  scale = 1
): string | null {
  try {
    const img = nativeImage.createFromBuffer(dataUrlToBuffer(dataUrl))
    const size = img.getSize()
    if (!size.width || !size.height) return null
    const x = Math.max(0, Math.min(size.width - 1, Math.round(rect.x)))
    const y = Math.max(0, Math.min(size.height - 1, Math.round(rect.y)))
    const width = Math.max(1, Math.min(size.width - x, Math.round(rect.width)))
    const height = Math.max(1, Math.min(size.height - y, Math.round(rect.height)))
    let cropped = img.crop({ x, y, width, height })
    if (scale !== 1) {
      const s = Math.max(1, Math.min(4, scale))
      cropped = cropped.resize({
        width: Math.round(width * s),
        height: Math.round(height * s),
        quality: 'best'
      })
    }
    return cropped.toDataURL()
  } catch {
    return null
  }
}

/** 在截图上叠加可点控件编号（Set-of-mark）。坐标是原始截图像素坐标。 */
export async function markImage(input: {
  dataUrl: string
  pixelWidth: number
  pixelHeight: number
  labels: MarkLabel[]
  maxSize?: number
}): Promise<MarkedImage | null> {
  const { dataUrl, labels } = input
  if (!dataUrl || !labels.length) return null
  const maxSize = input.maxSize ?? 2560
  const pixelWidth = Math.max(1, input.pixelWidth)
  const pixelHeight = Math.max(1, input.pixelHeight)
  const scale = Math.min(1, maxSize / pixelWidth, maxSize / pixelHeight)
  const w = Math.max(1, Math.round(pixelWidth * scale))
  const h = Math.max(1, Math.round(pixelHeight * scale))
  const marks = labels
    .slice(0, 80)
    .map((l) => {
      const cx = (l.x + l.width / 2) * scale
      const cy = (l.y + l.height / 2) * scale
      return `<div class="m" style="left:${Math.round(cx)}px;top:${Math.round(cy)}px">${l.id}</div>`
    })
    .join('')
  const html = `<!doctype html><html><head><meta charset="utf-8"><style>
html,body{margin:0;padding:0;background:transparent;overflow:hidden;width:${w}px;height:${h}px}
#wrap{position:relative;width:${w}px;height:${h}px}
img{position:absolute;left:0;top:0;width:${w}px;height:${h}px}
.m{position:absolute;transform:translate(-50%,-50%);background:#ff2d55;color:#fff;border:1px solid #fff;border-radius:7px;font:bold 12px -apple-system,'PingFang SC',sans-serif;padding:1px 5px;line-height:15px;box-sizing:border-box;white-space:nowrap}
</style></head><body><div id="wrap"><img id="shot" src="${dataUrl}">${marks}</div></body></html>`
  let win: BrowserWindow | null = null
  try {
    win = new BrowserWindow({
      width: w,
      height: h,
      show: false,
      frame: false,
      transparent: true,
      webPreferences: {
        offscreen: true,
        backgroundThrottling: false,
        sandbox: true,
        contextIsolation: true
      }
    })
    await win.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(html)}`)
    await win.webContents.executeJavaScript(
      'new Promise((resolve) => { const img = document.getElementById("shot"); if (img && img.complete) resolve(true); else if (img) img.onload = () => resolve(true); else resolve(false); })'
    )
    await new Promise((r) => setTimeout(r, 120))
    const captured = await Promise.race([
      win.webContents.capturePage(),
      new Promise<null>((resolve) => setTimeout(() => resolve(null), 5000))
    ])
    if (!captured) return null
    const size = captured.getSize()
    if (!size.width || !size.height) return null
    return { dataUrl: captured.toDataURL(), pixelWidth: size.width, pixelHeight: size.height }
  } catch {
    return null
  } finally {
    try {
      if (win && !win.isDestroyed()) win.destroy()
    } catch {
      /* ignore */
    }
  }
}
