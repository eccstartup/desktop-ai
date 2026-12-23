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
  const photoBytes = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 4])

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
                },
                {
                  update_id: 11,
                  message: {
                    message_id: 1,
                    from: { id: 42, is_bot: false },
                    chat: { id: 43, type: 'private' },
                    caption: '看看这张图',
                    photo: [
                      { file_id: 'small', file_size: 100, width: 90, height: 90 },
                      { file_id: 'big', file_size: 1000, width: 600, height: 600 }
                    ],
                    date: 1700000001
                  }
                }
              ]
            })
          }
          return reply({ ok: true, result: [] })
        }
        if (url.endsWith('/getFile')) {
          const reqBody = json() as { file_id?: string }
          return reply({
            ok: true,
            result: { file_id: reqBody.file_id, file_path: 'photos/big.jpg', file_size: photoBytes.length }
          })
        }
        if (url.includes('/photos/big.jpg')) {
          res.writeHead(200, { 'Content-Type': 'image/jpeg' })
          res.end(photoBytes)
          return
        }
        if (url.endsWith('/sendMessage')) {
          sent.push(json() as Record<string, unknown>)
          return reply({ ok: true, result: { message_id: 2 } })
        }
        if (url.endsWith('/sendPhoto') || url.endsWith('/sendDocument')) {
          sent.push({ __method: url.split('/').pop(), body })
          return reply({ ok: true, result: { message_id: 3 } })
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

  it('polls, receives text and photos, and sends text with images and buttons', async () => {
    const adapter = new TelegramAdapter({
      token: 'test-token',
      channelId: 'telegram',
      baseUrl,
      loadOffset: () => 0,
      saveOffset: () => undefined
    })
    const received: Array<{ text: string; chatId: string; chatType?: string; image?: string }> = []
    const messageIds = new Set<string>()
    const got = new Promise<void>((resolve) => {
      adapter.onMessage((msg) => {
        messageIds.add(msg.messageId)
        received.push({ text: msg.text, chatId: msg.chatId, chatType: msg.chatType, image: msg.image })
        if (received.length === 2) resolve()
      })
    })
    await adapter.connect()
    await got
    expect(received[0]).toEqual({ text: '你好', chatId: '42', chatType: 'private', image: undefined })
    expect(received[1]?.text).toBe('看看这张图')
    expect(messageIds.size).toBe(2)
    expect(received[1]?.image).toBe(`data:image/jpeg;base64,${photoBytes.toString('base64')}`)
    await adapter.send('42', {
      text: '结果',
      actions: [{ id: 'prompt:p1:budget:continue', label: '继续' }],
      images: [received[1]!.image!]
    })
    const textMsg = sent.find((m) => m['text'] === '结果')
    expect(textMsg?.['chat_id']).toBe('42')
    expect(JSON.stringify(textMsg?.['reply_markup'])).toContain('继续')
    const photoMsg = sent.find((m) => m['__method'] === 'sendPhoto')
    expect(photoMsg).toBeTruthy()
    expect(String(photoMsg?.['body'])).toContain('name="photo"')
    expect(String(photoMsg?.['body'])).toContain('name="chat_id"')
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
          message: {
            message_id: 'om_2',
            chat_id: 'oc_2',
            chat_type: 'group',
            message_type: 'text',
            content: '{"text":"hi"}'
          }
        },
        'feishu'
      )
    ).toMatchObject({ chatId: 'oc_2', text: 'hi', chatType: 'group' })
  })
})
