import { spawn } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'

/** 监督者启动 / 停止应用的真实进程宿主；测试注入假实现。 */
export interface SupervisorProcessHost {
  spawnApp(appPath: string, env: Record<string, string>): number
  kill(pid: number, signal?: NodeJS.Signals): void
  pidAlive(pid: number): boolean
}

export interface MacProcessHostOptions {
  logDir?: string
  executableName?: string
  logger?: (message: string) => void
  /** 传给应用进程的额外参数（例如隔离测试用的 --user-data-dir）。 */
  appArgs?: string[]
}

function pidAliveDefault(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false
  try {
    process.kill(pid, 0)
    return true
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === 'EPERM'
  }
}

/**
 * 通过 `<app>/Contents/MacOS/知了` 启动版本槽里的应用。
 * 子进程 detached + unref：监督者重启或退出不会带走正在运行的知了。
 */
export function createMacProcessHost(options: MacProcessHostOptions = {}): SupervisorProcessHost {
  const executableName = options.executableName ?? '知了'
  const logger = options.logger ?? (() => undefined)
  return {
    spawnApp(appPath, env) {
      const executable = path.join(appPath, 'Contents', 'MacOS', executableName)
      if (!fs.existsSync(executable)) {
        throw new Error(`应用可执行文件不存在：${executable}`)
      }
      let logFd: number | undefined
      if (options.logDir) {
        try {
          fs.mkdirSync(options.logDir, { recursive: true, mode: 0o700 })
          const slot = String(env['ZHILIAO_VERSION_SLOT'] ?? 'unknown').replace(/[^\w.-]/g, '_')
          logFd = fs.openSync(path.join(options.logDir, `app-${slot}.log`), 'a', 0o600)
        } catch {
          logFd = undefined
        }
      }
      try {
        const child = spawn(executable, options.appArgs ?? [], {
          env: { ...process.env, ...env },
          detached: true,
          stdio: ['ignore', logFd ?? 'ignore', logFd ?? 'ignore']
        })
        child.on('error', (err) => {
          logger(`子进程启动错误（${executable}）：${err.message}`)
        })
        child.unref()
        if (!child.pid) throw new Error('子进程没有返回 pid')
        return child.pid
      } finally {
        if (logFd !== undefined) {
          try {
            fs.closeSync(logFd)
          } catch {
            /* ignore */
          }
        }
      }
    },
    kill(pid, signal = 'SIGTERM') {
      if (!Number.isInteger(pid) || pid <= 0) return
      try {
        process.kill(pid, signal)
      } catch (err) {
        const code = (err as NodeJS.ErrnoException).code
        if (code !== 'ESRCH') logger(`向进程 ${pid} 发送 ${signal} 失败：${(err as Error).message}`)
      }
    },
    pidAlive: pidAliveDefault
  }
}
