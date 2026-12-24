import type { InboundMessage, OutboundMessage } from '../../shared/agent'
import type { ChannelAdapter, ChannelStatus } from './adapter'

export interface TelegramOptions {
  token: string
  channelId: string
  loadOffset: () => number
  saveOffset: (offset: number) => void
  /** 测试/代理用，默认 https://api.telegram.org */
  baseUrl?: string
}

interface TelegramUpdate {
  update_id: number
  message?: {
    message_id: number
    from?: { id: number; is_bot?: boolean }
    chat: { id: number | string; type: string }
    text?: string
    caption?: string
    photo?: Array<{ file_id: string; file_size?: number; width?: number; height?: number }>
    document?: { file_id: string; mime_type?: string; file_name?: string; file_size?: number }
    date?: number
  }
  callback_query?: {
    id: string
    from?: { id: number; is_bot?: boolean }
    data?: string
    message?: { message_id: number; chat: { id: number | string; type: string } }
  }
}

const MAX_PHOTO_BYTES = 10 * 1024 * 1024
const MAX_DOWNLOAD_BYTES = 20 * 1024 * 1024
const PHOTO_MIMES = new Set(['image/jpeg', 'image/jpg', 'image/png'])
const MIME_EXT: Record<string, string> = {
  'image/jpeg': 'jpg',
  'image/jpg': 'jpg',
  'image/png': 'png',
  'image/webp': 'webp',
  'image/gif': 'gif'
}
const EXT_MIME: Record<string, string> = {
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  png: 'image/png',
  webp: 'image/webp',
  gif: 'image/gif'
}

export class TelegramAdapter implements ChannelAdapter {
  id: string
  private running = false
  private abort = new AbortController()
  private msgCb: ((msg: InboundMessage) => void) | null = null
  private statusCb: ((s: ChannelStatus) => void) | null = null
  private offset: number
  private saveOffset: (offset: number) => void
  private base: string
  private fileBase: string

  constructor(opts: TelegramOptions) {
    this.id = opts.channelId
    this.saveOffset = opts.saveOffset
    this.offset = opts.loadOffset()
    const root = (opts.baseUrl ?? 'https://api.telegram.org').replace(/\/+$/, '')
    this.base = `${root}/bot${opts.token}`
    this.fileBase = `${root}/file/bot${opts.token}`
  }

  onMessage(cb: (msg: InboundMessage) => void): void {
    this.msgCb = cb
  }

  onStatus(cb: (status: ChannelStatus) => void): void {
    this.statusCb = cb
  }

  private emitStatus(state: ChannelStatus['state'], error?: string): void {
    this.statusCb?.({ state, error })
  }

  private async parse(res: Response): Promise<unknown> {
    const json = (await res.json().catch(() => ({}))) as {
      ok?: boolean
      result?: unknown
      description?: string
      parameters?: { retry_after?: number }
    }
    if (!res.ok || !json.ok) {
      const retry = json.parameters?.retry_after
      const err = new Error(json.description ?? `Telegram API ${res.status}`) as Error & {
        retryAfter?: number
      }
      err.retryAfter = retry
      throw err
    }
    return json.result
  }

  private api(method: string, body?: unknown, signal?: AbortSignal): Promise<unknown> {
    return fetch(`${this.base}/${method}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body ?? {}),
      signal: signal ?? this.abort.signal
    }).then((res) => this.parse(res))
  }

  private apiForm(method: string, form: FormData): Promise<unknown> {
    return fetch(`${this.base}/${method}`, {
      method: 'POST',
      body: form,
      signal: this.abort.signal
    }).then((res) => this.parse(res))
  }

  private async retry<T>(fn: () => Promise<T>): Promise<T> {
    let attempt = 0
    while (true) {
      try {
        return await fn()
      } catch (err) {
        attempt++
        if (attempt > 3) throw err
        const e = err as Error & { retryAfter?: number }
        await new Promise((r) => setTimeout(r, Math.min(10_000, (e.retryAfter ?? 1) * 1000 * attempt)))
      }
    }
  }

  async test(): Promise<{ ok: boolean; detail?: string; username?: string; error?: string }> {
    try {
      const me = (await this.api('getMe')) as { username?: string; first_name?: string }
      return { ok: true, detail: me.username ? `@${me.username}` : me.first_name, username: me.username }
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) }
    }
  }

  async connect(): Promise<void> {
    if (this.running) return
    this.running = true
    this.abort = new AbortController()
    this.emitStatus('connecting')
    try {
      await this.api('getMe')
      this.emitStatus('connected')
      void this.pollLoop()
    } catch (err) {
      this.running = false
      const msg = err instanceof Error ? err.message : String(err)
      this.emitStatus('error', msg)
      throw err
    }
  }

  private async pollLoop(): Promise<void> {
    let failures = 0
    while (this.running && !this.abort.signal.aborted) {
      try {
        const updates = (await this.api('getUpdates', {
          offset: this.offset,
          timeout: 20,
          allowed_updates: ['message', 'callback_query']
        })) as TelegramUpdate[]
        failures = 0
        for (const up of updates ?? []) {
          this.offset = Math.max(this.offset, up.update_id + 1)
          this.saveOffset(this.offset)
          const msg = await this.toInbound(up)
          if (msg) this.msgCb?.(msg)
        }
      } catch (err) {
        if (!this.running || this.abort.signal.aborted) break
        failures++
        const e = err as Error & { retryAfter?: number }
        const wait = Math.min(30_000, (e.retryAfter ?? 1) * 1000 * Math.min(4, failures))
        if (failures === 1) this.emitStatus('error', e.message)
        await new Promise((r) => setTimeout(r, Math.max(500, wait)))
        if (failures <= 2) this.emitStatus('connected')
      }
    }
  }

  private mimeFromPath(filePath: string): string | undefined {
    const ext = filePath.split('.').pop()?.toLowerCase() ?? ''
    return EXT_MIME[ext]
  }

  /** 下载 Telegram 上的图片并转成 data URL（供模型查看） */
  private async downloadFile(fileId: string): Promise<string> {
    const info = (await this.api('getFile', { file_id: fileId })) as {
      file_path?: string
      file_size?: number
    }
    if (!info.file_path) throw new Error('Telegram 没有返回文件路径')
    if ((info.file_size ?? 0) > MAX_DOWNLOAD_BYTES) throw new Error('图片超过 20MB')
    const res = await fetch(`${this.fileBase}/${info.file_path}`, { signal: this.abort.signal })
    if (!res.ok) throw new Error(`下载图片失败（HTTP ${res.status}）`)
    const buffer = Buffer.from(await res.arrayBuffer())
    if (buffer.length > MAX_DOWNLOAD_BYTES) throw new Error('图片超过 20MB')
    const mime =
      (res.headers.get('content-type') ?? '').split(';')[0].trim().toLowerCase() ||
      this.mimeFromPath(info.file_path) ||
      'image/jpeg'
    return `data:${mime};base64,${buffer.toString('base64')}`
  }

  private async toInbound(up: TelegramUpdate): Promise<InboundMessage | null> {
    if (up.message) {
      const m = up.message
      if (m.from?.is_bot) return null
      const isPrivate = m.chat.type === 'private'
      if (!isPrivate && m.chat.type !== 'group' && m.chat.type !== 'supergroup') return null
      let image: string | undefined
      const photos = [...(m.photo ?? [])].sort(
        (a, b) =>
          (b.file_size ?? 0) - (a.file_size ?? 0) ||
          (b.width ?? 0) * (b.height ?? 0) - (a.width ?? 0) * (a.height ?? 0)
      )
      // 群聊只接收文本，避免把群里的图片全部下载到本地
      const fileId = isPrivate
        ? photos[0]?.file_id ??
          (m.document?.mime_type?.startsWith('image/') ? m.document.file_id : undefined)
        : undefined
      let imageError = ''
      if (fileId) {
        try {
          image = await this.downloadFile(fileId)
        } catch (err) {
          imageError = err instanceof Error ? err.message : String(err)
        }
      }
      const baseText = m.text ?? m.caption ?? ''
      const text = imageError
        ? `${baseText}${baseText ? '\n' : ''}（图片下载失败：${imageError}）`
        : baseText
      if (!text && !image) return null
      return {
        channelId: this.id,
        chatId: String(m.chat.id),
        userId: String(m.from?.id ?? m.chat.id),
        messageId: `update:${up.update_id}`,
        text,
        image,
        ts: (m.date ?? Math.floor(Date.now() / 1000)) * 1000,
        chatType: isPrivate ? 'private' : 'group'
      }
    }
    if (up.callback_query) {
      const q = up.callback_query
      const chat = q.message?.chat
      if (!chat || chat.type !== 'private') return null
      return {
        channelId: this.id,
        chatId: String(chat.id),
        userId: String(q.from?.id ?? chat.id),
        messageId: q.id,
        text: q.data ?? '',
        actionId: q.data,
        ts: Date.now(),
        chatType: 'private'
      }
    }
    return null
  }

  private async sendImage(chatId: string, dataUrl: string): Promise<void> {
    const m = /^data:([^;,]+);base64,(.+)$/.exec(dataUrl)
    if (!m) throw new Error('图片需要是 base64 data URL')
    const mime = m[1].toLowerCase()
    const buffer = Buffer.from(m[2], 'base64')
    if (!buffer.length) throw new Error('图片内容为空')
    const asDocument = buffer.length > MAX_PHOTO_BYTES || !PHOTO_MIMES.has(mime)
    const form = new FormData()
    form.append('chat_id', chatId)
    form.append(
      asDocument ? 'document' : 'photo',
      new Blob([new Uint8Array(buffer)], { type: mime }),
      `image.${MIME_EXT[mime] ?? 'bin'}`
    )
    await this.apiForm(asDocument ? 'sendDocument' : 'sendPhoto', form)
  }

  async send(chatId: string, message: OutboundMessage): Promise<void> {
    if (message.text) {
      const body: Record<string, unknown> = {
        chat_id: chatId,
        text: message.text.slice(0, 4096),
        disable_web_page_preview: true
      }
      if (message.actions?.length) {
        body['reply_markup'] = {
          inline_keyboard: message.actions.map((a) => [
            { text: a.label, callback_data: a.id.slice(0, 64) }
          ])
        }
      }
      await this.retry(() => this.api('sendMessage', body))
    }
    for (const image of message.images ?? []) {
      if (!image) continue
      await this.retry(() => this.sendImage(chatId, image))
    }
  }

  async disconnect(): Promise<void> {
    this.running = false
    this.abort.abort()
  }
}
