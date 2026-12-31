import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { buildSelfModel, type SelfModel } from '../vendor/zhiliao-core/src/self/self-model'
import type { LiveTask } from '../src/main/agent/runtime-types'
import {
  desktopSelfStore,
  noteDesktopToolResult,
  recordDesktopSelfActivity
} from '../src/main/self/desktop-self'

process.env['ZHILIAO_TEST_USER_DATA'] = fs.mkdtempSync(
  path.join(os.tmpdir(), 'zhiliao-self-adaptation-')
)

const TOOL_NAME = 'read_report'

function modelWithVersion(version: string, agentId = 'main'): SelfModel {
  return buildSelfModel({
    host: { kind: 'desktop' },
    identity: { id: agentId, name: '知了' },
    catalog: [
      {
        id: 'ext:demo:tool:read_report',
        kind: 'tool',
        packageId: 'ext:demo',
        origin: 'local',
        version,
        provides: [TOOL_NAME],
        health: 'ready',
        enabled: true,
        tool: { name: TOOL_NAME, risk: 'safe', source: 'extension' }
      }
    ],
    // 上一次成功调用把该版本的只读工具标记为已验证。
    activities: [{ name: TOOL_NAME, version, ok: true, at: 10 }]
  })
}

describe('desktop self model follows zhiliao-core versioned capability semantics', () => {
  it('records tool failures with tool kind and the capability version', () => {
    const model = modelWithVersion('2.0.0')
    expect(model.capabilities[0]?.state.verified).toBe(true)
    const state = {
      task: { id: 'task-1', agentId: 'main' },
      selfModel: model
    } as unknown as LiveTask

    noteDesktopToolResult(state, { name: TOOL_NAME, ok: false, error: '工具超时' })

    const failure = state.selfModel?.state.recentFailures[0] as unknown as
      | Record<string, unknown>
      | undefined
    expect(failure?.['name']).toBe(TOOL_NAME)
    expect(failure?.['kind']).toBe('tool')
    expect(failure?.['version']).toBe('2.0.0')
    expect(state.selfModel?.capabilities[0]?.state.verified).toBe(false)
  })

  it('does not reuse a verified result for a different capability version', () => {
    const agentId = 'agent-version-isolation'
    const store = desktopSelfStore(agentId)
    store.initialize({ id: agentId, name: '知了', purpose: '版本隔离' })
    const previous = modelWithVersion('2.0.0', agentId)
    store.recordSelfModel(previous)
    const historyBefore = store.read().state.selfModelHistory.length
    expect(previous.capabilities[0]?.state.verified).toBe(true)

    // 旧版本的成功调用不能命中“已验证所以无需记录”的快捷路径。
    recordDesktopSelfActivity(agentId, {
      name: TOOL_NAME,
      kind: 'tool',
      version: '1.0.0',
      ok: true,
      at: 20
    })

    const latest = store.read().state.selfModelHistory.at(-1)?.model
    expect(store.read().state.selfModelHistory.length).toBe(historyBefore + 1)
    expect(latest?.state.recentSuccesses.length).toBeGreaterThan(previous.state.recentSuccesses.length)
  })
})
