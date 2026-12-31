import { describe, expect, it, beforeEach } from 'vitest'
import { memoryManager, tokenize, sensitiveHit, Bm25Index } from '../src/main/memory/manager'
import { parseFrontmatter, parseSkill, validateSkillName, skillManager } from '../src/main/skills/manager'
import { compactContext, approxTokens } from '../src/main/agent/context'
import { cronMatches, nextCronTime, dailyCron, validateCron } from '../src/main/automation/cron'
import { validateQuery, validateCount } from '../src/main/web/search'
import { validateUrl } from '../src/main/web/fetch'
import { DeepSeekWebProvider } from '../src/main/web/deepseek'
import { WebError } from '../src/main/web/provider'
import { mapToolName, inferRisk } from '../src/main/mcp/manager'
import { isDangerousCommand, riskNeedsConfirm } from '../src/main/agent/policy'
import { inQuietHours } from '../src/main/proactive/notify'
import { getSettings, setSettings } from '../src/main/store'
import { redactArgs, redactText } from '../src/main/agent/audit'
import { buildJudgeQuestions } from '../src/main/judge'

describe('memory', () => {
  beforeEach(() => memoryManager.clear())

  it('tokenizes chinese and english', () => {
    const tokens = tokenize('用户喜欢先看摘要 Safari')
    expect(tokens.some((t) => t.includes('用户'))).toBe(true)
    expect(tokens).toContain('safari')
  })

  it('rejects sensitive content', () => {
    expect(sensitiveHit('我的密码是 abc12345')).toBe('密码')
    expect(sensitiveHit('sk-1234567890abcdef')).toBe('API Key')
    expect(sensitiveHit('普通偏好：回答简洁')).toBeNull()
    const r = memoryManager.write({ kind: 'profile', content: 'token: sk-1234567890abcdef' })
    expect(r.ok).toBe(false)
  })

  it('writes, searches, dedupes and forgets', () => {
    const a = memoryManager.write({ kind: 'profile', content: '用户喜欢先看摘要', tags: ['偏好'], source: 'user' })
    expect(a.ok).toBe(true)
    expect(memoryManager.search('先看摘要').length).toBe(1)
    const b = memoryManager.write({ kind: 'profile', content: '用户喜欢先看摘要', tags: ['偏好'], source: 'user' })
    expect(b.ok).toBe(true)
    expect(b.merged).toBe(true)
    expect(memoryManager.list().length).toBe(1)
    const removed = memoryManager.forget({ id: a.record!.id })
    expect(removed.removed).toBe(1)
    expect(memoryManager.search('先看摘要').length).toBe(0)
  })

  it('ignores unknown memory kinds in search options', () => {
    expect(() => memoryManager.search('任意词', { kinds: ['toString'] as never })).not.toThrow()
  })

  it('bm25 ranks matching docs', () => {
    const idx = new Bm25Index()
    idx.build([
      { id: '1', text: '用户偏好先看摘要' },
      { id: '2', text: '今天天气不错' }
    ])
    const hits = idx.search('摘要', 5)
    expect(hits.has('1')).toBe(true)
    expect(hits.has('2')).toBe(false)
  })
})

describe('skills', () => {
  it('parses frontmatter and validates names', () => {
    expect(validateSkillName('browser-search')).toBe(true)
    expect(validateSkillName('Bad Name!')).toBe(false)
    const parsed = parseSkill(`---\nname: demo\ndescription: 演示技能\ntriggers: [搜索, 浏览器]\ntools: [press, key]\n---\n# 步骤\n1. 做点事`, false)
    expect(parsed?.name).toBe('demo')
    expect(parsed?.triggers).toEqual(['搜索', '浏览器'])
    expect(parseSkill('---\nname: UPPER\ndescription: x\n---\nbody', false)).toBeNull()
    expect(parseFrontmatter('no frontmatter').body).toBe('no frontmatter')
  })

  it('rejects script path traversal', async () => {
    const res = await skillManager.runScript('browser-search', '../SKILL.md', [])
    expect(res.ok).toBe(false)
  })
})

describe('context compression', () => {
  it('keeps pinned goal and latest screenshot, compresses old rounds', async () => {
    const messages: Array<{ role: 'system' | 'user' | 'assistant' | 'tool'; content: any }> = [
      { role: 'system', content: '系统说明' },
      { role: 'user', content: '目标：必须保留这个目标，禁止删除重要约束' }
    ]
    for (let i = 0; i < 10; i++) {
      messages.push({ role: 'user', content: `第 ${i} 轮问题：${'内容'.repeat(400)}` })
      messages.push({ role: 'assistant', content: `第 ${i} 轮回答：${'回答'.repeat(400)}` })
    }
    messages.push({
      role: 'user',
      content: [
        { type: 'text', text: '最新观察' },
        { type: 'image_url', image_url: { url: 'data:image/png;base64,AAA', detail: 'high' } }
      ]
    })
    const before = messages.reduce((n, m) => n + approxTokens(typeof m.content === 'string' ? m.content : ''), 0)
    const res = await compactContext(messages as never, {
      threshold: Math.max(100, before - 10),
      targetTokens: Math.max(50, before - 1),
      keepRounds: 2,
      pinned: ['目标：必须保留这个目标，禁止删除重要约束']
    })
    expect(res.compacted).toBe(true)
    expect(res.afterTokens).toBeLessThan(res.beforeTokens)
    expect(res.summary.length).toBeGreaterThan(0)
    // 最新截图保留
    const hasImg = res.messages.some((m) => Array.isArray(m.content) && m.content.some((p) => p.type === 'image_url'))
    expect(hasImg).toBe(true)
    // 首条系统消息与目标仍在
    expect(res.messages[0].role).toBe('system')
    expect(res.messages[1].role).toBe('user')
    expect(String(res.messages[1].content)).toContain('必须保留这个目标')
  })
})

describe('cron', () => {
  it('matches fields and computes next time', () => {
    expect(validateCron('0 9 * * *')).toBe(true)
    expect(validateCron('bad')).toBe(false)
    expect(validateCron('99 99 99 99 99')).toBe(false)
    expect(validateCron('*/15 9-17 * * 1-5')).toBe(true)
    const d = new Date(2026, 11, 15, 9, 0, 0)
    expect(cronMatches('0 9 * * *', d)).toBe(true)
    expect(cronMatches('0 10 * * *', d)).toBe(false)
    expect(dailyCron('09:05')).toBe('5 9 * * *')
    const next = nextCronTime('0 9 * * *', d.getTime())
    expect(next).not.toBeNull()
    expect(new Date(next!).getHours()).toBe(9)
    // 日期和星期都受限时，满足任意一个即可（标准 cron 语义）
    const monday = new Date(2026, 11, 21, 9, 0, 0)
    expect(monday.getDay()).toBe(1)
    expect(monday.getDate()).not.toBe(1)
    expect(cronMatches('0 9 1 * 1', monday)).toBe(true)
  })

  it('uses the same syntax when validating and matching cron expressions', () => {
    const date = new Date(2026, 11, 20, 9, 15)
    expect(validateCron('5/10 9 * * 7')).toBe(true)
    expect(cronMatches('5/10 9 * * 7', date)).toBe(true)
    expect(cronMatches('*,0 9 * * 7', date)).toBe(true)
    expect(validateCron('-1 9 * * *')).toBe(false)
    expect(cronMatches('0-100 9 * * *', date)).toBe(false)
  })

  it('finds the next leap-day run across a non-leap century year', () => {
    const previous = new Date(2096, 1, 29, 9, 0).getTime()
    const expected = new Date(2104, 1, 29, 9, 0).getTime()
    expect(nextCronTime('0 9 29 2 *', previous)).toBe(expected)
    expect(nextCronTime('0 9 31 2 *', previous)).toBeNull()
  })
})

describe('web validation', () => {
  it('validates query, count and url', () => {
    expect(validateQuery('')).toBeTruthy()
    expect(validateQuery('a'.repeat(129))).toBeTruthy()
    expect(validateQuery('上海天气')).toBeNull()
    expect(validateCount(0)).toBeTruthy()
    expect(validateCount(51)).toBeTruthy()
    expect(validateCount(5)).toBeNull()
    expect(validateUrl('file:///etc/passwd')).toBeTruthy()
    expect(validateUrl('https://user:pass@example.com')).toBeTruthy()
    expect(validateUrl('https://example.com/' + 'a'.repeat(8200))).toBeTruthy()
    expect(validateUrl('https://example.com/path')).toBeNull()
  })

  it('maps DeepSeek Search response and retries 429', async () => {
    let calls = 0
    const originalFetch = globalThis.fetch
    globalThis.fetch = (async () => {
      calls++
      if (calls === 1) {
        return new Response(JSON.stringify({ error: { message: 'rate limit' } }), { status: 429 })
      }
      return new Response(
        JSON.stringify({
          results: [
            { title: '标题', url: 'https://example.com', snippet: '摘要', summary: '总结', date: '2026-12-15', site_name: 'Example', rerank_score: 1.2 }
          ]
        }),
        { status: 200 }
      )
    }) as typeof fetch
    try {
      const provider = new DeepSeekWebProvider(() => ({ baseUrl: 'http://mock', apiKey: 'sk-test' }))
      const results = await provider.search({ query: '测试', count: 3 })
      expect(calls).toBe(2)
      expect(results[0]).toMatchObject({ id: 1, title: '标题', url: 'https://example.com', siteName: 'Example' })
    } finally {
      globalThis.fetch = originalFetch
    }
  })

  it('does not retry 401', async () => {
    let calls = 0
    const originalFetch = globalThis.fetch
    globalThis.fetch = (async () => {
      calls++
      return new Response(JSON.stringify({ error: { message: 'invalid key' } }), { status: 401 })
    }) as typeof fetch
    try {
      const provider = new DeepSeekWebProvider(() => ({ baseUrl: 'http://mock', apiKey: 'sk-test' }))
      await expect(provider.search({ query: '测试' })).rejects.toBeInstanceOf(WebError)
      expect(calls).toBe(1)
    } finally {
      globalThis.fetch = originalFetch
    }
  })
})

describe('mcp naming and policy', () => {
  it('maps long names under 64 chars', () => {
    const mapped = mapToolName('very-long-server-name-'.repeat(5), 'some_very_long_tool_name_'.repeat(5))
    expect(mapped.length).toBeLessThanOrEqual(64)
    expect(mapped.startsWith('mcp__')).toBe(true)
  })

  it('infers risk', () => {
    expect(inferRisk({ name: 'read_file', annotations: { readOnlyHint: true } })).toBe('safe')
    expect(inferRisk({ name: 'write_file' })).toBe('write')
    expect(inferRisk({ name: 'run_command' })).toBe('exec')
    expect(inferRisk({ name: 'mystery_tool' })).toBe('write')
  })

  it('blocks dangerous shell commands', () => {
    expect(isDangerousCommand('rm -rf /')).toBe(true)
    expect(isDangerousCommand('sudo rm foo')).toBe(true)
    expect(isDangerousCommand('/usr/bin/sudo rm foo')).toBe(true)
    expect(isDangerousCommand('rm -r -f /')).toBe(true)
    expect(isDangerousCommand('find / -delete')).toBe(true)
    expect(isDangerousCommand('git push --force')).toBe(true)
    expect(isDangerousCommand('git status')).toBe(false)
    expect(isDangerousCommand('rm -rf ./tmp')).toBe(false)
  })

  it('defaults to no confirmation (relaxed policy), confirm mode asks', () => {
    const s = getSettings()
    expect(riskNeedsConfirm({ name: 'shell', risk: 'exec' }, s)).toBe(false)
    s.agent.confirmMode = true
    expect(riskNeedsConfirm({ name: 'shell', risk: 'exec' }, s)).toBe(true)
    s.agent.confirmMode = false
    s.web.confirmMode = 'ask'
    expect(riskNeedsConfirm({ name: 'web_search', risk: 'network' }, s)).toBe(true)
    s.web.confirmMode = 'auto'
  })

  it('skips confirmation for MCP list/test but still asks for MCP config changes', () => {
    const s = getSettings()
    s.agent.confirmMode = false
    const spec = { name: 'mcp_config', risk: 'write' as const, confirm: 'ask' as const }
    expect(riskNeedsConfirm(spec, s, { action: 'list' })).toBe(false)
    expect(riskNeedsConfirm(spec, s, { action: 'test', name: 'composio' })).toBe(false)
    expect(riskNeedsConfirm(spec, s)).toBe(false)
    expect(riskNeedsConfirm(spec, s, { action: 'add', name: 'composio' })).toBe(true)
    expect(riskNeedsConfirm(spec, s, { action: 'update', name: 'composio' })).toBe(true)
    expect(riskNeedsConfirm(spec, s, { action: 'enable', name: 'composio' })).toBe(true)
    expect(riskNeedsConfirm(spec, s, { action: 'oauth_login', name: 'composio' })).toBe(true)
    s.agent.confirmMode = true
    expect(riskNeedsConfirm(spec, s, { action: 'test', name: 'composio' })).toBe(true)
    s.agent.confirmMode = false
  })

  it('keeps explicit security confirmations in the default relaxed mode', () => {
    const s = getSettings()
    s.agent.confirmMode = false
    expect(
      riskNeedsConfirm({ name: 'save_skill', risk: 'write', confirm: 'always' }, s)
    ).toBe(true)
    expect(
      riskNeedsConfirm({ name: 'memory_share', risk: 'write', confirm: 'always' }, s)
    ).toBe(true)
    expect(
      riskNeedsConfirm({ name: 'install_capability_plugin', risk: 'write', confirm: 'always' }, s)
    ).toBe(true)
  })
})

describe('notifications and redaction', () => {
  it('quiet hours wrap around midnight', () => {
    const q = { from: '22:00', to: '08:00' }
    expect(inQuietHours(new Date(2026, 0, 1, 23, 0), q)).toBe(true)
    expect(inQuietHours(new Date(2026, 0, 1, 7, 59), q)).toBe(true)
    expect(inQuietHours(new Date(2026, 0, 1, 12, 0), q)).toBe(false)
  })

  it('redacts secrets in logs and args', () => {
    expect(redactText('Authorization: Bearer abcdefghijklmnop')).not.toContain('abcdefghijklmnop')
    expect(redactArgs({ token: 'secret-value', path: '/tmp/a' })).toEqual({ token: '***', path: '/tmp/a' })
  })
})

describe('skill candidates', () => {
  it('stores, accepts and dismisses auto-proposed skills', async () => {
    const mod = await import('../src/main/skills/candidates')
    const c = mod.addCandidate({
      description: '来自任务的成功流程',
      body: '# 何时用\n测试\n\n# 步骤\n1. do it',
      taskId: 'task_abcdef',
      goal: '做一个测试任务'
    })
    expect(c.name).toMatch(/^[a-z0-9-]+$/)
    expect(mod.listCandidates().some((x) => x.id === c.id)).toBe(true)
    const acc = mod.acceptCandidate(c.id)
    expect(acc.ok).toBe(true)
    expect(skillManager.get(acc.name!)).toBeTruthy()
    expect(mod.listCandidates().some((x) => x.id === c.id)).toBe(false)
    const c2 = mod.addCandidate({ description: 'dismiss me', body: 'body', taskId: 'task_zzz', goal: 'x' })
    expect(mod.dismissCandidate(c2.id).ok).toBe(true)
    expect(mod.listCandidates().some((x) => x.id === c2.id)).toBe(false)
  })
})

describe('notification manager', () => {
  it('dedupes, quiet-hours queues and writes inbox', async () => {
    const { notificationManager } = await import('../src/main/proactive/notify')
    notificationManager.clear()
    const first = notificationManager.notify({
      title: '合同到期',
      summary: '需要确认',
      dedupeKey: 'contract-1',
      quietHours: { from: '00:00', to: '00:00' }
    })
    expect(first.ok).toBe(true)
    expect(first.duplicate).toBeUndefined()
    const second = notificationManager.notify({
      title: '合同到期',
      summary: '需要确认',
      dedupeKey: 'contract-1'
    })
    expect(second.duplicate).toBe(true)
    const queued = notificationManager.notify({
      title: '安静时段事项',
      dedupeKey: 'quiet-1',
      quietHours: { from: '00:00', to: '23:59' }
    })
    expect(queued.ok).toBe(true)
    expect(queued.queued).toBe(true)
    expect(notificationManager.list().some((n) => n.title === '合同到期')).toBe(true)
    notificationManager.clear()
  })
})

describe('settings merge', () => {
  it('deep-merges nested settings and drops unknown keys', () => {
    const before = getSettings()
    const agentBefore = { ...before.agent }
    const next = setSettings({
      agent: { confirmMode: true },
      unknownKey: 'nope'
    } as never)
    expect(next.agent.confirmMode).toBe(true)
    expect(next.agent.maxRounds).toBe(before.agent.maxRounds)
    expect(next.agent.stepRounds).toBe(before.agent.stepRounds)
    expect((next as unknown as Record<string, unknown>)['unknownKey']).toBeUndefined()
    setSettings({ agent: agentBefore })
  })
})

describe('Jev question building', () => {
  it('keeps goals with quotes and dollar signs intact', () => {
    const goal = '打开 "设置" 并输入 $& 和 \\n'
    const qs = buildJudgeQuestions(goal) as {
      completed: { instructions: string }
    }
    expect(qs.completed.instructions).toContain(goal)
    expect(() => JSON.stringify(qs)).not.toThrow()
  })
})
