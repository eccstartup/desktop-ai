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

/** 坐标必须是物理屏幕像素（不是 DIP） */
export async function mouseDragPhysical(
  fromX: number,
  fromY: number,
  toX: number,
  toY: number,
  opts: WindowsClickOptions & { durationMs?: number } = {}
): Promise<void> {
  const durationMs = Math.max(80, Math.min(3000, Math.round(opts.durationMs ?? 350)))
  await requestWindowsHelper(
    'input.drag',
    {
      fromX: Math.round(fromX),
      fromY: Math.round(fromY),
      toX: Math.round(toX),
      toY: Math.round(toY),
      button: opts.button === 'right' ? 'right' : 'left',
      durationMs
    },
    5000 + durationMs
  )
}

/** dy > 0 表示向下滚，和 macOS 版保持一致 */
export async function mouseScrollWindows(dy: number): Promise<void> {
  await requestWindowsHelper('input.scroll', { dy }, 5000)
}

export async function keyPressWindows(combo: string): Promise<void> {
  await requestWindowsHelper('input.key', { key: combo }, 5000)
}

/** Windows 10/11 的默认虚拟桌面切换快捷键 */
export async function switchDesktopWindows(direction: 'left' | 'right'): Promise<void> {
  await keyPressWindows(direction === 'left' ? 'Win+Ctrl+Left' : 'Win+Ctrl+Right')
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
