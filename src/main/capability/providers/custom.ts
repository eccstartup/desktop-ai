import type { CapabilityDescriptor } from '../../../shared/capability'
import type { ToolsConfig } from '../../../shared/config'
import {
  toolCapabilityId,
  toolPackageId
} from '../../../../vendor/zhiliao-core/src/capability/descriptors'

/**
 * 配置里存在但被 disabled / override 关掉的工具仍应出现在目录中，
 * 这样用户能看到“为什么我的自定义工具不见了”。已启用的条目由 Registry
 * Provider 提供（权威字段来自实际注册的 spec），这里只补缺失的停用项。
 */
export function disabledCustomToolDescriptors(config: ToolsConfig): CapabilityDescriptor[] {
  const disabled = new Set(config.disabled)
  for (const [name, override] of Object.entries(config.overrides ?? {})) {
    if (override?.enabled === false) disabled.add(name)
  }
  const out: CapabilityDescriptor[] = []
  for (const custom of config.custom ?? []) {
    if (!disabled.has(custom.name)) continue
    const identity = { name: custom.name, source: 'custom' as const }
    out.push({
      id: toolCapabilityId(identity),
      kind: 'tool',
      packageId: toolPackageId(identity),
      origin: 'local',
      title: custom.title || custom.name,
      description: custom.description,
      provides: [custom.name],
      health: 'disabled',
      enabled: false,
      disabledReason: '工具配置已停用或被 override 关闭',
      source: '自定义工具配置'
    })
  }
  return out
}
