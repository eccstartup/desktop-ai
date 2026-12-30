/**
 * 桌面宿主的更新交接与启动恢复。
 *
 * 内核负责交接状态与恢复协议；桌面宿主在用户打开安装包更新前，
 * 把每个身份的连续自我、运行中任务与结果未知的外部操作写入交接，
 * 旧版本仍能从自己的格式读取。应用重启后执行恢复协议：
 * 只核对，不自动重放外部动作。
 */

import { app } from 'electron'
import {
  HandoffStore,
  buildSelfModel,
  buildUpdateHandoff,
  recoverAfterUpdate,
  type RecoveryReport,
  type UpdateHandoff,
  type UpdateCandidateInfo
} from '../../../vendor/zhiliao-core/src/self/index'
import { listAgents, resolveAgentEnvironment } from '../agents/identity-registry'
import { agentRuntime } from '../agent/runtime'
import { reconcileUnresolvedEffects } from '../agent/task-recovery'
import { dataPath } from '../store'
import { desktopSelfStore, ensureDesktopSelfState } from './desktop-self'
import { supervisorInfo } from './supervisor-bridge'

export interface DesktopUpdateCandidate extends UpdateCandidateInfo {
  reason?: string
  /** 监督者版本槽信息（若更新由监督者 / 独立更新器管理）。 */
  slotId?: string
  slotPath?: string
}

export interface PreparedUpdateHandoff {
  agentId: string
  path: string
  handoff: UpdateHandoff
}

function activeTaskStatuses(): Set<string> {
  return new Set(['queued', 'running', 'waiting', 'paused'])
}

/**
 * 在打开安装包 / 进入更新前调用：为每个身份写交接状态。
 * 没有连续自我的身份先按宿主身份初始化，避免更新后身份丢失。
 */
export function prepareDesktopUpdateHandoff(candidate: DesktopUpdateCandidate = {}): {
  ok: boolean
  written: PreparedUpdateHandoff[]
  errors: string[]
} {
  const written: PreparedUpdateHandoff[] = []
  const errors: string[] = []
  const liveTasks = agentRuntime.listTasks()
  const active = activeTaskStatuses()
  // 有监督者时，把上一稳定版本、回退位置与候选槽信息一起写入交接。
  // supervisorInfo 读不到时全部退回原行为，不影响手工 DMG 流程。
  const supervisor = supervisorInfo()
  const stableVersion = candidate.stableVersion ?? supervisor?.stable?.version ?? app.getVersion()
  const rollbackLocation = candidate.rollbackLocation ?? supervisor?.stable?.path
  const candidateSlotId = candidate.slotId ?? supervisor?.candidate?.id
  const candidateSlotPath = candidate.slotPath ?? supervisor?.candidate?.path
  for (const agent of listAgents()) {
    try {
      const state = ensureDesktopSelfState(agent.id)
      if (!state) {
        errors.push(`${agent.name}：连续自我状态无法初始化`)
        continue
      }
      const store = desktopSelfStore(agent.id)
      try {
        store.snapshot('pre-update')
      } catch {
        // 快照失败不阻断交接：交接本身已包含完整状态。
      }
      const tasks = liveTasks.filter((task) => task.agentId === agent.id && active.has(task.status))
      const unknownEffects: UpdateHandoff['unknownExternalEffects'] = []
      for (const task of tasks) {
        try {
          const workspaceRoot = resolveAgentEnvironment(agent.id).workspaceRoot
          for (const outcome of reconcileUnresolvedEffects(task.id, workspaceRoot)) {
            if (outcome.outcome !== 'unknown') continue
            unknownEffects.push({
              id: `${task.id}:${outcome.callId}`,
              capability: outcome.tool,
              description: outcome.detail,
              taskId: task.id,
              at: Date.now(),
              effectId: outcome.callId
            })
          }
        } catch (err) {
          unknownEffects.push({
            id: `${task.id}:reconcile-error`,
            capability: 'task-recovery',
            description: `无法核对任务 ${task.goal?.slice(0, 80) || task.id} 的未知副作用：${
              err instanceof Error ? err.message : String(err)
            }`,
            taskId: task.id,
            at: Date.now()
          })
        }
      }
      const previousModel = state.selfModelHistory.at(-1)?.model
      // 内核的 UpdateCandidateInfo 没有桌面版本槽字段；作为可选的附加 JSON 字段
      // 写入（校验摘要覆盖它们，旧版本 / 回退版本读取时会忽略未知字段）。
      const candidateInfo: UpdateCandidateInfo & { slotId?: string; slotPath?: string } = {
        ...(candidate.version ? { version: candidate.version } : {}),
        ...(candidate.branch ? { branch: candidate.branch } : {}),
        ...(candidate.commit ? { commit: candidate.commit } : {}),
        ...(candidate.worktree ? { worktree: candidate.worktree } : {}),
        ...(candidate.expectedChange ? { expectedChange: candidate.expectedChange } : {}),
        ...(candidate.acceptanceCriteria ? { acceptanceCriteria: candidate.acceptanceCriteria } : {}),
        stableVersion,
        ...(rollbackLocation ? { rollbackLocation } : {}),
        ...(candidateSlotId ? { slotId: candidateSlotId } : {}),
        ...(candidateSlotPath ? { slotPath: candidateSlotPath } : {})
      }
      const handoff = buildUpdateHandoff({
        state,
        kernelVersion: app.getVersion(),
        previousStableVersion: stableVersion,
        ...(rollbackLocation ? { rollbackLocation } : {}),
        ...(previousModel ? { preUpdateModel: previousModel } : {}),
        runningWork: tasks.map((task) => ({
          id: task.id,
          title: task.goal?.slice(0, 120) || task.id,
          status: task.status,
          agentId: task.agentId
        })),
        candidate: candidateInfo,
        unknownExternalEffects: unknownEffects,
        reason: candidate.reason ?? '用户打开安装包更新',
        now: Date.now()
      })
      const storeHandoff = new HandoffStore(dataPath('self', agent.id, 'handoff'))
      storeHandoff.write(handoff)
      written.push({ agentId: agent.id, path: storeHandoff.file, handoff })
    } catch (err) {
      errors.push(`${agent.name}：${err instanceof Error ? err.message : String(err)}`)
    }
  }
  return { ok: errors.length === 0, written, errors }
}

export interface DesktopRecoveryResult {
  reports: Array<{ agentId: string; report: RecoveryReport }>
  errors: string[]
}

/**
 * 应用启动后执行的恢复协议。每个身份独立：一个身份的交接损坏
 * 不影响其他身份，但会把需要人工处理的地方明确报告出来。
 */
export async function recoverDesktopUpdate(): Promise<DesktopRecoveryResult> {
  const reports: DesktopRecoveryResult['reports'] = []
  const errors: string[] = []
  for (const agent of listAgents()) {
    const handoffs = new HandoffStore(dataPath('self', agent.id, 'handoff'))
    if (!handoffs.exists()) continue
    try {
      const store = desktopSelfStore(agent.id)
      const workspaceRoot = resolveAgentEnvironment(agent.id).workspaceRoot
      const report = await recoverAfterUpdate({
        store,
        handoffs,
        kernelVersion: app.getVersion(),
        host: {
          async checkUnknownEffect(effect) {
            if (!effect.taskId) {
              return { status: 'unknown', note: '交接记录缺少任务 id，无法核对' }
            }
            try {
              const outcomes = reconcileUnresolvedEffects(effect.taskId, workspaceRoot)
              const match = outcomes.find(
                (outcome) => !effect.effectId || outcome.callId === effect.effectId
              )
              if (!match) {
                return {
                  status: 'unknown',
                  note: '宿主任务记录里没有这个调用的核对结果，不能自动重放'
                }
              }
              return { status: match.outcome, note: match.detail }
            } catch (err) {
              return {
                status: 'unknown',
                note: `核对失败：${err instanceof Error ? err.message : String(err)}`
              }
            }
          },
          perceive() {
            const latestState = store.read()
            const previous = latestState.ok ? latestState.state.selfModelHistory.at(-1)?.model : undefined
            const state = latestState.ok ? latestState.state : undefined
            const host = { kind: 'desktop', version: app.getVersion(), name: '知了' }
            const identity = state
              ? {
                  id: state.identity.id,
                  name: state.identity.name,
                  purpose: state.identity.purpose,
                  values: state.identity.values,
                  preferences: state.identity.preferences,
                  ...(state.identity.role ? { role: state.identity.role } : {}),
                  coreVersion: app.getVersion()
                }
              : {
                  id: agent.id,
                  name: agent.name,
                  purpose: agent.description,
                  values: [],
                  coreVersion: app.getVersion()
                }
            return buildSelfModel({
              host,
              identity,
              environment: {
                ...(previous?.environment ?? {}),
                hostType: 'desktop',
                hostVersion: app.getVersion(),
                provenance: {
                  source: 'observed',
                  observedAt: Date.now(),
                  note: '启动恢复时读取宿主版本与上一份环境认识；任务开始时重新感知'
                }
              },
              state: state
                ? {
                    commitments: state.commitments
                      .filter((c) => c.status === 'open' || c.status === 'paused')
                      .map((c) => ({ id: c.id, title: c.title, status: c.status, priority: c.priority })),
                    evolutionGoals: state.evolutions
                      .filter((e) =>
                        ['proposed', 'accepted', 'executing', 'verifying'].includes(e.status)
                      )
                      .map((e) => ({
                        id: e.id,
                        title: e.title,
                        status: e.status,
                        goal: e.expectedEffect
                      }))
                  }
                : undefined,
              health: {
                ...(previous?.health ?? {}),
                currentVersion: app.getVersion()
              },
              unknowns: ['启动恢复使用了上一份能力认识；下一次任务开始时会按宿主真实接口重新感知'],
              ...(previous ? { previous } : {}),
              now: Date.now()
            })
          },
          verifyExpectedChange(candidate) {
            if (!candidate.version) {
              return { ok: true, note: '候选版本未声明版本号，跳过版本比对' }
            }
            const current = app.getVersion()
            return candidate.version === current
              ? { ok: true, note: `当前运行版本 ${current} 与候选版本一致` }
              : {
                  ok: false,
                  note: `当前运行版本 ${current} 与候选版本 ${candidate.version} 不一致：可能仍在旧版本或更新未完成`
                }
          }
        }
      })
      reports.push({ agentId: agent.id, report })
      if (!report.ok) {
        console.warn(
          `[知了] 更新恢复未完全成功（${agent.id}）：`,
          [...report.manualAttention, ...report.steps.filter((s) => !s.ok).map((s) => s.detail)].join('；')
        )
      }
    } catch (err) {
      errors.push(`${agent.name}：${err instanceof Error ? err.message : String(err)}`)
    }
  }
  return { reports, errors }
}
