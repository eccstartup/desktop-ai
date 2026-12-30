import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import { getMainAgent } from '../src/main/agents/identity-registry'
import {
  abandonPendingExtensionGrowth,
  listDesktopExtensionGrowth
} from '../src/main/extensions/growth'
import { desktopSelfStore, ensureDesktopSelfState } from '../src/main/self/desktop-self'
import { EvolutionManager } from '../vendor/zhiliao-core/src/self/index'

const testData = fs.mkdtempSync(path.join(os.tmpdir(), 'zhiliao-pending-uninstall-'))
process.env['ZHILIAO_TEST_USER_DATA'] = testData

const agentId = getMainAgent().id

afterAll(() => {
  fs.rmSync(testData, { recursive: true, force: true })
})

describe('uninstalling an extension that is waiting for approval', () => {
  it('abandons the pending evolution instead of leaving an unusable goal', async () => {
    ensureDesktopSelfState(agentId)
    const manager = new EvolutionManager({ store: desktopSelfStore(agentId) })
    const evolution = manager.createEvolution({
      title: '获取需要联网的能力',
      rung: 4,
      evidence: [{ kind: 'test', summary: '测试证据' }],
      acceptanceCriteria: ['能调用 API'],
      source: 'test'
    })
    manager.startEvolution(evolution.id)
    manager.waitForApproval(evolution.id, {
      reason: '扩展需要联网权限',
      extensionId: 'ext:needs-net',
      missing: ['network:api.example.com:connect']
    })
    expect(manager.get(evolution.id)?.status).toBe('accepted')
    expect(manager.get(evolution.id)?.pendingApproval?.extensionId).toBe('ext:needs-net')

    // 另一个扩展的待授权目标不受影响。
    const other = manager.createEvolution({
      title: '另一个能力',
      rung: 4,
      evidence: [{ kind: 'test', summary: '测试证据' }],
      acceptanceCriteria: ['能读文件'],
      source: 'test'
    })
    manager.startEvolution(other.id)
    manager.waitForApproval(other.id, {
      reason: '需要凭据',
      extensionId: 'ext:other',
      missing: ['credential:token:use']
    })

    const abandoned = await abandonPendingExtensionGrowth(agentId, 'ext:needs-net')
    expect(abandoned).toEqual([evolution.id])
    const updated = manager.get(evolution.id)
    expect(updated?.status).toBe('abandoned')
    expect(updated?.pendingApproval).toBeUndefined()
    expect(manager.get(other.id)?.status).toBe('accepted')
    expect(manager.get(other.id)?.pendingApproval?.extensionId).toBe('ext:other')
    const snapshot = listDesktopExtensionGrowth(agentId)
    expect(snapshot.candidates.some((candidate) => candidate.id === evolution.id)).toBe(false)
    expect(snapshot.candidates.some((candidate) => candidate.id === other.id)).toBe(true)
  })
})
