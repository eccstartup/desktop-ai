import { useCallback, useEffect, useState } from 'react'
import type {
  ExecutableExtensionGrowthSnapshot,
  ExecutableExtensionView
} from '../../../../shared/api'

interface Props {
  onNote: (text: string) => void
}

const HEALTH_LABEL: Record<string, string> = {
  ready: '就绪',
  'needs-config': '需要配置',
  'needs-auth': '需要授权',
  error: '不可用',
  disabled: '已停用',
  unknown: '未知'
}

const STATUS_LABEL: Record<string, string> = {
  installed: '已安装（未启用）',
  active: '已启用',
  disabled: '已停用',
  failed: '运行失败',
  quarantined: '已隔离'
}

const GROWTH_STATUS_LABEL: Record<string, string> = {
  running: '进行中',
  activated: '已启用',
  'needs-approval': '等待授权',
  failed: '失败'
}

const EVOLUTION_STATUS_LABEL: Record<string, string> = {
  proposed: '待决定',
  accepted: '待获取',
  executing: '获取中',
  verifying: '验证中',
  succeeded: '已完成',
  failed: '失败',
  abandoned: '已放弃',
  rejected: '已拒绝'
}

const SIGNATURE_LABEL: Record<string, string> = {
  unsigned: '未签名（本地目录安装）',
  verified: '已签名并受信任',
  untrusted: '签名公钥不受信任',
  invalid: '签名无效'
}

function permissionText(scope: { kind: string; scope: string; access: string }): string {
  return `${scope.kind}:${scope.scope}（${scope.access}）`
}

/**
 * 可执行扩展管理（桌面宿主）。
 *
 * 列表来自宿主记录的真实状态；安装、启用、停用、回滚、卸载都经过
 * ExtensionRuntime 的统一校验、隔离验证与权限边界，不是另一套加载入口。
 */
export function ExecutableExtensionsSection({ onNote }: Props) {
  const [agents, setAgents] = useState<Array<{ id: string; name: string; kind: string }>>([])
  const [agentId, setAgentId] = useState('')
  const [items, setItems] = useState<ExecutableExtensionView[]>([])
  const [busy, setBusy] = useState(false)
  const [growth, setGrowth] = useState<ExecutableExtensionGrowthSnapshot>({
    records: [],
    candidates: []
  })
  const [goal, setGoal] = useState('')
  const [growing, setGrowing] = useState(false)
  const [credentialDrafts, setCredentialDrafts] = useState<Record<string, string>>({})
  const [remoteDrafts, setRemoteDrafts] = useState<Record<string, string>>({})
  const [updateBusyId, setUpdateBusyId] = useState('')
  const [trustKeys, setTrustKeys] = useState<
    Array<{ keyId: string; publicKey: string; publisher?: string; addedAt: number }>
  >([])

  const loadTrustKeys = useCallback(() => {
    void window.zhiliao
      .extensionsTrustKeys()
      .then((list) => setTrustKeys(list))
      .catch(() => undefined)
  }, [])

  useEffect(() => {
    loadTrustKeys()
    void window.zhiliao
      .agentsList()
      .then((list) => {
        const mapped = list.map((agent) => ({ id: agent.id, name: agent.name, kind: agent.kind }))
        setAgents(mapped)
        setAgentId((current) => current || mapped.find((agent) => agent.kind === 'main')?.id || mapped[0]?.id || '')
      })
      .catch(() => undefined)
  }, [loadTrustKeys])

  const refresh = useCallback(() => {
    if (!agentId) return
    void window.zhiliao
      .extensionsList(agentId)
      .then((list) => setItems(list as ExecutableExtensionView[]))
      .catch(() => undefined)
    void window.zhiliao
      .extensionsGrowth(agentId)
      .then((snapshot) => setGrowth(snapshot))
      .catch(() => undefined)
  }, [agentId])

  useEffect(() => {
    refresh()
    return window.zhiliao.onEvent((evt) => {
      if (evt.type === 'extensions:changed' || evt.type === 'capability:changed') refresh()
    })
  }, [refresh])

  const pickAndInstall = async (): Promise<void> => {
    if (busy) return
    setBusy(true)
    try {
      const picked = await window.zhiliao.extensionsPreview(agentId)
      if (picked.canceled) return
      const preview = picked.preview
      if (!picked.ok || !preview?.ok) {
        onNote(picked.error ?? preview?.errors.join('；') ?? '无法识别这个扩展目录')
        return
      }
      const lines = [
        `安装可执行扩展「${preview.name ?? ''}」v${preview.version ?? ''}？`,
        `标识：${preview.id ?? ''}`,
        `工具：${preview.tools.join('、') || '无'}`,
        `需要权限：${preview.requiredPermissions.map(permissionText).join('、') || '无'}`,
        `发布签名：${
          preview.signature
            ? `${SIGNATURE_LABEL[preview.signature.status] ?? preview.signature.status}${
                preview.signature.keyId ? `（${preview.signature.keyId}）` : ''
              }`
            : '未检查'
        }`,
        ...(preview.credentials.length ? [`需要凭据名称：${preview.credentials.join('、')}（安装后在扩展条目里录入，值由宿主加密保存）`] : []),
        ...(preview.checks.length ? [`隔离验证用例：${preview.checks.join('、')}`] : []),
        ...(preview.warnings.length ? [`注意：${preview.warnings.join('；')}`] : []),
        '安装后默认停用；启用时若需要预授权之外的权限，会再次请求你的明确同意。扩展运行在独立 Node 子进程和权限受限的环境中。'
      ]
      if (!window.confirm(lines.join('\n'))) return
      const res = await window.zhiliao.extensionsInstall(agentId, picked.path ?? '')
      if (!res.ok) {
        onNote(res.errors?.join('；') ?? '安装失败（未通过清单校验或隔离验证）')
        return
      }
      onNote(
        `已安装「${preview.name ?? res.extensionId ?? ''}」v${res.version ?? ''}${
          res.activated ? '并已启用' : '，默认停用；请在下面启用'
        }`
      )
      refresh()
    } catch (err) {
      onNote(err instanceof Error ? err.message : String(err))
    } finally {
      setBusy(false)
    }
  }

  const enable = async (item: ExecutableExtensionView, approve = false): Promise<void> => {
    const res = await window.zhiliao.extensionsEnable(agentId, item.id, approve)
    if (res.ok) {
      onNote(`已启用「${item.name ?? item.id}」`)
      refresh()
      return
    }
    if (res.code === 'needs_approval' || res.code === 'missing_credential') {
      const missing = (res.missing ?? []).map(permissionText).join('、')
      const confirmed = window.confirm(
        res.code === 'missing_credential'
          ? `扩展「${item.name ?? item.id}」需要这些凭据：${missing || (res.reason ?? '')}。\n尚未配置的值会让扩展保持停用，请在下面的扩展条目里录入凭据后再启用。`
          : `扩展「${item.name ?? item.id}」请求预授权之外的权限：\n${missing || (res.reason ?? '')}\n\n这些权限只在你的明确同意后授予；扩展仍运行在受限子进程中。允许并启用？`
      )
      if (confirmed && res.code === 'needs_approval') {
        const approved = await window.zhiliao.extensionsEnable(agentId, item.id, true)
        if (approved.ok) {
          onNote(`已授权并启用「${item.name ?? item.id}」`)
          refresh()
          return
        }
        onNote(approved.reason ?? '启用失败')
      }
      return
    }
    onNote(res.reason ?? '启用失败')
    refresh()
  }

  const grow = async (request: { evolutionId?: string; goal?: string }): Promise<void> => {
    if (growing || !agentId) return
    const subject = request.goal
      ? `能力目标：${request.goal}`
      : '这条第 4 层演化目标'
    if (
      !window.confirm(
        `让知了自己编写一个可执行扩展来获取${subject}？\n\n` +
          '它会用模型写候选代码，先在隔离环境做结构与一致性验证，再安装；' +
          '预授权范围内自动启用。需要联网、命令执行或凭据等额外权限时会停下来等你决定，不会自行授权。'
      )
    ) {
      return
    }
    setGrowing(true)
    try {
      const res = await window.zhiliao.extensionsGrow(agentId, request)
      if (res.ok) {
        onNote(`已获得扩展「${res.extensionId ?? ''}」v${res.version ?? ''} 并启用`)
      } else if (res.status === 'needs-approval') {
        const missing = (res.missing ?? []).map(permissionText).join('、')
        onNote(
          `扩展「${res.extensionId ?? ''}」已安装但需要授权：${missing || (res.reason ?? '')}。请在下面启用并确认权限。`
        )
      } else {
        onNote(res.reason ?? res.errors?.join('；') ?? '扩展获取失败')
      }
      refresh()
    } catch (err) {
      onNote(err instanceof Error ? err.message : String(err))
    } finally {
      setGrowing(false)
    }
  }

  const credentialKey = (item: ExecutableExtensionView, name: string): string => `${item.id}:${name}`
  const saveCredential = async (item: ExecutableExtensionView, name: string): Promise<void> => {
    const key = credentialKey(item, name)
    const value = credentialDrafts[key] ?? ''
    if (!value) {
      onNote('先输入凭据值')
      return
    }
    const res = await window.zhiliao.extensionsSetCredential(agentId, item.id, name, value)
    if (!res.ok) {
      onNote(res.error ?? '凭据保存失败')
      return
    }
    setCredentialDrafts((current) => {
      const next = { ...current }
      delete next[key]
      return next
    })
    onNote(`已更新「${item.name ?? item.id}」的凭据 ${name}（加密保存；值不会显示）`)
    refresh()
  }
  const clearCredential = async (item: ExecutableExtensionView, name: string): Promise<void> => {
    if (!window.confirm(`清除「${item.name ?? item.id}」的凭据 ${name}？需要它的扩展会保持停用。`)) return
    const res = await window.zhiliao.extensionsClearCredential(agentId, item.id, name)
    if (!res.ok) {
      onNote(res.error ?? '凭据清除失败')
      return
    }
    setCredentialDrafts((current) => {
      const next = { ...current }
      delete next[credentialKey(item, name)]
      return next
    })
    onNote(`已清除凭据 ${name}`)
    refresh()
  }

  const toggleTool = async (item: ExecutableExtensionView, tool: string): Promise<void> => {
    const disabled = item.disabledTools?.includes(tool) === true
    const res = await window.zhiliao.extensionsSetToolEnabled(agentId, item.id, tool, disabled)
    if (!res.ok) {
      onNote(res.error ?? '工具开关更新失败')
      return
    }
    onNote(`已${disabled ? '启用' : '停用'}「${item.name ?? item.id}」工具 ${tool}`)
    refresh()
  }

  const clearData = async (item: ExecutableExtensionView): Promise<void> => {
    if (
      !window.confirm(
        `清理「${item.name ?? item.id}」的扩展数据目录？这会删除它自己保存的状态 / 缓存，不触碰用户工作区，也不能撤销。`
      )
    ) {
      return
    }
    const res = await window.zhiliao.extensionsClearData(agentId, item.id)
    onNote(res.ok ? `已清理「${item.name ?? item.id}」数据` : res.error ?? '清理失败')
    refresh()
  }

  const reinstall = async (item: ExecutableExtensionView): Promise<void> => {
    if (
      !window.confirm(
        `从记录的本地来源目录或已安装版本重新验证、安装并尝试启用「${item.name ?? item.id}」？新增权限仍需你批准。`
      )
    ) {
      return
    }
    const res = await window.zhiliao.extensionsReinstall(agentId, item.id)
    onNote(
      res.ok
        ? `已重装并启用「${item.name ?? item.id}」${res.version ? ` v${res.version}` : ''}`
        : `重装未完成：${res.reason ?? '未知原因'}`
    )
    refresh()
  }
  const toggleUpdatePolicy = async (item: ExecutableExtensionView): Promise<void> => {
    const next = item.updatePolicy === 'manual' ? 'local-source' : 'manual'
    const res = await window.zhiliao.extensionsSetUpdatePolicy(agentId, item.id, next)
    if (!res.ok) {
      onNote(res.error ?? '更新策略保存失败')
      return
    }
    onNote(
      next === 'local-source'
        ? `「${item.name ?? item.id}」更新策略改为：本地目录源（只检查记录的本地来源目录，不联网）`
        : `「${item.name ?? item.id}」更新策略改为：手动`
    )
    refresh()
  }
  const saveRemoteSource = async (item: ExecutableExtensionView): Promise<void> => {
    const url = remoteDrafts[item.id] ?? item.remoteSource?.url ?? ''
    if (!url.trim() && item.remoteSource) {
      if (!window.confirm(`清除「${item.name ?? item.id}」的远程更新源，并把更新策略改为手动？`)) {
        return
      }
    }
    const res = await window.zhiliao.extensionsSetRemoteSource(agentId, item.id, url.trim())
    if (!res.ok) {
      onNote(res.error ?? '远程更新源保存失败')
      return
    }
    setRemoteDrafts((current) => {
      const nextDrafts = { ...current }
      delete nextDrafts[item.id]
      return nextDrafts
    })
    onNote(
      res.url
        ? `「${item.name ?? item.id}」已配置远程签名更新源（手动应用更新）`
        : `已清除「${item.name ?? item.id}」的远程更新源`
    )
    refresh()
  }
  const checkRemoteUpdate = async (item: ExecutableExtensionView): Promise<void> => {
    if (updateBusyId) return
    setUpdateBusyId(item.id)
    try {
      const res = await window.zhiliao.extensionsCheckUpdate(agentId, item.id)
      if (!res.ok) {
        onNote(`检查更新未完成：${res.error ?? '未知原因'}`)
      } else if (res.updateAvailable) {
        onNote(`发现受信任签名的远程版本 v${res.updateAvailable.version}，等待你确认更新`)
      } else {
        onNote('远程源没有比当前版本更高的受信任签名版本')
      }
      refresh()
    } finally {
      setUpdateBusyId('')
    }
  }
  const applyUpdate = async (item: ExecutableExtensionView): Promise<void> => {
    if (updateBusyId) return
    const remote = item.updatePolicy === 'remote'
    const version = item.updateAvailable?.version
    if (
      !window.confirm(
        remote
          ? `从远程签名源更新「${item.name ?? item.id}」${version ? `到 v${version}` : ''}？\n\n会重新验证发布签名和文件哈希；保留原启停状态，新增权限仍需你批准。`
          : `从记录的本地来源重装 / 更新「${item.name ?? item.id}」${version ? `到 v${version}` : ''}？\n\n会重新验证扩展与发布签名，保留原启停状态，新增权限仍需你批准。`
      )
    ) {
      return
    }
    setUpdateBusyId(item.id)
    try {
      const res = await window.zhiliao.extensionsApplyUpdate(agentId, item.id)
      onNote(
        res.ok
          ? `已更新「${item.name ?? item.id}」${res.version ? `到 v${res.version}` : ''}`
          : res.version
            ? `已安装 v${res.version}，但未能启用：${res.reason ?? '需要补充权限或凭据'}`
            : `更新未完成：${res.reason ?? '未知原因'}`
      )
      refresh()
    } finally {
      setUpdateBusyId('')
    }
  }
  const importTrustKey = async (): Promise<void> => {
    const res = await window.zhiliao.extensionsImportTrustKey()
    if (res.canceled) return
    if (!res.ok) {
      onNote(res.error ?? '发布公钥导入失败')
      return
    }
    onNote(`已导入发布公钥 ${res.key?.keyId ?? ''}${res.key?.publisher ? `（${res.key.publisher}）` : ''}`)
    loadTrustKeys()
    refresh()
  }
  const removeTrustKey = async (key: { keyId: string; publisher?: string }): Promise<void> => {
    if (
      !window.confirm(
        `移除发布公钥 ${key.keyId}${key.publisher ? `（${key.publisher}）` : ''}？依赖它的签名更新会被拒绝。`
      )
    ) {
      return
    }
    const res = await window.zhiliao.extensionsRemoveTrustKey(key.keyId)
    onNote(res.ok ? '已移除发布公钥' : res.error ?? '公钥移除失败')
    loadTrustKeys()
    refresh()
  }

  const disable = async (item: ExecutableExtensionView): Promise<void> => {
    const res = await window.zhiliao.extensionsDisable(agentId, item.id)
    if (!res.ok) onNote(res.reason ?? '停用失败')
    else onNote(`已停用「${item.name ?? item.id}」`)
    refresh()
  }

  const rollback = async (item: ExecutableExtensionView): Promise<void> => {
    if (
      !window.confirm(
        `撤回「${item.name ?? item.id}」的新版本 v${item.activeVersion ?? ''}${
          item.previousVersion ? `，回到 v${item.previousVersion}` : ''
        }？`
      )
    ) {
      return
    }
    const res = await window.zhiliao.extensionsRollback(agentId, item.id)
    if (!res.ok) onNote(res.reason ?? '回滚失败')
    else onNote(`已回滚「${item.name ?? item.id}」到 v${res.version ?? ''}`)
    refresh()
  }

  const uninstall = async (item: ExecutableExtensionView): Promise<void> => {
    if (!window.confirm(`卸载「${item.name ?? item.id}」？受管版本目录会被移除，扩展数据默认保留。`)) {
      return
    }
    const res = await window.zhiliao.extensionsUninstall(agentId, item.id)
    if (!res.ok) onNote(res.reason ?? '卸载失败')
    else onNote(`已卸载「${item.name ?? item.id}」`)
    refresh()
  }

  return (
    <section className="sec">
      <h2>可执行扩展</h2>
      <div className="row">
        <div className="row-main">
          <div className="row-label">统一手脚契约 · 可执行扩展运行时</div>
          <div className="row-desc">
            知了自己编写或人编写的工具扩展走同一个入口：先做结构 / 安全一致性检查和隔离验证，再安装到受管目录。
            扩展在自己的 Node 子进程和受限权限环境中运行；预授权范围来自该身份的权限档案与工作区
            （当前只包括工作区读写范围）。联网、命令、界面、其他路径与凭据不在预授权内，启用时会停下来让你明确决定。
            启用后它们就是普通工具，仍受身份工具范围、风险确认与任务能力计划的约束。
            带 release.json 的扩展还会校验发布者 Ed25519 签名；远程更新必须由下方受信任公钥签发，下载后再次核对文件哈希。
          </div>
        </div>
        <select value={agentId} onChange={(event) => setAgentId(event.target.value)} className="btn btn--ghost btn--sm">
          {agents.map((agent) => (
            <option key={agent.id} value={agent.id}>
              {agent.name}（{agent.id}）
            </option>
          ))}
        </select>
        <button className="btn btn--ghost btn--sm" disabled={busy || !agentId} onClick={() => void pickAndInstall()}>
          安装扩展目录…
        </button>
      </div>
      <div className="row">
        <div className="row-main">
          <div className="row-label">扩展发布公钥（{trustKeys.length}）</div>
          <div className="row-desc">
            只导入公开发布公钥（不是私钥）。导入后可验证签名扩展；远程更新只接受受信任钥匙签发的版本，移除公钥后对应更新会被拒绝。
            {trustKeys.length === 0 ? ' 尚未导入任何发布公钥。' : ''}
          </div>
          {trustKeys.map((key) => (
            <div key={key.keyId} className="row-desc">
              {key.keyId}
              {key.publisher ? ` · ${key.publisher}` : ''} · 导入于 {new Date(key.addedAt).toLocaleString()}
            </div>
          ))}
        </div>
        <button className="btn btn--ghost btn--sm" onClick={() => void importTrustKey()}>
          导入发布公钥…
        </button>
        {trustKeys.map((key) => (
          <button
            key={key.keyId}
            className="btn btn--ghost btn--sm"
            onClick={() => void removeTrustKey(key)}
            title={`移除 ${key.keyId}`}
          >
            移除 {key.keyId.slice(0, 8)}
          </button>
        ))}
      </div>
      <div className="row">
        <div className="row-main">
          <div className="row-label">让它自己补一项能力</div>
          <div className="row-desc">
            描述想做到什么，不必指定工具名。知了会形成第 4 层演化目标，用模型写候选扩展、
            在临时环境隔离验证，再按权限边界安装和启用。自动反思开启并允许自动执行时，
            第 4 层演化也会走这条路径，结果记录在下面。
          </div>
        </div>
        <input
          className="input"
          placeholder="例如：把工作区里的 CSV 汇总成 JSON"
          value={goal}
          onChange={(event) => setGoal(event.target.value)}
        />
        <button
          className="btn btn--ghost btn--sm"
          disabled={growing || !agentId || !goal.trim()}
          onClick={() => void grow({ goal: goal.trim() })}
        >
          {growing ? '获取中…' : '尝试生长'}
        </button>
      </div>
      {growth.candidates.length > 0 && (
        <div className="row">
          <div className="row-main">
            <div className="row-label">待获取的第 4 层演化目标</div>
            <div className="row-desc">
              这些是反思或用户请求留下、还没有得到执行能力的演化目标。
              自动执行开启时第 4 层会由后台获取；也可以在这里手动触发。
            </div>
          </div>
        </div>
      )}
      {growth.candidates.slice(0, 5).map((candidate) => (
        <div className="row" key={candidate.id}>
          <div className="row-main">
            <div className="row-label">
              {candidate.title} · {EVOLUTION_STATUS_LABEL[candidate.status] ?? candidate.status}
              {candidate.attempts ? ` · 已尝试 ${candidate.attempts} 次` : ''}
            </div>
            <div className="row-desc">
              {[
                candidate.expectedEffect ?? candidate.description ?? '',
                ...candidate.acceptanceCriteria.slice(0, 2).map((item) => `验收：${item}`),
                ...(candidate.pendingApproval
                  ? [
                      `已安装扩展 ${candidate.pendingApproval.extensionId ?? ''}，等待授权：${
                        candidate.pendingApproval.missing?.join('、') ??
                        candidate.pendingApproval.reason
                      }`
                    ]
                  : [])
              ]
                .filter(Boolean)
                .join(' · ')}
            </div>
          </div>
          <button
            className="btn btn--ghost btn--sm"
            disabled={
              growing ||
              candidate.status === 'executing' ||
              candidate.status === 'verifying' ||
              Boolean(candidate.pendingApproval)
            }
            onClick={() => void grow({ evolutionId: candidate.id })}
          >
            {candidate.pendingApproval ? '等待授权' : '获取能力'}
          </button>
        </div>
      ))}
      {growth.records.length > 0 && (
        <div className="row">
          <div className="row-main">
            <div className="row-label">最近的自我生长记录</div>
            <div className="row-desc">
              每次获取的目标、阶段、隔离验证结果与所需授权都保存在
              extensions/&lt;身份&gt;/growth-history.json；成功后才算长出了新能力。
            </div>
          </div>
        </div>
      )}
      {growth.records.slice(0, 8).map((record) => (
        <div className="row" key={record.id}>
          <div className="row-main">
            <div className="row-label">
              {record.title} · {GROWTH_STATUS_LABEL[record.status] ?? record.status}
              {record.extensionId ? ` · ${record.extensionId}` : ''}
              {record.version ? ` v${record.version}` : ''}
            </div>
            <div className="row-desc">
              {[
                new Date(record.at).toLocaleString(),
                record.source === 'auto' ? '自动' : '手动',
                `尝试 ${record.attempts} 次`,
                ...(record.stage ? [`阶段：${record.stage}`] : []),
                ...(record.checks.length
                  ? [`验证 ${record.checks.filter((check) => check.ok).length}/${record.checks.length} 通过`]
                  : []),
                ...(record.modelCalls
                  ? [
                      `模型调用 ${record.modelCalls} 次`,
                      `token ${record.promptTokens ?? 0}+${record.completionTokens ?? 0}`,
                      `费用 $${(record.costUsd ?? 0).toFixed(4)}`
                    ]
                  : []),
                ...(record.integration?.ran
                  ? [
                      `集成验证 ${record.integration.checks.filter((check) => check.ok).length}/${record.integration.checks.length}`,
                      record.integration.ok ? '通过' : '失败'
                    ]
                  : []),
                ...(record.integration?.unverified?.length
                  ? [`未自动验证：${record.integration.unverified.join('；')}`]
                  : []),
                ...(record.missing.length
                  ? [`缺少授权：${record.missing.map(permissionText).join('、')}`]
                  : []),
                ...(record.stopReason ? [`停止原因：${record.stopReason}`] : []),
                ...(record.nextRetryAt
                  ? [`建议退避至 ${new Date(record.nextRetryAt).toLocaleTimeString()}`]
                  : []),
                ...(record.attemptDetails?.length
                  ? [
                      `每次尝试：${record.attemptDetails
                        .map(
                          (attempt) =>
                            `#${attempt.attempt} ${attempt.promptTokens}+${attempt.completionTokens} tok $${attempt.costUsd.toFixed(4)}${attempt.error ? `（${attempt.error}）` : ''}`
                        )
                        .join('；')}`
                    ]
                  : []),
                ...(record.reason ? [record.reason] : []),
                ...(record.errors.length ? [record.errors.join('；')] : [])
              ]
                .filter(Boolean)
                .join(' · ')}
            </div>
          </div>
        </div>
      ))}
      {items.length === 0 ? (
        <div className="row">
          <div className="row-main">
            <div className="row-desc">这个身份还没有安装任何可执行扩展。</div>
          </div>
        </div>
      ) : (
        items.map((item) => {
          const detail = [
            item.description,
            `工具：${item.tools.join('、') || '无'}`,
            `需要权限：${item.requires.map(permissionText).join('、') ?? '无'}`,
            ...(item.missingPermissions.length
              ? [`尚未授权：${item.missingPermissions.map(permissionText).join('、')}`]
              : []),
            ...(item.installedVersions.length ? [`版本：${item.installedVersions.join(' / ')}`] : []),
            `来源：${item.generated ? '知了生成' : '本地目录安装'}`,
            `发布签名：${SIGNATURE_LABEL[item.signature?.status ?? 'unsigned'] ?? item.signature?.status}${
              item.signature?.keyId ? ` · ${item.signature.keyId}` : ''
            }${item.signature?.publisher ? ` · ${item.signature.publisher}` : ''}${
              item.signature?.reason ? ` · ${item.signature.reason}` : ''
            }`,
            `更新策略：${
              item.updatePolicy === 'remote'
                ? '远程签名源（手动应用）'
                : item.updatePolicy === 'local-source'
                  ? '本地目录源（不联网）'
                  : '手动'
            }`,
            ...(item.remoteSource
              ? [
                  `远程源：${item.remoteSource.url}`,
                  ...(item.remoteSource.checkedAt
                    ? [`最近检查 ${new Date(item.remoteSource.checkedAt).toLocaleString()}`]
                    : []),
                  ...(item.remoteSource.error ? [`检查失败：${item.remoteSource.error}`] : [])
                ]
              : []),
            ...(item.updateAvailable
              ? [
                  `发现${
                    item.updateAvailable.source === 'remote' ? '远程签名源' : '本地来源'
                  }有更新版本 v${item.updateAvailable.version}`
                ]
              : []),
            ...(item.healthReason ? [item.healthReason] : [])
          ]
            .filter(Boolean)
            .join(' · ')
          return (
            <div className="row" key={item.id}>
              <div className="row-main">
                <div className="row-label">
                  {item.icon && (
                    <img
                      src={item.icon}
                      alt=""
                      style={{ width: 22, height: 22, objectFit: 'contain', verticalAlign: 'middle', marginRight: 6 }}
                    />
                  )}
                  {item.name ?? item.id}
                  {item.version ? ` · v${item.version}` : ''} · {STATUS_LABEL[item.status] ?? item.status} ·{' '}
                  {HEALTH_LABEL[item.health] ?? item.health}
                </div>
                <div className="row-desc">{detail}</div>
                {item.tools.length > 0 && (
                  <div className="row-desc" style={{ marginTop: 6, display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                    <span>工具开关：</span>
                    {item.tools.map((tool) => {
                      const disabled = item.disabledTools?.includes(tool) === true
                      return (
                        <button
                          key={tool}
                          className="btn btn--ghost btn--sm"
                          onClick={() => void toggleTool(item, tool)}
                          title="只改变工具投影，不修改扩展权限与审批边界"
                        >
                          {tool}：{disabled ? '已停用' : '已启用'}
                        </button>
                      )
                    })}
                  </div>
                )}
                {item.credentials && item.credentials.length > 0 && (
                  <div className="row-desc" style={{ marginTop: 6, display: 'grid', gap: 4 }}>
                    {item.credentials.map((credential) => {
                      const key = credentialKey(item, credential.name)
                      return (
                        <div
                          key={credential.name}
                          style={{ display: 'flex', gap: 6, alignItems: 'center', flexWrap: 'wrap' }}
                        >
                          <span>
                            凭据 {credential.name}：{credential.configured ? '已配置' : '未配置（扩展保持停用）'}
                          </span>
                          <input
                            className="input"
                            type="password"
                            autoComplete="off"
                            placeholder={credential.configured ? '输入新值轮换' : '输入凭据值'}
                            value={credentialDrafts[key] ?? ''}
                            onChange={(event) =>
                              setCredentialDrafts((current) => ({
                                ...current,
                                [key]: event.target.value
                              }))
                            }
                          />
                          <button
                            className="btn btn--ghost btn--sm"
                            onClick={() => void saveCredential(item, credential.name)}
                          >
                            {credential.configured ? '轮换' : '保存'}
                          </button>
                          {credential.configured && (
                            <button
                              className="btn btn--ghost btn--sm"
                              onClick={() => void clearCredential(item, credential.name)}
                            >
                              清除
                            </button>
                          )}
                        </div>
                      )
                    })}
                    <span>
                      凭据密文保存在本机（Electron safeStorage / 系统钥匙串保护），只在该扩展被授权调用时注入受限子进程；不会写进扩展目录、日志、自我状态或模型提示词。
                    </span>
                  </div>
                )}
              </div>
              {item.enabled ? (
                <button className="btn btn--ghost btn--sm" onClick={() => void disable(item)}>
                  停用
                </button>
              ) : (
                <button className="btn btn--ghost btn--sm" onClick={() => void enable(item)}>
                  启用
                </button>
              )}
              {item.previousVersion && item.activeVersion && item.previousVersion !== item.activeVersion && (
                <button className="btn btn--ghost btn--sm" onClick={() => void rollback(item)}>
                  回滚
                </button>
              )}
              {item.updateAvailable && (
                <button
                  className="btn btn--ghost btn--sm"
                  disabled={updateBusyId === item.id}
                  onClick={() => void applyUpdate(item)}
                >
                  {updateBusyId === item.id
                    ? '更新中…'
                    : `更新到 v${item.updateAvailable.version}`}
                </button>
              )}
              <button className="btn btn--ghost btn--sm" onClick={() => void reinstall(item)}>
                重装 / 修复
              </button>
              <button className="btn btn--ghost btn--sm" onClick={() => void toggleUpdatePolicy(item)}>
                更新策略：
                {item.updatePolicy === 'remote'
                  ? '远程签名源'
                  : item.updatePolicy === 'local-source'
                    ? '本地目录源'
                    : '手动'}
              </button>
              <input
                className="input"
                placeholder="远程签名发布清单地址（https://…/release.json）"
                value={remoteDrafts[item.id] ?? item.remoteSource?.url ?? ''}
                onChange={(event) =>
                  setRemoteDrafts((current) => ({
                    ...current,
                    [item.id]: event.target.value
                  }))
                }
              />
              <button className="btn btn--ghost btn--sm" onClick={() => void saveRemoteSource(item)}>
                保存远程源
              </button>
              {item.remoteSource && item.updatePolicy === 'remote' && (
                <button
                  className="btn btn--ghost btn--sm"
                  disabled={updateBusyId === item.id}
                  onClick={() => void checkRemoteUpdate(item)}
                >
                  {updateBusyId === item.id ? '检查中…' : '检查更新'}
                </button>
              )}
              <button className="btn btn--ghost btn--sm" onClick={() => void clearData(item)}>
                清理数据
              </button>
              <button className="btn btn--ghost btn--sm" onClick={() => void uninstall(item)}>
                卸载
              </button>
            </div>
          )
        })
      )}
    </section>
  )
}
