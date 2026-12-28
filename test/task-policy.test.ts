import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  grantAllowsTool,
  makeEffectBinding,
  physicalPath,
  protectedPathReason,
  validateTaskGrant,
  verifyEffectBinding
} from '../src/main/agent/task-policy'

const cleanup: string[] = []
afterEach(() => {
  for (const dir of cleanup.splice(0)) fs.rmSync(dir, { recursive: true, force: true })
})

function temp(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
  cleanup.push(dir)
  return dir
}

describe('任务范围授权与真实路径边界', () => {
  it('只在真实落点位于授权目录时自动放行可撤销写入', () => {
    const workspace = temp('zhiliao-scope-')
    const outside = temp('zhiliao-outside-')
    const project = path.join(workspace, 'project')
    fs.mkdirSync(project)
    fs.symlinkSync(outside, path.join(project, 'escape'))
    const validated = validateTaskGrant(
      { writeRoots: [project], allowExec: true, allowedCommands: ['node test.js', 'npm test'] },
      { workspaceRoot: workspace }
    )
    expect(validated.ok).toBe(true)
    if (!validated.ok) return
    const grant = validated.grant
    expect(grantAllowsTool(grant, 'fs_write', { path: path.join(project, 'a.txt') }, workspace)).toBe(true)
    // 父目录符号链接、.. 和同前缀兄弟目录都不能绕过边界。
    expect(
      grantAllowsTool(grant, 'fs_write', { path: path.join(project, 'escape', 'a.txt') }, workspace)
    ).toBe(false)
    expect(
      grantAllowsTool(grant, 'fs_write', { path: path.join(project, '..', path.basename(outside), 'a.txt') }, workspace)
    ).toBe(false)
    expect(
      grantAllowsTool(grant, 'fs_write', { path: path.join(project + '-sibling', 'a.txt') }, workspace)
    ).toBe(false)
    // 删除永远不因范围授权自动执行；命令必须恰好在用户确认的清单里。
    expect(grantAllowsTool(grant, 'fs_delete', { path: path.join(project, 'a.txt') }, workspace)).toBe(false)
    expect(grantAllowsTool(grant, 'shell', { command: 'node test.js' }, workspace)).toBe(true)
    expect(grantAllowsTool(grant, 'shell', { command: 'node test.js && rm a.txt' }, workspace)).toBe(false)
    expect(grantAllowsTool(grant, 'send_message', { text: 'hi' }, workspace)).toBe(false)
  })

  it('拒绝根目录、home 和超出工作区的授权目录', () => {
    const workspace = temp('zhiliao-scope-ws-')
    const other = temp('zhiliao-scope-other-')
    expect(protectedPathReason('/')).toBeTruthy()
    expect(protectedPathReason(os.homedir())).toBeTruthy()
    const outside = validateTaskGrant({ writeRoots: [other] }, { workspaceRoot: workspace })
    expect(outside.ok).toBe(false)
    const none = validateTaskGrant({ writeRoots: [] }, { workspaceRoot: workspace })
    expect(none.ok).toBe(false)
  })

  it('解析不存在的目标时仍沿父目录的真实落点判断', () => {
    const workspace = temp('zhiliao-physical-')
    const outside = temp('zhiliao-physical-out-')
    const project = path.join(workspace, 'project')
    fs.mkdirSync(project)
    fs.symlinkSync(outside, path.join(project, 'link'))
    const target = path.join(project, 'link', 'new', 'file.txt')
    expect(physicalPath(target)).toBe(path.join(fs.realpathSync(outside), 'new', 'file.txt'))
  })
})

describe('审批绑定具体效果', () => {
  it('批准后文件被改，再执行前校验会失效', () => {
    const workspace = temp('zhiliao-effect-')
    const file = path.join(workspace, 'a.txt')
    fs.writeFileSync(file, 'old')
    const binding = makeEffectBinding({
      taskId: 'task_effect',
      tool: 'fs_write',
      args: { path: file, content: 'new' },
      workspaceRoot: workspace
    })
    expect(binding.preview).toContain('-old')
    expect(binding.preview).toContain('+new')
    expect(
      verifyEffectBinding(binding, {
        taskId: 'task_effect',
        tool: 'fs_write',
        args: { path: file, content: 'new' },
        workspaceRoot: workspace
      }).ok
    ).toBe(true)
    fs.writeFileSync(file, 'changed-by-user')
    const stale = verifyEffectBinding(binding, {
      taskId: 'task_effect',
      tool: 'fs_write',
      args: { path: file, content: 'new' },
      workspaceRoot: workspace
    })
    expect(stale.ok).toBe(false)
    expect(stale.ok ? '' : stale.error).toContain('变化')
    // 同一次同意不能拿去执行另一个内容或另一条命令。
    expect(
      verifyEffectBinding(binding, {
        taskId: 'task_effect',
        tool: 'fs_write',
        args: { path: file, content: 'different' },
        workspaceRoot: workspace
      }).ok
    ).toBe(false)
  })

  it('移动源文件变化、命令参数变化也会使旧批准失效', () => {
    const workspace = temp('zhiliao-effect-move-')
    const from = path.join(workspace, 'from.txt')
    const to = path.join(workspace, 'to.txt')
    fs.writeFileSync(from, 'same')
    const move = makeEffectBinding({
      taskId: 't',
      tool: 'fs_move',
      args: { from, to },
      workspaceRoot: workspace
    })
    expect(
      verifyEffectBinding(move, { taskId: 't', tool: 'fs_move', args: { from, to }, workspaceRoot: workspace }).ok
    ).toBe(true)
    fs.writeFileSync(from, 'different')
    expect(
      verifyEffectBinding(move, { taskId: 't', tool: 'fs_move', args: { from, to }, workspaceRoot: workspace }).ok
    ).toBe(false)
    const command = makeEffectBinding({
      taskId: 't',
      tool: 'shell',
      args: { command: 'node test.js' },
      workspaceRoot: workspace
    })
    expect(
      verifyEffectBinding(command, { taskId: 't', tool: 'shell', args: { command: 'node test.js' }, workspaceRoot: workspace }).ok
    ).toBe(true)
    expect(
      verifyEffectBinding(command, { taskId: 't', tool: 'shell', args: { command: 'node other.js' }, workspaceRoot: workspace }).ok
    ).toBe(false)
  })
})
