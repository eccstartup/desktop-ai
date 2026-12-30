import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { ensureDir, readJsonFile, removeFile } from './fs-utils'

/** 监督者单实例锁。pid 文件 + 进程存活检查，避免 LaunchAgent 重复拉起并行运行。 */
export interface SupervisorLockInfo {
  formatVersion: number
  pid: number
  hostname: string
  startedAt: number
}

export interface AcquireLockOptions {
  pid?: number
  pidAlive?: (pid: number) => boolean
  clock?: () => number
  hostname?: () => string
}

export type AcquireLockResult =
  | { ok: true; file: string; info: SupervisorLockInfo }
  | { ok: false; file: string; holder?: SupervisorLockInfo; reason: string }

function defaultPidAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false
  try {
    process.kill(pid, 0)
    return true
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === 'EPERM'
  }
}

export function supervisorLockPath(root: string): string {
  return path.join(root, 'supervisor.lock.json')
}

export function readSupervisorLock(root: string): SupervisorLockInfo | undefined {
  const raw = readJsonFile<SupervisorLockInfo>(supervisorLockPath(root))
  if (!raw || typeof raw !== 'object') return undefined
  if (raw.formatVersion !== 1 || !Number.isInteger(raw.pid) || raw.pid <= 0) return undefined
  return raw
}

/**
 * 用 O_EXCL 创建锁；遇到已存在锁时检查持有者是否仍存活。
 * 持有者进程仍存活（且不是自己）则拒绝；过期 / 损坏锁被清理后重试一次。
 */
export function acquireSupervisorLock(root: string, options: AcquireLockOptions = {}): AcquireLockResult {
  ensureDir(root)
  const file = supervisorLockPath(root)
  const pid = options.pid ?? process.pid
  const pidAlive = options.pidAlive ?? defaultPidAlive
  const clock = options.clock ?? (() => Date.now())
  const hostname = options.hostname ?? (() => os.hostname())

  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      const fd = fs.openSync(file, 'wx', 0o600)
      const info: SupervisorLockInfo = {
        formatVersion: 1,
        pid,
        hostname: hostname(),
        startedAt: clock()
      }
      try {
        fs.writeFileSync(fd, `${JSON.stringify(info, null, 2)}\n`)
        fs.fsyncSync(fd)
      } finally {
        fs.closeSync(fd)
      }
      return { ok: true, file, info }
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'EEXIST') {
        return { ok: false, file, reason: `无法创建监督者锁：${(err as Error).message}` }
      }
      const holder = readSupervisorLock(root)
      if (holder && holder.pid !== pid && pidAlive(holder.pid)) {
        return {
          ok: false,
          file,
          holder,
          reason: `已有监督者运行（pid ${holder.pid}，主机 ${holder.hostname}）`
        }
      }
      removeFile(file)
    }
  }
  return { ok: false, file, reason: '无法获取监督者单实例锁' }
}

export function releaseSupervisorLock(root: string, pid: number = process.pid): void {
  const file = supervisorLockPath(root)
  const holder = readSupervisorLock(root)
  if (holder && holder.pid !== pid) return
  removeFile(file)
}
