/**
 * 常驻外部进程监督者入口（out/supervisor/supervisor.mjs）。
 *
 * 启动：
 *   node out/supervisor/supervisor.mjs --root <dir> [--app /Applications/知了.app] [--force-start]
 * 也可以由 LaunchAgent 用 ELECTRON_RUN_AS_NODE=1 调用应用内置的 Electron 可执行文件。
 * 状态机核心在 supervisor.ts，本文件只负责 CLI、单实例锁、日志与信号处理。
 */

import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { nodeCommandRunner } from './commands'
import { atomicWriteJson, defaultSupervisorRoot, ensureDir, readJsonFile } from './fs-utils'
import { acquireSupervisorLock, releaseSupervisorLock } from './lock'
import { createMacProcessHost } from './process-host'
import { SUPERVISOR_PROTOCOL_VERSION, type SupervisorRequest } from './protocol'
import { SupervisorDaemon, SUPERVISOR_DEFAULTS, type SupervisorDaemonOptions } from './supervisor'

const VERSION = 1

export interface SupervisorCliOptions {
  root: string
  appPath?: string
  appVersion?: string
  /** 仅用于隔离测试 / 多实例：传给应用的额外 userData 目录（--user-data-dir=...）。 */
  appUserDataDir?: string
  forceStart: boolean
  once: boolean
  quiet: boolean
  requestStart: boolean
  pollMs: number
  observationWindowMs?: number
  maxCandidateFailures?: number
  handshakeStartTimeoutMs?: number
  heartbeatStaleMs?: number
  retryDelayMs?: number
  stopTimeoutMs?: number
  updateWaitMs?: number
  kernelServiceRoot?: string
}

function parseNumber(value: string, name: string): number {
  const parsed = Number(value)
  if (!Number.isFinite(parsed) || parsed < 0) throw new Error(`${name} 需要非负数字`)
  return parsed
}

export function parseSupervisorArgs(argv: string[]): SupervisorCliOptions | { error: string; help?: boolean } {
  const options: SupervisorCliOptions = {
    root: defaultSupervisorRoot(),
    forceStart: false,
    once: false,
    quiet: false,
    requestStart: false,
    pollMs: 1000
  }
  try {
    for (let i = 0; i < argv.length; i += 1) {
      const arg = argv[i]
      const next = (): string => {
        const value = argv[i + 1]
        if (value === undefined || value.startsWith('--')) throw new Error(`缺少参数值：${arg}`)
        i += 1
        return value
      }
      switch (arg) {
        case '--root':
          options.root = next()
          break
        case '--app':
          options.appPath = next()
          break
        case '--app-version':
          options.appVersion = next()
          break
        case '--app-user-data-dir':
          options.appUserDataDir = next()
          break
        case '--force-start':
          options.forceStart = true
          break
        case '--once':
          options.once = true
          break
        case '--quiet':
          options.quiet = true
          break
        case '--request-start':
          options.requestStart = true
          break
        case '--poll-ms':
          options.pollMs = Math.max(50, parseNumber(next(), arg))
          break
        case '--observation-ms':
          options.observationWindowMs = parseNumber(next(), arg)
          break
        case '--max-failures':
          options.maxCandidateFailures = Math.max(1, Math.floor(parseNumber(next(), arg)))
          break
        case '--handshake-timeout-ms':
          options.handshakeStartTimeoutMs = parseNumber(next(), arg)
          break
        case '--heartbeat-stale-ms':
          options.heartbeatStaleMs = parseNumber(next(), arg)
          break
        case '--retry-delay-ms':
          options.retryDelayMs = parseNumber(next(), arg)
          break
        case '--stop-timeout-ms':
          options.stopTimeoutMs = parseNumber(next(), arg)
          break
        case '--update-wait-ms':
          options.updateWaitMs = parseNumber(next(), arg)
          break
        case '--kernel-service-root':
          options.kernelServiceRoot = next()
          break
        case '--help':
        case '-h':
          return { error: '', help: true }
        default:
          throw new Error(`未知参数：${arg}`)
      }
    }
  } catch (err) {
    return { error: err instanceof Error ? err.message : String(err) }
  }
  return options
}

const USAGE = `用法：node supervisor.mjs [选项]
  --root <dir>                 监督者根目录（默认 $ZHILIAO_SUPERVISOR_ROOT 或 ~/Library/Application Support/知了/supervisor）
  --app <知了.app>             首次运行时登记为当前 / 稳定槽的外部应用
  --app-version <x.y.z>        外部应用版本（省略时从 Info.plist 读取）
  --app-user-data-dir <dir>    传给被管理应用的 --user-data-dir（隔离测试 / 多实例；默认使用应用自己的 userData）
  --force-start                忽略已持久化的用户停止 / 停止标记，强制恢复自动管理
  --once                       初始化并执行一次 tick 后退出（进程不会被杀死）
  --request-start              不启动常驻进程，只写入一个 start 请求（监督者运行时会处理）
  --poll-ms <ms>               轮询间隔（默认 1000）
  --observation-ms <ms>        观察期（首次初始化状态时写入 state.json）
  --max-failures <n>           同一候选连续失败多少轮后隔离
  --handshake-timeout-ms <ms>  启动握手超时（默认 ${SUPERVISOR_DEFAULTS.handshakeStartTimeoutMs}）
  --heartbeat-stale-ms <ms>    握手心跳超时（默认 ${SUPERVISOR_DEFAULTS.heartbeatStaleMs}）
  --retry-delay-ms <ms>        候选失败回退后多久重试（默认 ${SUPERVISOR_DEFAULTS.retryDelayMs}）
  --stop-timeout-ms <ms>       更新切换时等待应用退出的时间（默认 ${SUPERVISOR_DEFAULTS.stopTimeoutMs}）
  --update-wait-ms <ms>        应用为更新退出后等待候选请求的时间（默认 ${SUPERVISOR_DEFAULTS.updateWaitMs}）
  --kernel-service-root <dir>  内核服务状态目录（默认 <root>/../kernel-service）
  --quiet                      不向 stdout 输出日志
`

async function readAppVersion(appPath: string): Promise<string> {
  const plist = path.join(appPath, 'Contents', 'Info.plist')
  const result = await nodeCommandRunner('/usr/libexec/PlistBuddy', [
    '-c',
    'Print :CFBundleShortVersionString',
    plist
  ])
  const version = result.stdout.trim()
  if (result.code !== 0 || !version) {
    throw new Error(`无法读取 ${plist} 的 CFBundleShortVersionString：${result.stderr || result.error || result.code}`)
  }
  return version
}

function writeStartRequest(root: string): string {
  ensureDir(path.join(root, 'requests'))
  const now = Date.now()
  const request: SupervisorRequest = {
    formatVersion: SUPERVISOR_PROTOCOL_VERSION,
    id: `start-${now}-${crypto.randomBytes(3).toString('hex')}`,
    action: 'start',
    requestedAt: now,
    pid: process.pid
  }
  const file = path.join(root, 'requests', `${request.id}.json`)
  atomicWriteJson(file, request)
  return file
}

async function main(argv: string[]): Promise<number> {
  const parsed = parseSupervisorArgs(argv)
  if ('error' in parsed) {
    if (parsed.error || parsed.help) {
      if (parsed.help) {
        process.stdout.write(USAGE)
        return 0
      }
      process.stderr.write(`${parsed.error}\n\n${USAGE}`)
      return 2
    }
  }
  const options = parsed as SupervisorCliOptions
  const root = path.resolve(options.root)
  ensureDir(root)

  if (options.requestStart) {
    const file = writeStartRequest(root)
    process.stdout.write(`已写入监督者启动请求：${file}\n`)
    return 0
  }

  const lock = acquireSupervisorLock(root)
  if (!lock.ok) {
    process.stderr.write(`[zhiliao-supervisor] ${lock.reason}；本次不启动\n`)
    return 0
  }

  const logsDir = path.join(root, 'logs')
  ensureDir(logsDir)
  const logFile = path.join(logsDir, 'supervisor.log')
  const log = (message: string): void => {
    const line = `${new Date().toISOString()} ${message}\n`
    try {
      fs.appendFileSync(logFile, line)
    } catch {
      /* 日志写失败不应让监督者退出 */
    }
    if (!options.quiet) process.stdout.write(line)
  }

  let stopping = false
  let timer: NodeJS.Timeout | undefined
  const stop = (reason: string, code = 0): void => {
    if (stopping) return
    stopping = true
    if (timer) clearInterval(timer)
    log(`监督者停止（${reason}）；保留正在运行的知了与版本状态，不把这次停止当成版本故障`)
    releaseSupervisorLock(root)
    process.exit(code)
  }
  process.on('SIGTERM', () => stop('SIGTERM'))
  process.on('SIGINT', () => stop('SIGINT'))
  process.on('uncaughtException', (err) => {
    log(`未捕获异常：${err.stack || err.message}`)
    releaseSupervisorLock(root)
    process.exit(1)
  })
  process.on('unhandledRejection', (reason) => {
    log(`未处理的 Promise 拒绝：${reason instanceof Error ? reason.stack || reason.message : String(reason)}`)
  })

  try {
    const appPath = options.appPath ? path.resolve(options.appPath) : undefined
    let appVersion = options.appVersion
    if (appPath && !appVersion) {
      // 状态里已有当前 / 稳定槽时不需要读外部应用的 Info.plist；应用被移动或
      // 临时不存在也不应阻止监督者恢复已有版本槽。
      const existing = readJsonFile<{ current?: string; stable?: string }>(
        path.join(root, 'state.json')
      )
      if (!existing?.current && !existing?.stable) {
        appVersion = await readAppVersion(appPath)
      }
    }
    const daemonOptions: SupervisorDaemonOptions = {
      root,
      processes: createMacProcessHost({
        logDir: logsDir,
        logger: log,
        ...(options.appUserDataDir
          ? { appArgs: [`--user-data-dir=${path.resolve(options.appUserDataDir)}`] }
          : {})
      }),
      forceStart: options.forceStart,
      logger: log,
      ...(appPath ? { appPath } : {}),
      ...(appVersion ? { appVersion } : {}),
      ...(options.observationWindowMs !== undefined
        ? { observationWindowMs: options.observationWindowMs }
        : {}),
      ...(options.maxCandidateFailures !== undefined
        ? { maxCandidateFailures: options.maxCandidateFailures }
        : {}),
      ...(options.handshakeStartTimeoutMs !== undefined
        ? { handshakeStartTimeoutMs: options.handshakeStartTimeoutMs }
        : {}),
      ...(options.heartbeatStaleMs !== undefined
        ? { heartbeatStaleMs: options.heartbeatStaleMs }
        : {}),
      ...(options.retryDelayMs !== undefined ? { retryDelayMs: options.retryDelayMs } : {}),
      ...(options.stopTimeoutMs !== undefined ? { stopTimeoutMs: options.stopTimeoutMs } : {}),
      ...(options.updateWaitMs !== undefined ? { updateWaitMs: options.updateWaitMs } : {}),
      ...(options.kernelServiceRoot
        ? { kernelServiceRoot: path.resolve(options.kernelServiceRoot) }
        : {})
    }
    const daemon = new SupervisorDaemon(daemonOptions)
    daemon.init()
    log(
      `知了监督者 v${VERSION} 已启动：root=${root}，轮询 ${options.pollMs}ms，单实例 pid ${process.pid}`
    )
    if (options.once) {
      releaseSupervisorLock(root)
      return 0
    }
    timer = setInterval(() => {
      try {
        daemon.tick()
      } catch (err) {
        log(`监督循环异常：${err instanceof Error ? err.stack || err.message : String(err)}`)
      }
    }, options.pollMs)
    return 0
  } catch (err) {
    log(`监督者启动失败：${err instanceof Error ? err.stack || err.message : String(err)}`)
    releaseSupervisorLock(root)
    return 1
  }
}

function isMainModule(): boolean {
  const entry = process.argv[1]
  if (!entry) return false
  try {
    return path.resolve(entry) === fileURLToPath(import.meta.url)
  } catch {
    return false
  }
}

if (isMainModule()) {
  void main(process.argv.slice(2))
    .then((code) => {
      process.exitCode = code
    })
    .catch((err) => {
      process.stderr.write(`[zhiliao-supervisor] 启动失败：${err instanceof Error ? err.stack || err.message : String(err)}\n`)
      process.exitCode = 1
    })
}
