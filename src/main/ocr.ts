import { execFile } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { promisify } from 'node:util'
import { IS_WINDOWS } from './platform'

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


/**
 * Windows 系统 OCR（Windows.Media.Ocr）。用 PowerShell 5.1 调 WinRT：
 * 优先中文识别器，没有中文语言包时用用户语言；都不可用返回明确错误。
 */
async function ocrFileWindows(
  file: string,
  timeoutMs = 20_000
): Promise<{ ok: boolean; text: string; error?: string }> {
  const fileB64 = Buffer.from(file, 'utf8').toString('base64')
  const script = `
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
[Console]::OutputEncoding = [Text.Encoding]::UTF8
try {
  Add-Type -AssemblyName System.Runtime.WindowsRuntime
  $null = [Windows.Storage.StorageFile, Windows.Storage, ContentType=WindowsRuntime]
  $null = [Windows.Media.Ocr.OcrEngine, Windows.Foundation, ContentType=WindowsRuntime]
  $null = [Windows.Graphics.Imaging.SoftwareBitmap, Windows.Foundation, ContentType=WindowsRuntime]
  $asTaskGeneric = ([System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object { $_.Name -eq 'AsTask' -and $_.GetParameters().Count -eq 1 -and $_.GetParameters()[0].ParameterType.Name -like 'IAsyncOperation*' -and $_.GetParameters()[0].ParameterType.Name -notlike '*WithProgress*' })[0]
  function Await($op, $type) {
    $task = $asTaskGeneric.MakeGenericMethod($type).Invoke($null, @($op))
    $task.Wait(-1) | Out-Null
    $task.Result
  }
  $path = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('${fileB64}'))
  $file = Await ([Windows.Storage.StorageFile]::GetFileFromPathAsync($path)) ([Windows.Storage.StorageFile])
  $stream = Await ($file.OpenAsync([Windows.Storage.FileAccessMode]::Read)) ([Windows.Storage.Streams.IRandomAccessStream])
  $decoder = Await ([Windows.Graphics.Imaging.BitmapDecoder]::CreateAsync($stream)) ([Windows.Graphics.Imaging.BitmapDecoder])
  $bitmap = Await ($decoder.GetSoftwareBitmapAsync()) ([Windows.Graphics.Imaging.SoftwareBitmap])
  $engine = $null
  foreach ($lang in [Windows.Media.Ocr.OcrEngine]::AvailableRecognizerLanguages) {
    if ($lang.LanguageTag -like 'zh*') {
      $engine = [Windows.Media.Ocr.OcrEngine]::TryCreateFromLanguage($lang)
      if ($engine) { break }
    }
  }
  if (-not $engine) { $engine = [Windows.Media.Ocr.OcrEngine]::TryCreateFromUserProfileLanguages() }
  if (-not $engine) { throw 'NO_OCR_LANGUAGE' }
  $result = Await ($engine.RecognizeAsync($bitmap)) ([Windows.Media.Ocr.OcrResult])
  $lines = @($result.Lines | ForEach-Object { $_.Text })
  @{ ok = $true; text = ($lines -join [Environment]::NewLine) } | ConvertTo-Json -Compress
} catch {
  @{ ok = $false; error = $_.Exception.Message } | ConvertTo-Json -Compress
}
`
  const encoded = Buffer.from(script, 'utf16le').toString('base64')
  try {
    const out = await execFileAsync(
      'powershell.exe',
      ['-NoLogo', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', encoded],
      { timeout: timeoutMs, maxBuffer: 4 * 1024 * 1024, windowsHide: true }
    )
    const parsed = JSON.parse(out.stdout.trim() || '{}') as { ok?: boolean; text?: string; error?: string }
    if (!parsed.ok) {
      const message = String(parsed.error ?? 'OCR 失败')
      const friendly = /NO_OCR_LANGUAGE|language|语言/i.test(message)
        ? 'Windows 没有可用的 OCR 识别语言；去「设置 → 时间和语言」安装中文语言包后再试'
        : message.slice(0, 300)
      return { ok: false, text: '', error: friendly }
    }
    return { ok: true, text: String(parsed.text ?? '') }
  } catch (err) {
    const e = err as { message?: string; stderr?: string }
    return { ok: false, text: '', error: (e.stderr || e.message || String(err)).trim().slice(0, 300) }
  }
}

export async function ocrFile(file: string, timeoutMs = 20_000): Promise<{ ok: boolean; text: string; error?: string }> {
  if (IS_WINDOWS) return ocrFileWindows(file, timeoutMs)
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
