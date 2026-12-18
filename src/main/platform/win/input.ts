import { clipboard } from 'electron'
import { requestWindowsHelper } from './helper'
import {
  readClipboardText,
  restoreClipboard,
  snapshotClipboard
} from '../../clipboard-utils'

export interface WindowsClickOptions {
  button?: 'left' | 'right'
  clickCount?: number
}

/** 坐标必须是物理屏幕像素（不是 DIP） */
export async function mouseClickPhysical(
  x: number,
  y: number,
  opts: WindowsClickOptions = {}
): Promise<void> {
  const clicks = Math.max(1, Math.min(3, opts.clickCount ?? 1))
  await requestWindowsHelper(
    'input.mouse',
    {
      x: Math.round(x),
      y: Math.round(y),
      button: opts.button === 'right' ? 'right' : 'left',
      clicks
    },
    5000
  )
}

/** dy > 0 表示向下滚，和 macOS 版保持一致 */
export async function mouseScrollWindows(dy: number): Promise<void> {
  await requestWindowsHelper('input.scroll', { dy }, 5000)
}

export async function keyPressWindows(combo: string): Promise<void> {
  await requestWindowsHelper('input.key', { key: combo }, 5000)
}

export async function typeTextWindows(text: string): Promise<void> {
  await requestWindowsHelper('input.type', { text }, 15_000)
}

/** 塞进剪贴板 → Ctrl+V → 尽量还原剪贴板（和 macOS 的 pasteText 一致） */
export async function pasteTextWindows(text: string): Promise<void> {
  const snap = await snapshotClipboard()
  try {
    await clipboard.writeText(text)
    await new Promise((r) => setTimeout(r, 40))
    await keyPressWindows('Ctrl+V')
    await new Promise((r) => setTimeout(r, 180))
  } finally {
    const current = await readClipboardText()
    if (current === text) await restoreClipboard(snap)
  }
}
