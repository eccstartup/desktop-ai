import { powerMonitor, screen } from 'electron'
import {
  MAIN_AGENT_ID,
  isAgentUsageMode,
  isMultiAgentMode,
  isSynchronizedVisibility,
  type AgentIdentity,
  type AgentUsageMode,
  type CreateAgentInput,
  type HideAgentResult,
  type ModeSwitchResult
} from '../../shared/agents'
import type { AgentUpdate } from '../../shared/agents'
import type { AgentWorkContent } from '../../shared/agents'
import {
  cloneAgent,
  createAgent as createIdentity,
  deleteAgent as deleteIdentity,
  getAgent,
  getMainAgent,
  listAgents,
  seedDefaultAgents,
  updateAgent as updateIdentity
} from './identity-registry'
import { PresenceManager, presenceManager } from './presence'
import { agentRuntime } from '../agent/runtime'
import {
  closeAgentWindows,
  emitChat,
  emitAll,
  hideAgentWindows,
  reconcileWindows,
  registerDisplayDesktops,
  targetContextForPoint
} from '../windows'
import { deletePeerThreadsForAgent, deletePeerTrustsForAgent, maybePrunePeerHistory } from './peer'
import { targetDesktopKey } from './desktop'
import { getSpaceTopology, onSpaceTopologyChange, refreshSpaceTopology, startSpaceMonitor } from './desktop-space'
import { isSpaceWindowBindingAvailable } from './space-window'
import { IS_MAC } from '../platform'
import { scriptManager } from '../processes'
import { stopSpeaking } from '../tts'

const changeListeners = new Set<() => void>()
let listenersRegistered = false
let spaceListenerRegistered = false

export function onAgentStateChange(cb: () => void): () => void {
  changeListeners.add(cb)
  return () => changeListeners.delete(cb)
}

function changed(): void {
  for (const cb of changeListeners) {
    try {
      cb()
    } catch {
      /* ignore */
    }
  }
}

function notifyPresence(): void {
  emitAll({ type: 'presence:changed', presence: presenceManager.snapshot() })
}

function notifyAgents(): void {
  emitAll({ type: 'agents:changed', agents: listAgents() })
}

function refreshScreenDesktops(): void {
  registerDisplayDesktops()
  presenceManager.markDesktopFocused(targetDesktopKey())
}

function registerScreenListeners(): void {
  if (listenersRegistered) return
  listenersRegistered = true
  try {
    const handler = (): void => {
      refreshSpaceTopology()
      refreshScreenDesktops()
      reconcileWindows()
    }
    screen.on('display-added', handler)
    screen.on('display-removed', handler)
    screen.on('display-metrics-changed', handler)
    if (powerMonitor && typeof powerMonitor.on === 'function') {
      const wake = (): void => {
        refreshSpaceTopology()
        refreshScreenDesktops()
        reconcileWindows()
        notifyPresence()
        changed()
      }
      powerMonitor.on('resume', wake)
      powerMonitor.on('unlock-screen', wake)
    }
  } catch {
    /* 测试 / 无 GUI 环境忽略 */
  }
}

function registerSpaceListener(): void {
  if (spaceListenerRegistered) return
  spaceListenerRegistered = true
  startSpaceMonitor()
  onSpaceTopologyChange(() => {
    refreshScreenDesktops()
    reconcileWindows()
    notifyPresence()
    changed()
  })
}

export function initializeAgentCoordination(): void {
  getMainAgent()
  if (isMultiAgentMode(presenceManager.mode)) seedDefaultAgents()
  startSpaceMonitor()
  maybePrunePeerHistory()
  if (IS_MAC && !getSpaceTopology()) {
    console.warn('[知了] 桌面 Space helper 不可用，暂时按显示器区分桌面（不会丢失显示状态）')
  }
  if (IS_MAC && isSpaceWindowBindingAvailable()) {
    console.log('[知了] 逐 Space 窗口绑定已启用')
  }
  refreshScreenDesktops()
  registerScreenListeners()
  registerSpaceListener()
  // 不把上次退出时打开的聊天窗口带回新的一次启动：启动后只显示宠物，
  // 用户点了宠物 / 用快捷键时才重新打开对话。
  presenceManager.closeAllPanels()
  reconcileWindows()
  changed()
}

/** 单智能体模式默认只有知了；需要调出其他身份时必须先切到多智能体 */
function modeAllowsAgent(agentId: string): { ok: boolean; error?: string } {
  if (agentId === MAIN_AGENT_ID) return { ok: true }
  if (presenceManager.mode === 'single') {
    return { ok: false, error: '单智能体模式只有知了；请先切换到多智能体模式再调出其他身份' }
  }
  return { ok: true }
}

export function showAgentOnDesktop(agentId: string, desktopKey?: string): { ok: boolean; changed?: boolean; error?: string } {
  if (!getAgent(agentId)) return { ok: false, error: '身份不存在' }
  const modeCheck = modeAllowsAgent(agentId)
  if (!modeCheck.ok) return { ok: false, error: modeCheck.error }
  const key = desktopKey || targetDesktopKey()
  if (isMultiAgentMode(presenceManager.mode)) presenceManager.registerDesktop(key)
  const res = presenceManager.showAgent(agentId, key)
  if (presenceManager.mode === 'single') presenceManager.setSingleVisible(true)
  reconcileWindows()
  notifyPresence()
  changed()
  return { ok: true, changed: res.changed }
}

export async function hideAgentOnDesktop(
  agentId: string,
  desktopKey?: string
): Promise<{ ok: boolean; result?: HideAgentResult; error?: string }> {
  if (!getAgent(agentId)) return { ok: false, error: '身份不存在' }
  const key = desktopKey || targetDesktopKey()
  const result = presenceManager.hideAgent(agentId, key)
  if (result.changed) {
    if (result.scope === 'all') {
      await agentRuntime.stopAllWorkForAgent(agentId)
    } else {
      await agentRuntime.stopWorkForAgentOnDesktop(agentId, key)
    }
    agentRuntime.revokeInvalidUiLeases()
    hideAgentWindows(agentId, isSynchronizedVisibility(presenceManager.mode) ? undefined : key)
    reconcileWindows()
    notifyPresence()
    changed()
  }
  return { ok: true, result }
}

export async function hideAgentEverywhere(agentId: string): Promise<{ ok: boolean; result?: HideAgentResult; error?: string }> {
  if (!getAgent(agentId)) return { ok: false, error: '身份不存在' }
  const result = presenceManager.hideAgentEverywhere(agentId)
  if (result.changed) {
    await agentRuntime.stopAllWorkForAgent(agentId)
    agentRuntime.revokeInvalidUiLeases()
    hideAgentWindows(agentId)
    reconcileWindows()
    notifyPresence()
    changed()
  }
  return { ok: true, result }
}

export function setCurrentAgent(agentId: string, desktopKey?: string): { ok: boolean; error?: string } {
  if (!getAgent(agentId)) return { ok: false, error: '身份不存在' }
  const key = desktopKey || targetDesktopKey()
  const ok = presenceManager.setCurrent(agentId, key)
  if (!ok) return { ok: false, error: '该身份在当前桌面不可见，不能设为当前宠物' }
  agentRuntime.revokeInvalidUiLeases()
  notifyPresence()
  changed()
  return { ok: true }
}

export function previewModeSwitch(mode: AgentUsageMode): { ok: boolean; result?: ModeSwitchResult; error?: string } {
  if (!isAgentUsageMode(mode)) return { ok: false, error: '未知的使用方式' }
  const preview = new PresenceManager(presenceManager.snapshot(), {
    knownDesktops: presenceManager.knownDesktopKeys()
  })
  const result = preview.setMode(mode)
  return { ok: true, result }
}

export async function switchAgentMode(mode: AgentUsageMode): Promise<{ ok: boolean; result?: ModeSwitchResult; error?: string }> {
  if (!isAgentUsageMode(mode)) return { ok: false, error: '未知的使用方式' }
  const result = presenceManager.setMode(mode)
  const seeded = isMultiAgentMode(mode) ? seedDefaultAgents() : 0
  if (seeded) notifyAgents()
  for (const agentId of result.stoppedAgentIds) {
    await agentRuntime.stopAllWorkForAgent(agentId)
  }
  agentRuntime.revokeInvalidUiLeases()
  reconcileWindows()
  notifyPresence()
  changed()
  return { ok: true, result }
}

export async function stopCurrentDesktop(
  desktopKey?: string
): Promise<{ ok: boolean; stopped: string[]; scriptsStopped: string[]; desktopKey: string }> {
  const key = desktopKey || targetDesktopKey()
  const stopped = await agentRuntime.stopWorkForDesktop(key)
  const scriptsStopped = scriptManager.stopAll()
  stopSpeaking()
  emitChat({ type: 'call:end' })
  agentRuntime.revokeInvalidUiLeases()
  if (!stopped.length && !scriptsStopped.length) {
    const ctx = targetContextForPoint()
    if (ctx) emitChat({ type: 'toast', text: '当前桌面没有可停止的工作', kind: 'info' }, ctx)
  } else if (scriptsStopped.length) {
    const ctx = targetContextForPoint()
    if (ctx) {
      emitChat(
        {
          type: 'toast',
          text: `已停止当前任务和 ${scriptsStopped.length} 个运行中的脚本`,
          kind: 'info'
        },
        ctx
      )
    }
  }
  return { ok: true, stopped, scriptsStopped, desktopKey: key }
}

/** 托盘 / 菜单栏的「停止全部工作」：结束所有身份的任务、脚本和语音 */
export async function stopAllWork(): Promise<{ stopped: string[]; scriptsStopped: string[] }> {
  const stopped = agentRuntime.stopAll()
  const scriptsStopped = scriptManager.stopAll()
  agentRuntime.revokeInvalidUiLeases()
  stopSpeaking()
  emitChat({ type: 'call:end' })
  return { stopped, scriptsStopped }
}

export function createAgentInMode(input: CreateAgentInput): { ok: boolean; agent?: AgentIdentity; error?: string } {
  if (presenceManager.mode === 'single') {
    return { ok: false, error: '单智能体模式下只有知了；请先切换到多智能体模式再创建新身份' }
  }
  const res = createIdentity(input)
  if (res.ok) {
    notifyAgents()
    changed()
  }
  return res
}

export function cloneAgentInMode(
  fromId: string,
  input: Omit<CreateAgentInput, 'cloneFromId'>
): { ok: boolean; agent?: AgentIdentity; error?: string } {
  if (presenceManager.mode === 'single') {
    return { ok: false, error: '单智能体模式下只有知了；请先切换到多智能体模式再复制身份' }
  }
  const res = cloneAgent(fromId, input)
  if (res.ok) {
    notifyAgents()
    changed()
  }
  return res
}

export function updateAgentInMode(id: string, patch: AgentUpdate): { ok: boolean; agent?: AgentIdentity; error?: string } {
  const res = updateIdentity(id, patch)
  if (res.ok) {
    notifyAgents()
    changed()
  }
  return res
}

export async function deleteAgentInMode(id: string): Promise<{ ok: boolean; error?: string }> {
  const agent = getAgent(id)
  if (!agent) return { ok: false, error: '身份不存在' }
  if (agent.kind === 'main' || id === MAIN_AGENT_ID) return { ok: false, error: '主身份不可删除' }
  await agentRuntime.stopAllWorkForAgent(id)
  presenceManager.forgetAgent(id)
  closeAgentWindows(id)
  const removed = deleteIdentity(id)
  if (!removed.ok) return removed
  deletePeerThreadsForAgent(id)
  deletePeerTrustsForAgent(id)
  reconcileWindows()
  notifyPresence()
  notifyAgents()
  changed()
  return { ok: true }
}

export function agentWorkContent(agentId?: string): AgentWorkContent {
  return agentRuntime.getWorkContent(agentId || MAIN_AGENT_ID)
}
