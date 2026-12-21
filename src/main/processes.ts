import { spawn, type ChildProcess } from 'node:child_process'
import crypto from 'node:crypto'
import { shellInvocation } from './platform/shell'
import type {
  ManagedLoopState,
  ManagedRunResult,
  ManagedScript,
  ScriptKind,
  ScriptStatus
} from '../shared/scripts'

const MAX_CAPTURE_CHARS = 2 * 1024 * 1024
const TAIL_CHARS = 8000
const HARD_KILL_MS = 1500
const RECENT_KEEP_MS = 60 * 60 * 1000
const MAX_RECORDS = 100

export interface ManagedRunOptions {
  /** 展示用命令；未提供 file 时也在 shell 中执行 */
  command: string
  label?: string
  kind?: ScriptKind
  cwd?: string
  env?: NodeJS.ProcessEnv
  /** 直接执行的可执行文件（Skill 脚本 / 自定义工具） */
  file?: string
  args?: string[]
  shell?: boolean
  taskId?: string
  agentId?: string
  originDesktopKey?: string
  timeoutMs?: number
  maxOutputChars?: number
  background?: boolean
  /** 传了 loop 就是循环脚本：每隔 everyMs 重跑，直到次数 / 时长上限或用户停止 */
  loop?: {
    everyMs: number
    maxRuns?: number
    durationMs?: number
  }
  signal?: AbortSignal
}

interface LoopOptions {
  everyMs: number
  maxRuns?: number
  durationMs?: number
}

type KillReason = 'stop' | 'timeout' | 'abort' | 'expired'

interface ChildOutcome {
  code: number | null
  signal: string | null
  spawnError?: string
  timedOut: boolean
  aborted: boolean
  stopped: boolean
  expired: boolean
}

interface RuntimeRecord {
  script: ManagedScript
  child: ChildProcess | null
  output: string
  maxOutputChars: number
  currentKill?: (reason: KillReason) => void
  loopOptions?: LoopOptions
  loopTimer?: NodeJS.Timeout
  loopWake?: () => void
  loopExpiryTimer?: NodeJS.Timeout
  stopRequested: boolean
  expired: boolean
  settled: boolean
}

function tailOf(text: string): string {
  return text.length > TAIL_CHARS ? text.slice(-TAIL_CHARS) : text
}

function cloneScript(script: ManagedScript): ManagedScript {
  return {
    ...script,
    ...(script.loop ? { loop: { ...script.loop } } : {})
  }
}

function signalProcessTree(pid: number, signal: NodeJS.Signals): void {
  if (!pid) return
  if (process.platform === 'win32') {
    if (signal !== 'SIGKILL') return
    try {
      const killer = spawn('taskkill', ['/pid', String(pid), '/T', '/F'], {
        stdio: 'ignore',
        windowsHide: true
      })
      killer.on('error', () => undefined)
    } catch {
      /* ignore */
    }
    return
  }
  try {
    process.kill(-pid, signal)
  } catch {
    try {
      process.kill(pid, signal)
    } catch {
      /* 进程已经退出 */
    }
  }
}

/**
 * 管理知了启动的所有外部命令和循环脚本。
 *
 * 和 Agent 的 abort 不同：abort 只停止模型 / 工具循环，这个管理器负责真正把
 * 子进程（以及它派生出来的进程组）结束掉。所有长命令都应经过这里，这样
 * 「停止快捷键 / 运行列表 / 托盘」看到的是同一份可终止的运行状态。
 */
export class ScriptManager {
  private records = new Map<string, RuntimeRecord>()
  private listeners = new Set<(scripts: ManagedScript[]) => void>()

  onChange(cb: (scripts: ManagedScript[]) => void): () => void {
    this.listeners.add(cb)
    return () => this.listeners.delete(cb)
  }

  private emitChange(): void {
    const list = this.list()
    for (const cb of this.listeners) {
      try {
        cb(list)
      } catch {
        /* ignore */
      }
    }
  }

  private prune(): void {
    const now = Date.now()
    for (const [id, rec] of this.records) {
      if (rec.script.status !== 'running' && rec.script.endedAt && now - rec.script.endedAt > RECENT_KEEP_MS) {
        this.records.delete(id)
      }
    }
    if (this.records.size <= MAX_RECORDS) return
    const finished = [...this.records.values()]
      .filter((r) => r.script.status !== 'running')
      .sort((a, b) => (a.script.endedAt ?? a.script.startedAt) - (b.script.endedAt ?? b.script.startedAt))
    for (const rec of finished) {
      if (this.records.size <= MAX_RECORDS) break
      this.records.delete(rec.script.id)
    }
  }

  private prepare(
    options: ManagedRunOptions,
    kind: ScriptKind,
    background: boolean,
    loop?: LoopOptions
  ): RuntimeRecord {
    this.prune()
    const id = `scr_${crypto.randomBytes(4).toString('hex')}`
    const command = String(options.command ?? '').replace(/\s+/g, ' ').trim().slice(0, 2000)
    const label = (options.label ?? command ?? kind).replace(/\s+/g, ' ').trim().slice(0, 100) || kind
    const loopState: ManagedLoopState | undefined = loop
      ? {
          everyMs: Math.max(100, Math.floor(Number(loop.everyMs) || 1000)),
          ...(loop.maxRuns && loop.maxRuns > 0 ? { maxRuns: Math.floor(loop.maxRuns) } : {}),
          ...(loop.durationMs && loop.durationMs > 0 ? { durationMs: Math.floor(loop.durationMs) } : {}),
          runCount: 0
        }
      : undefined
    const script: ManagedScript = {
      id,
      label,
      command,
      kind,
      status: 'running',
      startedAt: Date.now(),
      ...(options.cwd ? { cwd: options.cwd } : {}),
      ...(options.taskId ? { taskId: options.taskId } : {}),
      ...(options.agentId ? { agentId: options.agentId } : {}),
      ...(options.originDesktopKey ? { originDesktopKey: options.originDesktopKey } : {}),
      outputTail: '',
      ...(loopState ? { loop: loopState } : {}),
      ...(background ? { background: true } : {})
    }
    const rec: RuntimeRecord = {
      script,
      child: null,
      output: '',
      maxOutputChars: Math.max(1024, options.maxOutputChars ?? MAX_CAPTURE_CHARS),
      loopOptions: loop,
      stopRequested: false,
      expired: false,
      settled: false
    }
    this.records.set(id, rec)
    return rec
  }

  private appendOutput(rec: RuntimeRecord, chunk: string | Buffer): void {
    const text = typeof chunk === 'string' ? chunk : chunk.toString('utf8')
    if (!text) return
    if (rec.output.length < rec.maxOutputChars) {
      const remaining = rec.maxOutputChars - rec.output.length
      rec.output += text.length > remaining ? text.slice(0, remaining) : text
      if (text.length > remaining) rec.output += '\n…（输出过长，已截断）'
    }
    rec.script.outputTail = tailOf(rec.script.outputTail + text)
  }

  private spawnChild(
    rec: RuntimeRecord,
    options: ManagedRunOptions,
    timeoutMs: number | undefined,
    signal?: AbortSignal
  ): Promise<ChildOutcome> {
    return new Promise((resolve) => {
      let settled = false
      let timedOut = false
      let aborted = false
      let stopped = false
      let expired = false
      let spawnError: string | undefined
      let hardKillTimer: NodeJS.Timeout | undefined
      let timeoutTimer: NodeJS.Timeout | undefined

      const clearTimers = (): void => {
        if (hardKillTimer) clearTimeout(hardKillTimer)
        if (timeoutTimer) clearTimeout(timeoutTimer)
        hardKillTimer = undefined
        timeoutTimer = undefined
        if (signal) signal.removeEventListener('abort', onAbort)
      }

      const finish = (code: number | null, termSignal: string | null): void => {
        if (settled) return
        settled = true
        clearTimers()
        if (rec.child) {
          rec.child = null
          rec.script.pid = undefined
        }
        rec.currentKill = undefined
        resolve({
          code,
          signal: termSignal,
          spawnError,
          timedOut,
          aborted,
          stopped,
          expired
        })
      }

      const kill = (reason: KillReason): void => {
        if (settled) return
        if (reason === 'timeout') timedOut = true
        else if (reason === 'abort') aborted = true
        else if (reason === 'expired') expired = true
        else stopped = true
        const pid = rec.child?.pid
        if (!pid) return
        if (process.platform === 'win32') {
          signalProcessTree(pid, 'SIGKILL')
          return
        }
        signalProcessTree(pid, 'SIGTERM')
        if (!hardKillTimer) {
          hardKillTimer = setTimeout(() => {
            hardKillTimer = undefined
            signalProcessTree(pid, 'SIGKILL')
          }, HARD_KILL_MS)
          hardKillTimer.unref?.()
        }
      }

      const onAbort = (): void => kill('abort')

      if (signal?.aborted) {
        aborted = true
        finish(null, null)
        return
      }

      const cwd = options.cwd || process.env.HOME || process.env.USERPROFILE || process.cwd()
      const env = options.env ?? process.env
      const wantShell = options.file ? options.shell === true : true
      // 命令文本统一走平台 shell：macOS 是 zsh，Windows 是带 UTF-8 输出包装的 PowerShell
      const invocation = options.file ? { file: options.file, args: options.args ?? [] } : shellInvocation(options.command)
      const file = invocation.file
      const args = invocation.args

      let child: ChildProcess
      try {
        child = spawn(file, args, {
          cwd,
          env,
          shell: options.file ? wantShell : false,
          detached: process.platform !== 'win32',
          stdio: ['ignore', 'pipe', 'pipe'],
          windowsHide: true
        })
      } catch (err) {
        spawnError = err instanceof Error ? err.message : String(err)
        finish(null, null)
        return
      }
      rec.child = child
      rec.script.pid = child.pid
      rec.currentKill = kill
      if (child.pid) this.emitChange()

      child.stdout?.on('data', (chunk: string | Buffer) => this.appendOutput(rec, chunk))
      child.stderr?.on('data', (chunk: string | Buffer) => this.appendOutput(rec, chunk))
      child.on('error', (err) => {
        spawnError = spawnError ?? (err instanceof Error ? err.message : String(err))
        // spawn 失败时没有 pid，不会再有可用输出；直接收尾，避免等待不存在的 close。
        if (!child.pid) finish(null, null)
      })
      child.on('close', (code, termSignal) => finish(code, termSignal))
      if (signal) signal.addEventListener('abort', onAbort, { once: true })
      if (timeoutMs && timeoutMs > 0) {
        timeoutTimer = setTimeout(() => kill('timeout'), timeoutMs)
        timeoutTimer.unref?.()
      }
    })
  }

  private resultOf(rec: RuntimeRecord, outcome: ChildOutcome, timeoutMs?: number): ManagedRunResult {
    const stopped = rec.stopRequested || outcome.stopped || rec.script.status === 'stopped'
    let status: ScriptStatus
    if (stopped) status = 'stopped'
    else if (outcome.expired || rec.expired) status = 'exited'
    else if (
      outcome.spawnError ||
      outcome.timedOut ||
      outcome.aborted ||
      outcome.code !== 0
    ) {
      status = 'failed'
    } else status = 'exited'

    let error = ''
    if (outcome.spawnError) error = `启动失败：${outcome.spawnError}`
    else if (outcome.timedOut) {
      error = `执行超时${timeoutMs ? `（${Math.round(timeoutMs / 1000)} 秒）` : ''}，已结束进程`
    } else if (outcome.aborted || stopped) error = '用户已停止'
    else if (outcome.expired || rec.expired) error = '已达到循环运行时长上限'
    else if (outcome.code !== 0) {
      const detail = rec.script.outputTail.trim().split('\n').slice(-6).join('\n').slice(0, 600)
      error = `退出码 ${outcome.code ?? '未知'}${detail ? `：${detail}` : ''}`
    }

    rec.script.status = status
    rec.script.endedAt = Date.now()
    rec.script.exitCode = outcome.code
    rec.script.signal = outcome.signal
    rec.script.pid = undefined
    if (rec.script.loop) rec.script.loop = { ...rec.script.loop, nextRunAt: undefined }
    rec.script.error = error || undefined
    rec.settled = true
    this.emitChange()

    return {
      ok: status === 'exited',
      scriptId: rec.script.id,
      output: rec.output.trim(),
      exitCode: outcome.code,
      signal: outcome.signal,
      killed: Boolean(outcome.timedOut || outcome.aborted || stopped || outcome.expired),
      timedOut: outcome.timedOut,
      aborted: outcome.aborted || stopped,
      error: error || undefined
    }
  }

  private async runRecord(rec: RuntimeRecord, options: ManagedRunOptions): Promise<ManagedRunResult> {
    const outcome = await this.spawnChild(rec, options, options.timeoutMs, options.signal)
    if (rec.settled) {
      return {
        ok: rec.script.status === 'exited',
        scriptId: rec.script.id,
        output: rec.output.trim(),
        exitCode: rec.script.exitCode ?? null,
        signal: rec.script.signal ?? null,
        killed: rec.script.status === 'stopped',
        timedOut: false,
        aborted: rec.script.status === 'stopped',
        error: rec.script.error
      }
    }
    return this.resultOf(rec, outcome, options.timeoutMs)
  }

  private waitLoop(rec: RuntimeRecord, ms: number): Promise<void> {
    return new Promise((resolve) => {
      const wake = (): void => {
        if (rec.loopWake) rec.loopWake = undefined
        if (rec.loopTimer) {
          clearTimeout(rec.loopTimer)
          rec.loopTimer = undefined
        }
        resolve()
      }
      rec.loopWake = wake
      rec.loopTimer = setTimeout(wake, Math.max(50, ms))
      rec.loopTimer.unref?.()
    })
  }

  private async runLoop(rec: RuntimeRecord, options: ManagedRunOptions): Promise<void> {
    const loop = rec.script.loop
    const opts = rec.loopOptions
    if (!loop || !opts) return
    const endsAt = loop.durationMs ? rec.script.startedAt + loop.durationMs : Infinity
    if (loop.durationMs && loop.durationMs > 0) {
      rec.loopExpiryTimer = setTimeout(() => {
        rec.expired = true
        rec.currentKill?.('expired')
        rec.loopWake?.()
      }, loop.durationMs)
      rec.loopExpiryTimer.unref?.()
    }
    loop.nextRunAt = Date.now()

    while (!rec.settled) {
      if (rec.stopRequested || rec.expired) break
      if (loop.maxRuns && loop.runCount >= loop.maxRuns) break
      if (Date.now() >= endsAt) {
        rec.expired = true
        break
      }
      loop.nextRunAt = undefined
      this.emitChange()
      const outcomes = await this.spawnChild(rec, options, options.timeoutMs ?? 120_000)
      loop.runCount += 1
      loop.lastRunAt = Date.now()
      loop.lastExitCode = outcomes.code
      loop.lastError = outcomes.spawnError
        ? `启动失败：${outcomes.spawnError}`
        : outcomes.timedOut
          ? '本次执行超时'
          : outcomes.code !== 0
            ? `退出码 ${outcomes.code ?? '未知'}`
            : undefined
      if (rec.settled) return
      if (rec.stopRequested || rec.expired) break
      if (loop.maxRuns && loop.runCount >= loop.maxRuns) break
      if (Date.now() >= endsAt) {
        rec.expired = true
        break
      }
      loop.nextRunAt = Date.now() + loop.everyMs
      this.emitChange()
      await this.waitLoop(rec, loop.everyMs)
    }

    if (rec.settled) return
    if (rec.loopExpiryTimer) clearTimeout(rec.loopExpiryTimer)
    rec.loopExpiryTimer = undefined
    const durationHit = rec.expired || (loop.durationMs ? Date.now() >= endsAt : false)
    const stopped = rec.stopRequested
    const lastFailed = typeof loop.lastExitCode === 'number' && loop.lastExitCode !== 0
    rec.script.status = stopped ? 'stopped' : lastFailed && !durationHit ? 'failed' : 'exited'
    rec.script.endedAt = Date.now()
    rec.script.exitCode = loop.lastExitCode ?? null
    rec.script.pid = undefined
    rec.script.loop = { ...loop, nextRunAt: undefined }
    rec.script.error = stopped
      ? '用户已停止'
      : durationHit
        ? '已达到循环运行时长上限'
        : lastFailed
          ? `最后一次退出码 ${loop.lastExitCode ?? '未知'}`
          : undefined
    rec.settled = true
    this.emitChange()
  }

  /**
   * 运行一条命令。background=false 时等待命令结束并返回输出；background=true 或
   * 带有 loop 时立即返回 scriptId，由运行列表 / 停止工具管理。
   */
  async run(options: ManagedRunOptions): Promise<ManagedRunResult> {
    const loop = options.loop
    const loopOptions: LoopOptions | undefined = loop
      ? {
          everyMs: Math.max(100, Math.floor(Number(loop.everyMs) || 1000)),
          ...(loop.maxRuns && loop.maxRuns > 0 ? { maxRuns: Math.floor(loop.maxRuns) } : {}),
          ...(loop.durationMs && loop.durationMs > 0 ? { durationMs: Math.floor(loop.durationMs) } : {})
        }
      : undefined
    const background = Boolean(options.background || loopOptions)
    const rec = this.prepare(options, loopOptions ? 'loop' : options.kind ?? 'shell', background, loopOptions)
    if (loopOptions) {
      void this.runLoop(rec, options)
      this.emitChange()
      return {
        ok: true,
        scriptId: rec.script.id,
        output: '',
        exitCode: null,
        signal: null,
        killed: false,
        timedOut: false,
        aborted: false
      }
    }
    if (background) {
      void this.runRecord(rec, options)
      this.emitChange()
      return {
        ok: true,
        scriptId: rec.script.id,
        output: '',
        exitCode: null,
        signal: null,
        killed: false,
        timedOut: false,
        aborted: false
      }
    }
    this.emitChange()
    return this.runRecord(rec, options)
  }

  list(): ManagedScript[] {
    return [...this.records.values()]
      .map((r) => cloneScript(r.script))
      .sort((a, b) => {
        const ar = a.status === 'running' ? 0 : 1
        const br = b.status === 'running' ? 0 : 1
        return ar - br || b.startedAt - a.startedAt
      })
  }

  listRunning(): ManagedScript[] {
    return this.list().filter((s) => s.status === 'running')
  }

  get(id: string): ManagedScript | null {
    const rec = this.records.get(id)
    return rec ? cloneScript(rec.script) : null
  }

  runningCount(): number {
    return this.listRunning().length
  }

  /** 停止单个脚本 / 命令；循环脚本会取消后续调度，正在跑的那一轮也会被结束 */
  stop(id: string): { ok: boolean; error?: string } {
    const rec = this.records.get(id)
    if (!rec) return { ok: false, error: '脚本不存在或已结束' }
    if (rec.settled || rec.script.status !== 'running') return { ok: true }
    rec.stopRequested = true
    rec.script.status = 'stopped'
    if (rec.script.loop) rec.script.loop = { ...rec.script.loop, nextRunAt: undefined }
    if (rec.loopTimer) {
      clearTimeout(rec.loopTimer)
      rec.loopTimer = undefined
    }
    if (rec.currentKill) rec.currentKill('stop')
    rec.loopWake?.()
    this.emitChange()
    return { ok: true }
  }

  stopAll(): string[] {
    const ids = this.listRunning().map((s) => s.id)
    for (const id of ids) this.stop(id)
    return ids
  }

  stopTask(taskId: string): string[] {
    const ids = this.listRunning()
      .filter((s) => s.taskId === taskId)
      .map((s) => s.id)
    for (const id of ids) this.stop(id)
    return ids
  }

  clearFinished(): void {
    for (const [id, rec] of this.records) {
      if (rec.script.status !== 'running' && rec.settled && !rec.child) this.records.delete(id)
    }
    this.emitChange()
  }

  hasActiveChildren(): boolean {
    for (const rec of this.records.values()) {
      if (rec.child || !rec.settled) return true
    }
    return false
  }

  /** 退出前调用：结束所有子进程组，尽量不留下脱离父进程的脚本 */
  async shutdown(): Promise<void> {
    const ids = this.stopAll()
    if (!ids.length) return
    const deadline = Date.now() + 2500
    while (Date.now() < deadline) {
      if (!this.hasActiveChildren()) return
      await new Promise((resolve) => setTimeout(resolve, 50))
    }
  }
}

export const scriptManager = new ScriptManager()
