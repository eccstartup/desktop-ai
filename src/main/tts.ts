import { execFile, spawn, type ChildProcess } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import type { VoiceInfo } from '../shared/types'
import { IS_WINDOWS } from './platform'

export interface SpeakOptions {
  engine: 'say' | 'deepseek'
  /** 系统语音音色名，例如 Tingting */
  sayVoice: string
  /** DeepSeek 音色：stella / tide */
  dsVoice: 'stella' | 'tide'
  rate: number
  apiKey: string
  baseUrl: string
  /** 相对 baseUrl 的语音合成路径，默认 /v1/tools/tts */
  ttsPath?: string
  headers?: Record<string, string>
  /** 该供应商是否要求 API Key；false 表示本地/免认证服务 */
  requiresApiKey?: boolean
}

let current: ChildProcess | null = null
let abortCtrl: AbortController | null = null
let cancelled = false

export function stripMarkdown(md: string): string {
  return md
    .replace(/```[\s\S]*?```/g, '（这里有一段代码，略过）')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/!\[[^\]]*\]\([^)]*\)/g, '')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/^#{1,6}\s+/gm, '')
    .replace(/^\s*[-*+]\s+/gm, '')
    .replace(/^\s*>\s?/gm, '')
    .replace(/[*_~|]/g, '')
    .replace(/\[|\]/g, '')
    .replace(/\n{2,}/g, '。\n')
    .replace(/\n/g, ' ')
    .replace(/\s{2,}/g, ' ')
    .trim()
}

function powershellArgs(script: string): string[] {
  return [
    '-NoLogo',
    '-NoProfile',
    '-NonInteractive',
    '-ExecutionPolicy',
    'Bypass',
    '-EncodedCommand',
    Buffer.from(script, 'utf16le').toString('base64')
  ]
}

function windowsRate(rate: number): number {
  // say 的 rate 是词/分钟；SAPI 的 Rate 是 -10..10，以 150 词/分钟为 0 近似换算
  return Math.max(-10, Math.min(10, Math.round((rate - 150) / 15)))
}

/** 用系统语音朗读（macOS: say；Windows: SAPI / System.Speech） */
function playSay(text: string, voice: string, rate: number): Promise<void> {
  return new Promise<void>((resolve) => {
    let child: ChildProcess
    if (IS_WINDOWS) {
      const voiceB64 = Buffer.from(voice || '', 'utf8').toString('base64')
      const textB64 = Buffer.from(text, 'utf8').toString('base64')
      const script = [
        'Add-Type -AssemblyName System.Speech',
        '$s = New-Object System.Speech.Synthesis.SpeechSynthesizer',
        `$s.Rate = ${windowsRate(rate)}`,
        `$voice = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('${voiceB64}'))`,
        '$picked = $false',
        'if ($voice) { try { $s.SelectVoice($voice); $picked = $true } catch { } }',
        'if (-not $picked) { try { $zh = $s.GetInstalledVoices() | Where-Object { $_.VoiceInfo.Culture.Name -like \'zh*\' } | Select-Object -First 1; if ($zh) { $s.SelectVoice($zh.VoiceInfo.Name) } } catch { } }',
        `$text = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('${textB64}'))`,
        '$s.Speak($text)'
      ].join('; ')
      child = spawn('powershell.exe', powershellArgs(script), {
        stdio: 'ignore',
        windowsHide: true
      })
    } else {
      child = spawn('/usr/bin/say', ['-v', voice, '-r', String(Math.round(rate))], {
        stdio: ['pipe', 'ignore', 'ignore']
      })
    }
    current = child
    const finish = (): void => {
      if (current === child) current = null
      resolve()
    }
    child.on('close', finish)
    child.on('error', finish)
    try {
      if (!IS_WINDOWS) {
        child.stdin?.write(text)
        child.stdin?.end()
      }
    } catch {
      finish()
    }
  })
}

/** 用 DeepSeek TTS 合成，再交给 afplay 播（这样也能被 kill 打断） */
async function playDeepseek(text: string, opts: SpeakOptions): Promise<void> {
  abortCtrl = new AbortController()
  const url = `${opts.baseUrl.replace(/\/+$/, '')}${opts.ttsPath ?? '/v1/tools/tts'}`
  const res = await fetch(url, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      ...(opts.headers ?? { Authorization: `Bearer ${opts.apiKey}` })
    },
    body: JSON.stringify({
      text,
      voice_id: opts.dsVoice,
      format: 'wav',
      filter_markdown: true
    }),
    signal: abortCtrl.signal
  })
  if (!res.ok) {
    let detail = ''
    try {
      detail = (await res.text()).slice(0, 160)
    } catch {
      /* ignore */
    }
    throw new Error(`DeepSeek TTS ${res.status} ${detail}`)
  }
  const buffer = Buffer.from(await res.arrayBuffer())
  if (cancelled || buffer.length < 44) return

  const file = path.join(os.tmpdir(), `zhiliao-tts-${Date.now()}-${Math.random().toString(36).slice(2)}.wav`)
  fs.writeFileSync(file, buffer)
  await new Promise<void>((resolve) => {
    let child: ChildProcess
    if (IS_WINDOWS) {
      const fileB64 = Buffer.from(file, 'utf8').toString('base64')
      const script = `Add-Type -AssemblyName System; $p = New-Object System.Media.SoundPlayer ([Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('${fileB64}'))); $p.PlaySync()`
      child = spawn('powershell.exe', powershellArgs(script), { stdio: 'ignore', windowsHide: true })
    } else {
      child = spawn('/usr/bin/afplay', [file], { stdio: 'ignore' })
    }
    current = child
    const clean = (): void => {
      if (current === child) current = null
      try {
        fs.rmSync(file, { force: true })
      } catch {
        /* ignore */
      }
      resolve()
    }
    child.on('close', clean)
    child.on('error', clean)
  })
}

/**
 * 朗读一句话。返回 'fallback' 表示 DeepSeek 语音失败、已经退回系统语音。
 */
export async function speak(text: string, opts: SpeakOptions): Promise<'ok' | 'fallback'> {
  const clean = stripMarkdown(text).slice(0, 8000)
  if (!clean) return 'ok'
  stopSpeaking()
  cancelled = false

  if (opts.engine === 'deepseek' && (opts.apiKey.trim() || opts.requiresApiKey === false)) {
    try {
      await playDeepseek(clean, opts)
      return 'ok'
    } catch {
      if (cancelled) return 'ok'
      await playSay(clean, opts.sayVoice, opts.rate)
      return 'fallback'
    }
  }

  await playSay(clean, opts.sayVoice, opts.rate)
  return 'ok'
}

export function stopSpeaking(): void {
  cancelled = true
  try {
    abortCtrl?.abort()
  } catch {
    /* ignore */
  }
  abortCtrl = null
  if (current) {
    try {
      current.kill('SIGTERM')
    } catch {
      /* ignore */
    }
    current = null
  }
}

export function isSpeaking(): boolean {
  return current !== null
}

export function listVoices(): Promise<VoiceInfo[]> {
  if (IS_WINDOWS) {
    return new Promise((resolve) => {
      const script = [
        'Add-Type -AssemblyName System.Speech',
        '$s = New-Object System.Speech.Synthesis.SpeechSynthesizer',
        '$out = @()',
        'foreach ($v in $s.GetInstalledVoices()) { $i = $v.VoiceInfo; $out += @{ name = $i.Name; locale = $i.Culture.Name; sample = $i.Description } }',
        'ConvertTo-Json -InputObject @($out) -Compress'
      ].join('; ')
      execFile(
        'powershell.exe',
        powershellArgs(script),
        { maxBuffer: 4 << 20, timeout: 8000, windowsHide: true },
        (err, stdout) => {
          if (err || !stdout) return resolve([])
          try {
            const parsed = JSON.parse(stdout.trim() || '[]') as
              | VoiceInfo
              | VoiceInfo[]
              | null
            const rows = (Array.isArray(parsed) ? parsed : parsed ? [parsed] : [])
              .filter((v) => v && typeof v.name === 'string')
              .map((v) => ({
                name: String(v.name),
                locale: String(v.locale ?? ''),
                sample: String(v.sample ?? '')
              }))
            const weight = (v: VoiceInfo): number => {
              if (v.locale.toLowerCase().startsWith('zh-cn') || v.locale.startsWith('zh_CN')) return 0
              if (v.locale.toLowerCase().startsWith('zh')) return 1
              if (v.locale.toLowerCase().startsWith('en-us')) return 2
              return 3
            }
            rows.sort((a, b) => weight(a) - weight(b) || a.name.localeCompare(b.name))
            resolve(rows)
          } catch {
            resolve([])
          }
        }
      )
    })
  }
  return new Promise((resolve) => {
    execFile('/usr/bin/say', ['-v', '?'], { maxBuffer: 4 << 20, timeout: 5000 }, (err, stdout) => {
      if (err || !stdout) return resolve([])
      const rows: VoiceInfo[] = []
      for (const line of stdout.split('\n')) {
        const m = line.match(/^(.+?)\s{2,}([a-z]{2,3}[_-][A-Za-z]{2,4})\s+#\s*(.*)$/)
        if (!m) continue
        rows.push({ name: m[1].trim(), locale: m[2], sample: m[3].trim() })
      }
      const weight = (v: VoiceInfo): number => {
        if (v.locale.startsWith('zh_CN')) return 0
        if (v.locale.startsWith('zh')) return 1
        if (v.locale.startsWith('en_US')) return 2
        return 3
      }
      rows.sort((a, b) => weight(a) - weight(b) || a.name.localeCompare(b.name))
      resolve(rows)
    })
  })
}
