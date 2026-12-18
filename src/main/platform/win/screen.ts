import { requestWindowsHelper } from './helper'

export interface WinScreenGrab {
  dataUrl: string
  width: number
  height: number
  x?: number
  y?: number
}

/** 用 GDI 抓一块物理像素区域；只作为 Electron desktopCapturer 失败后的 Windows 兜底。 */
export async function grabScreenWindows(
  x: number,
  y: number,
  width: number,
  height: number
): Promise<WinScreenGrab> {
  return requestWindowsHelper<WinScreenGrab>(
    'screen.grab',
    {
      x: Math.round(x),
      y: Math.round(y),
      width: Math.max(1, Math.round(width)),
      height: Math.max(1, Math.round(height))
    },
    15_000
  )
}
