/**
 * 工具可用性策略（纯函数）。
 *
 * 从 Runtime 里抽出来的唯一一份判断：身份范围、任务来源、只读 / 自动化策略、
 * 权限档案、功能开关和 allow/deny 列表的交集。Resolver 在任务开始时用它
 * 计算 TaskCapabilityPlan；Runtime 在每个模型轮次前用它做一次“只能收紧”的
 * 即时复核（例如任务中途关闭 CUA / Skills 会立刻生效）。
 *
 * 这里不负责风险确认（riskNeedsConfirm 在 agent/policy.ts）和工具执行。
 */

import type { ToolRisk, ToolSource } from '../../shared/agent'
import type { ResolvedAgentEnvironment } from '../../shared/agents'
import { ACTIONS_UI, PEER_TOOLS } from '../agent/runtime-utils'
import { SAVE_SKILL_TOOL } from '../../shared/agent'

export interface ToolPolicyCandidate {
  name: string
  risk: ToolRisk
  source: ToolSource
  server?: string
}

export interface ToolPolicyFeatures {
  memory: boolean
  skills: boolean
  web: boolean
}

export interface ToolPolicyContext {
  /** 任务来源；与 AgentStartOptions.source 一致。 */
  source: string
  cuaEnabled: boolean
  env: Pick<ResolvedAgentEnvironment, 'tools' | 'permissionProfile'>
  allowTools?: string[]
  denyTools?: string[]
  readOnly?: boolean
  automationConfirmPolicy?: 'preapproved' | 'notify' | 'block' | string
  requireConfirm?: boolean
  proactiveObserve?: boolean
  suppressNotify?: boolean
  features: ToolPolicyFeatures
}

export interface ToolAvailability {
  allowed: boolean
  code?: string
  reason?: string
}

const ALLOWED: ToolAvailability = { allowed: true }

function deny(code: string, reason: string): ToolAvailability {
  return { allowed: false, code, reason }
}

/** 与 runtime-utils.matches 相同的通配规则：`*`、`prefix*` 或精确匹配。 */
export function matchesToolPattern(pattern: string, name: string): boolean {
  if (pattern === '*') return true
  if (pattern.endsWith('*')) return name.startsWith(pattern.slice(0, -1))
  return pattern === name
}

const PEER_TOOL_SET = new Set<string>(PEER_TOOLS)
const CUA_TOOL_SET = new Set<string>(ACTIONS_UI)

export function evaluateToolAvailability(
  candidate: Pick<ToolPolicyCandidate, 'name' | 'risk' | 'source' | 'server'>,
  ctx: ToolPolicyContext
): ToolAvailability {
  const { name, risk, source, server } = candidate

  if (!ctx.cuaEnabled && CUA_TOOL_SET.has(name)) {
    return deny('cua_disabled', 'CUA 桌面操作已关闭')
  }
  if (ctx.automationConfirmPolicy === 'block' && risk !== 'safe') {
    return deny('automation_policy', '当前自动化策略只允许安全工具')
  }
  // 工具发现入口只暴露元数据；具体工具调用仍会经过 allowTools / 权限 / 确认。
  if (name === 'tool_search') {
    if (ctx.denyTools?.some((p) => matchesToolPattern(p, name))) {
      return deny('denied', '该工具已被本次任务禁用')
    }
    return ALLOWED
  }
  if (PEER_TOOL_SET.has(name)) {
    // 关注任务的「执行」模式可以把后续工作交接给对等智能体；观察/通知模式仍然只读、不协作。
    const watchHandoff =
      ctx.source === 'watch' &&
      ctx.requireConfirm === true &&
      (name === 'handoff_task' || name === 'list_peer_agents')
    if (
      (ctx.source === 'subagent' ||
        ctx.source === 'automation' ||
        ctx.source === 'watch' ||
        ctx.source === 'im') &&
      !watchHandoff
    ) {
      return deny('source_restricted', '当前任务来源不能使用对等协作工具')
    }
  } else {
    if (
      (name === 'memory_share' || name === 'memory_unshare') &&
      (ctx.source === 'subagent' ||
        ctx.source === 'automation' ||
        ctx.source === 'watch' ||
        ctx.source === 'im')
    ) {
      return deny('source_restricted', '当前任务来源不能共享或撤销记忆共享')
    }
    const enabled = ctx.env.tools.enabled
    if (Array.isArray(enabled) && !enabled.some((p) => matchesToolPattern(p, name))) {
      return deny('identity_scope', '不在这个身份启用的工具范围内')
    }
    if (source === 'mcp' && Array.isArray(ctx.env.tools.mcpServers)) {
      if (!server || !ctx.env.tools.mcpServers.includes(server)) {
        return deny('identity_scope', '这个 MCP Server 未对该身份开放')
      }
    }
  }

  const allowRisks = ctx.env.permissionProfile.allowRisks
  if (allowRisks && !allowRisks.includes(risk)) {
    return deny('permission_profile', '当前权限档案不允许这个风险等级')
  }
  if (source === 'memory' && !ctx.features.memory) {
    return deny('feature_disabled', '记忆功能已关闭')
  }
  if (source === 'skill' && !ctx.features.skills) {
    return deny('feature_disabled', 'Skills 功能已关闭')
  }
  if ((name === 'web_search' || name === 'web_fetch') && !ctx.features.web) {
    return deny('feature_disabled', '联网功能已关闭')
  }
  if (name === 'notify_user' && (!['watch', 'automation'].includes(ctx.source) || ctx.suppressNotify)) {
    return deny('source_restricted', '当前任务不能发送用户通知')
  }
  if (name === 'ask_user' && (ctx.proactiveObserve || ctx.suppressNotify)) {
    return deny('source_restricted', '当前任务不能向用户提问')
  }
  if (name === 'send_message' && ctx.source !== 'subagent') {
    return deny('source_restricted', '只有在子代理任务里才能给父代理发消息')
  }
  if (name === 'spawn_subagent' && ctx.source === 'subagent') {
    return deny('source_restricted', '子代理不能再派子代理')
  }
  if (name === 'mcp_config' && (ctx.source === 'subagent' || ctx.readOnly)) {
    return deny('source_restricted', '当前任务不能修改 MCP 配置')
  }
  if (name === SAVE_SKILL_TOOL && (ctx.source !== 'chat' || ctx.readOnly)) {
    return deny('source_restricted', '只有可写的桌面对话可以保存 Skill')
  }
  if (ctx.denyTools?.some((p) => matchesToolPattern(p, name))) {
    return deny('denied', '该工具已被本次任务禁用')
  }
  if (ctx.allowTools !== undefined && !ctx.allowTools.some((p) => matchesToolPattern(p, name))) {
    return deny('not_in_allowlist', '不在本次任务允许的工具列表中')
  }
  if (ctx.readOnly) {
    if (risk === 'write' || risk === 'exec' || risk === 'ui') {
      return deny('read_only', '只读任务不能使用写入、执行或界面操作类工具')
    }
    if (['observe', 'memory_write', 'memory_forget', 'spawn_subagent', 'inbox_send'].includes(name)) {
      return deny('read_only', '只读任务不能使用这个工具')
    }
  }
  return ALLOWED
}
