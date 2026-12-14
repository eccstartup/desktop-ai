import { ApiError } from './deepseek'

/** DeepSeek ASR：整段音频一次上传，最长 120 秒，格式 WAV(16bit PCM) / Ogg Opus */
export async function transcribe(
  wav: Uint8Array,
  apiKey: string,
  baseUrl: string
): Promise<string> {
  const form = new FormData()
  form.append('file', new Blob([new Uint8Array(wav)], { type: 'audio/wav' }), 'speech.wav')

  const ctrl = new AbortController()
  const timer = setTimeout(() => ctrl.abort(), 90_000)
  try {
    const res = await fetch(`${baseUrl.replace(/\/+$/, '')}/v1/tools/asr`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${apiKey}` },
      body: form,
      signal: ctrl.signal
    })
    if (!res.ok) {
      let detail = ''
      try {
        detail = (await res.text()).slice(0, 300)
      } catch {
        /* ignore */
      }
      throw new ApiError(res.status, detail || res.statusText)
    }
    const json = (await res.json()) as { text?: string }
    return (json.text ?? '').trim()
  } finally {
    clearTimeout(timer)
  }
}
