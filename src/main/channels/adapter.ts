import type { InboundMessage, OutboundMessage } from '../../shared/agent'

export type ChannelStatus = { state: 'connecting' | 'connected' | 'error'; error?: string }

export interface ChannelAdapter {
  id: string
  connect(): Promise<void>
  disconnect(): Promise<void>
  send(chatId: string, message: OutboundMessage): Promise<void>
  onMessage(cb: (msg: InboundMessage) => void): void
  onStatus(cb: (status: ChannelStatus) => void): void
  test?(): Promise<{ ok: boolean; detail?: string; username?: string; error?: string }>
}
