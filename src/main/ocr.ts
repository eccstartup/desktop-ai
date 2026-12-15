import { execFile } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { promisify } from 'node:util'

const execFileAsync = promisify(execFile)

const OCR_SCRIPT = `
ObjC.import('Cocoa')
ObjC.import('ImageIO')
ObjC.import('Vision')

function main(argv) {
  try {
    const file = argv[0]
    const url = $.NSURL.fileURLWithPath(file)
    const src = $.CGImageSourceCreateWithURL(url, null)
    if (!src) return JSON.stringify({ ok: false, error: 'no-image-source' })
    const cg = $.CGImageSourceCreateImageAtIndex(src, 0, null)
    if (!cg) return JSON.stringify({ ok: false, error: 'no-cgimage' })
    const req = $.VNRecognizeTextRequest.alloc.init
    try { req.recognitionLevel = 0 } catch (e) {}
    try { req.recognitionLanguages = ['zh-Hans', 'zh-Hant', 'en-US'] } catch (e) {}
    try { req.usesLanguageCorrection = true } catch (e) {}
    const handler = $.VNImageRequestHandler.alloc.initWithCGImageOptions(cg, $.NSDictionary.dictionary)
    handler.performRequestsError($([req]), null)
    const results = req.results
    const n = results ? Number(results.count) : 0
    const lines = []
    for (let i = 0; i < n; i++) {
      const obs = results.objectAtIndex(i)
      try {
        const cand = obs.topCandidates(1)
        if (cand && Number(cand.count) > 0) lines.push(ObjC.unwrap(cand.objectAtIndex(0).string))
      } catch (e) {}
    }
    return JSON.stringify({ ok: true, text: lines.join('\\n') })
  } catch (e) {
    return JSON.stringify({ ok: false, error: String(e) })
  }
}
main(ARGV)
`

function withArg(script: string, arg: string): string {
  return script.replace('main(ARGV)', `main(${JSON.stringify([arg])})`)
}

export async function ocrFile(file: string, timeoutMs = 20_000): Promise<{ ok: boolean; text: string; error?: string }> {
  try {
    const out = await execFileAsync('/usr/bin/osascript', ['-l', 'JavaScript', '-e', withArg(OCR_SCRIPT, file)], {
      timeout: timeoutMs,
      maxBuffer: 4 * 1024 * 1024
    })
    const parsed = JSON.parse(out.stdout.trim() || '{}') as { ok?: boolean; text?: string; error?: string }
    if (!parsed.ok) return { ok: false, text: '', error: parsed.error ?? 'OCR 失败' }
    return { ok: true, text: String(parsed.text ?? '') }
  } catch (err) {
    const e = err as { message?: string; stderr?: string }
    const msg = e.stderr || e.message || String(err)
    return {
      ok: false,
      text: '',
      error: /25211|not authorized|assistive/i.test(msg) ? '没有辅助功能/自动化权限，OCR 不可用' : msg.trim().slice(0, 300)
    }
  }
}

/** 对 data URL 截图做系统 OCR（macOS Vision），失败返回结构化错误 */
export async function ocrDataUrl(dataUrl: string): Promise<{ ok: boolean; text: string; error?: string }> {
  let dir: string | null = null
  try {
    const idx = dataUrl.indexOf(',')
    const buf = Buffer.from(idx >= 0 ? dataUrl.slice(idx + 1) : dataUrl, 'base64')
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'zhiliao-ocr-'))
    const file = path.join(dir, 'shot.png')
    fs.writeFileSync(file, buf)
    return await ocrFile(file)
  } catch (err) {
    return { ok: false, text: '', error: err instanceof Error ? err.message : String(err) }
  } finally {
    if (dir) {
      try {
        fs.rmSync(dir, { recursive: true, force: true })
      } catch {
        /* ignore */
      }
    }
  }
}
