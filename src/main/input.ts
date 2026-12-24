import { clipboard } from 'electron'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'

const execFileAsync = promisify(execFile)

/**
 * 用 CGEvent 合成真实的鼠标 / 键盘 / 滚轮事件。
 * 和 System Events 的 `click at` 不同，这是真的移动光标并点击，
 * 对网页、Canvas、游戏这类没有无障碍元素的地方也有效。
 * 只需要「辅助功能」权限，不需要「自动化」。
 */

async function runJs(script: string, timeout = 5000): Promise<void> {
  await execFileAsync('/usr/bin/osascript', ['-l', 'JavaScript', '-e', script], { timeout })
}

const CG = `ObjC.import('CoreGraphics')
ObjC.import('Foundation')
const src = $.CGEventSourceCreate($.kCGEventSourceStateHIDSystemState)
`

export interface ClickOptions {
  button?: 'left' | 'right'
  clickCount?: number
}

export async function mouseClick(x: number, y: number, opts: ClickOptions = {}): Promise<void> {
  const clicks = Math.max(1, Math.min(3, opts.clickCount ?? 1))
  const right = opts.button === 'right'
  const downType = right ? 'kCGEventRightMouseDown' : 'kCGEventLeftMouseDown'
  const upType = right ? 'kCGEventRightMouseUp' : 'kCGEventLeftMouseUp'
  const button = right ? 1 : 0

  const script = `${CG}const pt = $.NSMakePoint(${Math.round(x)}, ${Math.round(y)})
$.CGEventPost($.kCGHIDEventTap, $.CGEventCreateMouseEvent(src, $.kCGEventMouseMoved, pt, ${button}))
for (let i = 1; i <= ${clicks}; i++) {
  const down = $.CGEventCreateMouseEvent(src, $.${downType}, pt, ${button})
  $.CGEventSetIntegerValueField(down, $.kCGMouseEventClickState, i)
  $.CGEventPost($.kCGHIDEventTap, down)
  const up = $.CGEventCreateMouseEvent(src, $.${upType}, pt, ${button})
  $.CGEventSetIntegerValueField(up, $.kCGMouseEventClickState, i)
  $.CGEventPost($.kCGHIDEventTap, up)
  delay(0.03)
}
'done'`
  await runJs(script)
}

/**
 * 按住鼠标左键从起点拖到终点。
 * 用真正的一串 mouseDragged 事件，网页、Canvas、画布/滑块/文字选择都能用。
 */
export async function mouseDrag(
  fromX: number,
  fromY: number,
  toX: number,
  toY: number,
  opts: { durationMs?: number } = {}
): Promise<void> {
  const x0 = Math.round(fromX)
  const y0 = Math.round(fromY)
  const x1 = Math.round(toX)
  const y1 = Math.round(toY)
  const durationMs = Math.max(80, Math.min(3000, Math.round(opts.durationMs ?? 350)))
  const steps = Math.max(4, Math.min(60, Math.round(durationMs / 12)))
  const pause = (durationMs / steps / 1000).toFixed(4)

  const script = `${CG}const from = $.NSMakePoint(${x0}, ${y0})
const to = $.NSMakePoint(${x1}, ${y1})
$.CGEventPost($.kCGHIDEventTap, $.CGEventCreateMouseEvent(src, $.kCGEventMouseMoved, from, 0))
delay(0.02)
const down = $.CGEventCreateMouseEvent(src, $.kCGEventLeftMouseDown, from, 0)
$.CGEventSetIntegerValueField(down, $.kCGMouseEventClickState, 1)
$.CGEventPost($.kCGHIDEventTap, down)
delay(0.03)
for (let i = 1; i <= ${steps}; i++) {
  const t = i / ${steps}
  const pt = $.NSMakePoint(${x0} + (${x1} - ${x0}) * t, ${y0} + (${y1} - ${y0}) * t)
  const move = $.CGEventCreateMouseEvent(src, $.kCGEventLeftMouseDragged, pt, 0)
  $.CGEventSetIntegerValueField(move, $.kCGMouseEventClickState, 1)
  $.CGEventPost($.kCGHIDEventTap, move)
  delay(${pause})
}
const up = $.CGEventCreateMouseEvent(src, $.kCGEventLeftMouseUp, to, 0)
$.CGEventSetIntegerValueField(up, $.kCGMouseEventClickState, 1)
$.CGEventPost($.kCGHIDEventTap, up)
delay(0.03)
'done'`
  await runJs(script, 5000 + durationMs)
}

export async function mouseScroll(dy: number): Promise<void> {
  // dy > 0 表示向下滚
  const amount = Math.round(-dy)
  await runJs(`${CG}$.CGEventPost($.kCGHIDEventTap, $.CGEventCreateScrollWheelEvent(src, $.kCGScrollEventUnitPixel, 1, ${amount}))
'done'`)
}

const KEY_CODES: Record<string, number> = {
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
  right: 124,
  home: 115,
  end: 119,
  pageup: 116,
  pagedown: 121,
  a: 0,
  s: 1,
  d: 2,
  f: 3,
  h: 4,
  g: 5,
  z: 6,
  x: 7,
  c: 8,
  v: 9,
  b: 11,
  q: 12,
  w: 13,
  e: 14,
  r: 15,
  y: 16,
  t: 17,
  '1': 18,
  '2': 19,
  '3': 20,
  '4': 21,
  '6': 22,
  '5': 23,
  '=': 24,
  '9': 25,
  '7': 26,
  '-': 27,
  '8': 28,
  '0': 29,
  ']': 30,
  o: 31,
  u: 32,
  '[': 33,
  i: 34,
  p: 35,
  l: 37,
  j: 38,
  "'": 39,
  k: 40,
  ';': 41,
  '\\': 42,
  ',': 43,
  '/': 44,
  n: 45,
  m: 46,
  '.': 47,
  '`': 50
}

const FLAGS: Record<string, number> = {
  cmd: 1 << 20,
  command: 1 << 20,
  meta: 1 << 20,
  shift: 1 << 17,
  alt: 1 << 19,
  option: 1 << 19,
  ctrl: 1 << 18,
  control: 1 << 18
}

/** 发送一个快捷键，例如 cmd+a、enter、cmd+shift+v */
export async function keyPress(combo: string): Promise<void> {
  const parts = combo
    .toLowerCase()
    .split('+')
    .map((s) => s.trim())
    .filter(Boolean)
  const key = parts.pop() ?? ''
  let flags = 0
  for (const m of parts) flags |= FLAGS[m] ?? 0
  const code = KEY_CODES[key]
  if (code === undefined) throw new Error(`不认识的按键：${key}`)

  await runJs(`${CG}const down = $.CGEventCreateKeyboardEvent(src, ${code}, true)
$.CGEventSetFlags(down, ${flags})
$.CGEventPost($.kCGHIDEventTap, down)
const up = $.CGEventCreateKeyboardEvent(src, ${code}, false)
$.CGEventSetFlags(up, ${flags})
$.CGEventPost($.kCGHIDEventTap, up)
'done'`)
}

interface ClipSnapshot {
  items: Electron.ClipboardItem[]
  text: string
}

async function snapshotClipboard(): Promise<ClipSnapshot> {
  let items: Electron.ClipboardItem[] = []
  try {
    items = await clipboard.read()
  } catch {
    items = []
  }
  try {
    return { items, text: (await clipboard.readText()) ?? '' }
  } catch {
    return { items, text: '' }
  }
}

async function restoreClipboard(snap: ClipSnapshot): Promise<void> {
  try {
    if (snap.items.length) {
      await clipboard.write(snap.items)
      return
    }
    await clipboard.writeText(snap.text)
  } catch {
    /* ignore */
  }
}

/**
 * 输入文字：塞进剪贴板 → CGEvent 发 ⌘V → 还原剪贴板。
 * 比逐字敲键盘可靠（中文、emoji、长文本都没问题），也不需要「自动化」权限。
 */
export async function pasteText(text: string): Promise<void> {
  const snap = await snapshotClipboard()
  try {
    await clipboard.writeText(text)
    await new Promise((r) => setTimeout(r, 40))
    await keyPress('cmd+v')
    await new Promise((r) => setTimeout(r, 180))
  } finally {
    // 如果用户在这期间又复制了别的内容，就不要把旧剪贴板盖回去
    let current = ''
    try {
      current = (await clipboard.readText()) ?? ''
    } catch {
      /* ignore */
    }
    if (current === text) await restoreClipboard(snap)
  }
}
