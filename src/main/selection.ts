import { clipboard, systemPreferences } from 'electron'
import { execFile } from 'node:child_process'

/**
 * 读选区有三条路，从「不打扰剪贴板」到「兜底」：
 *   1. 辅助功能 API 直接读 AXSelectedText（不用自动化权限，不动剪贴板）
 *   2. 用 CGEvent 模拟 ⌘C（只需要辅助功能，不需要「自动化」）
 *   3. 老办法 System Events 敲 ⌘C（需要「自动化」权限）
 * 都没有就退回剪贴板里已有的内容。
 */

const AX_SCRIPT = `
function go() {
  try {
    ObjC.import('ApplicationServices')
    const sys = $.AXUIElementCreateSystemWide()
    let appName = ''
    const app = Ref()
    if ($.AXUIElementCopyAttributeValue(sys, $('AXFocusedApplication'), app) === 0) {
      const t = Ref()
      if ($.AXUIElementCopyAttributeValue(app[0], $('AXTitle'), t) === 0) {
        const v = ObjC.unwrap(t[0])
        if (typeof v === 'string') appName = v
      }
    }
    let text = ''
    const focused = Ref()
    if ($.AXUIElementCopyAttributeValue(sys, $('AXFocusedUIElement'), focused) === 0) {
      const sel = Ref()
      if ($.AXUIElementCopyAttributeValue(focused[0], $('AXSelectedText'), sel) === 0) {
        const v = ObjC.unwrap(sel[0])
        if (typeof v === 'string') text = v
      }
    }
    return JSON.stringify({ text: text, app: appName })
  } catch (e) {
    return ''
  }
}
go()
`

const CG_COPY_SCRIPT = `
ObjC.import('CoreGraphics')
const src = $.CGEventSourceCreate($.kCGEventSourceStateCombinedSessionState)
const down = $.CGEventCreateKeyboardEvent(src, 8, true)
$.CGEventSetFlags(down, $.kCGEventFlagMaskCommand)
$.CGEventPost($.kCGHIDEventTap, down)
const up = $.CGEventCreateKeyboardEvent(src, 8, false)
$.CGEventSetFlags(up, $.kCGEventFlagMaskCommand)
$.CGEventPost($.kCGHIDEventTap, up)
'ok'
`

interface Snapshot {
  items: Electron.ClipboardItem[]
  text: string
}

async function readTextSafe(): Promise<string> {
  try {
    return (await clipboard.readText()) ?? ''
  } catch {
    return ''
  }
}

async function snapshotClipboard(): Promise<Snapshot> {
  let items: Electron.ClipboardItem[] = []
  try {
    items = await clipboard.read()
  } catch {
    items = []
  }
  return { items, text: await readTextSafe() }
}

async function restoreClipboard(snap: Snapshot): Promise<void> {
  try {
    if (snap.items.length) {
      await clipboard.write(snap.items)
      return
    }
  } catch {
    /* 回落成纯文本 */
  }
  try {
    await clipboard.writeText(snap.text)
  } catch {
    /* ignore */
  }
}

export function accessibilityTrusted(prompt = false): boolean {
  try {
    return systemPreferences.isTrustedAccessibilityClient(prompt)
  } catch {
    return false
  }
}

function runScript(args: string[], timeout = 2500): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile('/usr/bin/osascript', args, { timeout }, (err, stdout) => {
      if (err) reject(err)
      else resolve(stdout)
    })
  })
}

export interface AxReadResult {
  text: string
  app?: string
}

export async function axSelection(): Promise<AxReadResult> {
  try {
    const out = await runScript(['-l', 'JavaScript', '-e', AX_SCRIPT], 2500)
    const parsed = JSON.parse(out.trim() || '{}') as AxReadResult
    return { text: typeof parsed.text === 'string' ? parsed.text : '', app: parsed.app }
  } catch {
    return { text: '' }
  }
}

async function sendCopyKeystroke(): Promise<'cgevent' | 'applescript' | 'none'> {
  try {
    await runScript(['-l', 'JavaScript', '-e', CG_COPY_SCRIPT], 2500)
    return 'cgevent'
  } catch {
    /* 继续尝试老路 */
  }
  try {
    await new Promise<void>((resolve, reject) => {
      execFile(
        '/usr/bin/osascript',
        ['-e', 'tell application "System Events" to keystroke "c" using command down'],
        { timeout: 2500 },
        (err) => (err ? reject(err) : resolve())
      )
    })
    return 'applescript'
  } catch {
    return 'none'
  }
}

async function waitForClipboardChange(before: string, ms: number): Promise<string | null> {
  const start = Date.now()
  while (Date.now() - start < ms) {
    const now = await readTextSafe()
    if (now && now !== before) return now
    await new Promise((r) => setTimeout(r, 40))
  }
  // 没变化就返回 null：不能把旧剪贴板内容当成刚复制的选区
  return null
}

export type SelectionVia = 'ax' | 'cgevent' | 'applescript' | 'clipboard' | 'none'

export async function readSelection(): Promise<{
  text: string
  via: SelectionVia
  appName?: string
}> {
  const trusted = accessibilityTrusted(false)

  if (trusted) {
    const ax = await axSelection()
    if (ax.text.trim()) {
      return { text: ax.text.trim(), via: 'ax', appName: ax.app }
    }

    const snap = await snapshotClipboard()
    const via = await sendCopyKeystroke()
    if (via !== 'none') {
      const text = await waitForClipboardChange(snap.text, 900)
      if (text !== null) {
        // 只有剪贴板里还是我们复制的内容时才还原，避免覆盖用户期间新复制的东西
        const current = await readTextSafe()
        if (current === text) await restoreClipboard(snap)
      }
      if (text?.trim()) return { text: text.trim(), via, appName: ax.app }
    }
  }

  const snap = await snapshotClipboard()
  if (snap.text.trim()) return { text: snap.text.trim(), via: 'clipboard' }
  return { text: '', via: 'none' }
}

/** 设置页里的自检：把整条链路跑一遍，告诉用户卡在哪一步 */
export async function diagnoseSelection(): Promise<{
  trusted: boolean
  via: SelectionVia
  length: number
  preview: string
}> {
  const trusted = accessibilityTrusted(false)
  const result = await readSelection()
  return {
    trusted,
    via: result.via,
    length: result.text.length,
    preview: result.text.slice(0, 60)
  }
}
