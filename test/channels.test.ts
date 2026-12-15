import { describe, expect, it } from 'vitest'
import { channelManager } from '../src/main/channels/manager'
import { agentRuntime } from '../src/main/agent/runtime'

function sse(events: unknown[]): Response {
  const enc = new TextEncoder()
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const e of events) controller.enqueue(enc.encode(`data: ${JSON.stringify(e)}\n\n`))
      controller.enqueue(enc.encode('data: [DONE]\n\n'))
      controller.close()
    }
  })
  return new Response(stream, { status: 200, headers: { 'Content-Type': 'text/event-stream' } })
}

describe('IM channel pairing', () => {
  it('pairs a private chat once and ignores unpaired messages', async () => {
    channelManager.setSecrets('telegram', { token: 'test-token' })
    channelManager.upsert({ id: 'telegram', enabled: true, pairedChats: [] })
    const codeRes = channelManager.generatePairCode('telegram')
    expect(codeRes.ok).toBe(true)
    expect(codeRes.code).toBeTruthy()
    const base = {
      channelId: 'telegram',
      userId: 'u1',
      ts: Date.now(),
      chatType: 'private' as const
    }
    await channelManager.dispatchInbound({
      ...base,
      chatId: 'chat-1',
      messageId: 'm1',
      text: `/pair ${codeRes.code}`
    })
    expect(channelManager.list().find((c) => c.id === 'telegram')?.pairedChats).toContain('chat-1')
    // 配对码一次性：另一个聊天再用同一码无效
    const codeRes2 = channelManager.generatePairCode('telegram')
    await channelManager.dispatchInbound({
      ...base,
      chatId: 'chat-2',
      messageId: 'm2',
      text: `/pair ${codeRes2.code}`
    })
    expect(channelManager.list().find((c) => c.id === 'telegram')?.pairedChats).toContain('chat-2')
    await channelManager.dispatchInbound({
      ...base,
      chatId: 'chat-3',
      messageId: 'm3',
      text: `/pair ${codeRes2.code}`
    })
    expect(channelManager.list().find((c) => c.id === 'telegram')?.pairedChats).not.toContain('chat-3')
    // 群聊被忽略
    await channelManager.dispatchInbound({
      ...base,
      chatId: 'chat-9',
      chatType: 'group',
      messageId: 'm4',
      text: '帮我做点事'
    })
    expect(channelManager.list().find((c) => c.id === 'telegram')?.pairedChats).not.toContain('chat-9')
    // 配对私聊发消息 → 创建远程 Agent 任务
    process.env['DEEPSEEK_API_KEY'] = 'sk-mock-key'
    const originalFetch = globalThis.fetch
    globalThis.fetch = (async () =>
      sse([
        {
          choices: [
            {
              delta: {
                tool_calls: [
                  { index: 0, id: 'call_finish', function: { name: 'finish', arguments: '{"summary":"远程任务完成"}' } }
                ]
              }
            }
          ]
        }
      ])) as typeof fetch
    try {
      await channelManager.dispatchInbound({
        ...base,
        chatId: 'chat-1',
        messageId: 'm5',
        text: '帮我查一下'
      })
      const done = await new Promise<Record<string, unknown>>((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error('im task timeout')), 5000)
        const off = agentRuntime.onEvent((evt) => {
          if (evt['type'] === 'agent:done' && String(evt['summary']).includes('远程任务完成')) {
            clearTimeout(timer)
            off()
            resolve(evt)
          }
        })
      })
      expect(done['status']).toBe('done')
    } finally {
      globalThis.fetch = originalFetch
    }
    channelManager.delete('telegram')
  }, 15000)
})


describe('IM pairing deep link', () => {
  it('accepts /start pair_<code> from Telegram deep link', async () => {
    channelManager.setSecrets('telegram', { token: 'test-token' })
    channelManager.upsert({ id: 'telegram', enabled: true, pairedChats: [] })
    const code = channelManager.generatePairCode('telegram')
    expect(code.ok).toBe(true)
    await channelManager.dispatchInbound({
      channelId: 'telegram',
      chatId: 'chat-deeplink',
      userId: 'u2',
      messageId: 'deep1',
      text: `/start pair_${code.code}`,
      ts: Date.now(),
      chatType: 'private'
    })
    expect(channelManager.list().find((c) => c.id === 'telegram')?.pairedChats).toContain('chat-deeplink')
    channelManager.delete('telegram')
  })
})

describe('IM inbound images', () => {
  it('forwards a Telegram photo to the agent model', async () => {
    channelManager.setSecrets('telegram', { token: 'test-token' })
    channelManager.upsert({ id: 'telegram', enabled: true, pairedChats: ['chat-img'] })
    process.env['DEEPSEEK_API_KEY'] = 'sk-mock-key'
    const originalFetch = globalThis.fetch
    let modelBody = ''
    globalThis.fetch = (async (_url: unknown, init?: RequestInit) => {
      modelBody = String(init?.body ?? '')
      return sse([
        {
          choices: [
            {
              delta: {
                tool_calls: [
                  { index: 0, id: 'call_finish', function: { name: 'finish', arguments: '{"summary":"图片已查看"}' } }
                ]
              }
            }
          ]
        }
      ])
    }) as typeof fetch
    try {
      const image = 'data:image/png;base64,iVBORw0KGgo='
      const done = new Promise<void>((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error('im task timeout')), 5000)
        const off = agentRuntime.onEvent((evt) => {
          if (evt['type'] === 'agent:done' && String(evt['summary']).includes('图片已查看')) {
            clearTimeout(timer)
            off()
            resolve()
          }
        })
      })
      await channelManager.dispatchInbound({
        channelId: 'telegram',
        chatId: 'chat-img',
        userId: 'u1',
        messageId: 'img-1',
        text: '看看这张图',
        image,
        ts: Date.now(),
        chatType: 'private'
      })
      await done
      expect(modelBody).toContain('image_url')
      expect(modelBody).toContain(image)
    } finally {
      globalThis.fetch = originalFetch
      channelManager.delete('telegram')
    }
  }, 15000)
})
