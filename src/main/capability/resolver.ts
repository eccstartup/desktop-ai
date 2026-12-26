/**
 * 桌面端 Resolver：把身份 / 权限 / 任务策略接到内核的通用 Resolver 上。
 * 所有工具可用性判断都走 tool-policy.ts 的同一份纯函数。
 */

import type { ResolvedAgentEnvironment } from '../../shared/agents'
import type {
  CapabilityCatalog,
  CapabilityDescriptor,
  CapabilitySelector,
  TaskCapabilityPlan
} from '../../../vendor/zhiliao-core/src/capability/index'
import { resolveTaskCapabilityPlan } from '../../../vendor/zhiliao-core/src/capability/index'
import { evaluateToolAvailability, type ToolPolicyContext } from './tool-policy'

export interface RuntimeCapabilityPlanInput {
  taskId: string
  agentId: string
  source: string
  goal: string
  catalog: CapabilityCatalog
  env: ResolvedAgentEnvironment
  /** 任务开始时的策略快照；包含身份范围、功能开关、allow/deny 等。 */
  policy: ToolPolicyContext
  now?: number
  /**
   * 安装包的启用范围：installationId → 允许的 agent id 列表。
   * 省略或空数组表示所有身份。它只收窄，不扩大身份原来允许的工具范围。
   */
  installScopes?: Record<string, string[] | undefined>
  /**
   * 任务运行中重算计划时的“冻结集”：只允许启动时已授出的工具 / Skill / 上下文。
   * 新启用的能力只对之后的新任务生效；禁用 / 卸载则通过目录重新计算自然剔除。
   */
  frozen?: { tools: string[]; skills: string[]; contextSources?: string[]; sessions?: string[] }
}

function skillChoice(
  descriptor: CapabilityDescriptor,
  env: ResolvedAgentEnvironment,
  policy: ToolPolicyContext
): { allowed: boolean; code?: string; reason?: string } {
  const name = descriptor.provides[0] ?? descriptor.title ?? descriptor.id
  if (!policy.features.skills) {
    return { allowed: false, code: 'feature_disabled', reason: 'Skills 功能已关闭' }
  }
  if (Array.isArray(env.tools.skills) && !env.tools.skills.includes(name)) {
    return { allowed: false, code: 'identity_scope', reason: '不在这个身份启用的技能里' }
  }
  return { allowed: true }
}

export function resolveRuntimeCapabilityPlan(
  input: RuntimeCapabilityPlanInput
): TaskCapabilityPlan {
  const scopeDenied = (
    descriptor: CapabilityDescriptor
  ): { allowed: false; code: string; reason: string } | null => {
    const scope = input.installScopes?.[descriptor.packageId]
    if (Array.isArray(scope) && scope.length > 0 && !scope.includes(input.agentId)) {
      return {
        allowed: false,
        code: 'identity_scope',
        reason: '这个安装包未对这个身份启用'
      }
    }
    return null
  }
  const frozenDenied = (
    allowed: boolean,
    name: string,
    list: string[] | undefined | null
  ): { allowed: false; code: string; reason: string } | null => {
    if (!allowed || !list) return null
    if (list.includes(name)) return null
    return {
      allowed: false,
      code: 'new_capability',
      reason: '这个能力是任务开始后才启用的，只对后续任务生效'
    }
  }
  const select: CapabilitySelector = {
    tool: (descriptor) => {
      if (!descriptor.tool) {
        return { allowed: false, code: 'diagnostic', reason: '仅用于目录诊断，不能直接调用' }
      }
      const scope = scopeDenied(descriptor)
      if (scope) return scope
      const decision = evaluateToolAvailability(descriptor.tool, input.policy)
      return (
        frozenDenied(decision.allowed, descriptor.tool.name, input.frozen?.tools) ?? decision
      )
    },
    skill: (descriptor) => {
      const scope = scopeDenied(descriptor)
      if (scope) return scope
      const choice = skillChoice(descriptor, input.env, input.policy)
      const name = descriptor.provides[0] ?? descriptor.title ?? descriptor.id
      return frozenDenied(choice.allowed, name, input.frozen?.skills) ?? choice
    },
    // 上下文绑定来自工作区 / 用户设置；解析器不再做额外身份过滤。
    context: (descriptor) => {
      const scope = scopeDenied(descriptor)
      if (scope) return scope
      if (
        input.frozen?.contextSources &&
        !input.frozen.contextSources.includes(descriptor.id)
      ) {
        return {
          allowed: false,
          code: 'new_capability',
          reason: '这个上下文是任务开始后才启用的，只对后续任务生效'
        }
      }
      return { allowed: true }
    },
    trigger: (descriptor) => scopeDenied(descriptor) ?? { allowed: true },
    // 特权会话：计划里只表示“可见 / 可请求”。真正的启动、订阅与资源归属
    // 由宿主特权能力服务（PrivilegedCapabilityHost）按调用者与会话授权复核。
    session: (descriptor) => {
      const scope = scopeDenied(descriptor)
      if (scope) return scope
      const name = descriptor.provides[0] ?? descriptor.title ?? descriptor.id
      const frozen = frozenDenied(true, name, input.frozen?.sessions)
      return frozen ?? { allowed: true }
    }
  }
  return resolveTaskCapabilityPlan({
    taskId: input.taskId,
    agentId: input.agentId,
    source: input.source,
    goal: input.goal,
    catalog: input.catalog,
    select,
    ...(input.now !== undefined ? { now: input.now } : {})
  })
}
