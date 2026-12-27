import fs from 'node:fs'
import { createCanvas } from '@napi-rs/canvas'
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs'
import { MAX_PAGES, errorMessage, requireRegularFile } from './util'

export interface RenderedPdfPage {
  /** 1-based 页码 */
  index: number
  width: number
  height: number
  /** JPEG data URL，可直接作为模型图片输入 */
  dataUrl: string
}

export interface RenderPdfPagesOptions {
  /** 指定页码（1-based）；省略时取前 maxPages 页 */
  pages?: number[]
  /** 一次最多渲染几页，默认 4，上限 4 */
  maxPages?: number
  /** 页面图片的最大宽度，默认 1400 */
  maxWidth?: number
  /** JPEG 质量，默认 82 */
  quality?: number
}

export interface RenderedPdfPages {
  totalPages: number
  pages: RenderedPdfPage[]
  /** 还有页面没有包含在本次图片里 */
  truncated: boolean
}

/**
 * 把 PDF 页面渲染成图片，供需要看图（图表 / 扫描件 / 版式）的智能体识别。
 * 与 readPdfFile 的文字提取分开：文字提取仍保持轻量，只有显式调用才付渲染和多模态 token 成本。
 */
export async function renderPdfPageImages(
  filePath: string,
  opts: RenderPdfPagesOptions = {}
): Promise<RenderedPdfPages> {
  requireRegularFile(filePath)
  const data = new Uint8Array(fs.readFileSync(filePath))
  const task = getDocument({
    data,
    disableFontFace: true,
    useSystemFonts: false,
    verbosity: 0
  })
  try {
    let pdf: Awaited<typeof task.promise>
    try {
      pdf = await task.promise
    } catch (err) {
      const message = errorMessage(err)
      if (/password/i.test(message)) throw new Error('PDF 已加密，需要密码；内置 PDF 渲染器暂不支持密码 PDF')
      throw new Error(`PDF 无法打开：${message}`)
    }
    const totalPages = pdf.numPages
    const maxPages = Math.max(1, Math.min(4, Math.floor(opts.maxPages ?? 4)))
    const requested = opts.pages?.length
      ? [...new Set(opts.pages)].filter((n) => Number.isInteger(n) && n >= 1 && n <= totalPages).sort((a, b) => a - b)
      : Array.from({ length: Math.min(totalPages, maxPages) }, (_, index) => index + 1)
    if (!requested.length) {
      throw new Error(`没有有效页码；这份 PDF 共 ${totalPages} 页`)
    }
    if (requested.length > maxPages) {
      throw new Error(`一次最多查看 ${maxPages} 页；请用 pages 分批查看`)
    }
    const maxWidth = Math.max(480, Math.min(2400, Math.floor(opts.maxWidth ?? 1400)))
    const quality = Math.max(40, Math.min(95, Math.floor(opts.quality ?? 82)))
    const pages: RenderedPdfPage[] = []
    for (const number of requested) {
      if (pages.length >= MAX_PAGES) break
      const page = await pdf.getPage(number)
      const base = page.getViewport({ scale: 1 })
      const scale = Math.max(0.4, Math.min(3, maxWidth / Math.max(1, base.width)))
      const viewport = page.getViewport({ scale })
      const canvas = createCanvas(Math.ceil(viewport.width), Math.ceil(viewport.height))
      const ctx = canvas.getContext('2d')
      // 有些 PDF 页面透明，JPEG 没有 alpha 通道；先铺白底，避免变黑。
      ctx.fillStyle = '#ffffff'
      ctx.fillRect(0, 0, canvas.width, canvas.height)
      await page.render({
        canvasContext: ctx as unknown as Parameters<typeof page.render>[0]['canvasContext'],
        canvas: canvas as unknown as Parameters<typeof page.render>[0]['canvas'],
        viewport
      }).promise
      const jpeg = canvas.toBuffer('image/jpeg', quality)
      pages.push({
        index: number,
        width: canvas.width,
        height: canvas.height,
        dataUrl: `data:image/jpeg;base64,${jpeg.toString('base64')}`
      })
    }
    const truncated = requested.length < totalPages
    return { totalPages, pages, truncated }
  } finally {
    await task.destroy().catch(() => undefined)
  }
}
