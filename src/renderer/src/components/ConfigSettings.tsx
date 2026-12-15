import { useCallback, useEffect, useState } from 'react'
import type {
  ConfigInfo,
  GlobalConfig,
  IdentityConfig,
  ModelRoleKey,
  ProviderKeyStatus
} from '../../../shared/config'
import { ProviderWizard } from './ProviderWizard'

const MODEL_ROLE_LABELS: Array<{ key: ModelRoleKey; label: string; desc: string }> = [
  { key: 'chat', label: '普通问答', desc: '划词、截图问答等快速请求' },
  { key: 'agent', label: 'Agent 主模型', desc: '执行多步任务时使用的模型' },
  { key: 'plan', label: '规划首轮', desc: '留空跟随默认（旧版 planModel 或 Agent 主模型）' },
  { key: 'summary', label: '上下文摘要', desc: '压缩长对话时使用，留空跟随 Agent' },
  { key: 'review', label: '复核', desc: '子代理复核任务时使用，留空跟随 Agent' },
  { key: 'judge', label: '判断模型（Jev）', desc: '判断「做完了吗 / 还在加载吗」' },
  { key: 'asr', label: '语音识别', desc: '转写语音提问（选供应商）' },
  { key: 'tts', label: '语音合成', desc: '朗读回答（选供应商）' },
  { key: 'search', label: '联网搜索', desc: 'web_search 使用的供应商' },
  { key: 'fetch', label: '网页抓取', desc: 'web_fetch 使用的供应商' }
]

const MODEL_ROLE_KEYS = new Set<ModelRoleKey>([
  'chat',
  'agent',
  'plan',
  'summary',
  'review',
  'judge'
])

function keyRefLabel(status: ProviderKeyStatus): string {
  if (!status.requiresKey) return '本地/免认证服务，无需 API Key'
  switch (status.managedBy) {
    case 'main':
      return '使用「基础」页的 DeepSeek API Key'
    case 'jev':
      return '使用 Jev API Key'
    case 'env':
      return `使用环境变量 ${status.apiKeyRef.slice(4)}`
    case 'provider':
      return status.hasKey ? '已保存专属 Key' : '未设置专属 Key'
    case 'inline':
      return '使用 config.json 里的 apiKey'
    default:
      return status.hasKey ? '已设置' : '未设置'
  }
}

export function ConfigSettings({ onNote }: { onNote: (text: string) => void }) {
  const [info, setInfo] = useState<ConfigInfo | null>(null)
  const [identity, setIdentity] = useState<IdentityConfig | null>(null)
  const [jsonText, setJsonText] = useState('')
  const [jsonError, setJsonError] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)
  const [keyInputs, setKeyInputs] = useState<Record<string, string>>({})

  const refresh = useCallback(async (keepForm = false) => {
    const next = await window.zhiliao.configInfo()
    setInfo(next)
    setJsonText(JSON.stringify(next.config, null, 2))
    setJsonError(null)
    if (!keepForm) setIdentity(next.config.identity)
    return next
  }, [])

  useEffect(() => {
    void refresh()
  }, [refresh])

  const applyInfo = (next: ConfigInfo): void => {
    setInfo(next)
    setIdentity(next.config.identity)
    setJsonText(JSON.stringify(next.config, null, 2))
    setJsonError(null)
  }

  const saveRole = async (role: ModelRoleKey, value: string): Promise<void> => {
    setSaving(true)
    try {
      const res = await window.zhiliao.saveConfig({ models: { roles: { [role]: value } } })
      if (!res.ok) {
        onNote(res.error ?? '保存失败')
        return
      }
      const next = await refresh(true)
      setInfo(next)
      onNote('模型角色已更新')
    } finally {
      setSaving(false)
    }
  }

  const saveIdentity = async (): Promise<void> => {
    if (!identity) return
    setSaving(true)
    try {
      const res = await window.zhiliao.saveConfig({ identity })
      if (!res.ok) {
        onNote(res.error ?? '保存失败')
        return
      }
      const next = await refresh(true)
      setInfo(next)
      onNote('身份设置已保存')
    } finally {
      setSaving(false)
    }
  }

  const saveJson = async (): Promise<void> => {
    let parsed: GlobalConfig
    try {
      parsed = JSON.parse(jsonText) as GlobalConfig
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err)
      setJsonError(`JSON 格式不对：${message}`)
      return
    }
    setSaving(true)
    try {
      const res = await window.zhiliao.saveConfig(parsed)
      if (!res.ok) {
        setJsonError(res.error ?? '保存失败')
        return
      }
      const next = await refresh()
      setInfo(next)
      onNote('配置已保存并生效')
    } finally {
      setSaving(false)
    }
  }

  const reset = async (): Promise<void> => {
    if (!window.confirm('恢复默认配置？会覆盖 config.json（包括其中的 apiKey）；设置页里保存的主 Key / Jev Key 不受影响。')) return
    setSaving(true)
    try {
      const next = await window.zhiliao.resetConfig()
      applyInfo(next)
      onNote('已恢复默认配置')
    } finally {
      setSaving(false)
    }
  }

  const saveProviderKey = async (providerId: string): Promise<void> => {
    const key = (keyInputs[providerId] ?? '').trim()
    if (!key) {
      onNote('先粘贴一个 Key')
      return
    }
    const res = await window.zhiliao.setProviderKey(providerId, key)
    if (!res.ok) {
      onNote(res.error ?? '保存失败')
      return
    }
    setKeyInputs((cur) => ({ ...cur, [providerId]: '' }))
    await refresh(true)
    onNote('供应商专属 Key 已保存')
  }

  const openFile = async (): Promise<void> => {
    const res = await window.zhiliao.openConfigFile()
    if (!res.ok) onNote(res.error ?? '打开配置文件失败')
    else onNote('已打开配置文件，改完保存后点「重新读取」')
  }

  if (!info || !identity) {
    return (
      <section className="sec" data-page="config">
        <h2>模型与配置</h2>
        <p className="row-desc">载入中…</p>
      </section>
    )
  }

  const modelOptions = info.options.filter((o) => o.model)
  const providerOptions = Object.entries(info.config.models.providers).map(([id, p]) => ({
    id,
    label: p.name ?? id
  }))
  const roleValue = (role: ModelRoleKey): string => info.config.models.roles[role] ?? ''

  return (
    <>
      <section className="sec" data-page="config">
        <h2>本地配置文件</h2>
        <p className="row-desc">
          所有可替换项都在这一个文件里：供应商、模型清单、模型角色、API Key、身份提示词、工具和运行参数。
          默认配置就是当前版本的行为；应用首次启动会自动生成这份完整文件，已有 API Key 不需要重新填写。
        </p>
        <div className="config-file-box">
          <code className="code config-path">{info.path}</code>
          <div className="row-actions">
            <button className="btn btn--primary btn--sm" onClick={() => void openFile()}>
              打开配置文件
            </button>
            <button className="btn btn--ghost btn--sm" onClick={() => void refresh()}>
              重新读取
            </button>
          </div>
        </div>
      </section>

      <ProviderWizard
        config={info.config}
        providerKeys={info.providerKeys}
        onNote={onNote}
        onRefresh={async () => {
          await refresh(true)
        }}
      />

      <section className="sec" data-page="config">
        <h2>模型角色</h2>
        <p className="row-desc">
          每个角色都可以单独换成任意供应商的模型。留空会跟随默认：Agent 跟随问答，规划 / 摘要 / 复核跟随 Agent。
          默认配置就是当前版本的行为，不改也能照常使用。
        </p>
        {MODEL_ROLE_LABELS.map(({ key, label, desc }) => (
          <div className="row" key={key}>
            <div className="row-main">
              <div className="row-label">{label}</div>
              <div className="row-desc">{desc}</div>
            </div>
            <select
              className="select config-role-select"
              value={roleValue(key)}
              disabled={saving}
              onChange={(e) => void saveRole(key, e.target.value)}
            >
              <option value="">跟随默认</option>
              {MODEL_ROLE_KEYS.has(key)
                ? modelOptions.map((o) => (
                    <option key={`${o.provider}/${o.model}`} value={`${o.provider}/${o.model}`}>
                      {o.label}
                    </option>
                  ))
                : providerOptions.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.label}
                    </option>
                  ))}
            </select>
          </div>
        ))}
      </section>

      <section className="sec" data-page="config">
        <h2>供应商密钥</h2>
        <p className="row-desc">
          可以直接在 config.json 的供应商配置里写 <code className="code">apiKey</code>；
          也可以保存在这里（加密存在本机，不写进 config.json）。自定义供应商默认使用自己的专属 Key。
        </p>
        {info.providerKeys.map((status) => {
          const provider = info.config.models.providers[status.provider]
          return (
            <div className="row" key={status.provider}>
              <div className="row-main">
                <div className="row-label">
                  {provider?.name ?? status.provider}
                  <span className={`pill ${!status.requiresKey || status.hasKey ? 'pill--ok' : 'pill--warn'}`}>
                    {!status.requiresKey ? '无需 Key' : status.hasKey ? '已设置' : '未设置'}
                  </span>
                </div>
                <div className="row-desc">
                  {keyRefLabel(status)} · {status.apiKeyRef}
                </div>
              </div>
              {status.managedBy === 'provider' && (
                <div className="row-actions">
                  <input
                    className="input"
                    type="password"
                    placeholder="粘贴 Key"
                    value={keyInputs[status.provider] ?? ''}
                    onChange={(e) =>
                      setKeyInputs((cur) => ({ ...cur, [status.provider]: e.target.value }))
                    }
                  />
                  <button
                    className="btn btn--ghost btn--sm"
                    onClick={() => void saveProviderKey(status.provider)}
                  >
                    保存
                  </button>
                </div>
              )}
            </div>
          )
        })}
      </section>

      <section className="sec" data-page="config">
        <h2>身份与提示词</h2>
        <p className="row-desc">
          支持占位符 <code className="code">{'{{name}}'}</code>{' '}
          <code className="code">{'{{userName}}'}</code>{' '}
          <code className="code">{'{{platform}}'}</code>。留空会使用内置提示词；不改就是当前默认文案。
        </p>
        <div className="config-grid">
          <label>
            助手名称
            <input
              className="input"
              value={identity.name}
              onChange={(e) => setIdentity({ ...identity, name: e.target.value })}
            />
          </label>
          <label>
            用户称呼
            <input
              className="input"
              value={identity.userName}
              onChange={(e) => setIdentity({ ...identity, userName: e.target.value })}
            />
          </label>
          <label>
            平台
            <input
              className="input"
              value={identity.platform}
              onChange={(e) => setIdentity({ ...identity, platform: e.target.value })}
            />
          </label>
        </div>
        <label className="config-field">
          额外指令（追加到身份和基础提示后）
          <textarea
            className="input config-textarea"
            value={identity.extraInstructions}
            onChange={(e) => setIdentity({ ...identity, extraInstructions: e.target.value })}
          />
        </label>
        <label className="config-field">
          Agent 身份提示
          <textarea
            className="input config-textarea config-textarea--tall"
            value={identity.agentPrompt}
            onChange={(e) => setIdentity({ ...identity, agentPrompt: e.target.value })}
          />
        </label>
        <label className="config-field">
          普通问答基础提示
          <textarea
            className="input config-textarea config-textarea--tall"
            value={identity.basePrompt}
            onChange={(e) => setIdentity({ ...identity, basePrompt: e.target.value })}
          />
        </label>
        <div className="row-actions">
          <button className="btn btn--primary btn--sm" disabled={saving} onClick={() => void saveIdentity()}>
            保存身份设置
          </button>
        </div>
      </section>

      <section className="sec" data-page="config">
        <h2>高级配置（JSON）</h2>
        <p className="row-desc">
          这里就是本地 config.json 的完整内容：可以改供应商（baseUrl / apiKey / 模型清单 / 接口路径 / 请求头）、
          模型角色、身份提示词、工具（禁用、覆盖、自定义命令工具）和运行时参数。保存前会校验，改错不会生效；
          保存 JSON 会把整份配置写入 config.json。也可以点「打开配置文件」直接用编辑器改，改完点「重新读取」。
        </p>
        <textarea
          className="input config-json"
          spellCheck={false}
          value={jsonText}
          onChange={(e) => {
            setJsonText(e.target.value)
            setJsonError(null)
          }}
        />
        {jsonError && <div className="config-error">{jsonError}</div>}
        <div className="row-actions">
          <button className="btn btn--primary btn--sm" disabled={saving} onClick={() => void saveJson()}>
            保存 JSON
          </button>
          <button className="btn btn--ghost btn--sm" disabled={saving} onClick={() => void reset()}>
            恢复默认
          </button>
        </div>
      </section>
    </>
  )
}
