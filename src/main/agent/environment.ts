import type { AgentCapture, AgentStep, ScreenMap } from '../../shared/types'
import {
  captureForAgent,
  runAgentSteps,
  settleUiAfterAction,
  type AgentRunResult
} from '../agent'

/**
 * 桌面感知/动作的薄接口。
 *
 * Runtime 依赖这个接口而不是直接依赖 osascript/CGEvent/Electron，
 * 这样同一套任务循环可以在真实 macOS 和录制回放实现上运行。
 * 文件/shell/MCP/web 工具仍走工具注册表，不混进桌面环境。
 */
export interface DesktopEnvironment {
  capture(desktopKey?: string): Promise<AgentCapture | null>
  act(
    token: string,
    steps: AgentStep[],
    map: ScreenMap,
    signal?: AbortSignal,
    options?: { waitAfter?: boolean }
  ): Promise<AgentRunResult>
  /** 等上一个 UI 动作稳定；Runtime 会把等待推迟到 observe / 下一步动作前。 */
  settle?(signal?: AbortSignal, action?: string): Promise<void>
}

export const macDesktopEnvironment: DesktopEnvironment = {
  capture: (desktopKey) => captureForAgent(desktopKey),
  act: (token, steps, map, signal, options) => runAgentSteps(token, steps, map, signal, options),
  settle: (signal, action) => settleUiAfterAction(signal, action)
}

/**
 * 供离线评测/回归使用的回放环境。它不触达真实桌面。
 * 录制数据可以从 evidence/ 或测试 fixture 构造，后续可以加录制器。
 */
export class ReplayDesktopEnvironment implements DesktopEnvironment {
  private captureCursor = 0
  private actionCursor = 0

  constructor(
    private readonly captures: Array<AgentCapture | null>,
    private readonly actions: AgentRunResult[] = []
  ) {}

  async capture(): Promise<AgentCapture | null> {
    if (!this.captures.length) return null
    const item = this.captures[Math.min(this.captureCursor, this.captures.length - 1)]
    this.captureCursor++
    return item
  }

  async act(_token: string, _steps: AgentStep[], _map: ScreenMap, signal?: AbortSignal): Promise<AgentRunResult> {
    if (signal?.aborted) return { ok: false, done: 0, results: [], error: '用户已停止' }
    const item = this.actions[Math.min(this.actionCursor, this.actions.length - 1)]
    this.actionCursor++
    return item ?? { ok: false, done: 0, results: [], error: '回放环境没有动作结果' }
  }
}
