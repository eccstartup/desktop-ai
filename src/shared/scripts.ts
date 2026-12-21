/** 由知了启动、可在运行列表里查看和停止的脚本 / 命令。 */

export type ScriptKind = 'shell' | 'skill' | 'custom' | 'loop'
export type ScriptStatus = 'running' | 'exited' | 'failed' | 'stopped'

export interface ManagedLoopState {
  everyMs: number
  /** 0 或省略表示不限次数 */
  maxRuns?: number
  /** 0 或省略表示不限时长 */
  durationMs?: number
  runCount: number
  lastRunAt?: number
  nextRunAt?: number
  lastExitCode?: number | null
  lastError?: string
}

export interface ManagedScript {
  id: string
  label: string
  command: string
  kind: ScriptKind
  status: ScriptStatus
  startedAt: number
  endedAt?: number
  pid?: number
  cwd?: string
  taskId?: string
  agentId?: string
  originDesktopKey?: string
  exitCode?: number | null
  signal?: string | null
  error?: string
  /** 最近一段输出（尾部），供运行列表 / 工具查看 */
  outputTail: string
  /** 循环脚本的调度状态 */
  loop?: ManagedLoopState
  /** 是否由后台启动（不阻塞当前任务） */
  background?: boolean
}

export interface ManagedRunResult {
  ok: boolean
  scriptId: string
  output: string
  exitCode: number | null
  signal?: string | null
  killed: boolean
  timedOut: boolean
  aborted: boolean
  error?: string
}
