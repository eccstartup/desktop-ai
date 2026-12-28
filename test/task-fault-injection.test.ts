import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

/**
 * 真实 SIGKILL 故障注入：子进程在保存意图、写入、保存结果的边界被杀，
 * 父进程用另一套检查逻辑直接读取真实文件和任务事件，不相信被测试进程的内存标记。
 */
describe('任务副作用故障注入（真实进程被杀）', () => {
  it('意图后、写入后、结果后被杀都不会重复写入或把半截交付当成完成', async () => {
    const shared = fs.mkdtempSync(path.join(os.tmpdir(), 'zhiliao-fault-'))
    const previousUserData = process.env['ZHILIAO_TEST_USER_DATA']
    process.env['ZHILIAO_TEST_USER_DATA'] = shared
    // Windows 上没有可直接执行的 .bin/vitest shim，统一用 node 执行 vitest 入口。
    const vitest = path.join(process.cwd(), 'node_modules', 'vitest', 'vitest.mjs')
    try {
      const { reconcileUnresolvedEffects, formatRecoveryOutcomes } = await import(
        '../src/main/agent/task-recovery'
      )
      const { readTaskEvents, unresolvedToolIntents } = await import('../src/main/agent/tasklog')
      const boundaries = ['after_intent', 'after_write', 'after_result'] as const
      for (const boundary of boundaries) {
        const root = path.join(shared, `case-${boundary}`)
        fs.mkdirSync(root, { recursive: true })
        const target = path.join(root, 'note.txt')
        fs.writeFileSync(target, 'old')
        const taskId = `fault_${boundary}_${Date.now()}`
        const child = spawnSync(
          process.execPath,
          [vitest, 'run', 'test/task-fault-worker.test.ts', '--reporter=dot'],
          {
            cwd: process.cwd(),
            env: {
              ...process.env,
              ZHILIAO_TEST_USER_DATA: shared,
              ZHILIAO_FAULT_WORKER: '1',
              ZHILIAO_FAULT_TASK_ID: taskId,
              ZHILIAO_FAULT_TARGET: target,
              ZHILIAO_FAULT_BOUNDARY: boundary
            },
            encoding: 'utf8',
            timeout: 30_000
          }
        )
        expect(child.status, `${boundary}: child should die from SIGKILL`).not.toBe(0)
        const actual = fs.readFileSync(target, 'utf8')
        const events = readTaskEvents(taskId)
        if (boundary === 'after_intent') {
          expect(actual).toBe('old')
          const outcomes = reconcileUnresolvedEffects(taskId, root)
          expect(outcomes.find((item) => item.callId === 'write_fault')?.outcome).toBe('not_applied')
          expect(formatRecoveryOutcomes(outcomes)).toContain('未落盘/未发生')
        } else if (boundary === 'after_write') {
          expect(actual).toBe('new')
          const outcomes = reconcileUnresolvedEffects(taskId, root)
          expect(outcomes.find((item) => item.callId === 'write_fault')?.outcome).toBe('applied')
          // 恢复提示明确禁止重复执行已经确认落盘的写入。
          expect(formatRecoveryOutcomes(outcomes)).toContain('不要重复执行')
          expect(events.some((e) => e.type === 'tool_intent')).toBe(true)
          expect(events.some((e) => e.type === 'tool_result')).toBe(false)
          // 宿主核对后的结果应是“已落盘”，不是“结果未知”；真实写入只有一次。
          expect(fs.readFileSync(target, 'utf8')).toBe('new')
        } else {
          expect(actual).toBe('new')
          expect(events.filter((e) => e.type === 'tool_intent')).toHaveLength(1)
          expect(events.filter((e) => e.type === 'tool_result')).toHaveLength(1)
          expect(unresolvedToolIntents(taskId)).toEqual([])
          expect(reconcileUnresolvedEffects(taskId, root)).toEqual([])
        }
      }
    } finally {
      if (previousUserData === undefined) delete process.env['ZHILIAO_TEST_USER_DATA']
      else process.env['ZHILIAO_TEST_USER_DATA'] = previousUserData
      fs.rmSync(shared, { recursive: true, force: true })
    }
  }, 120_000)
})
