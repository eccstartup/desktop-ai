import fs from 'node:fs'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('../src/main/ax', () => ({
  uiFingerprint: vi.fn()
}))
vi.mock('../src/main/platform/win/uia', () => ({
  fingerprintWindowsUi: vi.fn()
}))

import { uiFingerprint } from '../src/main/ax'
import { fingerprintWindowsUi } from '../src/main/platform/win/uia'
import { WatchManager } from '../src/main/proactive/watches'
import { agentRuntime } from '../src/main/agent/runtime'
import { dataPath } from '../src/main/store'

const files = [
  'proactive.json',
  'proactive-goals.json',
  'proactive-watch-state.json',
  'proactive-state.json',
  'proactive-commitments.json',
  'proactive-policy.json',
  'notifications.jsonl'
]

function reset(): void {
  for (const name of files) fs.rmSync(dataPath(name), { force: true })
}

describe('window title source', () => {
  beforeEach(reset)
  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('baselines first, then triggers only when the app / title filter matches', async () => {
    const isWindows = process.platform === 'win32'
    const fingerprint = isWindows
      ? vi.mocked(fingerprintWindowsUi as unknown as (hwnd?: number) => Promise<unknown>)
      : vi.mocked(uiFingerprint)
    const value = (input: { fp: string; title: string; count: number; app: string }): unknown =>
      isWindows ? { ok: true, ...input } : input
    const wm = new WatchManager()
    const watch = wm.upsert({
      name: '看合同窗口',
      goal: '看窗口',
      trigger: { type: 'window', app: 'Safari', titleContains: '合同' }
    }).watch!
    const poll = (): Promise<void> =>
      (wm as unknown as { pollWindow: (w: typeof watch) => Promise<void> }).pollWindow(watch)
    const start = vi.spyOn(agentRuntime, 'startTask').mockResolvedValue({ taskId: '', error: 'stop' })

    fingerprint.mockResolvedValue(value({ fp: '1', title: '首页', count: 1, app: 'Safari' }))
    await poll()
    expect(start).not.toHaveBeenCalled()

    fingerprint.mockResolvedValue(value({ fp: '2', title: '首页', count: 1, app: 'Mail' }))
    await poll()
    expect(start).not.toHaveBeenCalled()

    fingerprint.mockResolvedValue(value({ fp: '3', title: '合同审批', count: 1, app: 'Safari' }))
    await poll()
    expect(start).toHaveBeenCalledTimes(1)
    expect(String(start.mock.calls[0]?.[1]?.contextNote ?? '')).toContain('当前窗口发生变化')
  })
})
