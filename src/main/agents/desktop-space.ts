import { execFileSync, spawn, type ChildProcess } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { app } from 'electron'
import { IS_MAC } from '../platform'

export interface SpaceDisplayInfo {
  displayId: number
  uuid: string
  currentSpaceId: number
  spaceIds: number[]
}

export interface SpaceInfo {
  spaceId: number
  displayIds: number[]
}

export interface SpaceTopology {
  available: boolean
  displays: SpaceDisplayInfo[]
  spaces: SpaceInfo[]
  error?: string
  ts: number
}

type Listener = (topology: SpaceTopology | null) => void

let topology: SpaceTopology | null = null
let child: ChildProcess | null = null
let restartTimer: NodeJS.Timeout | null = null
let restartCount = 0
let stopped = false
let binaryResolved = false
let binaryPath = ''
const listeners = new Set<Listener>()
const BINARY = 'zhiliao-desktop-spaces'

function appPath(): string {
  try {
    const anyApp = app as unknown as { getAppPath?: () => string }
    if (typeof anyApp.getAppPath === 'function') return anyApp.getAppPath()
  } catch {
    /* ignore */
  }
  return ''
}

function resolveBinary(): string {
  if (binaryResolved) return binaryPath
  binaryResolved = true
  const candidates: string[] = []
  const env = process.env['ZHILIAO_DESKTOP_HELPER']
  if (env) candidates.push(env)
  if (process.resourcesPath) candidates.push(path.join(process.resourcesPath, BINARY))
  const base = appPath()
  if (base) {
    candidates.push(path.join(base, 'native', 'bin', BINARY))
    candidates.push(path.join(base, 'Resources', BINARY))
  }
  candidates.push(path.join(process.cwd(), 'native', 'bin', BINARY))
  for (const candidate of candidates) {
    try {
      if (candidate && fs.existsSync(candidate)) {
        binaryPath = candidate
        return candidate
      }
    } catch {
      /* ignore */
    }
  }
  binaryPath = ''
  return ''
}

export function desktopSpaceHelperPath(): string {
  return resolveBinary()
}

function parse(raw: unknown): SpaceTopology | null {
  if (!raw || typeof raw !== 'object') return null
  const obj = raw as Record<string, unknown>
  if (obj['available'] !== true) return null
  const displaysRaw = Array.isArray(obj['displays']) ? obj['displays'] : []
  const spacesRaw = Array.isArray(obj['spaces']) ? obj['spaces'] : []
  const displays: SpaceDisplayInfo[] = []
  for (const item of displaysRaw) {
    if (!item || typeof item !== 'object') continue
    const d = item as Record<string, unknown>
    const displayId = Number(d['displayId'] ?? 0)
    const currentSpaceId = Number(d['currentSpaceId'] ?? 0)
    if (!displayId) continue
    displays.push({
      displayId,
      uuid: typeof d['uuid'] === 'string' ? d['uuid'] : '',
      currentSpaceId,
      spaceIds: Array.isArray(d['spaceIds'])
        ? d['spaceIds'].map((x) => Number(x)).filter((x) => Number.isFinite(x))
        : []
    })
  }
  const spaces: SpaceInfo[] = []
  for (const item of spacesRaw) {
    if (!item || typeof item !== 'object') continue
    const s = item as Record<string, unknown>
    const spaceId = Number(s['spaceId'] ?? 0)
    if (!spaceId) continue
    spaces.push({
      spaceId,
      displayIds: Array.isArray(s['displayIds'])
        ? s['displayIds'].map((x) => Number(x)).filter((x) => Number.isFinite(x))
        : []
    })
  }
  return { available: true, displays, spaces, ts: Date.now() }
}

function update(next: SpaceTopology | null): void {
  const prevSig = topology ? JSON.stringify({ d: topology.displays, s: topology.spaces }) : ''
  const nextSig = next ? JSON.stringify({ d: next.displays, s: next.spaces }) : ''
  topology = next
  if (prevSig === nextSig) return
  for (const cb of listeners) {
    try {
      cb(next ? { ...next } : null)
    } catch {
      /* ignore */
    }
  }
}

function probeOnce(): SpaceTopology | null {
  const bin = resolveBinary()
  if (!bin) return null
  try {
    const out = execFileSync(bin, ['--once'], {
      timeout: 2000,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore']
    }).trim()
    const line = out.split('\n').filter(Boolean).pop() ?? ''
    return parse(JSON.parse(line))
  } catch {
    return null
  }
}

export function refreshSpaceTopology(): SpaceTopology | null {
  if (!IS_MAC) return null
  const next = probeOnce()
  update(next)
  return next
}

function scheduleRestart(): void {
  if (stopped || restartTimer) return
  if (restartCount >= 5) return
  restartCount++
  restartTimer = setTimeout(() => {
    restartTimer = null
    startSpaceMonitor()
  }, 10_000)
  restartTimer.unref?.()
}

export function startSpaceMonitor(): void {
  if (!IS_MAC) return
  if (child) return
  stopped = false
  const bin = resolveBinary()
  if (!bin) return
  if (!topology) {
    const initial = probeOnce()
    if (initial) update(initial)
  }
  try {
    const proc = spawn(bin, [], { stdio: ['ignore', 'pipe', 'pipe'] })
    child = proc
    let buffer = ''
    proc.stdout?.on('data', (chunk: Buffer) => {
      buffer += chunk.toString('utf8')
      let idx = buffer.indexOf('\n')
      while (idx >= 0) {
        const line = buffer.slice(0, idx).trim()
        buffer = buffer.slice(idx + 1)
        if (line) {
          try {
            const parsed = parse(JSON.parse(line))
            if (parsed) {
              restartCount = 0
              update(parsed)
            }
          } catch {
            /* 忽略坏行 */
          }
        }
        idx = buffer.indexOf('\n')
      }
    })
    proc.stderr?.on('data', (chunk: Buffer) => {
      const text = chunk.toString('utf8').trim()
      if (text) console.warn('[知了] desktop helper:', text.slice(0, 300))
    })
    proc.on('error', () => {
      if (child === proc) child = null
      update(null)
      scheduleRestart()
    })
    proc.on('exit', () => {
      if (child === proc) child = null
      if (!stopped) scheduleRestart()
    })
  } catch {
    update(null)
    scheduleRestart()
  }
}

export function stopSpaceMonitor(): void {
  stopped = true
  if (restartTimer) clearTimeout(restartTimer)
  restartTimer = null
  if (child) {
    try {
      child.kill()
    } catch {
      /* ignore */
    }
    child = null
  }
}

export function onSpaceTopologyChange(cb: Listener): () => void {
  listeners.add(cb)
  return () => listeners.delete(cb)
}

export function getSpaceTopology(): SpaceTopology | null {
  return topology
}

export function spaceDesktopKey(spaceId: number): string {
  return `space:${spaceId}`
}

export function parseSpaceDesktopKey(key: string): number | null {
  const m = /^space:(\d+)$/.exec(key)
  return m ? Number(m[1]) : null
}

export function currentSpaceIdForDisplay(displayId: number): number | null {
  const display = topology?.displays.find((d) => d.displayId === displayId)
  return display && display.currentSpaceId ? display.currentSpaceId : null
}

export function displayIdsForSpace(spaceId: number): number[] {
  const space = topology?.spaces.find((s) => s.spaceId === spaceId)
  if (space?.displayIds.length) return space.displayIds
  return topology?.displays.filter((d) => d.spaceIds.includes(spaceId)).map((d) => d.displayId) ?? []
}

export function spaceIdsForDisplay(displayId: number): number[] {
  const display = topology?.displays.find((d) => d.displayId === displayId)
  return display ? [...display.spaceIds] : []
}

export function activeSpaceDesktopKeys(): string[] {
  if (!topology) return []
  const active = new Set<number>()
  for (const display of topology.displays) {
    if (display.currentSpaceId) active.add(display.currentSpaceId)
  }
  return [...active].map(spaceDesktopKey)
}

export function knownSpaceDesktopKeys(): string[] {
  if (!topology) return []
  const known = new Set<number>()
  for (const display of topology.displays) {
    for (const id of display.spaceIds) known.add(id)
    if (display.currentSpaceId) known.add(display.currentSpaceId)
  }
  for (const space of topology.spaces) known.add(space.spaceId)
  return [...known].map(spaceDesktopKey)
}
