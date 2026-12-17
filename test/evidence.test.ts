import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { evidenceStore } from '../src/main/agent/evidence'
import { ToolRegistry } from '../src/main/agent/tools/registry'
import {
  appendTaskEvent,
  readTaskEvents,
  unresolvedInteractions,
  unresolvedToolIntents
} from '../src/main/agent/tasklog'
import { verifyChecks } from '../src/main/agent/verifiers'

const PNG_1X1 =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/p9sAAAAASUVORK5CYII='

describe('evidence and artifacts', () => {
  it('stores visual observation evidence and can read it back', () => {
    const taskId = `task_ev_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`
    const record = evidenceStore.recordObservation({
      taskId,
      app: 'Safari',
      title: '测试页面',
      treeText: 'AXWindow "测试页面"',
      nodes: [{ id: 1, role: 'AXButton', title: '提交', value: '', actions: [] }],
      dataUrl: PNG_1X1,
      round: 1
    })
    expect(record.hasImage).toBe(true)
    const read = evidenceStore.readObservation(taskId, record.id)
    expect(read.ok).toBe(true)
    expect(read.record?.app).toBe('Safari')
    expect(read.record?.treeText).toContain('测试页面')
    expect(read.image).toBe(PNG_1X1)
    const second = evidenceStore.recordObservation({
      taskId,
      app: 'Finder',
      title: '第二帧',
      treeText: 'AXWindow "第二帧"',
      dataUrl: PNG_1X1,
      round: 2
    })
    const list = evidenceStore.listObservations(taskId)
    expect(list.map((i) => i.id)).toEqual([second.id, record.id])
    expect(list[0].title).toBe('第二帧')
    expect(list[0].hasImage).toBe(true)
  })

  it('spills long tool output to an artifact instead of losing the tail', async () => {
    const taskId = `task_spill_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`
    const registry = new ToolRegistry({
      defaultMaxOutputChars: 80,
      spillOutput: ({ taskId: tid, callId, spec, text, maxChars }) => {
        const r = evidenceStore.spillOutput(tid, callId, spec.name, text, maxChars)
        return { content: r.content, artifactId: r.artifactId }
      }
    })
    registry.register(
      {
        name: 'big_output',
        description: 'big output',
        inputSchema: { type: 'object', properties: {}, required: [] },
        source: 'builtin',
        risk: 'safe',
        maxOutputChars: 80
      },
      async () => ({ ok: true, content: `HEAD-${'x'.repeat(300)}-TAIL` })
    )
    const result = await registry.execute(
      'big_output',
      {},
      {
        taskId,
        goal: 'test',
        signal: new AbortController().signal,
        source: 'chat',
        hooks: {}
      },
      'call_big'
    )
    const artifactId = (result.meta as { artifactId?: string } | undefined)?.artifactId
    expect(artifactId).toMatch(/^art_/)
    expect(result.content).toContain('read_artifact')
    expect(result.content).toContain('-TAIL')
    const full = evidenceStore.readArtifact(taskId, artifactId!, 0, 10_000)
    expect(full.ok).toBe(true)
    expect(full.content).toContain('-TAIL')
    expect(full.content.length).toBeGreaterThan(300)
  })

  it('records tool intents without results so resume never blindly replays them', () => {
    const taskId = `task_intent_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`
    appendTaskEvent(taskId, 'tool_intent', {
      callId: 'call_1',
      tool: 'click',
      risk: 'ui',
      args: { id: 4 }
    })
    appendTaskEvent(taskId, 'tool_result', {
      callId: 'call_1',
      tool: 'click',
      ok: true
    })
    appendTaskEvent(taskId, 'tool_intent', {
      callId: 'call_2',
      tool: 'fs_write',
      risk: 'write',
      args: { path: 'out.txt' }
    })
    expect(readTaskEvents(taskId)).toHaveLength(3)
    const unresolved = unresolvedToolIntents(taskId)
    expect(unresolved).toHaveLength(1)
    expect(unresolved[0]['tool']).toBe('fs_write')
  })

  it('redacts secrets before writing task events', () => {
    const taskId = `task_log_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`
    appendTaskEvent(taskId, 'finish', {
      summary: '已用 password=hunter2 登录，token=sk-1234567890abcdef',
      normal: '普通结论'
    })
    const raw = JSON.stringify(readTaskEvents(taskId))
    expect(raw).not.toContain('hunter2')
    expect(raw).not.toContain('sk-1234567890abcdef')
    expect(raw).toContain('普通结论')
  })

  it('keeps only unanswered interactions for safe restart recovery', () => {
    const taskId = `task_pending_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`
    appendTaskEvent(taskId, 'awaiting_answer', { questionId: 'q1', question: '确认 A？' })
    appendTaskEvent(taskId, 'user_answer', { questionId: 'q1' })
    appendTaskEvent(taskId, 'awaiting_answer', { questionId: 'q2', question: '确认 B？' })
    appendTaskEvent(taskId, 'awaiting_confirm', { callId: 'c1', tool: 'fs_write' })
    const pending = unresolvedInteractions(taskId)
    expect(pending.map((e) => e['questionId'] ?? e['callId'])).toEqual(['q2', 'c1'])
  })
})

describe('verification', () => {
  it('verifies file and screen checks, and marks missing checks as unverified', () => {
    const file = path.join(os.tmpdir(), `zhiliao-verify-${Date.now()}.txt`)
    fs.writeFileSync(file, '预算已通过', 'utf8')
    try {
      const result = verifyChecks(
        [
          { type: 'file_exists', path: file },
          { type: 'file_not_exists', path: `${file}.missing` },
          { type: 'file_contains', path: file, text: '预算' },
          { type: 'file_not_contains', path: file, text: '不存在的词' },
          { type: 'screen_text', text: '提交成功' },
          { type: 'screen_regex', text: '提交\\s*成功' },
          { type: 'window_title', text: '订单' },
          { type: 'app', text: 'Safari' }
        ],
        {
          screen: {
            app: 'Safari',
            title: '订单详情',
            treeText: 'AXButton 提交成功',
            nodes: [{ title: '提交' }]
          }
        }
      )
      expect(result.status).toBe('verified')
      expect(result.checks.every((c) => c.ok)).toBe(true)

      const failed = verifyChecks([{ type: 'screen_not_text', text: '提交成功' }], {
        screen: { treeText: '提交成功' }
      })
      expect(failed.status).toBe('failed')
      expect(() => fs.rmSync(file, { force: true })).not.toThrow()
    } finally {
      fs.rmSync(file, { force: true })
    }
    expect(verifyChecks(undefined, {}).status).toBe('unverified')
  })
})
