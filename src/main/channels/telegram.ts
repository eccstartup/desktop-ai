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
    date?: number
  }
  callback_query?: {
    id: string
    from?: { id: number; is_bot?: boolean }
    data?: string
    message?: { message_id: number; chat: { id: number | string; type: string } }
  }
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

  constructor(opts: TelegramOptions) {
    this.id = opts.channelId
    this.saveOffset = opts.saveOffset
    this.offset = opts.loadOffset()
    this.base = `${(opts.baseUrl ?? 'https://api.telegram.org').replace(/\/+$/, '')}/bot${opts.token}`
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

  private api(method: string, body?: unknown, signal?: AbortSignal): Promise<unknown> {
    return fetch(`${this.base}/${method}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body ?? {}),
      signal: signal ?? this.abort.signal
    }).then(async (res) => {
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
    })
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
      const me = (await this.api('getMe')) as { username?: string }
      this.emitStatus('connected')
      void this.pollLoop()
      void me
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
          const msg = this.toInbound(up)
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

  private toInbound(up: TelegramUpdate): InboundMessage | null {
    if (up.message) {
      const m = up.message
      if (m.from?.is_bot) return null
      if (m.chat.type !== 'private' || !m.text) return null
      return {
        channelId: this.id,
        chatId: String(m.chat.id),
        userId: String(m.from?.id ?? m.chat.id),
        messageId: String(m.message_id),
        text: m.text,
        ts: (m.date ?? Math.floor(Date.now() / 1000)) * 1000,
        chatType: 'private'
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

  async send(chatId: string, message: OutboundMessage): Promise<void> {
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
    let attempt = 0
    while (true) {
      try {
        await this.api('sendMessage', body)
        return
      } catch (err) {
        attempt++
        const e = err as Error & { retryAfter?: number }
        if (attempt > 3) throw err
        await new Promise((r) => setTimeout(r, Math.min(10_000, (e.retryAfter ?? 1) * 1000 * attempt)))
      }
    }
  }

  async disconnect(): Promise<void> {
    this.running = false
    this.abort.abort()
  }
}
