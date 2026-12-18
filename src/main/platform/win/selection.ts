import { requestWindowsHelper } from './helper'
import { keyPressWindows } from './input'
import {
  readClipboardText,
  restoreClipboard,
  snapshotClipboard,
  waitForClipboardChange
} from '../../clipboard-utils'
import type { SelectionVia } from '../../selection'

interface WindowsSelectionRead {
  text?: string
  app?: string
  title?: string
  hwnd?: number
  pid?: number
}

/**
 * Windows 取词：先读 UIA TextPattern，读不到再模拟 Ctrl+C（之后还原剪贴板），
 * 最后退回剪贴板里已有的内容。全程不让主窗口抢焦点。
 */
export async function readSelectionWindows(): Promise<{
  text: string
  via: SelectionVia
  appName?: string
}> {
  let appName: string | undefined
  try {
    const res = await requestWindowsHelper<WindowsSelectionRead>('selection.read', {}, 4000)
    appName = res.app || undefined
    const text = String(res.text ?? '').trim()
    if (text) return { text, via: 'uia', appName }
  } catch {
    /* helper 不可用时继续走剪贴板兜底 */
  }

  try {
    const snap = await snapshotClipboard()
    await keyPressWindows('Ctrl+C')
    const text = await waitForClipboardChange(snap.text, 900)
    if (text !== null) {
      const current = await readClipboardText()
      if (current === text) await restoreClipboard(snap)
      if (text.trim()) return { text: text.trim(), via: 'sendinput', appName }
    }
  } catch {
    /* 走最后兜底 */
  }

  const text = (await readClipboardText()).trim()
  if (text) return { text, via: 'clipboard', appName }
  return { text: '', via: 'none', appName }
}
