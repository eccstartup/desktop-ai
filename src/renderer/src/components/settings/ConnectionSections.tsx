import { useCallback, useEffect, useState } from 'react'
import type { Settings } from '../../../../shared/types'
import type {
  CapabilityInstallHookView,
  CapabilityInstallRecord
} from '../../../../shared/capability'
import { Num, Toggle } from './controls'

interface CapProps {
  settings: Settings
  patch: (p: Partial<Settings>) => Promise<void> | void
  onNote: (text: string) => void
}

export function ImSettings({ settings, patch, onNote }: CapProps) {
  const [channels, setChannels] = useState<
    Array<{
      id: string
      enabled: boolean
      pairedChats: string[]
      status: { state: string; error?: string }
      hasCredential: boolean
      readOnlyRemote?: boolean
      deliver?: { watch: boolean; task: boolean; budget: boolean; ask: boolean }
      meta?: { username?: string }
    }>
  >([])
  const [tgToken, setTgToken] = useState('')
  const [fsAppId, setFsAppId] = useState('')
  const [fsSecret, setFsSecret] = useState('')
  const [pairCodes, setPairCodes] = useState<Record<string, string>>({})
  const [pairLinks, setPairLinks] = useState<Record<string, string>>({})

  const refresh = useCallback(() => {
    void window.zhiliao
      .channelsList()
      .then((c) => setChannels(c as typeof channels))
      .catch(() => undefined)
  }, [])

  useEffect(() => {
    refresh()
    const off = window.zhiliao.onEvent((evt) => {
      if (evt.type === 'channel:status') refresh()
    })
    return off
  }, [refresh])

  return (
    <section className="sec">
      <h2>IM 接入（Telegram / 飞书）</h2>
      <div className="im-guide">
        <div>
          <strong>Telegram 三步</strong>
          <p>
            1. 在 Telegram 打开 @BotFather 创建 Bot 并复制 Token；2. 粘贴到下面点「保存并测试」；
            3. 生成配对码后在 Telegram 私聊机器人发送 /pair 配对码（或直接点配对链接）。
          </p>
          <button
            className="btn btn--ghost btn--sm"
            onClick={() => void window.zhiliao.openExternal('https://t.me/BotFather')}
          >
            打开 @BotFather
          </button>
        </div>
        <div>
          <strong>飞书三步</strong>
          <p>
            1. 在飞书开放平台创建企业自建应用，开启机器人、消息收发权限与长连接事件订阅；
            2. 复制 App ID / App Secret 保存并测试；3. 在飞书私聊机器人发送 /pair 配对码。
          </p>
          <button
            className="btn btn--ghost btn--sm"
            onClick={() => void window.zhiliao.openExternal('https://open.feishu.cn/app')}
          >
            打开飞书开放平台
          </button>
        </div>
      </div>
      <div className="row">
        <div className="row-main">
          <div className="row-label">远程只读模式</div>
          <div className="row-desc">
            开启后 IM 发起的任务不能操作 UI / 写文件 / 执行命令；本机对话不受影响
          </div>
        </div>
        <Toggle
          value={settings.im.remoteReadOnly}
          onChange={(v) => void patch({ im: { ...settings.im, remoteReadOnly: v } })}
        />
      </div>
      <div className="key-row">
        <input
          className="input"
          type="password"
          placeholder="Telegram Bot Token（从 @BotFather 复制）"
          value={tgToken}
          onChange={(e) => setTgToken(e.target.value)}
        />
        <button
          className="btn btn--primary btn--sm"
          onClick={() => {
            const token = tgToken.trim()
            if (!token) {
              onNote('先粘贴 Telegram Bot Token')
              return
            }
            void (async () => {
              await window.zhiliao.channelSave({ id: 'telegram', enabled: true })
              await window.zhiliao.channelSetSecrets('telegram', { token })
              const r = await window.zhiliao.channelTest('telegram')
              setTgToken('')
              onNote(
                r.ok
                  ? `Telegram Bot 已连接${r.username ? `：@${r.username}` : ''}`
                  : `Token 已加密保存，但连接失败：${r.error ?? '未知错误'}`
              )
              refresh()
            })()
          }}
        >
          保存并测试
        </button>
      </div>
      <div className="key-row">
        <input
          className="input"
          placeholder="飞书 App ID"
          value={fsAppId}
          onChange={(e) => setFsAppId(e.target.value)}
        />
        <input
          className="input"
          type="password"
          placeholder="飞书 App Secret"
          value={fsSecret}
          onChange={(e) => setFsSecret(e.target.value)}
        />
        <button
          className="btn btn--primary btn--sm"
          onClick={() => {
            if (!fsAppId.trim() || !fsSecret.trim()) {
              onNote('先填写飞书 App ID 和 App Secret')
              return
            }
            void (async () => {
              await window.zhiliao.channelSave({ id: 'feishu', enabled: true })
              await window.zhiliao.channelSetSecrets('feishu', {
                app_id: fsAppId.trim(),
                app_secret: fsSecret.trim()
              })
              const r = await window.zhiliao.channelTest('feishu')
              setFsAppId('')
              setFsSecret('')
              onNote(
                r.ok ? '飞书凭据已验证' : `凭据已加密保存，但验证失败：${r.error ?? '未知错误'}`
              )
              refresh()
            })()
          }}
        >
          保存并测试
        </button>
      </div>
      {channels.map((c) => (
        <div className="row" key={c.id}>
          <div className="row-main">
            <div className="row-label">
              {c.id}{' '}
              <span
                className={`pill ${c.status?.state === 'connected' ? 'pill--ok' : c.status?.state === 'error' ? 'pill--warn' : ''}`}
              >
                {c.status?.state ?? (c.enabled ? 'connecting' : 'disabled')}
              </span>
              {c.status?.error ? <span className="row-desc"> {c.status.error}</span> : null}
            </div>
            <div className="row-desc">
              已配对 {c.pairedChats.length} 个私聊
              {pairCodes[c.id] ? ` · 配对码 ${pairCodes[c.id]}（5 分钟内有效）` : ''}
            </div>
            {c.id.startsWith('telegram') && c.meta?.username && (
              <div className="row-desc">
                机器人：@{c.meta.username}{' '}
                <button
                  className="link"
                  onClick={() =>
                    void window.zhiliao.openExternal(`https://t.me/${c.meta?.username}`)
                  }
                >
                  在 Telegram 打开
                </button>
              </div>
            )}
            {pairCodes[c.id] && (
              <div className="row-desc">
                {c.id.startsWith('feishu')
                  ? `在飞书私聊机器人发送：/pair ${pairCodes[c.id]}`
                  : `在 Telegram 私聊机器人发送：/pair ${pairCodes[c.id]}`}
                {pairLinks[c.id] && (
                  <>
                    {' · '}
                    <button
                      className="link"
                      onClick={() => void window.zhiliao.openExternal(pairLinks[c.id])}
                    >
                      一键打开机器人并配对
                    </button>
                  </>
                )}
              </div>
            )}
            <div className="row-desc">
              {(
                [
                  ['watch', '关注提醒'],
                  ['task', '任务结果'],
                  ['budget', '预算提示'],
                  ['ask', '提问/确认']
                ] as const
              ).map(([k, label]) => (
                <label key={k}>
                  <input
                    type="checkbox"
                    checked={c.deliver?.[k] !== false}
                    onChange={(e) =>
                      void window.zhiliao
                        .channelSave({
                          id: c.id,
                          deliver: {
                            watch: c.deliver?.watch ?? true,
                            task: c.deliver?.task ?? true,
                            budget: c.deliver?.budget ?? true,
                            ask: c.deliver?.ask ?? true,
                            [k]: e.target.checked
                          }
                        })
                        .then(refresh)
                    }
                  />
                  {label}{' '}
                </label>
              ))}
              <label>
                <input
                  type="checkbox"
                  checked={c.readOnlyRemote === true}
                  onChange={(e) =>
                    void window.zhiliao
                      .channelSave({ id: c.id, readOnlyRemote: e.target.checked })
                      .then(refresh)
                  }
                />
                远程只读
              </label>
            </div>
          </div>
          <button
            className="btn btn--ghost btn--sm"
            onClick={() =>
              void window.zhiliao
                .channelTest(c.id)
                .then((r) => onNote(r.ok ? `连接成功：${r.detail ?? ''}` : r.error ?? '失败'))
            }
          >
            测试
          </button>
          <button
            className="btn btn--ghost btn--sm"
            onClick={() =>
              void window.zhiliao.channelPairCode(c.id).then((r) => {
                if (r.ok && r.code) {
                  setPairCodes((cur) => ({ ...cur, [c.id]: r.code! }))
                  if (r.link) {
                    setPairLinks((cur) => ({ ...cur, [c.id]: r.link! }))
                    void window.zhiliao.copy(r.link)
                    onNote('配对码已生成，配对链接已复制')
                  } else {
                    onNote(`配对码已生成：/pair ${r.code}`)
                  }
                } else {
                  onNote(r.error ?? '失败')
                }
              })
            }
          >
            生成配对码
          </button>
          <button
            className="btn btn--ghost btn--sm"
            onClick={() => void window.zhiliao.channelToggle(c.id, !c.enabled).then(refresh)}
          >
            {c.enabled ? '停用' : '启用'}
          </button>
          <button
            className="btn btn--danger btn--sm"
            onClick={() => void window.zhiliao.channelDelete(c.id).then(refresh)}
          >
            删除
          </button>
        </div>
      ))}
      <div className="row-actions">
        <button
          className="btn btn--ghost btn--sm"
          onClick={() => void window.zhiliao.channelSave({ id: 'telegram', enabled: true }).then(refresh)}
        >
          添加 Telegram 渠道
        </button>
        <button
          className="btn btn--ghost btn--sm"
          onClick={() => void window.zhiliao.channelSave({ id: 'feishu', enabled: true }).then(refresh)}
        >
          添加飞书渠道
        </button>
      </div>
    </section>
  )
}

export function CapabilityPackSection({ onNote }: CapProps) {
  return (
    <section className="sec">
      <h2>能力包</h2>
      <div className="row">
        <div className="row-main">
          <div className="row-label">导出 / 导入 Skills + MCP 配置</div>
          <div className="row-desc">
            本地 JSON 能力包；不包含 MCP 密钥、OAuth token 和运行记录。导入的 MCP 服务器默认停用，需手动启用。
          </div>
        </div>
        <button
          className="btn btn--ghost btn--sm"
          onClick={() =>
            void window.zhiliao.capabilityPackExport().then((r) => {
              onNote(r.ok ? `已导出：${r.path ?? ''}` : r.error ?? '导出失败')
            })
          }
        >
          导出能力包
        </button>
        <button
          className="btn btn--ghost btn--sm"
          onClick={() => {
            if (!window.confirm('导入能力包会新增 Skills 和停用状态的 MCP 服务器，继续？')) return
            void window.zhiliao.capabilityPackImport().then((r) => {
              if (!r.ok) {
                onNote(r.error ?? '导入失败')
                return
              }
              const skipped =
                (r.skippedSkills?.length ?? 0) + (r.skippedServers?.length ?? 0)
              onNote(
                `导入 Skills ${r.importedSkills?.length ?? 0} 个、MCP ${r.importedServers?.length ?? 0} 个；跳过 ${skipped} 项`
              )
            })
          }}
        >
          导入能力包
        </button>
      </div>
    </section>
  )
}

export function PetNetSettings({ settings, patch }: CapProps) {
  const setPetNet = (p: Partial<Settings['petNet']>): void => {
    void patch({ petNet: { ...settings.petNet, ...p } })
  }

  return (
    <section className="sec">
      <h2>子代理宠物网</h2>
      <div className="row">
        <div className="row-main">
          <div className="row-label">子代理宠物网</div>
          <div className="row-desc">子代理显示为桌面宠物与动态连线；完成后立即撤下；关闭后子代理继续运行</div>
        </div>
        <Toggle
          value={settings.petNet.enabled}
          onChange={(v) => setPetNet({ enabled: v })}
        />
      </div>
      <div className="row">
        <div className="row-main">
          <div className="row-label">显示动画</div>
          <div className="row-desc">关闭后舞台静默，不再有连线与状态动画</div>
        </div>
        <Toggle
          value={settings.petNet.showAnimations}
          onChange={(v) => setPetNet({ showAnimations: v })}
        />
      </div>
      <div className="row">
        <div className="row-main">
          <div className="row-label">只读子代理并发上限</div>
          <div className="row-desc">默认 3（最多 8）；子代理不能嵌套派生</div>
        </div>
        <Num
          value={settings.petNet.maxConcurrentReadonly}
          min={1}
          max={8}
          onChange={(v) => setPetNet({ maxConcurrentReadonly: v })}
        />
      </div>
      <div className="row">
        <div className="row-main">
          <div className="row-label">允许子代理互发消息</div>
          <div className="row-desc">消息默认每子代理最多 5 条</div>
        </div>
        <Toggle
          value={settings.petNet.allowPeerMessages}
          onChange={(v) => setPetNet({ allowPeerMessages: v })}
        />
      </div>
      <details className="set-advanced">
        <summary>舞台与显示（高级）</summary>
        <div className="row">
          <div className="row-main">
            <div className="row-label">节点大小</div>
            <div className="row-desc">子代理宠物节点边长（px）</div>
          </div>
          <Num
            value={settings.petNet.nodeSize}
            min={40}
            max={96}
            onChange={(v) => setPetNet({ nodeSize: v })}
          />
        </div>
        <div className="row">
          <div className="row-main">
            <div className="row-label">失败提示时长</div>
            <div className="row-desc">失败节点停留多久（ms）</div>
          </div>
          <Num
            value={settings.petNet.failureHintMs}
            min={0}
            max={10000}
            onChange={(v) => setPetNet({ failureHintMs: v })}
          />
        </div>
        <div className="row">
          <div className="row-main">
            <div className="row-label">舞台尺寸</div>
            <div className="row-desc">透明舞台跟随主宠物；无子代理时自动隐藏（宽 / 高，px）</div>
          </div>
          <div className="row-actions">
            <Num
              value={settings.petNet.stageWidth}
              min={400}
              max={2000}
              onChange={(v) => setPetNet({ stageWidth: v })}
            />
            <Num
              value={settings.petNet.stageHeight}
              min={300}
              max={1600}
              onChange={(v) => setPetNet({ stageHeight: v })}
            />
          </div>
        </div>
      </details>
    </section>
  )
}

const HEALTH_LABEL: Record<CapabilityInstallRecord['health'], string> = {
  ready: '就绪',
  'needs-config': '需要配置',
  'needs-auth': '需要授权',
  error: '有错误',
  disabled: '已停用'
}

export function CapabilityInstallSection({ onNote }: CapProps) {
  const [items, setItems] = useState<CapabilityInstallRecord[]>([])
  const [hookViews, setHookViews] = useState<CapabilityInstallHookView[]>([])
  const [agents, setAgents] = useState<Array<{ id: string; name: string }>>([])
  const [busy, setBusy] = useState(false)

  const refresh = useCallback(() => {
    void Promise.all([
      window.zhiliao.capabilityInstallations(),
      window.zhiliao.agentsList(),
      window.zhiliao.capabilityHooks()
    ])
      .then(([list, identities, hooks]) => {
        setItems(list)
        setAgents(identities.map((item) => ({ id: item.id, name: item.name })))
        setHookViews(hooks)
      })
      .catch(() => undefined)
  }, [])

  const setHookApproval = async (
    installId: string,
    hook: CapabilityInstallHookView,
    approved: boolean
  ): Promise<void> => {
    if (
      approved &&
      !window.confirm(
        `允许「${hook.installName}」在 ${hook.event} 时运行外部命令？\n${hook.command} ${hook.args.join(' ')}\n\n它只能返回 additional_context（只读上下文），仍不能绕过工具确认或权限。`
      )
    ) {
      return
    }
    const res = await window.zhiliao.capabilitySetHookApproval(installId, hook.hookId, approved)
    if (!res.ok) onNote(res.error ?? '设置 hook 授权失败')
    refresh()
  }

  useEffect(() => {
    refresh()
    return window.zhiliao.onEvent((evt) => {
      if (evt.type === 'capability:changed' || evt.type === 'skills:changed') refresh()
    })
  }, [refresh])

  const setScope = async (item: CapabilityInstallRecord, agentIds: string[] | null): Promise<void> => {
    const res = await window.zhiliao.capabilitySetInstallAgents(item.id, agentIds)
    if (!res.ok) onNote(res.error ?? '设置启用范围失败')
    refresh()
  }

  const refreshHealth = async (): Promise<void> => {
    await window.zhiliao.capabilityRefreshHealth()
    refresh()
    onNote('已重新检查能力安装的健康状态')
  }

  const pickAndInstall = async (): Promise<void> => {
    if (busy) return
    setBusy(true)
    try {
      const picked = await window.zhiliao.capabilityPreviewInstall()
      if (picked.canceled) return
      const preview = picked.preview
      if (!preview || !preview.ok) {
        onNote(picked.error ?? preview?.error ?? '无法识别这个目录')
        return
      }
      const skillNames = preview.skills.filter((skill) => skill.ok).map((skill) => skill.name)
      const serverNames = preview.mcpServers.map((server) => server.name)
      const lines = [
        `安装 ${preview.kind === 'agent-plugin' ? 'Agent Plugin' : 'Agent Skill'}「${preview.name ?? ''}」${
          preview.version ? ` v${preview.version}` : ''
        }？`,
        `Skills：${skillNames.join('、') || '无'}`,
        `MCP Server：${serverNames.join('、') || '无'}`,
        ...(preview.documentProviders?.length
          ? [
              `文稿格式：${preview.documentProviders
                .map((provider) => `${provider.name}（${provider.extensions.join(' ')}）`)
                .join('、')}；启用能力包后由 document_read / document_edit 自动路由`
            ]
          : []),
        ...(preview.conflicts.length ? [`将跳过：${preview.conflicts.join('；')}`] : []),
        ...(preview.hooksPresent
          ? ['hooks.json：默认不执行；安装后可逐项授权受控子集（SessionStart / PostToolUse 只读上下文）。']
          : []),
        `声明需求（提示与审计，不是系统级沙箱）：${preview.requirements.join('、') || '无'}`,
        ...(preview.unsupported.filter((item) => item !== 'hooks').length
          ? [`不支持：${preview.unsupported.filter((item) => item !== 'hooks').join('、')}`]
          : []),
        '安装后默认停用；启用不会绕过工具确认，MCP 进程仍以当前用户权限运行。'
      ]
      if (!window.confirm(lines.join('\n'))) return
      const res = await window.zhiliao.capabilityInstall(picked.path ?? '')
      if (!res.ok) {
        onNote(res.error ?? '安装失败')
        return
      }
      onNote(
        `已安装「${res.record?.name ?? ''}」，默认停用；启用后才会对后续任务生效${
          res.skipped?.length ? `；跳过 ${res.skipped.length} 项` : ''
        }`
      )
      refresh()
    } catch (err) {
      onNote(err instanceof Error ? err.message : String(err))
    } finally {
      setBusy(false)
    }
  }

  const toggle = async (item: CapabilityInstallRecord): Promise<void> => {
    const res = await window.zhiliao.capabilitySetInstallEnabled(item.id, !item.enabled)
    if (!res.ok) onNote(res.error ?? '操作失败')
    refresh()
  }

  const upgrade = async (item: CapabilityInstallRecord): Promise<void> => {
    const res = await window.zhiliao.capabilityUpgradeInstall(item.id)
    if (!res.ok) {
      onNote(res.error ?? '升级失败')
      return
    }
    onNote(`已更新「${res.record?.name ?? item.name}」${res.record?.version ? ` v${res.record.version}` : ''}`)
    refresh()
  }

  const uninstall = async (item: CapabilityInstallRecord): Promise<void> => {
    if (
      !window.confirm(
        `卸载「${item.name}」？安装副本与写入的 MCP 配置会被移除；插件数据目录默认保留。`
      )
    ) {
      return
    }
    const res = await window.zhiliao.capabilityUninstall(item.id)
    if (!res.ok) {
      onNote(res.error ?? '卸载失败')
      return
    }
    onNote(`已卸载「${item.name}」`)
    refresh()
  }

  return (
    <section className="sec">
      <h2>能力安装</h2>
      <div className="row">
        <div className="row-main">
          <div className="row-label">Agent Plugins / Agent Skills</div>
          <div className="row-desc">
            从本地目录安装可移植能力包；先预览再安装，默认停用。支持 Skills 与 MCP；hooks 只支持
            SessionStart / PostToolUse 的只读上下文，且必须在下面逐项授权后才会在独立子进程里运行。
            外部 MCP / hook 仍以当前用户权限运行，声明权限不是系统级沙箱。也可以把本机目录路径
            直接告诉知了，让它预览并安装；装完仍在这里自己启用或停用。
          </div>
        </div>
        <button className="btn btn--ghost btn--sm" disabled={busy} onClick={() => void pickAndInstall()}>
          安装目录…
        </button>
        <button className="btn btn--ghost btn--sm" onClick={() => void refreshHealth()}>
          重新检查
        </button>
      </div>
      {items.length === 0 ? (
        <div className="row">
          <div className="row-main">
            <div className="row-desc">还没有安装任何 Agent Plugin 或 Agent Skill。</div>
          </div>
        </div>
      ) : (
        items.map((item) => (
          <div className="row" key={item.id}>
            <div className="row-main">
              <div className="row-label">
                {item.name}
                {item.version ? ` · v${item.version}` : ''} · {item.enabled ? '已启用' : '已停用'} ·{' '}
                {HEALTH_LABEL[item.health] ?? item.health}
              </div>
              <div className="row-desc">
                {item.kind === 'agent-plugin' ? 'Agent Plugin' : 'Agent Skill'}
                {item.skills.length
                  ? ` · Skills：${item.skills.map((skill) => skill.name).join('、')}`
                  : ''}
                {item.mcpServers.length ? ` · MCP：${item.mcpServers.join('、')}` : ''}
                {hookViews.some((hook) => hook.installId === item.id)
                  ? ` · hooks ${hookViews.filter((hook) => hook.installId === item.id).length} 个（逐项授权）`
                  : ''}
                {item.requirements.length ? ` · 声明需求：${item.requirements.join('、')}` : ''}
                {item.enabled
                  ? ` · 已记录授权：${item.grantedPermissions.join('、') || '无'}`
                  : ' · 尚未授权（启用后才记录）'}
                {item.enabledAgentIds?.length
                  ? ` · 启用范围：仅 ${item.enabledAgentIds
                      .map((id) => agents.find((agent) => agent.id === id)?.name ?? id)
                      .join('、')}`
                  : ' · 启用范围：所有身份'}
                {item.healthIssues?.length
                  ? ` · ${item.healthIssues.join('；')}`
                  : item.lastError
                    ? ` · ${item.lastError}`
                    : ''}
              </div>
              <details>
                <summary className="row-desc">按身份启用</summary>
                <div className="row-desc">
                  不选 = 所有身份；选中时只对这些身份的新任务生效。按住 ⌘ 可多选。
                </div>
                <select
                  multiple
                  size={Math.min(4, Math.max(1, agents.length))}
                  value={item.enabledAgentIds ?? []}
                  onChange={(event) => {
                    const selected = Array.from(event.target.options)
                      .filter((option) => option.selected)
                      .map((option) => option.value)
                    void setScope(item, selected.length ? selected : null)
                  }}
                >
                  {agents.map((agent) => (
                    <option key={agent.id} value={agent.id}>
                      {agent.name}（{agent.id}）
                    </option>
                  ))}
                </select>
              </details>
              {hookViews.some((hook) => hook.installId === item.id) && (
                <details>
                  <summary className="row-desc">
                    hooks（{hookViews.filter((hook) => hook.installId === item.id).length}）· 逐项授权
                  </summary>
                  <div className="row-desc">
                    {hookViews
                      .filter((hook) => hook.installId === item.id)
                      .map((hook) => (
                        <label key={hook.hookId} style={{ display: 'block' }}>
                          <input
                            type="checkbox"
                            checked={hook.approved}
                            disabled={!hook.supported}
                            onChange={(event) =>
                              void setHookApproval(item.id, hook, event.target.checked)
                            }
                          />{' '}
                          {hook.event} · {hook.command} {hook.args.join(' ')}
                          {hook.supported
                            ? hook.approved
                              ? ' · 已授权（独立子进程）'
                              : ' · 未授权，不运行'
                            : ` · 不支持：${hook.reason ?? ''}`}
                        </label>
                      ))}
                  </div>
                </details>
              )}
            </div>
            <button className="btn btn--ghost btn--sm" onClick={() => void toggle(item)}>
              {item.enabled ? '停用' : '启用'}
            </button>
            <button className="btn btn--ghost btn--sm" onClick={() => void upgrade(item)}>
              重新安装
            </button>
            <button className="btn btn--ghost btn--sm" onClick={() => void uninstall(item)}>
              卸载
            </button>
          </div>
        ))
      )}
    </section>
  )
}
