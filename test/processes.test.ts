import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'

const IS_WINDOWS = process.platform === 'win32'
import { ScriptManager } from '../src/main/processes'

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

/** PowerShell 5 的 >> 重定向会写成 UTF-16，用显式 ASCII 写入保证跨平台一致。 */
function appendXCommand(file: string): string {
  if (IS_WINDOWS) {
    const escaped = file.replace(/'/g, "''")
    return `Add-Content -LiteralPath '${escaped}' -Value 'x' -NoNewline -Encoding Ascii`
  }
  return `printf x >> ${JSON.stringify(file)}`
}

async function waitFor(check: () => boolean, timeoutMs = 5000): Promise<void> {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if (check()) return
    await delay(25)
  }
  throw new Error('waitFor timeout')
}

describe('managed scripts', () => {
  const managers: ScriptManager[] = []
  const dirs: string[] = []

  const manager = (): ScriptManager => {
    const m = new ScriptManager()
    managers.push(m)
    return m
  }
  const tempFile = (name: string): string => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'zhiliao-script-'))
    dirs.push(dir)
    return path.join(dir, name)
  }

  afterEach(async () => {
    for (const m of managers.splice(0)) await m.shutdown()
    for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true })
  })

  it('captures output and exit status of a foreground command', async () => {
    const m = manager()
    const res = await m.run({ command: 'printf hello', timeoutMs: 4000 })
    expect(res.ok).toBe(true)
    expect(res.output).toContain('hello')
    expect(res.exitCode).toBe(0)
    const record = m.get(res.scriptId)
    expect(record?.status).toBe('exited')
    expect(record?.outputTail).toContain('hello')
  })

  it('kills a background command and records it as stopped', async () => {
    const m = manager()
    const started = await m.run({ command: 'sleep 5', background: true })
    expect(started.ok).toBe(true)
    expect(m.listRunning()).toHaveLength(1)
    await waitFor(() => m.get(started.scriptId)?.pid !== undefined)
    const stopped = m.stop(started.scriptId)
    expect(stopped.ok).toBe(true)
    await waitFor(() => m.get(started.scriptId)?.endedAt !== undefined)
    expect(m.get(started.scriptId)?.status).toBe('stopped')
    expect(m.listRunning()).toHaveLength(0)
  })

  it('aborts a foreground command when the task signal aborts', async () => {
    const m = manager()
    const controller = new AbortController()
    const startedAt = Date.now()
    const pending = m.run({
      command: 'sleep 5',
      timeoutMs: 10_000,
      signal: controller.signal
    })
    await waitFor(() => m.listRunning().length === 1)
    controller.abort()
    const res = await pending
    expect(res.ok).toBe(false)
    expect(res.aborted).toBe(true)
    expect(res.timedOut).toBe(false)
    expect(Date.now() - startedAt).toBeLessThan(4000)
    await waitFor(() => m.listRunning().length === 0)
  })

  it('kills a command that reaches its timeout', async () => {
    const m = manager()
    const res = await m.run({ command: 'sleep 5', timeoutMs: 250 })
    expect(res.ok).toBe(false)
    expect(res.timedOut).toBe(true)
    expect(res.error).toContain('超时')
    expect(m.get(res.scriptId)?.status).toBe('failed')
  })

  it('runs a loop repeatedly and stops at maxRuns', async () => {
    const m = manager()
    const file = tempFile('loop.txt')
    const started = await m.run({
      command: appendXCommand(file),
      loop: { everyMs: 100, maxRuns: 3 },
      timeoutMs: 3000
    })
    expect(started.ok).toBe(true)
    await waitFor(() => m.get(started.scriptId)?.status === 'exited')
    expect(fs.readFileSync(file, 'utf8')).toBe('xxx')
    expect(m.get(started.scriptId)?.loop?.runCount).toBe(3)
    expect(m.listRunning()).toHaveLength(0)
  })

  it('stops a loop and prevents further runs', async () => {
    const m = manager()
    const file = tempFile('stop-loop.txt')
    const started = await m.run({
      command: appendXCommand(file),
      loop: { everyMs: 100 },
      timeoutMs: 3000
    })
    await waitFor(() => (m.get(started.scriptId)?.loop?.runCount ?? 0) >= 1)
    expect(m.stop(started.scriptId).ok).toBe(true)
    await waitFor(() => m.get(started.scriptId)?.endedAt !== undefined)
    expect(m.get(started.scriptId)?.status).toBe('stopped')
    const count = fs.readFileSync(file, 'utf8').length
    await delay(350)
    expect(fs.readFileSync(file, 'utf8').length).toBe(count)
    expect(m.listRunning()).toHaveLength(0)
  })

  it('kills script children of a stopped task', async () => {
    const m = manager()
    const started = await m.run({
      command: 'sleep 5',
      background: true,
      taskId: 'task_123'
    })
    expect(m.stopTask('task_123')).toEqual([started.scriptId])
    await waitFor(() => m.get(started.scriptId)?.endedAt !== undefined)
    expect(m.get(started.scriptId)?.status).toBe('stopped')
  })
})
