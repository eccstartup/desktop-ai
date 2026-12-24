import { screen, shell } from 'electron'
import crypto from 'node:crypto'
import { grabDisplay } from '../../screenshot'
import { hideAllFloatingForCapture } from '../../windows'
import { hideStage, isStageVisible, showStage } from '../../stage'
import { hideLinesForCapture } from '../../lines'
import { getLastForeground } from '../../foreground'
import { displayForDesktopKey } from '../../agents/desktop'
import { getSettings } from '../../store'
import { isDangerousCommand } from '../../agent/policy'
import { runShellCommand } from '../shell'
import { describeNodes, stepLabel } from '../../desktop-utils'
import { toPhysicalPoint, type PhysicalRect } from './coords'
import { HelperError } from './helper'
import {
  activateApp as activateWindowsApp,
  foregroundInfo,
  launchApp
} from './apps'
import {
  keyPressWindows,
  mouseClickPhysical,
  mouseDragPhysical,
  mouseScrollWindows,
  pasteTextWindows,
  switchDesktopWindows
} from './input'
import {
  actWindowsUi,
  snapshotWindowsUi,
  waitForWindowsUiIdle,
  type WinUiaSnapshot
} from './uia'
import type { AgentCapture, AgentStep, AgentStepResult, AxNode, ScreenMap } from '../../../shared/types'
import type { AgentRunResult } from '../../agent'

interface WindowsSnapshotCtx {
  hwnd: number
  pid: number
  targetPid: number
  targetName: string
  paths: Map<number, number[]>
}

function physicalRectFor(map: ScreenMap): PhysicalRect {
  const dipRect = {
    x: map.originX,
    y: map.originY,
    width: map.screenWidth,
    height: map.screenHeight
  }
  try {
    const rect = screen.dipToScreenRect(null, dipRect)
    if (rect.width > 0 && rect.height > 0) {
      return { x: rect.x, y: rect.y, width: rect.width, height: rect.height }
    }
  } catch {
    /* 旧 Electron / 非 Windows 测试替身，退回点转换 */
  }
  try {
    const first = screen.dipToScreenPoint({ x: map.originX, y: map.originY })
    const last = screen.dipToScreenPoint({
      x: map.originX + map.screenWidth,
      y: map.originY + map.screenHeight
    })
    if (last.x > first.x && last.y > first.y) {
      return { x: first.x, y: first.y, width: last.x - first.x, height: last.y - first.y }
    }
  } catch {
    /* fall through */
  }
  return dipRect
}

const snapshots = new Map<string, WindowsSnapshotCtx>()

function explainWinError(err: unknown): string {
  if (err instanceof HelperError) {
    switch (err.code) {
      case 'HELPER_MISSING':
      case 'HELPER_ERROR':
      case 'HELPER_EXITED':
      case 'HELPER_STOPPED':
        return 'Windows 桌面组件不可用，请重新安装或重启应用后再试'
      case 'ELEVATED_TARGET':
        return '目标窗口以管理员身份运行，当前权限无法操作它'
      case 'FOREGROUND_DENIED':
        return '没能把目标窗口切到前台，先手动点一下它再试'
      case 'APP_NOT_FOUND':
        return '找不到要操作的应用窗口，请确认它已经打开'
      case 'WINDOW_GONE':
        return '目标窗口已经关闭或切换，请重新看一次屏幕'
      case 'ELEMENT_NOT_FOUND':
        return '界面已经变化，找不到刚才的控件；请重新看一次屏幕'
      case 'TIMEOUT':
        return '桌面组件响应超时，稍后再试'
      default:
        return err.message.slice(0, 200)
    }
  }
  return (err instanceof Error ? err.message : String(err)).split('\n')[0].slice(0, 200)
}

function isGoneError(err: unknown): boolean {
  return err instanceof HelperError && (err.code === 'ELEMENT_NOT_FOUND' || err.code === 'WINDOW_GONE')
}

function toAxNodes(snap: WinUiaSnapshot): { nodes: AxNode[]; paths: Map<number, number[]> } {
  const nodes: AxNode[] = []
  const paths = new Map<number, number[]>()
  for (const n of snap.nodes ?? []) {
    if (!n || !Array.isArray(n.path) || typeof n.id !== 'number') continue
    let frame: AxNode['frame']
    if (n.frame && Number.isFinite(n.frame.x) && Number.isFinite(n.frame.y)) {
      try {
        const rect = screen.screenToDipRect(null, {
          x: Math.round(n.frame.x),
          y: Math.round(n.frame.y),
          width: Math.max(1, Math.round(n.frame.width)),
          height: Math.max(1, Math.round(n.frame.height))
        })
        frame = { x: rect.x, y: rect.y, width: rect.width, height: rect.height }
      } catch {
        frame = {
          x: n.frame.x,
          y: n.frame.y,
          width: n.frame.width,
          height: n.frame.height
        }
      }
    }
    paths.set(n.id, n.path)
    nodes.push({
      id: n.id,
      role: String(n.role ?? ''),
      title: String(n.title ?? ''),
      value: String(n.value ?? ''),
      actions: Array.isArray(n.actions) ? n.actions.map(String) : [],
      ...(frame ? { frame } : {})
    })
  }
  return { nodes, paths }
}

async function captureAndSnapshotWindows(
  display: Electron.Display
): Promise<AgentCapture | null> {
  const grabbed = await grabDisplay(display)
  if (!grabbed) return null

  let snap: WinUiaSnapshot | null = null
  try {
    snap = await snapshotWindowsUi(undefined, { maxNodes: 240, maxDepth: 6, timeoutMs: 1500 })
  } catch {
    /* helper 不可用时仍让模型看到截图，只是没有界面元素 */
  }
  const { nodes, paths } = snap ? toAxNodes(snap) : { nodes: [], paths: new Map<number, number[]>() }
  const target = getLastForeground()
  const token = crypto.randomUUID()
  snapshots.set(token, {
    hwnd: snap?.hwnd ?? 0,
    pid: snap?.pid ?? 0,
    targetPid: snap?.pid || target?.pid || 0,
    targetName: snap?.app || target?.name || '',
    paths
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
    app: snap?.app || target?.name || undefined,
    title: snap?.title || undefined,
    nodes,
    treeText: describeNodes(nodes)
  }
}

/** Windows：抓屏 + UIA 树，并把目标窗口的 Hwnd 记在 token 上 */
export async function captureForAgentWindows(desktopKey?: string): Promise<AgentCapture | null> {
  const stageVisible = isStageVisible()
  const target = getLastForeground()
  if (stageVisible) hideStage()
  const restoreFloating = hideAllFloatingForCapture()
  const restoreLines = hideLinesForCapture()

  try {
    if (target) {
      try {
        await activateWindowsApp({ pid: target.pid })
      } catch {
        /* 切不过去就抓当前前台 */
      }
    }
    await new Promise((r) => setTimeout(r, 280))
    const display = desktopKey
      ? displayForDesktopKey(desktopKey) ?? screen.getDisplayNearestPoint(screen.getCursorScreenPoint())
      : screen.getDisplayNearestPoint(screen.getCursorScreenPoint())
    return await captureAndSnapshotWindows(display)
  } finally {
    if (stageVisible) showStage()
    restoreFloating()
    restoreLines()
  }
}

async function execWindowsStep(
  step: AgentStep,
  ctx: WindowsSnapshotCtx | undefined,
  map: ScreenMap
): Promise<{ ok: boolean; error?: string; verified?: boolean; output?: string }> {
  if (step.action === 'press' || step.action === 'focus' || step.action === 'set_value') {
    if (!ctx?.hwnd) return { ok: false, error: '这次没有界面快照，无法按控件操作' }
    const path = ctx.paths.get(step.id)
    if (!path) return { ok: false, error: `快照里没有 #${step.id} 这个控件` }
    const op = step.action === 'set_value' ? 'set_value' : step.action
    const text = step.action === 'set_value' ? step.text : ''
    try {
      await actWindowsUi(ctx.hwnd, path, op, text)
    } catch (err) {
      if (step.action === 'press' && isGoneError(err)) {
        return { ok: true, verified: true }
      }
      return { ok: false, error: explainWinError(err) }
    }
    if (step.action === 'set_value') {
      try {
        const after = await actWindowsUi(ctx.hwnd, path, 'read')
        return { ok: true, verified: (after.value ?? '').trim() === step.text.trim() }
      } catch {
        return { ok: true, verified: false }
      }
    }
    if (step.action === 'press') {
      try {
        await actWindowsUi(ctx.hwnd, path, 'read')
        return { ok: true, verified: false }
      } catch (err) {
        return { ok: true, verified: isGoneError(err) }
      }
    }
    return { ok: true, verified: true }
  }

  if (step.action === 'click' || step.action === 'double_click' || step.action === 'right_click') {
    const rect = physicalRectFor(map)
    const [physX, physY] = toPhysicalPoint(step, map, rect)
    const button = step.action === 'right_click' ? 'right' : 'left'
    const clickCount = step.action === 'double_click' ? 2 : 1
    try {
      await mouseClickPhysical(physX, physY, { button, clickCount })
    } catch (err) {
      return { ok: false, error: explainWinError(err) }
    }
    return {
      ok: true,
      verified: false,
      output: `实际点击屏幕坐标 (${physX}, ${physY})`
    }
  }

  if (step.action === 'drag') {
    const coords = [step.fromRx, step.fromRy, step.toRx, step.toRy]
    if (!coords.every((n) => typeof n === 'number' && Number.isFinite(n))) {
      return { ok: false, error: '拖拽需要 fromRx / fromRy / toRx / toRy 四个 0~1 的相对坐标' }
    }
    const rect = physicalRectFor(map)
    const [fromX, fromY] = toPhysicalPoint({ rx: step.fromRx, ry: step.fromRy }, map, rect)
    const [toX, toY] = toPhysicalPoint({ rx: step.toRx, ry: step.toRy }, map, rect)
    try {
      await mouseDragPhysical(fromX, fromY, toX, toY, { durationMs: step.durationMs })
    } catch (err) {
      return { ok: false, error: explainWinError(err) }
    }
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
    try {
      await switchDesktopWindows(step.direction)
    } catch (err) {
      return { ok: false, error: explainWinError(err) }
    }
    // 留出虚拟桌面切换动画时间；下一步动作前仍会重新观察并等待界面稳定。
    await new Promise((r) => setTimeout(r, 500))
    return {
      ok: true,
      verified: false,
      output: `已按系统快捷键切到${step.direction === 'left' ? '左' : '右'}侧桌面`
    }
  }

  if (step.action === 'key') {
    try {
      await keyPressWindows(step.key)
    } catch (err) {
      return { ok: false, error: explainWinError(err) }
    }
    return { ok: true, verified: false }
  }

  if (step.action === 'type') {
    try {
      await pasteTextWindows(step.text)
    } catch (err) {
      return { ok: false, error: explainWinError(err) }
    }
    return { ok: true, verified: false }
  }

  if (step.action === 'scroll') {
    try {
      await mouseScrollWindows(step.dy)
    } catch (err) {
      return { ok: false, error: explainWinError(err) }
    }
    return { ok: true, verified: false }
  }

  if (step.action === 'wait') {
    await new Promise((r) => setTimeout(r, Math.min(10000, Math.max(100, step.ms))))
    return { ok: true, verified: true }
  }

  if (step.action === 'shell') {
    if (isDangerousCommand(step.command)) {
      return { ok: false, error: `命令风险太高，自动模式不执行：${step.command.slice(0, 60)}` }
    }
    try {
      const res = await runShellCommand(step.command, {
        cwd: step.cwd || undefined,
        timeoutMs: 120000,
        maxBuffer: 4 * 1024 * 1024
      })
      const out = `${res.stdout ?? ''}${res.stderr ?? ''}`.trim()
      return { ok: true, verified: true, output: out.slice(0, 2000) }
    } catch (err) {
      const e = err as { stderr?: string; stdout?: string; message?: string }
      return { ok: false, error: (e.stderr || e.stdout || e.message || '命令执行失败').trim().slice(0, 800) }
    }
  }

  if (step.action === 'open') {
    const target = step.target.trim()
    try {
      if (/^https?:\/\//i.test(target)) await shell.openExternal(target)
      else await launchApp(target)
    } catch (err) {
      return { ok: false, error: explainWinError(err) }
    }
    return { ok: true, verified: false }
  }

  if (step.action === 'activate') {
    try {
      await activateWindowsApp({ app: step.app })
    } catch (err) {
      return { ok: false, error: explainWinError(err) }
    }
    return { ok: true, verified: true }
  }

  return { ok: false, error: '不认识的动作' }
}

function foregroundMatches(
  fg: { hwnd: number; pid: number } | null,
  ctx: WindowsSnapshotCtx
): boolean {
  if (!fg) return false
  if (ctx.hwnd) return fg.hwnd === ctx.hwnd
  return Boolean(ctx.targetPid) && fg.pid === ctx.targetPid
}

export async function runAgentStepsWindows(
  token: string,
  steps: AgentStep[],
  map: ScreenMap
): Promise<AgentRunResult> {
  const results: AgentStepResult[] = []
  const ctx = snapshots.get(token)
  const stageWasVisible = isStageVisible()
  if (stageWasVisible) hideStage()
  const restoreFloating = hideAllFloatingForCapture()
  const restoreLines = hideLinesForCapture()

  try {
    if (ctx?.targetPid) {
      for (let attempt = 0; attempt < 2; attempt++) {
        try {
          await activateWindowsApp({ pid: ctx.targetPid, ...(ctx.hwnd ? { hwnd: ctx.hwnd } : {}) })
        } catch {
          /* 下面统一校验 */
        }
        await new Promise((r) => setTimeout(r, 320))
        const fg = await foregroundInfo().catch(() => null)
        if (foregroundMatches(fg, ctx)) break
        if (attempt === 1) {
          return {
            ok: false,
            done: 0,
            error: `没能把「${ctx.targetName || '目标应用'}」切到前台，先手动点一下它再试`,
            results
          }
        }
      }
    }

    for (let i = 0; i < steps.length; i++) {
      const step = steps[i]
      try {
        const r = await execWindowsStep(step, ctx, map)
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
        const idle = await waitForWindowsUiIdle()
        if (!idle) await new Promise((r2) => setTimeout(r2, getSettings().stepDelay))
      } catch (err) {
        results.push({ index: i, ok: false, note: stepLabel(step) })
        return { ok: false, done: i, error: explainWinError(err), results }
      }
    }
    return { ok: true, done: steps.length, results }
  } finally {
    if (stageWasVisible) showStage()
    restoreFloating()
    restoreLines()
  }
}

/** Windows 自检：Windows helper 能否走通 UIA 快照 */
export async function diagAutomationWindows(): Promise<{ ok: boolean; error?: string }> {
  try {
    await snapshotWindowsUi(undefined, { maxNodes: 5, maxDepth: 1, timeoutMs: 1500 })
    return { ok: true }
  } catch (err) {
    return { ok: false, error: explainWinError(err) }
  }
}
