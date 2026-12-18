import { afterAll, describe, expect, it } from 'vitest'
import { execFile, spawn } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { promisify } from 'node:util'
import {
  requestWindowsHelper,
  resolveHelperPath,
  stopWindowsHelper
} from '../src/main/platform/win/helper'
import {
  activateApp,
  foregroundInfo,
  launchApp,
  listTopWindows,
  type WinWindow
} from '../src/main/platform/win/apps'
import {
  actWindowsUi,
  fingerprintWindowsUi,
  snapshotWindowsUi
} from '../src/main/platform/win/uia'
import { keyPressWindows, mouseClickPhysical, typeTextWindows } from '../src/main/platform/win/input'
import { listVoices } from '../src/main/tts'
import { ocrFile } from '../src/main/ocr'

const execFileAsync = promisify(execFile)
const helperPresent = process.platform === 'win32' && resolveHelperPath() !== ''

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms))

const formExe = path.join(os.tmpdir(), `zhiliao-uia-form-${process.pid}.exe`)

async function compileTestForm(): Promise<boolean> {
  if (fs.existsSync(formExe)) return true
  const source = path.resolve(process.cwd(), 'test', 'fixtures', 'win-form.cs')
  if (!fs.existsSync(source)) return false
  const candidates = [
    process.env['WINDIR'] ? path.join(process.env['WINDIR'], 'Microsoft.NET', 'Framework64', 'v4.0.30319', 'csc.exe') : '',
    process.env['WINDIR'] ? path.join(process.env['WINDIR'], 'Microsoft.NET', 'Framework', 'v4.0.30319', 'csc.exe') : ''
  ].filter(Boolean)
  const csc = candidates.find((candidate) => fs.existsSync(candidate))
  if (!csc) return false
  try {
    await execFileAsync(
      csc,
      [
        '/nologo',
        '/target:winexe',
        '/reference:System.Windows.Forms.dll',
        '/reference:System.Drawing.dll',
        `/out:${formExe}`,
        source
      ],
      { timeout: 30_000 }
    )
    return fs.existsSync(formExe)
  } catch (err) {
    console.log('[win-smoke] form compile failed:', err instanceof Error ? err.message : String(err))
    return false
  }
}

async function waitForWindow(titlePart: string, timeoutMs = 8000): Promise<WinWindow | null> {
  const start = Date.now()
  while (Date.now() - start < timeoutMs) {
    const windows = await listTopWindows().catch(() => [])
    const found = windows.find((w) => w.title.includes(titlePart))
    if (found) return found
    await sleep(250)
  }
  return null
}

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
    fs.rmSync(formExe, { force: true })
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

    let snap = await snapshotWindowsUi(target.hwnd, {
      maxNodes: 80,
      maxDepth: 4,
      timeoutMs: 2000
    })
    // WinUI 版记事本启动后内容树可能晚一点才可读；多等几次再下结论
    for (let attempt = 0; attempt < 5 && snap.nodes.length === 0; attempt++) {
      await sleep(1000)
      snap = await snapshotWindowsUi(target.hwnd, {
        maxNodes: 80,
        maxDepth: 4,
        timeoutMs: 2000
      })
    }
    expect(Array.isArray(snap.nodes)).toBe(true)
    console.log(
      '[win-smoke] snapshot:',
      snap.app,
      snap.title,
      'nodes=',
      snap.nodes.length,
      'truncated=',
      snap.truncated,
      'elapsedMs=',
      snap.elapsedMs,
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

  it('runs Windows system OCR on an English fixture (skips when no language pack)', async () => {
    const fixture = path.resolve(process.cwd(), 'test', 'fixtures', 'ocr-en.png')
    const result = await ocrFile(fixture, 12_000)
    console.log('[win-smoke] ocr=', result)
    if (!result.ok) {
      // 托管 runner 可能没有安装 OCR 语言包；只把“脚本/调用失败”算作失败。
      expect(result.error ?? '').toMatch(/OCR|语言|language/i)
      return
    }
    expect(result.text.toLowerCase()).toContain('zhiliao')
  })

  it('drives a controlled WinForms window through UIA and SendInput', async () => {
    if (!(await compileTestForm())) {
      console.log('[win-smoke] could not compile test form; skipping')
      return
    }
    const child = spawn(formExe, [], { stdio: 'ignore' })
    if (child.pid) launchedPids.add(child.pid)
    try {
      const target = await waitForWindow('Zhiliao UIA Test Form')
      if (!target) {
        console.log('[win-smoke] test form window not found')
        return
      }
      await activateApp({ hwnd: target.hwnd })
      const fg = await foregroundInfo()
      expect(fg.hwnd).toBe(target.hwnd)

      const snap = await snapshotWindowsUi(target.hwnd, {
        maxNodes: 120,
        maxDepth: 8,
        timeoutMs: 2000
      })
      console.log(
        '[win-smoke] form snapshot:',
        snap.nodes.map((n) => `${n.role}:${n.title}/${n.value}`).slice(0, 20)
      )
      if (!snap.nodes.length) {
        console.log('[win-smoke] form UIA tree empty; runner likely has no interactive desktop')
        return
      }
      const edit = snap.nodes.find((n) => /edit/i.test(n.role))
      const button = snap.nodes.find((n) => /button/i.test(n.role) && /say/i.test(n.title))
      expect(edit).toBeDefined()
      expect(button).toBeDefined()
      if (!edit || !button) return

      await actWindowsUi(target.hwnd, edit.path, 'set_value', 'hello')
      const read = await actWindowsUi(target.hwnd, edit.path, 'read')
      expect(String(read.value ?? '')).toBe('hello')

      await actWindowsUi(target.hwnd, edit.path, 'focus')
      await typeTextWindows(' world')
      await sleep(300)
      const afterType = await actWindowsUi(target.hwnd, edit.path, 'read')
      console.log('[win-smoke] value after input.type:', afterType.value)
      expect(String(afterType.value ?? '')).toContain('world')

      await keyPressWindows('Ctrl+A')
      await sleep(250)
      const selection = await requestWindowsHelper<{ text?: string }>('selection.read', {}, 5000)
      console.log('[win-smoke] selection.read:', selection.text)
      expect(String(selection.text ?? '')).toContain('world')

      await actWindowsUi(target.hwnd, button.path, 'press')
      await sleep(400)
      const afterPress = await snapshotWindowsUi(target.hwnd, {
        maxNodes: 120,
        maxDepth: 8,
        timeoutMs: 2000
      })
      const pressedText = afterPress.nodes.map((n) => `${n.title} ${n.value}`).join(' | ')
      console.log('[win-smoke] after press:', pressedText.slice(0, 300))
      expect(pressedText.toLowerCase()).toContain('clicked:')

      const fresh = afterPress.nodes.find((n) => /button/i.test(n.role) && /say/i.test(n.title))
      const frame = fresh?.frame ?? button.frame
      await actWindowsUi(target.hwnd, edit.path, 'set_value', 'mouse')
      if (frame) {
        await mouseClickPhysical(frame.x + frame.width / 2, frame.y + frame.height / 2)
        await sleep(400)
        const afterClick = await snapshotWindowsUi(target.hwnd, {
          maxNodes: 120,
          maxDepth: 8,
          timeoutMs: 2000
        })
        const clickedText = afterClick.nodes.map((n) => `${n.title} ${n.value}`).join(' | ')
        console.log('[win-smoke] after mouse click:', clickedText.slice(0, 300))
        expect(clickedText.toLowerCase()).toContain('clicked:mouse')
      }
    } finally {
      if (child.pid) {
        try {
          await execFileAsync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { timeout: 5000 })
        } catch {
          /* 已退出 */
        }
        launchedPids.delete(child.pid)
      }
    }
  })

  it('captures the virtual desktop through the GDI fallback', async () => {
    const shot = await requestWindowsHelper<{
      dataUrl?: string
      width?: number
      height?: number
    }>('screen.grab', { width: 128, height: 128 }, 15_000)
    console.log('[win-smoke] screen.grab:', shot.width, shot.height, (shot.dataUrl ?? '').slice(0, 30))
    expect(shot.width).toBeGreaterThan(0)
    expect(shot.height).toBeGreaterThan(0)
    expect(shot.dataUrl ?? '').toMatch(/^data:image\/png;base64,/)
  })
})
