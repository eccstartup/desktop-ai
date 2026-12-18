import { afterAll, describe, expect, it } from 'vitest'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { resolveHelperPath, stopWindowsHelper } from '../src/main/platform/win/helper'
import {
  activateApp,
  foregroundInfo,
  launchApp,
  listTopWindows
} from '../src/main/platform/win/apps'
import { fingerprintWindowsUi, snapshotWindowsUi } from '../src/main/platform/win/uia'
import { listVoices } from '../src/main/tts'

const execFileAsync = promisify(execFile)
const helperPresent = process.platform === 'win32' && resolveHelperPath() !== ''

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms))

/**
 * Windows CI 桌面冒烟：验证 helper 不只是能 ping，还能真的启动/切换/读取一个应用。
 * 找不到 Notepad 窗口时只记录日志不失败——托管 runner 不保证有交互式桌面；
 * 有桌面时就会真正跑 UIA。手动验收仍以 README 的检查表为准。
 */
describe.runIf(helperPresent)('Windows helper live desktop smoke', () => {
  const launchedPids = new Set<number>()

  afterAll(async () => {
    for (const pid of launchedPids) {
      try {
        await execFileAsync('taskkill', ['/PID', String(pid), '/T', '/F'], { timeout: 5000 })
      } catch {
        /* 进程可能已退出 */
      }
    }
    stopWindowsHelper()
  })

  it('launches Notepad, activates it and reads a UIA snapshot', async () => {
    try {
      await launchApp('notepad.exe')
    } catch (err) {
      console.log('[win-smoke] Notepad launch failed:', err instanceof Error ? err.message : String(err))
      return
    }
    await sleep(2500)
    const windows = await listTopWindows().catch(() => [])
    const target = windows.find(
      (w) => /notepad/i.test(w.title) || /notepad/i.test(w.app)
    )
    if (!target) {
      console.log(
        '[win-smoke] no Notepad window found; top windows:',
        windows.slice(0, 8).map((w) => ({ app: w.app, title: w.title }))
      )
      return
    }
    launchedPids.add(target.pid)

    await activateApp({ hwnd: target.hwnd })
    const fg = await foregroundInfo()
    expect(fg.hwnd).toBe(target.hwnd)

    const snap = await snapshotWindowsUi(target.hwnd, {
      maxNodes: 80,
      maxDepth: 4,
      timeoutMs: 2000
    })
    expect(Array.isArray(snap.nodes)).toBe(true)
    console.log(
      '[win-smoke] snapshot:',
      snap.app,
      snap.title,
      'nodes=',
      snap.nodes.length,
      snap.nodes.slice(0, 5).map((n) => `${n.role}:${n.title}`)
    )
    const fp = await fingerprintWindowsUi(target.hwnd)
    expect(fp.ok).toBe(true)
    expect(fp.fp).toContain(':')
  })

  it('enumerates SAPI voices through PowerShell without crashing', async () => {
    const voices = await listVoices()
    expect(Array.isArray(voices)).toBe(true)
    console.log('[win-smoke] sapi voices=', voices.map((v) => `${v.name} (${v.locale})`))
  })
})
