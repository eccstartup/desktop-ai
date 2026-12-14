import { screen } from 'electron'
import { execFile } from 'node:child_process'
import crypto from 'node:crypto'
import { promisify } from 'node:util'
import { grabDisplay } from './screenshot'
import { getChat, getPet, isChatVisible } from './windows'
import { axAct, snapshotAx } from './ax'
import type {
  AgentCapture,
  AgentStep,
  AgentStepResult,
  AxNode,
  ScreenMap
} from '../shared/types'

const execFileAsync = promisify(execFile)

export type { AgentStep }
export type AgentRunResult = {
  ok: boolean
  done: number
  error?: string
  results: AgentStepResult[]
}

interface SnapshotCtx {
  pid: number
  paths: Map<number, number[]>
}

/** 每次「看屏幕」生成一个 token，记住当时元素 id 到子节点路径的映射 */
const snapshots = new Map<string, SnapshotCtx>()

const WINDOW_INFO = `
function go() {
  try {
    ObjC.import('Cocoa')
    ObjC.import('ApplicationServices')
    const front = $.NSWorkspace.sharedWorkspace.frontmostApplication
    if (!front) return '{}'
    const pid = Number(front.processIdentifier)
    const appEl = $.AXUIElementCreateApplication(pid)
    const win = Ref()
    let title = ''
    if ($.AXUIElementCopyAttributeValue(appEl, $('AXFocusedWindow'), win) === 0) {
      const t = Ref()
      if ($.AXUIElementCopyAttributeValue(win[0], $('AXTitle'), t) === 0) {
        const v = ObjC.unwrap(t[0])
        if (typeof v === 'string') title = v
      }
    }
    return JSON.stringify({ app: ObjC.unwrap(front.localizedName) || '', title: title })
  } catch (e) {
    return '{}'
  }
}
go()
`

function describeNodes(nodes: AxNode[], max = 120): string {
  return nodes
    .slice(0, max)
    .map((n) => {
      const flags: string[] = []
      if (n.actions.includes('AXPress')) flags.push('可点')
      if (n.actions.includes('AXSetValue')) flags.push('可输入')
      const value = n.value ? ` 值="${n.value.slice(0, 30)}"` : ''
      return `[${n.id}] ${n.role.replace(/^AX/, '')} 「${n.title.slice(0, 30)}」${value}${
        flags.length ? ` · ${flags.join('/')}` : ''
      }`
    })
    .join('\n')
}

/** 抓当前屏幕 + 无障碍树，交给模型看 */
export async function captureForAgent(): Promise<AgentCapture | null> {
  // 先把知了自己的窗口藏起来，否则截图里全是它自己
  const pet = getPet()
  const chat = getChat()
  const petVisible = pet?.isVisible() ?? false
  const chatVisible = isChatVisible()
  pet?.hide()
  if (chatVisible) chat?.hide()
  await new Promise((r) => setTimeout(r, 220))

  try {
    return await captureAndSnapshot()
  } finally {
    if (petVisible) pet?.showInactive()
    if (chatVisible) chat?.showInactive()
  }
}

async function captureAndSnapshot(): Promise<AgentCapture | null> {
  const display = screen.getDisplayNearestPoint(screen.getCursorScreenPoint())
  const grabbed = await grabDisplay(display)
  if (!grabbed) return null

  const ax = await snapshotAx()

  let app = ax.app
  let title = ax.title
  if (!app) {
    // 无障碍不可用时，退回 System Events 拿应用名
    try {
      const out = await execFileAsync(
        '/usr/bin/osascript',
        ['-l', 'JavaScript', '-e', WINDOW_INFO],
        { timeout: 3000 }
      )
      const info = JSON.parse(out.stdout.trim() || '{}') as { app?: string; title?: string }
      app = info.app || app
      title = info.title || title
    } catch {
      /* ignore */
    }
  }

  const token = crypto.randomUUID()
  snapshots.set(token, { pid: ax.pid ?? 0, paths: ax.paths })
  if (snapshots.size > 20) {
    const oldest = snapshots.keys().next().value
    if (oldest) snapshots.delete(oldest)
  }

  return {
    token,
    dataUrl: grabbed.dataUrl,
    pixelWidth: grabbed.pixelWidth,
    pixelHeight: grabbed.pixelHeight,
    screenWidth: display.size.width,
    screenHeight: display.size.height,
    app,
    title,
    nodes: ax.nodes,
    treeText: describeNodes(ax.nodes)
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

function osa(script: string, timeout = 8000): Promise<string> {
  return execFileAsync('/usr/bin/osascript', ['-e', script], { timeout }).then((r) => r.stdout)
}

function toPoints(step: { x: number; y: number }, map: ScreenMap): [number, number] {
  return [
    Math.round((step.x * map.screenWidth) / Math.max(1, map.pixelWidth)),
    Math.round((step.y * map.screenHeight) / Math.max(1, map.pixelHeight))
  ]
}

function stepLabel(step: AgentStep): string {
  switch (step.action) {
    case 'press':
      return `点击控件 #${step.id}${step.note ? `（${step.note}）` : ''}`
    case 'set_value':
      return `填写控件 #${step.id}${step.note ? `（${step.note}）` : ''}`
    case 'focus':
      return `聚焦控件 #${step.id}`
    case 'click':
      return `点击坐标 (${Math.round(step.x)}, ${Math.round(step.y)})`
    case 'double_click':
      return '双击'
    case 'right_click':
      return '右键'
    case 'type':
      return `输入「${step.text.slice(0, 24)}」`
    case 'key':
      return `按键 ${step.key}`
    case 'scroll':
      return step.dy > 0 ? '向下滚动' : '向上滚动'
    case 'wait':
      return `等待 ${step.ms}ms`
    case 'open':
      return `打开 ${step.target}`
    case 'activate':
      return `切到 ${step.app}`
    default:
      return '未知动作'
  }
}

/** 执行一步，返回是否成功、是否经过读回校验 */
async function execStep(
  step: AgentStep,
  ctx: SnapshotCtx | undefined,
  map: ScreenMap
): Promise<{ ok: boolean; error?: string; verified?: boolean }> {
  if (step.action === 'press' || step.action === 'focus' || step.action === 'set_value') {
    if (!ctx?.pid) return { ok: false, error: '这次没有无障碍快照，无法按控件操作' }
    const path = ctx.paths.get(step.id)
    if (!path) return { ok: false, error: `快照里没有 #${step.id} 这个控件` }

    const op = step.action === 'set_value' ? 'set_value' : step.action
    const text = step.action === 'set_value' ? step.text : ''
    const res = await axAct(ctx.pid, path, op, text)
    if (!res.ok) return { ok: false, error: res.error ?? '操作失败' }

    // 读回校验
    const after = await axAct(ctx.pid, path, 'read')
    if (step.action === 'set_value') {
      const got = (after.value ?? '').trim()
      return { ok: true, verified: got === step.text.trim() }
    }
    if (step.action === 'press') {
      // 按完元素消失（跳转/展开）算明显生效
      return { ok: true, verified: !after.ok }
    }
    return { ok: true, verified: true }
  }

  if (step.action === 'click' || step.action === 'double_click' || step.action === 'right_click') {
    const [x, y] = toPoints(step, map)
    if (step.action === 'click') {
      await osa(`tell application "System Events" to click at {${x}, ${y}}`)
    } else if (step.action === 'double_click') {
      await osa(`tell application "System Events" to click at {${x}, ${y}}`)
      await new Promise((r) => setTimeout(r, 60))
      await osa(`tell application "System Events" to click at {${x}, ${y}}`)
    } else {
      await osa(`tell application "System Events" to click at {${x}, ${y}} using {control down}`)
    }
    return { ok: true, verified: false }
  }

  if (step.action === 'key') {
    await osa(keyScript(step.key))
    return { ok: true, verified: false }
  }

  if (step.action === 'type') {
    const lines = step.text.split('\n')
    for (let i = 0; i < lines.length; i++) {
      if (lines[i]) await osa(`tell application "System Events" to keystroke ${appleString(lines[i])}`)
      if (i < lines.length - 1) await osa('tell application "System Events" to key code 36')
    }
    return { ok: true, verified: false }
  }

  if (step.action === 'scroll') {
    const times = Math.min(10, Math.max(1, Math.round(Math.abs(step.dy) / 400)))
    const code = step.dy > 0 ? 121 : 116
    for (let i = 0; i < times; i++) {
      await osa(`tell application "System Events" to key code ${code}`)
      await new Promise((r) => setTimeout(r, 120))
    }
    return { ok: true, verified: false }
  }

  if (step.action === 'wait') {
    await new Promise((r) => setTimeout(r, Math.min(10000, Math.max(100, step.ms))))
    return { ok: true, verified: true }
  }

  if (step.action === 'open') {
    const target = step.target.trim()
    if (/^https?:\/\//i.test(target)) await osa(`open location ${appleString(target)}`)
    else await osa(`tell application ${appleString(target)} to activate`)
    return { ok: true, verified: false }
  }

  if (step.action === 'activate') {
    await osa(`tell application ${appleString(step.app)} to activate`)
    return { ok: true, verified: true }
  }

  return { ok: false, error: '不认识的动作' }
}

export async function runAgentSteps(
  token: string,
  steps: AgentStep[],
  map: ScreenMap
): Promise<AgentRunResult> {
  const results: AgentStepResult[] = []
  if (!Array.isArray(steps) || !steps.length) {
    return { ok: false, done: 0, error: '没有可执行的步骤', results }
  }
  if (steps.length > 20) {
    return { ok: false, done: 0, error: '步骤太多，先收敛到 20 步以内', results }
  }

  const ctx = snapshots.get(token)
  for (let i = 0; i < steps.length; i++) {
    const step = steps[i]
    try {
      const r = await execStep(step, ctx, map)
      results.push({
        index: i,
        ok: r.ok,
        note: r.ok ? stepLabel(step) : stepLabel(step),
        verified: r.verified
      })
      if (!r.ok) {
        return { ok: false, done: i, error: r.error ?? '执行失败', results }
      }
      await new Promise((r2) => setTimeout(r2, 380))
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      results.push({ index: i, ok: false, note: stepLabel(step) })
      return {
        ok: false,
        done: i,
        error: /not authorized|assistive|25211|1743|-1002/i.test(msg)
          ? '缺「辅助功能 / 自动化」权限，去 系统设置 → 隐私与安全性 打开知了，然后重启'
          : msg.split('\n')[0].slice(0, 200),
        results
      }
    }
  }
  return { ok: true, done: steps.length, results }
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
