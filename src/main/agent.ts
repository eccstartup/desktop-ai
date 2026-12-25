import { screen } from 'electron'
import { execFile } from 'node:child_process'
import crypto from 'node:crypto'
import { promisify } from 'node:util'
import { grabDisplay } from './screenshot'
import { hideAllFloatingForCapture } from './windows'
import { getSettings } from './store'
import { hideStage, isStageVisible, showStage } from './stage'
import { axAct, recentUiFrontmost, snapshotAx, waitForUiIdle } from './ax'
import { keyPress, mouseClick, mouseDrag, mouseScroll, pasteText } from './input'
import { toPoints } from './agent/coords'
import { isDangerousCommand } from './agent/policy'
import { displayForDesktopKey } from './agents/desktop'
import { hideLinesForCapture } from './lines'
import { scriptManager } from './processes'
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
  /** 无障碍树所属进程 */
  pid: number
  /** 执行时要切到前台的目标进程 */
  targetPid: number
  targetName: string
  paths: Map<number, number[]>
}

let lastForeground: { pid: number; name: string } | null = null
let trackTimer: NodeJS.Timeout | null = null
const foregroundListeners = new Set<(app: { pid: number; name: string }) => void>()

/** 监听用户前台应用变化（自动化 app 触发器使用） */
export function onForegroundChange(cb: (app: { pid: number; name: string }) => void): () => void {
  foregroundListeners.add(cb)
  return () => foregroundListeners.delete(cb)
}

async function frontmost(): Promise<{ pid: number; name: string } | null> {
  try {
    const asn = (await execFileAsync('/usr/bin/lsappinfo', ['front'], { timeout: 2000 })).stdout.trim()
    if (!asn) return null
    const out = (
      await execFileAsync('/usr/bin/lsappinfo', ['info', '-only', 'name,pid', asn], { timeout: 2000 })
    ).stdout
    const pid = Number(/pid"?=(\d+)/.exec(out)?.[1] ?? 0)
    const name = /"LSDisplayName"="([^"]*)"/.exec(out)?.[1] ?? ''
    return pid ? { pid, name } : null
  } catch {
    return null
  }
}

async function activateApp(pid: number): Promise<boolean> {
  if (!pid) return false
  try {
    const script = `ObjC.import('Cocoa')
const app = $.NSRunningApplication.runningApplicationWithProcessIdentifier(${pid})
if (!app) { 'no' } else { app.activateWithOptions(1); 'ok' }`
    const out = await execFileAsync('/usr/bin/osascript', ['-l', 'JavaScript', '-e', script], {
      timeout: 3000
    })
    return out.stdout.trim() === 'ok'
  } catch {
    return false
  }
}

/** 每 2 秒记一下「不是知了」的前台应用，用户截屏提问时才知道他刚才在用什么 */
export function startForegroundTracker(): void {
  if (trackTimer) return
  const tick = async (): Promise<void> => {
    const f = await frontmost()
    if (f && f.pid !== process.pid) {
      const changed = !lastForeground || lastForeground.pid !== f.pid || lastForeground.name !== f.name
      lastForeground = f
      if (changed) {
        for (const cb of foregroundListeners) {
          try {
            cb(f)
          } catch {
            /* ignore */
          }
        }
      }
    }
  }
  void tick()
  trackTimer = setInterval(() => void tick(), 2000)
  trackTimer.unref?.()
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
export async function captureForAgent(desktopKey?: string): Promise<AgentCapture | null> {
  // 先把知了自己的窗口藏起来，否则截图里全是它自己
  const stageVisible = isStageVisible()
  const target = lastForeground
  if (stageVisible) hideStage()
  const restoreFloating = hideAllFloatingForCapture()
  const restoreLines = hideLinesForCapture()

  // 切回用户刚才在用的应用，否则截到的是桌面/知了自己。
  // 自动观察通常紧跟在 UI 动作之后，此时目标本来就在前台，不必再切一次并固定等待。
  // 刚做完的 uiFingerprint 已经知道前台是谁（最近的 waitForUiIdle 每次都读），
  // 一秒内直接复用它，省掉每次观察的两次 lsappinfo。
  const current = target ? recentUiFrontmost(1000) ?? (await frontmost()) : null
  if (!target) {
    await new Promise((r) => setTimeout(r, 280))
  } else if (current?.pid !== target.pid) {
    await activateApp(target.pid)
    await new Promise((r) => setTimeout(r, 280))
  }

  try {
    const display = desktopKey
      ? displayForDesktopKey(desktopKey) ?? screen.getDisplayNearestPoint(screen.getCursorScreenPoint())
      : screen.getDisplayNearestPoint(screen.getCursorScreenPoint())
    const shot = await captureAndSnapshot(display)
    if (shot && target && !shot.app) shot.app = target.name
    return shot
  } finally {
    if (stageVisible) showStage()
    restoreFloating()
    restoreLines()
  }
}

async function captureAndSnapshot(display = screen.getDisplayNearestPoint(screen.getCursorScreenPoint())): Promise<AgentCapture | null> {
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
  const target = lastForeground
  snapshots.set(token, {
    pid: ax.pid ?? 0,
    targetPid: ax.pid || target?.pid || 0,
    targetName: app ?? target?.name ?? '',
    paths: ax.paths
  })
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
    originX: display.bounds.x,
    originY: display.bounds.y,
    app,
    title,
    nodes: ax.nodes,
    treeText: describeNodes(ax.nodes)
  }
}

function appleString(text: string): string {
  return `"${text.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`
}

function osa(script: string, timeout = 8000): Promise<string> {
  return execFileAsync('/usr/bin/osascript', ['-e', script], { timeout }).then((r) => r.stdout)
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
      return `点击 (${(step.rx * 100).toFixed(0)}%, ${(step.ry * 100).toFixed(0)}%)`
    case 'double_click':
      return `双击 (${(step.rx * 100).toFixed(0)}%, ${(step.ry * 100).toFixed(0)}%)`
    case 'right_click':
      return `右键 (${(step.rx * 100).toFixed(0)}%, ${(step.ry * 100).toFixed(0)}%)`
    case 'drag':
      return `拖拽 (${(step.fromRx * 100).toFixed(1)}%, ${(step.fromRy * 100).toFixed(1)}%) → (${(
        step.toRx * 100
      ).toFixed(1)}%, ${(step.toRy * 100).toFixed(1)}%)`
    case 'switch_desktop':
      return step.direction === 'left' ? '切换到左侧桌面' : '切换到右侧桌面'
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
    case 'shell':
      return `运行命令：${step.command.slice(0, 60)}`
    default:
      return '未知动作'
  }
}

/** 执行一步，返回是否成功、是否经过读回校验 */
async function execStep(
  step: AgentStep,
  ctx: SnapshotCtx | undefined,
  map: ScreenMap,
  signal?: AbortSignal
): Promise<{ ok: boolean; error?: string; verified?: boolean; output?: string }> {
  if (signal?.aborted) return { ok: false, error: '用户已停止' }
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
    const button = step.action === 'right_click' ? 'right' : 'left'
    const clickCount = step.action === 'double_click' ? 2 : 1
    await mouseClick(x, y, { button, clickCount })
    return { ok: true, verified: false, output: `实际点击屏幕坐标 (${x}, ${y})` }
  }

  if (step.action === 'drag') {
    const coords = [step.fromRx, step.fromRy, step.toRx, step.toRy]
    if (!coords.every((n) => typeof n === 'number' && Number.isFinite(n))) {
      return { ok: false, error: '拖拽需要 fromRx / fromRy / toRx / toRy 四个 0~1 的相对坐标' }
    }
    const [fromX, fromY] = toPoints({ rx: step.fromRx, ry: step.fromRy }, map)
    const [toX, toY] = toPoints({ rx: step.toRx, ry: step.toRy }, map)
    await mouseDrag(fromX, fromY, toX, toY, { durationMs: step.durationMs })
    return {
      ok: true,
      verified: false,
      output: `实际拖拽屏幕坐标 (${fromX}, ${fromY}) → (${toX}, ${toY})`
    }
  }

  if (step.action === 'switch_desktop') {
    if (step.direction !== 'left' && step.direction !== 'right') {
      return { ok: false, error: '切换桌面需要 direction：left 或 right' }
    }
    await keyPress(step.direction === 'left' ? 'ctrl+left' : 'ctrl+right')
    // 留出切换动画时间；下一步动作前仍会重新观察并等待界面稳定。
    await new Promise((r) => setTimeout(r, 500))
    return {
      ok: true,
      verified: false,
      output: `已按系统快捷键切到${step.direction === 'left' ? '左' : '右'}侧桌面`
    }
  }

  if (step.action === 'key') {
    await keyPress(step.key)
    return { ok: true, verified: false }
  }

  if (step.action === 'type') {
    await pasteText(step.text)
    return { ok: true, verified: false }
  }

  if (step.action === 'scroll') {
    await mouseScroll(step.dy)
    return { ok: true, verified: false }
  }

  if (step.action === 'wait') {
    await new Promise<void>((resolve) => {
      const timer = setTimeout(resolve, Math.min(10000, Math.max(100, step.ms)))
      if (!signal) return
      const onAbort = (): void => {
        clearTimeout(timer)
        resolve()
      }
      if (signal.aborted) onAbort()
      else signal.addEventListener('abort', onAbort, { once: true })
    })
    if (signal?.aborted) return { ok: false, error: '用户已停止' }
    return { ok: true, verified: true }
  }

  if (step.action === 'shell') {
    if (isDangerousCommand(step.command)) {
      return { ok: false, error: `命令风险太高，自动模式不执行：${step.command.slice(0, 60)}` }
    }
    const res = await scriptManager.run({
      command: step.command,
      label: `界面操作：${step.command}`,
      kind: 'shell',
      cwd: step.cwd || process.env.HOME,
      timeoutMs: 120000,
      ...(signal ? { signal } : {})
    })
    if (!res.ok) {
      return {
        ok: false,
        error: res.aborted ? '用户已停止' : (res.error || '命令执行失败').slice(0, 800)
      }
    }
    const out = res.output
    return { ok: true, verified: true, output: out.slice(0, 2000) }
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

/** 不同类型的动作界面反应快慢不同：给 waitForUiIdle 一个更贴合动作的 quiet 阈值。 */
export function uiQuietForAction(action: string | undefined): number {
  switch (action) {
    case 'activate':
    case 'focus':
      return 250
    case 'type':
    case 'set_value':
      return 300
    case 'scroll':
      return 320
    default:
      return 400
  }
}

/**
 * 上一个 UI 动作后等界面稳定。Runtime 把这段等待推迟到下一次真正需要界面的地方
 * （observe / 下一步动作 / 界面检查），所以动作刚返回时不再白等。
 */
export async function settleUiAfterAction(
  signal?: AbortSignal,
  action?: string
): Promise<void> {
  if (signal?.aborted) return
  const idle = await waitForUiIdle({ quiet: uiQuietForAction(action) })
  if (signal?.aborted) return
  if (!idle) await new Promise((r) => setTimeout(r, getSettings().stepDelay))
}

export async function runAgentSteps(
  token: string,
  steps: AgentStep[],
  map: ScreenMap,
  signal?: AbortSignal,
  opts: { waitAfter?: boolean } = {}
): Promise<AgentRunResult> {
  const results: AgentStepResult[] = []
  if (!Array.isArray(steps) || !steps.length) {
    return { ok: false, done: 0, error: '没有可执行的步骤', results }
  }
  if (steps.length > 100) {
    return { ok: false, done: 0, error: '步骤太多，先收敛到 100 步以内', results }
  }

  const ctx = snapshots.get(token)
  const stageWasVisible = isStageVisible()
  if (stageWasVisible) hideStage()
  const restoreFloating = hideAllFloatingForCapture()
  const restoreLines = hideLinesForCapture()

  try {
    if (ctx?.targetPid) {
      let front = await frontmost()
      if (!front || front.pid !== ctx.targetPid) {
        await activateApp(ctx.targetPid)
        await new Promise((r) => setTimeout(r, 320))
        front = await frontmost()
      }
      if (!front || front.pid !== ctx.targetPid) {
        await activateApp(ctx.targetPid)
        await new Promise((r) => setTimeout(r, 320))
        front = await frontmost()
      }
      if (!front || front.pid !== ctx.targetPid) {
        return {
          ok: false,
          done: 0,
          error: `没能把「${ctx.targetName || '目标应用'}」切到前台，先手动点一下它再试`,
          results
        }
      }
    }

  for (let i = 0; i < steps.length; i++) {
    const step = steps[i]
    if (signal?.aborted) {
      return { ok: false, done: i, error: '用户已停止', results }
    }
    try {
      const r = await execStep(step, ctx, map, signal)
      results.push({
        index: i,
        ok: r.ok,
        note: stepLabel(step),
        verified: r.verified,
        output: r.output
      })
      if (!r.ok) {
        return { ok: false, done: i, error: r.error ?? '执行失败', results }
      }
      // 等界面真的稳定再走下一步：优先用无障碍树指纹，读不到就退回固定等待。
      // wait 动作本身已经睡够；最后一个动作也可以交给调用方（runtime 的 observe）接手等待。
      const shouldWait = step.action !== 'wait' && (i < steps.length - 1 || opts.waitAfter !== false)
      const idle = shouldWait ? await waitForUiIdle({ quiet: uiQuietForAction(step.action) }) : true
      if (signal?.aborted) {
        return { ok: false, done: i + 1, error: '用户已停止', results }
      }
      if (shouldWait && !idle) await new Promise((r2) => setTimeout(r2, getSettings().stepDelay))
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
  } finally {
    if (stageWasVisible) showStage()
    restoreFloating()
    restoreLines()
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
