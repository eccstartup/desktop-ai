import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import http from 'node:http'
import type { AddressInfo } from 'node:net'
import { TelegramAdapter } from '../src/main/channels/telegram'
import { feishuEventToInbound } from '../src/main/channels/feishu'

describe('Telegram adapter (mock Bot API)', () => {
  let server: http.Server
  let baseUrl = ''
  const sent: Array<Record<string, unknown>> = []
  let delivered = false

  beforeAll(async () => {
    server = http.createServer((req, res) => {
      const url = req.url ?? ''
      let body = ''
      req.on('data', (c) => (body += c))
      req.on('end', () => {
        const json = (): unknown => (body ? JSON.parse(body) : {})
        const reply = (data: unknown): void => {
          res.writeHead(200, { 'Content-Type': 'application/json' })
          res.end(JSON.stringify(data))
        }
        if (url.endsWith('/getMe')) return reply({ ok: true, result: { username: 'test_bot' } })
        if (url.endsWith('/getUpdates')) {
          if (!delivered) {
            delivered = true
            return reply({
              ok: true,
              result: [
                {
                  update_id: 10,
                  message: {
                    message_id: 1,
                    from: { id: 42, is_bot: false },
                    chat: { id: 42, type: 'private' },
                    text: '你好',
                    date: 1700000000
                  }
                }
              ]
            })
          }
          return reply({ ok: true, result: [] })
        }
        if (url.endsWith('/sendMessage')) {
          sent.push(json() as Record<string, unknown>)
          return reply({ ok: true, result: { message_id: 2 } })
        }
        res.writeHead(404)
        res.end('not found')
      })
    })
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    const addr = server.address() as AddressInfo
    baseUrl = `http://127.0.0.1:${addr.port}`
  })

  afterAll(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()))
  })

  it('polls, dedupes offset, receives private messages and sends buttons', async () => {
    const adapter = new TelegramAdapter({
      token: 'test-token',
      channelId: 'telegram',
      baseUrl,
      loadOffset: () => 0,
      saveOffset: () => undefined
    })
    const got = new Promise<{ text: string; chatId: string; chatType?: string }>((resolve) => {
      adapter.onMessage((msg) => resolve({ text: msg.text, chatId: msg.chatId, chatType: msg.chatType }))
    })
    await adapter.connect()
    const msg = await got
    expect(msg).toEqual({ text: '你好', chatId: '42', chatType: 'private' })
    await adapter.send('42', {
      text: '结果',
      actions: [{ id: 'prompt:p1:budget:continue', label: '继续' }]
    })
    expect(sent[0]?.['chat_id']).toBe('42')
    expect(JSON.stringify(sent[0]?.['reply_markup'])).toContain('继续')
    await adapter.disconnect()
  }, 10000)
})

describe('Feishu event parsing', () => {
  it('converts private text events and ignores groups', () => {
    const inbound = feishuEventToInbound(
      {
        message: {
          message_id: 'om_1',
          chat_id: 'oc_1',
          chat_type: 'p2p',
          message_type: 'text',
          content: JSON.stringify({ text: '帮我查一下' })
        },
        sender: { sender_id: { open_id: 'ou_1' } }
      },
      'feishu'
    )
    expect(inbound).toMatchObject({ chatId: 'oc_1', userId: 'ou_1', text: '帮我查一下', chatType: 'private' })
    expect(
      feishuEventToInbound(
        {
          message: { chat_id: 'oc_2', chat_type: 'group', message_type: 'text', content: '{"text":"hi"}' }
        },
        'feishu'
      )
    ).toBeNull()
  })
})
