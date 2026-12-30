/**
 * 知了对自己做事：自主反思决定后的受控自管理动作。
 *
 * 与对话工具不同，这里没有用户在环，所以边界更窄：
 * - 只允许重启、停用 / 卸载由知了自己生成的扩展、停用 / 卸载由知了自己安装的能力包；
 * - 不自主启用任何东西（用户停用的能力不能被反思重新打开），也不自动批准权限 / 凭据；
 * - 用户安装的扩展 / 能力包不能由这条路径删除，只能由用户在对话或设置里确认；
 * - 只执行固定动作，不接受任意命令 / 路径；每一条结果都返回给调度记录便于审计。
 */

export type SelfManagementActionKind =
  | 'restart'
  | 'set_extension_enabled'
  | 'uninstall_extension'
  | 'set_capability_plugin_enabled'
  | 'uninstall_capability_plugin'

export const SELF_MANAGEMENT_ACTION_KINDS: readonly SelfManagementActionKind[] = [
  'restart',
  'set_extension_enabled',
  'uninstall_extension',
  'set_capability_plugin_enabled',
  'uninstall_capability_plugin'
]

export interface SelfManagementActionProposal {
  action: SelfManagementActionKind
  target?: string
  enabled?: boolean
  reason: string
  evidence?: string
}

export interface SelfManagementActionRecord {
  action: SelfManagementActionKind
  target?: string
  ok: boolean
  at: number
  reason: string
  detail?: string
}

export interface SelfManagementExtensionFact {
  id: string
  name?: string
  version?: string
  enabled: boolean
  status: string
  health: string
  generated: boolean
  tools: string[]
  healthReason?: string
  missingPermissions: string[]
}

export interface SelfManagementCapabilityFact {
  id: string
  name: string
  version?: string
  enabled: boolean
  kind: string
  health: string
  installedBy: 'user' | 'agent'
}

export interface SelfManagementFacts {
  extensions: SelfManagementExtensionFact[]
  capabilityPlugins: SelfManagementCapabilityFact[]
}

async function notifyExtensionsChanged(reason: string): Promise<void> {
  try {
    const [{ emitAll }, { agentRuntime }] = await Promise.all([
      import('../windows'),
      import('../agent/runtime')
    ])
    emitAll({ type: 'extensions:changed' })
    emitAll({ type: 'capability:changed' })
    agentRuntime.notifyCapabilityChanged(reason)
  } catch {
    /* 无窗口 / 测试宿主不需要广播 */
  }
}

async function notifyCapabilityChanged(reason: string): Promise<void> {
  try {
    const [{ emitAll, notifySkillsChanged }, { agentRuntime }] = await Promise.all([
      import('../windows'),
      import('../agent/runtime')
    ])
    emitAll({ type: 'capability:changed' })
    notifySkillsChanged()
    agentRuntime.notifyCapabilityChanged(reason)
  } catch {
    /* ignore */
  }
}

/** 读取反思需要的事实：当前身份的可执行扩展与已安装能力包。不读取凭据值。 */
export async function readSelfManagementFacts(agentId: string): Promise<SelfManagementFacts> {
  const [{ desktopExtensionSummaries, ensureDesktopExtensions }, { listCapabilityInstallations }] =
    await Promise.all([import('../extensions/service'), import('../capability/installations')])
  await ensureDesktopExtensions(agentId)
  return {
    extensions: desktopExtensionSummaries(agentId).map((item) => ({
      id: item.id,
      ...(item.name ? { name: item.name } : {}),
      ...(item.activeVersion ?? item.version
        ? { version: item.activeVersion ?? item.version }
        : {}),
      enabled: item.enabled,
      status: item.status,
      health: item.health,
      generated: item.generated === true,
      tools: [...item.tools],
      ...(item.healthReason ? { healthReason: item.healthReason } : {}),
      missingPermissions: item.missingPermissions.map(
        (scope) => `${scope.kind}:${scope.scope}:${scope.access}`
      )
    })),
    capabilityPlugins: listCapabilityInstallations().map((record) => ({
      id: record.id,
      name: record.name,
      ...(record.version ? { version: record.version } : {}),
      enabled: record.enabled,
      kind: record.kind,
      health: record.health,
      installedBy: record.installedBy === 'agent' ? 'agent' : 'user'
    }))
  }
}

function findExtension<T extends { id: string; name?: string }>(
  list: T[],
  target: string
): T | undefined {
  const query = target.trim()
  if (!query) return undefined
  return (
    list.find((item) => item.id === query) ??
    list.find((item) => item.name === query) ??
    (list.filter((item) => item.name?.toLowerCase() === query.toLowerCase()).length === 1
      ? list.find((item) => item.name?.toLowerCase() === query.toLowerCase())
      : undefined)
  )
}

function findCapability<T extends { id: string; name: string }>(
  list: T[],
  target: string
): T | undefined {
  const query = target.trim()
  if (!query) return undefined
  return list.find((item) => item.id === query) ?? list.find((item) => item.name === query)
}

/**
 * 执行一组自主管理动作。调用方必须已经确认用户开启了自动执行；本函数再按动作类型
 * 与目标归属严格过滤。失败只返回记录，不抛出到调度器。
 */
export async function executeSelfManagementActions(
  agentId: string,
  proposals: SelfManagementActionProposal[]
): Promise<SelfManagementActionRecord[]> {
  const results: SelfManagementActionRecord[] = []
  if (!proposals.length) return results
  const at = () => Date.now()
  let restartRequested = false

  const [service, installations] = await Promise.all([
    import('../extensions/service'),
    import('../capability/installations')
  ])
  await service.ensureDesktopExtensions(agentId)
  let extensionList: ReturnType<typeof service.desktopExtensionSummaries> | undefined
  const loadExtensions = () => {
    extensionList = extensionList ?? service.desktopExtensionSummaries(agentId)
    return extensionList
  }

  for (const proposal of proposals) {
    const base = {
      action: proposal.action,
      ...(proposal.target ? { target: proposal.target } : {}),
      reason: proposal.reason,
      at: at()
    }
    try {
      if (proposal.action === 'restart') {
        restartRequested = true
        continue
      }
      if (proposal.action === 'set_extension_enabled') {
        if (proposal.enabled !== false) {
          results.push({
            ...base,
            ok: false,
            detail: '自主管理只能停用扩展，不能代替用户重新启用'
          })
          continue
        }
        const found = findExtension(loadExtensions(), proposal.target ?? '')
        if (!found) {
          results.push({ ...base, ok: false, detail: '没有找到目标扩展' })
          continue
        }
        if (found.generated !== true) {
          results.push({ ...base, ok: false, detail: '只能自主停用由知了生成的扩展' })
          continue
        }
        const result = await service.disableDesktopExtension(agentId, found.id)
        if (result.ok) await notifyExtensionsChanged('self-management-extension-disabled')
        results.push({
          ...base,
          ok: result.ok,
          ...(result.reason ? { detail: result.reason } : {})
        })
        continue
      }
      if (proposal.action === 'uninstall_extension') {
        const found = findExtension(loadExtensions(), proposal.target ?? '')
        if (!found) {
          results.push({ ...base, ok: false, detail: '没有找到目标扩展' })
          continue
        }
        if (found.generated !== true) {
          results.push({ ...base, ok: false, detail: '只能自主卸载由知了生成的扩展' })
          continue
        }
        const result = await service.uninstallDesktopExtension(agentId, found.id, {
          keepData: true
        })
        if (result.ok) {
          try {
            const { abandonPendingExtensionGrowth } = await import('../extensions/growth')
            await abandonPendingExtensionGrowth(agentId, result.id)
          } catch {
            /* 演化放弃失败不影响卸载 */
          }
          await notifyExtensionsChanged('self-management-extension-uninstalled')
        }
        results.push({
          ...base,
          ok: result.ok,
          ...(result.ok ? {} : { detail: result.reason })
        })
        continue
      }
      if (proposal.action === 'set_capability_plugin_enabled') {
        if (proposal.enabled !== false) {
          results.push({
            ...base,
            ok: false,
            detail: '自主管理只能停用能力包，不能代替用户重新启用'
          })
          continue
        }
        const found = findCapability(installations.listCapabilityInstallations(), proposal.target ?? '')
        if (!found) {
          results.push({ ...base, ok: false, detail: '没有找到目标能力包' })
          continue
        }
        if (found.installedBy !== 'agent') {
          results.push({ ...base, ok: false, detail: '只能自主停用由知了自己安装的能力包' })
          continue
        }
        const result = installations.setCapabilityInstallEnabled(found.id, false)
        if (result.ok) await notifyCapabilityChanged('self-management-capability-disabled')
        results.push({
          ...base,
          ok: result.ok,
          ...(result.error ? { detail: result.error } : {})
        })
        continue
      }
      if (proposal.action === 'uninstall_capability_plugin') {
        const found = findCapability(installations.listCapabilityInstallations(), proposal.target ?? '')
        if (!found) {
          results.push({ ...base, ok: false, detail: '没有找到目标能力包' })
          continue
        }
        if (found.installedBy !== 'agent') {
          results.push({ ...base, ok: false, detail: '只能自主卸载由知了自己安装的能力包' })
          continue
        }
        const result = installations.uninstallCapability(found.id, { purgeData: false })
        if (result.ok) await notifyCapabilityChanged('self-management-capability-uninstalled')
        results.push({
          ...base,
          ok: result.ok,
          ...(result.error ? { detail: result.error } : {})
        })
        continue
      }
      results.push({ ...base, ok: false, detail: '不支持的自主管理动作' })
    } catch (err) {
      results.push({
        ...base,
        ok: false,
        detail: err instanceof Error ? err.message : String(err)
      })
    }
  }

  if (restartRequested) {
    try {
      const { kernelManager } = await import('../kernel/manager')
      const result = kernelManager().restart()
      results.push({
        action: 'restart',
        ok: result.ok,
        at: at(),
        reason: proposals.find((item) => item.action === 'restart')?.reason ?? '反思决定重启',
        ...(result.message || result.reason
          ? { detail: result.message ?? result.reason }
          : {})
      })
    } catch (err) {
      results.push({
        action: 'restart',
        ok: false,
        at: at(),
        reason: proposals.find((item) => item.action === 'restart')?.reason ?? '反思决定重启',
        detail: err instanceof Error ? err.message : String(err)
      })
    }
  }
  return results
}
