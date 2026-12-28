import crypto from 'node:crypto'
import fs from 'node:fs'
import { describe, expect, it } from 'vitest'
import { appendTaskEvent } from '../src/main/agent/tasklog'
import { writeFileAtomicDurable } from '../src/main/store'

const enabled = process.env['ZHILIAO_FAULT_WORKER'] === '1'

function crash(): never {
  process.kill(process.pid, 'SIGKILL')
  // SIGKILL 不会返回；保底让类型与异常路径明确。
  throw new Error('SIGKILL did not terminate worker')
}

describe.skipIf(!enabled)('fault worker', () => {
  it('performs a real durable local write and is killed at the requested boundary', () => {
    const taskId = String(process.env['ZHILIAO_FAULT_TASK_ID'] ?? '')
    const target = String(process.env['ZHILIAO_FAULT_TARGET'] ?? '')
    const boundary = String(process.env['ZHILIAO_FAULT_BOUNDARY'] ?? '')
    expect(taskId).toBeTruthy()
    expect(target).toBeTruthy()
    expect(fs.existsSync(target)).toBe(true)
    const before = fs.readFileSync(target)
    const after = Buffer.from('new')
    const callId = 'write_fault'
    appendTaskEvent(taskId, 'tool_intent', {
      callId,
      tool: 'fs_write',
      risk: 'write',
      args: { path: target, content: 'new' },
      effect: {
        id: 'eff_fault',
        taskId,
        tool: 'fs_write',
        kind: 'write',
        target: fs.realpathSync(target),
        beforeHash: crypto.createHash('sha256').update(before).digest('hex'),
        afterHash: crypto.createHash('sha256').update(after).digest('hex'),
        oneTime: true
      }
    })
    if (boundary === 'after_intent') crash()
    writeFileAtomicDurable(target, after)
    if (boundary === 'after_write') crash()
    appendTaskEvent(taskId, 'tool_result', {
      callId,
      tool: 'fs_write',
      ok: true
    })
    if (boundary === 'after_result') crash()
  })
})
