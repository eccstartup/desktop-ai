import { requestWindowsHelper } from './helper'

export interface WinWindow {
  hwnd: number
  pid: number
  app: string
  title: string
}

export interface WinForeground extends WinWindow {
  foreground?: boolean
}

export async function foregroundInfo(timeoutMs = 4000): Promise<WinForeground> {
  return requestWindowsHelper<WinForeground>('foreground', {}, timeoutMs)
}

export async function listTopWindows(timeoutMs = 4000): Promise<WinWindow[]> {
  const res = await requestWindowsHelper<{ windows: WinWindow[] }>('windows', {}, timeoutMs)
  return Array.isArray(res.windows) ? res.windows : []
}

export async function activateApp(opts: {
  pid?: number
  app?: string
  hwnd?: number
}): Promise<WinForeground> {
  return requestWindowsHelper<WinForeground>('app.activate', opts, 6000)
}

export async function launchApp(target: string): Promise<void> {
  await requestWindowsHelper('app.launch', { target }, 8000)
}
