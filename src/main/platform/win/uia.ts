import { requestWindowsHelper } from './helper'

export interface WinUiaNode {
  id: number
  path: number[]
  role: string
  title: string
  value: string
  actions: string[]
  frame?: { x: number; y: number; width: number; height: number }
  enabled?: boolean
}

export interface WinUiaSnapshot {
  hwnd: number
  pid: number
  app: string
  title: string
  nodes: WinUiaNode[]
  truncated?: boolean
  elapsedMs?: number
}

export interface WinUiaActResult {
  ok?: boolean
  value?: string
  title?: string
  role?: string
}

export interface WinUiFingerprint {
  ok: boolean
  fp: string
  title: string
  count: number
  app?: string
  hwnd?: number
}

export async function snapshotWindowsUi(
  hwnd?: number,
  opts: { maxNodes?: number; maxDepth?: number; timeoutMs?: number } = {}
): Promise<WinUiaSnapshot> {
  return requestWindowsHelper<WinUiaSnapshot>(
    'uia.snapshot',
    {
      ...(hwnd ? { hwnd } : {}),
      maxNodes: opts.maxNodes ?? 240,
      maxDepth: opts.maxDepth ?? 6,
      timeoutMs: opts.timeoutMs ?? 1500
    },
    8000
  )
}

export async function actWindowsUi(
  hwnd: number,
  path: number[],
  op: 'press' | 'set_value' | 'focus' | 'read',
  text = ''
): Promise<WinUiaActResult> {
  return requestWindowsHelper<WinUiaActResult>(
    'uia.act',
    { hwnd, path, op, ...(op === 'set_value' ? { text } : {}) },
    8000
  )
}

export async function fingerprintWindowsUi(
  hwnd?: number,
  opts: { maxNodes?: number; maxDepth?: number; timeoutMs?: number } = {}
): Promise<WinUiFingerprint> {
  return requestWindowsHelper<WinUiFingerprint>(
    'uia.fingerprint',
    {
      ...(hwnd ? { hwnd } : {}),
      maxNodes: opts.maxNodes ?? 220,
      maxDepth: opts.maxDepth ?? 4,
      timeoutMs: opts.timeoutMs ?? 1500
    },
    5000
  )
}

/** 等界面稳定：连续 quiet 毫秒指纹不变。读不到指纹返回 false，调用方退回固定等待。 */
export async function waitForWindowsUiIdle(
  opts: { timeout?: number; quiet?: number; hwnd?: number } = {}
): Promise<boolean> {
  const timeout = opts.timeout ?? 10_000
  const quiet = opts.quiet ?? 800
  const start = Date.now()
  let last = ''
  let stableAt = 0
  await new Promise((r) => setTimeout(r, 220))
  while (Date.now() - start < timeout) {
    let fp = ''
    try {
      const result = await fingerprintWindowsUi(opts.hwnd)
      if (!result.ok) return false
      fp = `${result.fp}:${result.title}`
    } catch {
      return false
    }
    if (fp && fp === last) {
      if (!stableAt) stableAt = Date.now()
      if (Date.now() - stableAt >= quiet) return true
    } else {
      last = fp
      stableAt = 0
    }
    await new Promise((r) => setTimeout(r, 150))
  }
  return false
}
