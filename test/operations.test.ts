import crypto from 'node:crypto'
import fs from 'node:fs'
import { describe, expect, it } from 'vitest'
import { OperationManager } from '../src/main/agent/operations/manager'
import { dataPath } from '../src/main/store'
import type { OperationObservation } from '../src/shared/operations'

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

async function waitFor(check: () => boolean, timeoutMs = 2500): Promise<void> {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if (check()) return
    await delay(15)
  }
  throw new Error('waitFor timeout')
}

function createManual(manager: OperationManager, extra: Record<string, unknown> = {}) {
  return manager.create({
    taskId: `task_${crypto.randomBytes(3).toString('hex')}`,
    kind: 'manual',
    label: '测试操作',
    checkIntervalMs: 60_000,
    maxCheckIntervalMs: 60_000,
    ...extra
  })
}

describe('operation manager', () => {
  it('only wakes for a terminal fact once and keeps progress updates quiet', async () => {
    const manager = new OperationManager({ pollIntervalMs: 20, storeFile: null })
    const wakes: string[] = []
    manager.onWake((wake) => wakes.push(`${wake.reason}:${wake.version}`))
    try {
      const operation = createManual(manager)
      manager.report(operation.id, { status: 'running', progress: 10, message: '渲染中' })
      await delay(60)
      expect(wakes).toHaveLength(0)
      manager.report(operation.id, { status: 'succeeded', progress: 100, message: '完成' })
      await waitFor(() => wakes.length === 1)
      const wake = manager.pendingWakesForTask(operation.taskId)[0]
      expect(wake.reason).toBe('completed')
      manager.markWakeHandled(wake)
      expect(manager.get(operation.id)?.wakeCount).toBe(1)
      manager.report(operation.id, { status: 'succeeded', progress: 100, message: '完成' })
      await delay(80)
      expect(wakes).toHaveLength(1)
      expect(manager.pendingWakesForTask(operation.taskId)).toHaveLength(0)
    } finally {
      manager.stop()
    }
  })

  it('raises one stall wake, and a later progress update can start a new wait period', async () => {
    const manager = new OperationManager({ pollIntervalMs: 15, storeFile: null })
    try {
      const operation = createManual(manager, { stallAfterMs: 45 })
      await waitFor(() => manager.pendingWakesForTask(operation.taskId).length === 1)
      const first = manager.pendingWakesForTask(operation.taskId)[0]
      expect(first.reason).toBe('stalled')
      manager.markWakeHandled(first)
      await delay(60)
      expect(manager.pendingWakesForTask(operation.taskId)).toHaveLength(0)

      manager.report(operation.id, { progress: 30, message: '又有进展' })
      await waitFor(() => manager.pendingWakesForTask(operation.taskId).length === 1)
      const second = manager.pendingWakesForTask(operation.taskId)[0]
      expect(second.reason).toBe('stalled')
      expect(second.version).toBeGreaterThan(first.version)
    } finally {
      manager.stop()
    }
  })

  it('wakes once at a deadline without making the operation terminal', async () => {
    const manager = new OperationManager({ pollIntervalMs: 15, storeFile: null })
    try {
      const operation = createManual(manager, { deadlineAt: Date.now() + 40 })
      await waitFor(() => manager.pendingWakesForTask(operation.taskId).length === 1)
      const wake = manager.pendingWakesForTask(operation.taskId)[0]
      expect(wake.reason).toBe('deadline')
      expect(manager.get(operation.id)?.status).toBe('running')
      manager.markWakeHandled(wake)
      await delay(60)
      expect(manager.pendingWakesForTask(operation.taskId)).toHaveLength(0)
    } finally {
      manager.stop()
    }
  })

  it('turns repeated checker failures into one attention wake instead of a fake failure', async () => {
    const manager = new OperationManager({ pollIntervalMs: 15, storeFile: null })
    let checks = 0
    manager.registerAdapter({
      kind: 'flaky',
      check() {
        checks += 1
        throw new Error('status endpoint unavailable')
      }
    })
    try {
      const operation = manager.create({
        taskId: `task_${crypto.randomBytes(3).toString('hex')}`,
        kind: 'flaky',
        label: '状态检查失败',
        checkIntervalMs: 15,
        maxCheckIntervalMs: 15
      })
      await waitFor(() => manager.get(operation.id)?.status === 'unknown')
      expect(checks).toBeGreaterThanOrEqual(3)
      const wake = manager.pendingWakesForTask(operation.taskId)[0]
      expect(wake.reason).toBe('attention')
      expect(manager.get(operation.id)?.error).toBeUndefined()
    } finally {
      manager.stop()
    }
  })

  it('persists facts and rebuilds a pending terminal wake after reload', () => {
    const file = `operations-test-${crypto.randomBytes(4).toString('hex')}.json`
    const taskId = 'task_restart_operation'
    try {
      const first = new OperationManager({ pollIntervalMs: 60_000, storeFile: file })
      const operation = first.create({
        taskId,
        kind: 'manual',
        label: '重启后的完成事实',
        checkIntervalMs: 60_000
      })
      first.report(operation.id, { status: 'succeeded', result: { summary: '已成功' } })
      const before = first.pendingWakesForTask(taskId)
      expect(before[0]?.reason).toBe('completed')
      first.stop()

      const second = new OperationManager({ pollIntervalMs: 60_000, storeFile: file })
      const after = second.pendingWakesForTask(taskId)
      expect(after[0]?.operationId).toBe(operation.id)
      expect(second.get(operation.id)?.result?.summary).toBe('已成功')
      second.markWakeHandled(after[0])
      expect(second.pendingWakesForTask(taskId)).toHaveLength(0)
      second.stop()
    } finally {
      try {
        fs.rmSync(dataPath(file), { force: true })
      } catch {
        /* ignore cleanup */
      }
    }
  })

  it('deduplicates identical observation payloads without bumping the version', () => {
    const manager = new OperationManager({ pollIntervalMs: 60_000, storeFile: null })
    try {
      const operation = createManual(manager)
      const observation: OperationObservation = { progress: 20, message: '处理中' }
      manager.report(operation.id, observation)
      const version = manager.get(operation.id)?.version
      manager.report(operation.id, observation)
      expect(manager.get(operation.id)?.version).toBe(version)
    } finally {
      manager.stop()
    }
  })
})
