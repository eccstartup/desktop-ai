import { execFile } from 'node:child_process'
import { promisify } from 'node:util'

const execFileAsync = promisify(execFile)

/**
 * 用无障碍树（AXUIElement）读界面、操作控件。
 * 通过 JXA 调 ObjC 桥，不依赖任何原生模块。
 *
 * 关键点：osascript 每次都是新进程，AXUIElement 引用没法跨进程保存，
 * 所以节点用「从窗口根节点开始的子节点索引路径」来定位，操作时重新走一遍。
 */

import type { AxNode } from '../shared/types'

export interface AxSnapshot {
  ok: boolean
  pid?: number
  app?: string
  title?: string
  nodes: AxNode[]
  error?: string
}

const PRELUDE = `
ObjC.import('Cocoa')
ObjC.import('ApplicationServices')

function unwrap(v) {
  try {
    const x = ObjC.unwrap(v)
    if (typeof x === 'string') return x
    if (x == null) return ''
    return String(x)
  } catch (e) {
    return ''
  }
}

function attr(el, name) {
  const out = Ref()
  if ($.AXUIElementCopyAttributeValue(el, $(name), out) !== 0) return null
  return out[0]
}

function actionNames(el) {
  const out = Ref()
  if ($.AXUIElementCopyActionNames(el, out) !== 0 || !out[0]) return []
  const arr = out[0]
  const n = Number(arr.count)
  const res = []
  for (let i = 0; i < n; i++) res.push(unwrap(arr.objectAtIndex(i)))
  return res
}

function children(el) {
  const kids = attr(el, 'AXChildren')
  if (!kids) return null
  const n = Number(kids.count)
  const res = []
  for (let i = 0; i < n; i++) res.push(kids.objectAtIndex(i))
  return res
}

function frontApp() {
  const ws = $.NSWorkspace.sharedWorkspace
  const front = ws.frontmostApplication
  if (!front) return null
  return { pid: Number(front.processIdentifier), name: unwrap(front.localizedName) }
}

function frameOf(el) {
  try {
    const pv = attr(el, 'AXPosition')
    const sv = attr(el, 'AXSize')
    if (!pv || !sv) return null
    const p = Ref()
    const sz = Ref()
    if (!$.AXValueGetValue(pv, $.kAXValueCGPointType, p)) return null
    if (!$.AXValueGetValue(sv, $.kAXValueCGSizeType, sz)) return null
    const pt = p[0]
    const size = sz[0]
    const x = Number(pt.x)
    const y = Number(pt.y)
    const w = Number(size.width)
    const h = Number(size.height)
    if (![x, y, w, h].every(function (n) { return isFinite(n) })) return null
    return [x, y, w, h]
  } catch (e) {
    return null
  }
}

`

const SNAPSHOT_SCRIPT = `${PRELUDE}
function main() {
  if (!$.AXIsProcessTrusted()) {
    return JSON.stringify({ ok: false, error: 'no-accessibility' })
  }
  const front = frontApp()
  if (!front) return JSON.stringify({ ok: false, error: '拿不到前台应用' })
  const appEl = $.AXUIElementCreateApplication(front.pid)
  const win = attr(appEl, 'AXFocusedWindow')
  if (!win) {
    return JSON.stringify({ ok: true, pid: front.pid, app: front.name, title: '', nodes: [] })
  }
  const title = unwrap(attr(win, 'AXTitle'))
  const nodes = []
  const MAX = 240
  const MAX_DEPTH = 6
  let nextId = 0

  function keep(role, acts, t, v) {
    if (acts.indexOf('AXPress') >= 0 || acts.indexOf('AXSetValue') >= 0) return true
    if (/Button|TextField|TextArea|Link|CheckBox|RadioButton|PopUpButton|ComboBox|SearchField|MenuItem|Cell|Tab|StaticText/.test(role)) {
      return Boolean(t || v)
    }
    return false
  }

  function walk(el, path, depth) {
    if (!el || nodes.length >= MAX) return
    const role = unwrap(attr(el, 'AXRole'))
    const acts = actionNames(el)
    const t = unwrap(attr(el, 'AXTitle')) || unwrap(attr(el, 'AXDescription'))
    const v = unwrap(attr(el, 'AXValue'))
    if (keep(role, acts, t, v)) {
      nodes.push({ id: nextId++, r: role, t: t, v: v, a: acts, p: path, f: frameOf(el) })
    }
    if (depth >= MAX_DEPTH) return
    const kids = children(el)
    if (!kids) return
    for (let i = 0; i < kids.length && nodes.length < MAX; i++) {
      walk(kids[i], path.concat(i), depth + 1)
    }
  }

  walk(win, [], 0)
  return JSON.stringify({ ok: true, pid: front.pid, app: front.name, title: title, nodes: nodes })
}
main()
`

const ACT_SCRIPT = `${PRELUDE}
function main(argv) {
  try {
    if (!$.AXIsProcessTrusted()) {
      return JSON.stringify({ ok: false, error: 'no-accessibility' })
    }
    const pid = Number(argv[0])
    const path = JSON.parse(argv[1])
    const op = argv[2]
    const text = argv.length > 3 ? argv[3] : ''
    if (!pid) return JSON.stringify({ ok: false, error: '没有 pid' })

    const appEl = $.AXUIElementCreateApplication(pid)
    const win = attr(appEl, 'AXFocusedWindow')
    if (!win) return JSON.stringify({ ok: false, error: '窗口没了' })

    let el = win
    for (let i = 0; i < path.length; i++) {
      const kids = children(el)
      if (!kids || path[i] >= kids.length) {
        return JSON.stringify({ ok: false, error: '元素找不到（界面可能变了）' })
      }
      el = kids[path[i]]
    }

    if (op === 'read') {
      return JSON.stringify({
        ok: true,
        value: unwrap(attr(el, 'AXValue')),
        title: unwrap(attr(el, 'AXTitle')),
        role: unwrap(attr(el, 'AXRole'))
      })
    }
    if (op === 'press') {
      const code = $.AXUIElementPerformAction(el, $('AXPress'))
      return JSON.stringify({ ok: code === 0, error: code === 0 ? '' : 'AXPress 失败 ' + code })
    }
    if (op === 'set_value') {
      const code = $.AXUIElementSetAttributeValue(el, $('AXValue'), $(text))
      if (code !== 0) {
        return JSON.stringify({ ok: false, error: 'AXSetValue 失败 ' + code })
      }
      return JSON.stringify({ ok: true })
    }
    if (op === 'focus') {
      const code = $.AXUIElementSetAttributeValue(el, $('AXFocused'), $true)
      return JSON.stringify({ ok: code === 0, error: code === 0 ? '' : '聚焦失败 ' + code })
    }
    return JSON.stringify({ ok: false, error: '不认识的操作：' + op })
  } catch (e) {
    return JSON.stringify({ ok: false, error: String(e) })
  }
}
main(ARGV)
`

interface RawNode {
  id: number
  r: string
  t: string
  v: string
  a: string[]
  p: number[]
  f?: [number, number, number, number] | null
}

export interface AxSnapshotResult extends AxSnapshot {
  /** id → 从窗口根节点开始的子节点索引路径 */
  paths: Map<number, number[]>
}

async function runJs(script: string, timeout = 6000): Promise<string> {
  const out = await execFileAsync('/usr/bin/osascript', ['-l', 'JavaScript', '-e', script], { timeout })
  return out.stdout
}

/** osascript 的 -e 模式没有 ARGV，把参数直接拼进脚本里 */
function withArgs(script: string, args: Array<string | number>): string {
  return script.replace('main(ARGV)', `main(${JSON.stringify(args)})`)
}

export async function snapshotAx(): Promise<AxSnapshotResult> {
  const paths = new Map<number, number[]>()
  try {
    const raw = await runJs(SNAPSHOT_SCRIPT)
    const parsed = JSON.parse(raw.trim() || '{}') as {
      ok?: boolean
      pid?: number
      app?: string
      title?: string
      nodes?: RawNode[]
      error?: string
    }
    const nodes: AxNode[] = []
    for (const n of parsed.nodes ?? []) {
      paths.set(n.id, n.p)
      nodes.push({
        id: n.id,
        role: n.r,
        title: n.t,
        value: n.v,
        actions: n.a,
        frame: n.f ? { x: n.f[0], y: n.f[1], width: n.f[2], height: n.f[3] } : undefined
      })
    }
    return {
      ok: Boolean(parsed.ok),
      pid: parsed.pid,
      app: parsed.app,
      title: parsed.title,
      nodes,
      error: parsed.error,
      paths
    }
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err)
    return {
      ok: false,
      nodes: [],
      paths,
      error: /25211|not authorized|assistive/i.test(msg)
        ? '没有辅助功能权限，读不到界面元素'
        : msg.split('\n')[0].slice(0, 160)
    }
  }
}

export interface AxActionResult {
  ok: boolean
  error?: string
  value?: string
  title?: string
  role?: string
}

export async function axAct(
  pid: number,
  path: number[],
  op: 'press' | 'set_value' | 'focus' | 'read',
  text = ''
): Promise<AxActionResult> {
  try {
    const raw = await runJs(withArgs(ACT_SCRIPT, [pid, JSON.stringify(path), op, text]))
    return JSON.parse(raw.trim() || '{}') as AxActionResult
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err)
    return {
      ok: false,
      error: /25211|not authorized|assistive/i.test(msg) ? '没有辅助功能权限' : msg.split('\n')[0].slice(0, 160)
    }
  }
}


const FINGERPRINT_SCRIPT = `${PRELUDE}
function run() {
  if (!$.AXIsProcessTrusted()) return JSON.stringify({ ok: false })
  const front = frontApp()
  if (!front) return JSON.stringify({ ok: false })
  const appEl = $.AXUIElementCreateApplication(front.pid)
  const win = attr(appEl, 'AXFocusedWindow')
  if (!win) return JSON.stringify({ ok: true, fp: 'no-window', title: '', count: 0, busy: false, app: front.name, pid: front.pid })
  const title = unwrap(attr(win, 'AXTitle'))
  let acc = 0
  let count = 0
  function walk(el, depth) {
    if (depth > 4 || count > 220) return
    const role = unwrap(attr(el, 'AXRole'))
    const text = unwrap(attr(el, 'AXTitle')) + unwrap(attr(el, 'AXValue'))
    const v = role.length * 7 + text.length * 3 + (text.charCodeAt(0) || 0)
    acc = (acc * 31 + v) % 1000003
    count++
    const kids = children(el)
    if (!kids) return
    for (let i = 0; i < kids.length; i++) walk(kids[i], depth + 1)
  }
  walk(win, 0)
  return JSON.stringify({ ok: true, fp: String(acc) + ':' + count, title: title, count: count, app: front.name, pid: front.pid })
}
run()
`

export interface UiFingerprint {
  fp: string
  title: string
  count: number
  app?: string
  pid?: number
}

let lastUiFrontmost: { pid: number; name: string; at: number } | null = null

/** 最近一次 uiFingerprint 读到的前台应用，给随后的截图省掉两次 lsappinfo。 */
export function recentUiFrontmost(maxAgeMs = 1000): { pid: number; name: string } | null {
  if (!lastUiFrontmost || Date.now() - lastUiFrontmost.at > maxAgeMs) return null
  return { pid: lastUiFrontmost.pid, name: lastUiFrontmost.name }
}

/** 界面指纹：标题 + 树形状，用来判断「它是不是还在变」 */
export async function uiFingerprint(): Promise<UiFingerprint | null> {
  try {
    const raw = await runJs(FINGERPRINT_SCRIPT, 4000)
    const parsed = JSON.parse(raw.trim() || '{}') as { ok?: boolean } & UiFingerprint
    if (!parsed.ok) return null
    if (typeof parsed.pid === 'number' && parsed.app) {
      lastUiFrontmost = { pid: parsed.pid, name: parsed.app, at: Date.now() }
    }
    return {
      fp: parsed.fp,
      title: parsed.title,
      count: parsed.count,
      ...(parsed.app ? { app: parsed.app } : {}),
      ...(typeof parsed.pid === 'number' ? { pid: parsed.pid } : {})
    }
  } catch {
    return null
  }
}

/**
 * 等界面稳定：连续 quiet 毫秒指纹不变才算「做完了」。
 * 没有辅助功能权限时返回 false，调用方退回固定等待。
 */
export async function waitForUiIdle(
  opts: { timeout?: number; quiet?: number; initialDelay?: number; pollInterval?: number } = {}
): Promise<boolean> {
  const timeout = opts.timeout ?? 10000
  const quiet = opts.quiet ?? 400
  const initialDelay = opts.initialDelay ?? 60
  const pollInterval = opts.pollInterval ?? 100
  const start = Date.now()
  let last = ''
  let stableAt = 0

  if (initialDelay > 0) await new Promise((r) => setTimeout(r, initialDelay))
  while (Date.now() - start < timeout) {
    if (stableAt && Date.now() - stableAt >= quiet) return true
    const f = await uiFingerprint()
    if (!f) return false
    const sig = `${f.title}|${f.fp}`
    if (sig !== last) {
      last = sig
      stableAt = Date.now()
    }
    await new Promise((r) => setTimeout(r, pollInterval))
  }
  return true
}
