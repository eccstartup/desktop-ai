import { screen } from 'electron'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { grabDisplay } from './screenshot'
import type { AgentStep, ScreenMap } from '../shared/types'

const execFileAsync = promisify(execFile)

export type AgentCapture = ScreenMap & { dataUrl: string; app?: string; title?: string }

const WINDOW_INFO = `
function go() {
  try {
    ObjC.import('ApplicationServices')
    const sys = $.AXUIElementCreateSystemWide()
    const app = Ref()
    let appName = ''
    let title = ''
    if ($.AXUIElementCopyAttributeValue(sys, $('AXFocusedApplication'), app) === 0) {
      const n = Ref()
      if ($.AXUIElementCopyAttributeValue(app[0], $('AXTitle'), n) === 0) {
        const v = ObjC.unwrap(n[0])
        if (typeof v === 'string') appName = v
      }
      const win = Ref()
      if ($.AXUIElementCopyAttributeValue(app[0], $('AXFocusedWindow'), win) === 0) {
        const t = Ref()
        if ($.AXUIElementCopyAttributeValue(win[0], $('AXTitle'), t) === 0) {
          const v = ObjC.unwrap(t[0])
          if (typeof v === 'string') title = v
        }
      }
    }
    return JSON.stringify({ app: appName, title: title })
  } catch (e) {
    return '{}'
  }
}
go()
`

async function osa(script: string, timeout = 8000): Promise<string> {
  try {
    const r = await execFileAsync('/usr/bin/osascript', ['-e', script], { timeout })
    return r.stdout
  } catch (err) {
    const e = err as { stderr?: string; message?: string }
    throw new Error((e.stderr || e.message || 'osascript 执行失败').trim())
  }
}

/** 抓当前屏幕 + 当前前台应用信息，交给模型看 */
export async function captureForAgent(): Promise<AgentCapture | null> {
  const display = screen.getDisplayNearestPoint(screen.getCursorScreenPoint())
  const grabbed = await grabDisplay(display)
  if (!grabbed) return null

  let app: string | undefined
  let title: string | undefined
  try {
    const out = await execFileAsync('/usr/bin/osascript', ['-l', 'JavaScript', '-e', WINDOW_INFO], {
      timeout: 3000
    })
    const info = JSON.parse(out.stdout.trim() || '{}') as { app?: string; title?: string }
    app = info.app || undefined
    title = info.title || undefined
  } catch {
    /* 没有辅助功能权限就只给图 */
  }

  return {
    dataUrl: grabbed.dataUrl,
    pixelWidth: grabbed.pixelWidth,
    pixelHeight: grabbed.pixelHeight,
    screenWidth: display.size.width,
    screenHeight: display.size.height,
    app,
    title
  }
}

function appleString(text: string): string {
  return `"${text.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`
}

function keyScript(combo: string): string {
  const parts = combo
    .toLowerCase()
    .split('+')
    .map((s) => s.trim())
    .filter(Boolean)
  const key = parts.pop() ?? ''
  const mods = parts.map((m) => {
    if (m === 'cmd' || m === 'command' || m === 'meta') return 'command down'
    if (m === 'shift') return 'shift down'
    if (m === 'alt' || m === 'option') return 'option down'
    return 'control down'
  })
  const using = mods.length ? ` using {${mods.join(', ')}}` : ''
  const codes: Record<string, number> = {
    return: 36,
    enter: 36,
    tab: 48,
    space: 49,
    escape: 53,
    esc: 53,
    delete: 51,
    backspace: 51,
    up: 126,
    down: 125,
    left: 123,
    right: 124
  }
  if (key.length === 1) {
    return `tell application "System Events" to keystroke ${appleString(key)}${using}`
  }
  if (codes[key] !== undefined) {
    return `tell application "System Events" to key code ${codes[key]}${using}`
  }
  return `tell application "System Events" to keystroke ${appleString(key)}${using}`
}

function toPoints(step: { x: number; y: number }, map: ScreenMap): [number, number] {
  return [
    Math.round((step.x * map.screenWidth) / Math.max(1, map.pixelWidth)),
    Math.round((step.y * map.screenHeight) / Math.max(1, map.pixelHeight))
  ]
}

async function runStep(step: AgentStep, map: ScreenMap): Promise<void> {
  if (step.action === 'click' || step.action === 'double_click' || step.action === 'right_click') {
    const [x, y] = toPoints(step, map)
    if (step.action === 'click') {
      await osa(`tell application "System Events" to click at {${x}, ${y}}`)
    } else if (step.action === 'double_click') {
      // 双击：连点两次，中间留 60ms
      await osa(`tell application "System Events" to click at {${x}, ${y}}`)
      await new Promise((r) => setTimeout(r, 60))
      await osa(`tell application "System Events" to click at {${x}, ${y}}`)
    } else {
      // macOS 上 control+点击 = 右键
      await osa(`tell application "System Events" to click at {${x}, ${y}} using {control down}`)
    }
    return
  }
  if (step.action === 'key') {
    await osa(keyScript(step.key))
    return
  }
  if (step.action === 'scroll') {
    const times = Math.min(10, Math.max(1, Math.round(Math.abs(step.dy) / 400)))
    const code = step.dy > 0 ? 121 : 116 // Page Down / Page Up
    for (let i = 0; i < times; i++) {
      await osa(`tell application "System Events" to key code ${code}`)
      await new Promise((r) => setTimeout(r, 120))
    }
    return
  }
  if (step.action === 'wait') {
    await new Promise((r) => setTimeout(r, Math.min(10000, Math.max(100, step.ms))))
    return
  }
  if (step.action === 'open') {
    const target = step.target.trim()
    if (/^https?:\/\//i.test(target)) {
      await osa(`open location ${appleString(target)}`)
    } else {
      await osa(`tell application ${appleString(target)} to activate`)
    }
    return
  }
  if (step.action === 'activate') {
    await osa(`tell application ${appleString(step.app)} to activate`)
    return
  }
  // 多行文本：逐行输入，中间补回车
  const lines = step.text.split('\n')
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]
    if (line) await osa(`tell application "System Events" to keystroke ${appleString(line)}`)
    if (i < lines.length - 1) await osa('tell application "System Events" to key code 36')
  }
}

/** 自检：能不能通过 System Events 控制别的应用（自动化权限） */
export async function diagAutomation(): Promise<{ ok: boolean; error?: string }> {
  try {
    await osa('tell application "System Events" to get name of first process whose frontmost is true')
    return { ok: true }
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err)
    return {
      ok: false,
      error: /not authorized|25211|1743|-1002/i.test(msg) ? '系统里没允许「自动化」' : msg.slice(0, 120)
    }
  }
}

export interface AgentRunResult {
  ok: boolean
  done: number
  error?: string
}

/** 按顺序执行模型给的动作。每一步之间留一点时间给界面反应 */
export async function runAgentSteps(
  steps: AgentStep[],
  map: ScreenMap
): Promise<AgentRunResult> {
  if (!Array.isArray(steps) || !steps.length) return { ok: false, done: 0, error: '没有可执行的步骤' }
  if (steps.length > 20) return { ok: false, done: 0, error: '步骤太多，先收敛成 20 步以内' }

  for (let i = 0; i < steps.length; i++) {
    const step = steps[i]
    if (!step || typeof step !== 'object' || !('action' in step)) {
      return { ok: false, done: i, error: '步骤格式不对' }
    }
    try {
      await runStep(step, map)
      await new Promise((r) => setTimeout(r, 420))
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      return {
        ok: false,
        done: i,
        error: /not authorized|assistive|25211|1743|-1002/i.test(msg)
          ? '缺「辅助功能 / 自动化」权限，去 系统设置 → 隐私与安全性 把知了打开，然后重启知了'
          : msg.split('\n')[0].slice(0, 200)
      }
    }
  }
  return { ok: true, done: steps.length }
}
