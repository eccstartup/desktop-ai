import { describe, expect, it } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { ToolRegistry } from '../src/main/agent/tools/registry'
import { assertWritablePath, backupPath, rollbackTask } from '../src/main/agent/tools/fs-tools'

const ctx = {
  taskId: 'task_test',
  goal: 'test',
  signal: new AbortController().signal,
  source: 'chat',
  hooks: {}
}

describe('tool registry', () => {
  it('validates schema, truncates output, normalizes timeout', async () => {
    const reg = new ToolRegistry()
    reg.register(
      {
        name: 'demo',
        description: 'demo',
        inputSchema: {
          type: 'object',
          properties: {
            mode: { type: 'string', enum: ['a', 'b'] },
            n: { type: 'number' }
          },
          required: ['mode']
        },
        source: 'builtin',
        risk: 'safe',
        maxOutputChars: 10
      },
      async (args) => ({ ok: true, content: `${String(args['mode'])}-${'x'.repeat(50)}` })
    )
    reg.register(
      {
        name: 'slow',
        description: 'slow',
        inputSchema: { type: 'object', properties: {}, required: [] },
        source: 'builtin',
        risk: 'safe',
        timeoutMs: 30
      },
      () => new Promise((resolve) => setTimeout(() => resolve({ ok: true, content: 'late' }), 200))
    )
    reg.register(
      {
        name: 'boom',
        description: 'boom',
        inputSchema: { type: 'object', properties: {}, required: [] },
        source: 'builtin',
        risk: 'safe'
      },
      async () => {
        throw new Error('boom!')
      }
    )
    const missing = await reg.execute('demo', {}, ctx, 'c1')
    expect(missing.ok).toBe(false)
    expect(missing.error).toContain('mode')
    const badEnum = await reg.execute('demo', { mode: 'c' }, ctx, 'c2')
    expect(badEnum.ok).toBe(false)
    const ok = await reg.execute('demo', { mode: 'a' }, ctx, 'c3')
    expect(ok.ok).toBe(true)
    expect(ok.content).toContain('已截断')
    const slow = await reg.execute('slow', {}, ctx, 'c4')
    expect(slow.ok).toBe(false)
    expect(slow.error).toContain('超时')
    const boom = await reg.execute('boom', {}, ctx, 'c5')
    expect(boom.ok).toBe(false)
    expect(boom.error).toContain('boom')
    const missingTool = await reg.execute('nope', {}, ctx, 'c6')
    expect(missingTool.ok).toBe(false)
  })
})

describe('built-in fs backup / rollback', () => {
  it('protects system paths and restores files', () => {
    const protectedPath =
      process.platform === 'win32'
        ? path.join(process.env['SystemRoot'] ?? 'C:\\Windows', 'x')
        : '/System/Library/x'
    expect(assertWritablePath(protectedPath)).toContain('受系统保护')
    expect(assertWritablePath(path.join(os.tmpdir(), 'x.txt'))).toBeNull()
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'zhiliao-fs-'))
    const file = path.join(dir, 'a.txt')
    fs.writeFileSync(file, 'original')
    const taskId = `task_rollback_${Date.now()}`
    backupPath(taskId, file, 'write')
    fs.writeFileSync(file, 'changed')
    // 同一文件在一个任务里改两次，回滚仍应回到最初内容
    backupPath(taskId, file, 'write')
    fs.writeFileSync(file, 'changed-again')
    const res = rollbackTask(taskId)
    expect(res.ok).toBe(true)
    expect(fs.readFileSync(file, 'utf8')).toBe('original')
    // 删除不存在的文件也能回滚（新建文件被移除）
    const newFile = path.join(dir, 'b.txt')
    backupPath(taskId, newFile, 'write')
    fs.writeFileSync(newFile, 'new')
    expect(rollbackTask(taskId).ok).toBe(true)
    expect(fs.existsSync(newFile)).toBe(false)
    fs.rmSync(dir, { recursive: true, force: true })
  })
})
