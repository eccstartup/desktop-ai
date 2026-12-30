import type * as lark from '@larksuiteoapi/node-sdk'
import type { InboundMessage, OutboundMessage } from '../../shared/agent'
import type { ChannelAdapter, ChannelStatus } from './adapter'

export interface FeishuOptions {
  appId: string
  appSecret: string
  channelId: string
}

interface FeishuMessageEvent {
  message?: {
    message_id?: string
    chat_id?: string
    chat_type?: string
    message_type?: string
    content?: string
  }
  sender?: { sender_id?: { open_id?: string }; sender_type?: string }
}

export function parseFeishuText(content: string | undefined): string {
  if (!content) return ''
  try {
    const obj = JSON.parse(content) as { text?: string; content?: unknown }
    if (typeof obj.text === 'string') return obj.text
    return content
  } catch {
    return content
  }
}

/** 把飞书 im.message.receive_v1 事件转成 InboundMessage（仅私聊文本） */
export function feishuEventToInbound(
  data: FeishuMessageEvent,
  channelId: string
): InboundMessage | null {
  const m = data.message
  if (!m || !m.chat_id) return null
  if (m.chat_type !== 'p2p' && m.chat_type !== 'group') return null
  if (data.sender?.sender_type && data.sender.sender_type !== 'user') return null
  if (m.message_type && m.message_type !== 'text') return null
  const text = parseFeishuText(m.content).replace(/@_user_\d+/g, '').trim()
  if (!text) return null
  return {
    channelId,
    chatId: m.chat_id,
    userId: data.sender?.sender_id?.open_id ?? m.chat_id,
    messageId: m.message_id ?? `${Date.now()}`,
    text,
    ts: Date.now(),
    chatType: m.chat_type === 'p2p' ? 'private' : 'group'
  }
}

export class FeishuAdapter implements ChannelAdapter {
  id: string
  private client: lark.Client | null = null
  private ws: lark.WSClient | null = null
  private msgCb: ((msg: InboundMessage) => void) | null = null
  private statusCb: ((s: ChannelStatus) => void) | null = null
  private running = false

  constructor(private opts: FeishuOptions) {
    this.id = opts.channelId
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

  async test(): Promise<{ ok: boolean; detail?: string; error?: string }> {
    try {
      const res = await fetch('https://open.feishu.cn/open-apis/auth/v3/tenant_access_token/internal', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ app_id: this.opts.appId, app_secret: this.opts.appSecret })
      })
      const json = (await res.json()) as { code?: number; msg?: string; tenant_access_token?: string }
      if (!res.ok || json.code !== 0 || !json.tenant_access_token) {
        return { ok: false, error: json.msg ?? `Feishu API ${res.status}` }
      }
      return { ok: true, detail: 'App 凭据有效' }
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) }
    }
  }

  async connect(): Promise<void> {
    if (this.running) return
    this.running = true
    this.emitStatus('connecting')
    try {
      // 飞书 SDK 体积大，只在真正连接渠道时加载；未配置 / 未启用渠道时不占内存。
      const lark = await import('@larksuiteoapi/node-sdk')
      this.client = new lark.Client({
        appId: this.opts.appId,
        appSecret: this.opts.appSecret,
        appType: lark.AppType.SelfBuild,
        domain: lark.Domain.Feishu
      })
      const dispatcher = new lark.EventDispatcher({}).register({
        'im.message.receive_v1': async (data: unknown) => {
          this.handleMessageEvent(data as FeishuMessageEvent)
        },
        'card.action.trigger': async (data: unknown) => {
          this.handleCardAction(data as Record<string, unknown>)
        }
      })
      this.ws = new lark.WSClient({
        appId: this.opts.appId,
        appSecret: this.opts.appSecret
      })
      await this.ws.start({ eventDispatcher: dispatcher })
      this.emitStatus('connected')
    } catch (err) {
      this.running = false
      const msg = err instanceof Error ? err.message : String(err)
      this.emitStatus('error', msg)
      throw err
    }
  }

  private handleMessageEvent(data: FeishuMessageEvent): void {
    const inbound = feishuEventToInbound(data, this.id)
    if (inbound) this.msgCb?.(inbound)
  }

  private handleCardAction(data: Record<string, unknown>): void {
    const operator = (data['operator'] ?? {}) as { open_id?: string }
    const context = (data['context'] ?? {}) as { open_chat_id?: string; open_message_id?: string }
    const action = (data['action'] ?? {}) as { value?: { actionId?: string }; value_?: unknown }
    const actionId = action.value?.actionId
    const chatId = context.open_chat_id
    if (!actionId || !chatId) return
    this.msgCb?.({
      channelId: this.id,
      chatId,
      userId: operator.open_id ?? chatId,
      messageId: `card_${context.open_message_id ?? actionId}_${Date.now()}`,
      text: actionId,
      actionId,
      ts: Date.now(),
      chatType: 'private'
    })
  }

  private async sendText(chatId: string, text: string): Promise<void> {
    if (!this.client) throw new Error('飞书渠道尚未连接')
    const client = this.client as unknown as {
      im: {
        message: {
          create: (args: {
            params: { receive_id_type: string }
            data: { receive_id: string; msg_type: string; content: string }
          }) => Promise<unknown>
        }
      }
    }
    await client.im.message.create({
      params: { receive_id_type: 'chat_id' },
      data: {
        receive_id: chatId,
        msg_type: 'text',
        content: JSON.stringify({ text })
      }
    })
  }

  private async sendCard(chatId: string, message: OutboundMessage): Promise<void> {
    const card = {
      config: { wide_screen_mode: true },
      elements: [
        {
          tag: 'div',
          text: { tag: 'lark_md', content: message.text.slice(0, 4000) }
        },
        {
          tag: 'action',
          actions: (message.actions ?? []).map((a) => ({
            tag: 'button',
            text: { tag: 'plain_text', content: a.label.slice(0, 60) },
            type: 'primary',
            value: { actionId: a.id }
          }))
        }
      ]
    }
    if (!this.client) throw new Error('飞书渠道尚未连接')
    const client = this.client as unknown as {
      im: {
        message: {
          create: (args: {
            params: { receive_id_type: string }
            data: { receive_id: string; msg_type: string; content: string }
          }) => Promise<unknown>
        }
      }
    }
    await client.im.message.create({
      params: { receive_id_type: 'chat_id' },
      data: {
        receive_id: chatId,
        msg_type: 'interactive',
        content: JSON.stringify(card)
      }
    })
  }

  async send(chatId: string, message: OutboundMessage): Promise<void> {
    // 飞书暂不支持图片出站；空消息直接忽略，避免发送空文本
    if (!message.text && !message.actions?.length) return
    let attempt = 0
    while (true) {
      try {
        if (message.actions?.length) await this.sendCard(chatId, message)
        else await this.sendText(chatId, message.text.slice(0, 4000))
        return
      } catch (err) {
        attempt++
        if (attempt > 3) throw err
        await new Promise((r) => setTimeout(r, 1000 * attempt))
      }
    }
  }

  async disconnect(): Promise<void> {
    this.running = false
    try {
      const ws = this.ws as unknown as { close?: () => void }
      ws?.close?.()
    } catch {
      /* ignore */
    }
    this.ws = null
  }
}
