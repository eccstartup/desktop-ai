/**
 * 代码模式的工具计划收窄。
 *
 * 进入代码工作台后，模型只面对内核代码能力包（code_*），不再同时拥有
 * 桌面的 fs_* / shell 工具，避免两套补丁与文件修订规则互相冲突。
 * 任务 / 规划 / 提问等非编码工具保持不变；权限档案、只读、
 * allowTools / denyTools 仍然生效（这里只收窄，不扩大）。
 */

import crypto from 'node:crypto'
import type { TaskCapabilityPlan } from '../../../vendor/zhiliao-core/src/capability/types'
import type { ToolSpec } from '../../../vendor/zhiliao-core/src/types'
import type { ToolPolicyContext } from '../capability/tool-policy'
import { evaluateToolAvailability } from '../capability/tool-policy'
import { CODE_WORKSPACE_PACKAGE_ID } from '../../../vendor/zhiliao-core/src/code/tools'

export const CODE_MODE_TOOLS = [
  'code_workspace',
  'code_list',
  'code_read',
  'code_search',
  'code_apply_patch',
  'code_diff',
  'code_verify'
] as const

const CODE_MODE_TOOL_SET = new Set<string>(CODE_MODE_TOOLS)

/** 代码模式下由代码能力包取代的桌面文件 / 命令工具。 */
export const CODE_MODE_REPLACED_TOOLS = new Set<string>([
  'fs_read',
  'fs_list',
  'fs_search',
  'fs_write',
  'fs_append',
  'fs_move',
  'fs_delete',
  'shell'
])

export interface CodeModePlanInput {
  plan: TaskCapabilityPlan
  /** 当前 Registry 里的全部工具（含刚注册的代码能力包）。 */
  specs: ToolSpec[]
  policy: ToolPolicyContext
}

/**
 * 把代码能力加入计划，并移除与之冲突的桌面文件 / shell 工具。
 * 计划仍由宿主计算，规格之外的工具不会因此进入计划。
 */
export function applyCodeModePlan(input: CodeModePlanInput): TaskCapabilityPlan {
  const codeSpecs = input.specs.filter((spec) => CODE_MODE_TOOL_SET.has(spec.name))
  if (!codeSpecs.length) return input.plan
  const removed = input.plan.tools.filter((name) => CODE_MODE_REPLACED_TOOLS.has(name))
  const kept = input.plan.tools.filter((name) => !CODE_MODE_REPLACED_TOOLS.has(name))
  // 代码能力包由宿主为这次代码任务注入，不受身份的普通工具白名单限制；
  // 但只读、拒绝列表、风险档案与 allowTools 仍然按照唯一策略复核。
  const policy: ToolPolicyContext = {
    ...input.policy,
    env: {
      ...input.policy.env,
      tools: { ...input.policy.env.tools, enabled: undefined }
    }
  }
  const codeAllowed = codeSpecs
    .filter((spec) => evaluateToolAvailability(spec, policy).allowed)
    .map((spec) => spec.name)
  const tools = [...new Set([...kept, ...codeAllowed])]
  const excluded = [
    ...input.plan.excluded.filter((item) => !(item.name && CODE_MODE_TOOL_SET.has(item.name))),
    ...removed
      .filter((name) => !input.plan.excluded.some((item) => item.name === name))
      .map((name) => ({
        id: `builtin:tool:${name}`,
        kind: 'tool' as const,
        name,
        reason: '代码模式只暴露内核代码能力包，不与桌面文件 / shell 工具混用',
        code: 'code_mode'
      }))
  ]
  const grants: Record<string, string[]> = { ...input.plan.grants }
  const provenance: Record<string, string> = { ...input.plan.provenance }
  for (const spec of codeSpecs) {
    if (!tools.includes(spec.name)) continue
    provenance[spec.name] = CODE_WORKSPACE_PACKAGE_ID
    grants[`builtin:tool:${spec.name}`] = [`tool:${spec.name}`, `risk:${spec.risk}`]
  }
  const revision = crypto
    .createHash('sha256')
    .update(`${input.plan.revision}:code-mode:${tools.join(',')}:${codeAllowed.join(',')}`)
    .digest('hex')
    .slice(0, 16)
  return {
    ...input.plan,
    tools,
    excluded,
    grants,
    provenance,
    revision
  }
}

/** 代码任务是否处于代码模式（用于系统提示与工具计划）。 */
export function codeModeOf(binding: { root?: string } | undefined): boolean {
  return Boolean(binding && typeof binding.root === 'string' && binding.root.trim())
}
