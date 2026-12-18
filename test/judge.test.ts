import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { saveConfig } from '../src/main/config'
import { resolveModelRole } from '../src/main/config/models'
import { jevDecide, judgeRound } from '../src/main/judge'

const configFile = path.join(os.tmpdir(), `zhiliao-judge-${process.pid}-${Date.now()}.json`)
process.env['ZHILIAO_CONFIG_PATH'] = configFile
const originalMainKey = process.env['DEEPSEEK_API_KEY']
const originalJevKey = process.env['JEVMODEL_API_KEY']

beforeEach(() => {
  fs.rmSync(configFile, { force: true })
  process.env['DEEPSEEK_API_KEY'] = 'sk-main-test'
  process.env['JEVMODEL_API_KEY'] = 'sk-jev-test'
})

afterEach(() => {
  vi.unstubAllGlobals()
})

afterAll(() => {
  fs.rmSync(configFile, { force: true })
  if (originalMainKey === undefined) delete process.env['DEEPSEEK_API_KEY']
  else process.env['DEEPSEEK_API_KEY'] = originalMainKey
  if (originalJevKey === undefined) delete process.env['JEVMODEL_API_KEY']
  else process.env['JEVMODEL_API_KEY'] = originalJevKey
})

describe('judgment model providers', () => {
  it('keeps the TypeSafe System One protocol by default', async () => {
    expect(resolveModelRole('judge').judgeProtocol).toBe('typesafe')
    expect(resolveModelRole('judge').chatPath).toBe('/v1/systemone')
    const fetchMock = vi.fn(async () => {
      return new Response(
        JSON.stringify({
          answers: {
            completed: { type: 'noul', noul: 0.4 },
            state: { type: 'choice', choice: 'loading', confidence: 0.7 }
          },
          usage: { input_tokens: 5 }
        }),
        { status: 200 }
      )
    })
    vi.stubGlobal('fetch', fetchMock)
    const result = await judgeRound('提交表单', '页面还在转圈')
    expect(result).toEqual({ ok: true, completed: 0.4, state: 'loading', confidence: 0.7 })
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit]
    expect(url).toContain('/v1/systemone')
    const body = JSON.parse(String(init.body)) as Record<string, unknown>
    expect(body['state']).toContain('页面还在转圈')
    expect(body['questions']).toBeTruthy()
    expect(body['messages']).toBeUndefined()
  })

  it('uses OpenAI-compatible chat completions for other providers and parses JSON', async () => {
    const saved = saveConfig({ models: { roles: { judge: 'deepseek/deepseek-flash' } } })
    expect(saved.ok).toBe(true)
    expect(resolveModelRole('judge').judgeProtocol).toBe('chat')
    expect(resolveModelRole('judge').chatPath).toBe('/chat/completions')
    const fetchMock = vi.fn(async () => {
      return new Response(
        JSON.stringify({
          choices: [
            {
              message: {
                content:
                  '```json\n{"answers":{"completed":{"type":"noul","noul":0.91},"state":{"type":"choice","choice":"Done","confidence":0.8}}}\n```'
              }
            }
          ],
          usage: { prompt_tokens: 12, completion_tokens: 8 }
        }),
        { status: 200 }
      )
    })
    vi.stubGlobal('fetch', fetchMock)
    const result = await judgeRound('提交表单', '界面显示提交成功')
    expect(result).toEqual({ ok: true, completed: 0.91, state: 'done', confidence: 0.8 })
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit]
    expect(url).toContain('/chat/completions')
    const body = JSON.parse(String(init.body)) as {
      model: string
      messages: Array<{ role: string; content: string }>
    }
    expect(body.model).toBe('deepseek-flash')
    expect(body.messages[0].role).toBe('system')
    expect(body.messages[0].content).toContain('JSON')
    expect(body.messages[1].content).toContain('页面')
  })

  it('returns a readable error when a chat provider does not return judge JSON', async () => {
    saveConfig({ models: { roles: { judge: 'deepseek/deepseek-flash' } } })
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response(JSON.stringify({ choices: [{ message: { content: '完成啦' } }] }), { status: 200 }))
    )
    const result = await jevDecide('状态', { completed: { type: 'noul' } })
    expect(result.ok).toBe(false)
    expect(result.error).toContain('判断 JSON')
  })

  it('reports a missing key for a chat provider', async () => {
    saveConfig({ models: { roles: { judge: 'deepseek/deepseek-flash' } } })
    delete process.env['DEEPSEEK_API_KEY']
    const result = await jevDecide('状态', { completed: { type: 'noul' } })
    expect(result.ok).toBe(false)
    expect(result.error).toContain('API Key')
  })

  it('uses the Responses API when the judge provider requires it', async () => {
    const saved = saveConfig({
      models: {
        providers: {
          copilot: {
            baseUrl: 'https://copilot.test/v1',
            auth: 'none',
            protocol: 'responses',
            models: [{ id: 'gpt-6.3-astra', tools: true, thinking: false }]
          }
        },
        roles: { judge: 'copilot/gpt-6.3-astra' }
      }
    })
    expect(saved.ok).toBe(true)
    const fetchMock = vi.fn(async () => {
      return new Response(
        JSON.stringify({
          output: [
            {
              type: 'message',
              content: [
                { type: 'output_text', text: '{"answers":{"completed":{"type":"noul","noul":0.8}}}' }
              ]
            }
          ],
          usage: { input_tokens: 12, output_tokens: 4 }
        }),
        { status: 200 }
      )
    })
    vi.stubGlobal('fetch', fetchMock)
    const result = await jevDecide('状态', { completed: { type: 'noul' } })
    expect(result).toEqual({ ok: true, answers: { completed: { type: 'noul', noul: 0.8 } }, tokens: 16 })
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit]
    expect(url).toBe('https://copilot.test/v1/responses')
    const body = JSON.parse(String(init.body)) as Record<string, unknown>
    expect(body['stream']).toBe(false)
    expect(body['messages']).toBeUndefined()
    expect(Array.isArray(body['input'])).toBe(true)
  })
})
