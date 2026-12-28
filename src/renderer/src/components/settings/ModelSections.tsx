import { useCallback, useEffect, useRef, useState } from 'react'
import type { Settings } from '../../../../shared/types'
import type {
  ConfigInfo,
  GlobalConfig,
  IdentityConfig,
  ModelRoleKey,
  ProviderConfig,
  ProviderKeyStatus,
  ConnectionCatalogStatus
} from '../../../../shared/config'
import { PROVIDER_PRESETS, getProviderPreset } from '../../../../shared/providerPresets'
import type { SettingsSectionId } from '../../../../shared/settings-registry'
import { ProviderWizard } from '../ProviderWizard'
import { Toggle } from './controls'

const MODEL_ROLE_LABELS: Array<{ key: ModelRoleKey; label: string; desc: string }> = [
  { key: 'chat', label: '普通问答', desc: '划词、截图问答等快速请求' },
  { key: 'agent', label: 'Agent 主模型', desc: '执行多步任务时使用的模型' },
  { key: 'plan', label: '规划首轮', desc: '留空跟随默认（旧版 planModel 或 Agent 主模型）' },
  { key: 'summary', label: '上下文摘要', desc: '压缩长对话时使用，留空跟随 Agent' },
  { key: 'review', label: '复核', desc: '子代理复核任务时使用，留空跟随 Agent' },
  { key: 'judge', label: '判断模型（Jev）', desc: '判断「做完了吗 / 还在加载吗」' },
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
      return '使用「模型与密钥」页的 DeepSeek API Key'
    case 'jev':
      return '使用 Jev API Key'
    case 'env':
      return `使用环境变量 ${status.apiKeyRef.slice(4)}`
    case 'provider':
      return status.hasKey ? '已保存专属 Key' : '未设置专属 Key'
    case 'inline':
      return '使用 routerplus Connection Catalog 里的 api_key'
    case 'catalog':
      return status.hasKey ? '已填 routerplus Connection Catalog 的 api_key' : 'routerplus Connection Catalog 里还没填 api_key'
    default:
      return status.hasKey ? '已设置' : '未设置'
  }
}

/** 能不能用 ProviderWizard 的表单安全地编辑这个供应商（而不是退回 JSON） */
function canStructuredEdit(provider: ProviderConfig): boolean {
  if (!provider.routerplus) return true
  const rp = provider.routerplus
  if (typeof rp.provider !== 'string') return false
  const preset = getProviderPreset(rp.provider)
  if (!preset?.routerplus) return false
  // 实时语音 / 转写 / 嵌入等专用 connection 有各自的设置页，不走对话模型向导
  if (!provider.models.length) return false
  if (rp.endpoint) {
    const endpoint = preset.routerplus.endpoints.find((e) => e.id === rp.endpoint)
    if (!endpoint || endpoint.family !== 'chat') return false
  }
  return true
}

/** 模型与密钥：DeepSeek Key、配置、供应商、模型角色与高级 JSON。 */
export function ModelKeysSettings({
  onNote,
  settings,
  patch
}: {
  onNote: (text: string) => void
  settings: Settings
  patch: (p: Partial<Settings>) => Promise<void> | void
}) {
  const [keyInput, setKeyInput] = useState('')
  const [hasKey, setHasKey] = useState(false)
  const [testing, setTesting] = useState(false)
  const [info, setInfo] = useState<ConfigInfo | null>(null)
  const [jsonText, setJsonText] = useState('')
  const [jsonError, setJsonError] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)
  const [keyInputs, setKeyInputs] = useState<Record<string, string>>({})
  const [providerEdit, setProviderEdit] = useState<{ providerId: string; nonce: number } | null>(null)
  const setAgent = (p: Partial<Settings['agent']>): void => {
    void patch({ agent: { ...settings.agent, ...p } })
  }

  const refreshConfig = useCallback(async (): Promise<ConfigInfo | null> => {
    const next = await window.zhiliao.configInfo()
    setInfo(next)
    setJsonText(JSON.stringify(next.config, null, 2))
    setJsonError(null)
    return next
  }, [])

  useEffect(() => {
    void window.zhiliao.hasApiKey().then(setHasKey).catch(() => undefined)
    void refreshConfig().catch(() => undefined)
  }, [refreshConfig])

  const loadConnectionCatalogTemplate = async (): Promise<void> => {
    setSaving(true)
    try {
      const res = await window.zhiliao.syncConnectionCatalogTemplate()
      if (!res.ok) {
        onNote(res.error ?? '加载常用模型 API 模板失败')
        return
      }
      await refreshConfig()
      onNote(
        res.added
          ? `已从 routerplus 内置模板追加 ${res.added} 条常用模型 API`
          : 'routerplus 内置的常用模型 API 都已经在 Connection Catalog 里了'
      )
    } finally {
      setSaving(false)
    }
  }

  const saveKey = async (): Promise<void> => {
    const key = keyInput.trim()
    if (!key) {
      onNote('先粘贴一个 Key')
      return
    }
    const res = await window.zhiliao.setApiKey(key)
    setHasKey(res.hasKey)
    setKeyInput('')
    onNote('主模型 Key 已保存')
  }

  const testKey = async (): Promise<void> => {
    setTesting(true)
    try {
      const res = await window.zhiliao.testKey()
      onNote(res.ok ? '连通了，可以开始问' : `没通：${res.error ?? '未知错误'}`)
    } finally {
      setTesting(false)
    }
  }

  const openFile = async (): Promise<void> => {
    const res = await window.zhiliao.openConfigFile()
    if (!res.ok) onNote(res.error ?? '打开配置文件失败')
    else onNote('已打开配置文件，改完保存后点「重新读取」')
  }

  const saveRole = async (role: ModelRoleKey, value: string): Promise<void> => {
    setSaving(true)
    try {
      const res = await window.zhiliao.saveConfig({ models: { roles: { [role]: value } } })
      if (!res.ok) {
        onNote(res.error ?? '保存失败')
        return
      }
      await refreshConfig()
      onNote('模型角色已更新')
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
      await refreshConfig()
      onNote('配置已保存并生效')
    } finally {
      setSaving(false)
    }
  }

  const reset = async (): Promise<void> => {
    if (
      !window.confirm(
        '恢复默认配置？会覆盖 config.json（包括其中的 apiKey）；设置页里保存的主 Key / Jev Key 不受影响。'
      )
    ) {
      return
    }
    setSaving(true)
    try {
      const next = await window.zhiliao.resetConfig()
      setInfo(next)
      setJsonText(JSON.stringify(next.config, null, 2))
      setJsonError(null)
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
    await refreshConfig()
    onNote('供应商专属 Key 已保存')
  }

  const modelOptions = info?.options.filter((o) => o.model) ?? []
  const providerOptions = info
    ? Object.entries(info.config.models.providers).map(([id, p]) => ({
        id,
        label: p.name ?? id
      }))
    : []
  const roleValue = (role: ModelRoleKey): string => info?.config.models.roles[role] ?? ''

  return (
    <>
      <section className="sec">
        <h2>DeepSeek API Key</h2>
        <div className="row">
          <div className="row-main">
            <div className="row-label">
              DeepSeek API Key
              <span className={`pill ${hasKey ? 'pill--ok' : 'pill--warn'}`}>
                {hasKey ? '已保存' : '未设置'}
              </span>
            </div>
            <div className="row-desc">
              使用 DeepSeek 的默认模型时，粘贴 DeepSeek 控制台生成的 Key。
            </div>
          </div>
        </div>
        <div className="key-row">
          <input
            className="input"
            data-highlight="api-key"
            type="password"
            placeholder={hasKey ? '已保存，粘贴新的可以覆盖' : 'sk-…'}
            value={keyInput}
            onChange={(e) => setKeyInput(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') void saveKey()
            }}
          />
          <button className="btn btn--primary" onClick={() => void saveKey()}>
            保存
          </button>
          <button className="btn btn--ghost" disabled={testing} onClick={() => void testKey()}>
            {testing ? '测试中…' : '测试连通'}
          </button>
        </div>
        <div className="row row--flat">
          <div className="row-main">
            <div className="row-label">默认模型</div>
            <div className="row-desc">
              deepseek-flash · 1M 上下文 · 能看图 · 默认关闭深度思考（更快）。可在下面按角色替换
            </div>
          </div>
          <code className="code">deepseek-flash</code>
        </div>
      </section>

      <details className="sec set-advanced">
        <summary>规划、摘要和复核模型（高级）</summary>
        <p className="row-desc">留空使用默认模型；执行轮始终用默认模型。</p>
        <div className="row">
          <div className="row-main">
            <div className="row-label">规划模型</div>
            <div className="row-desc">首轮规划 / 后续规划使用；留空跟随默认</div>
          </div>
          <input
            className="input input--mini"
            placeholder="默认"
            value={settings.agent.planModel}
            onChange={(e) => setAgent({ planModel: e.target.value })}
          />
        </div>
        <div className="row">
          <div className="row-main">
            <div className="row-label">摘要模型</div>
            <div className="row-desc">上下文压缩 / 摘要使用；留空跟随 Agent</div>
          </div>
          <input
            className="input input--mini"
            placeholder="默认"
            value={settings.agent.summaryModel}
            onChange={(e) => setAgent({ summaryModel: e.target.value })}
          />
        </div>
        <div className="row">
          <div className="row-main">
            <div className="row-label">复核模型</div>
            <div className="row-desc">子代理复核 / 任务验证使用；留空跟随 Agent</div>
          </div>
          <input
            className="input input--mini"
            placeholder="默认"
            value={settings.agent.reviewModel}
            onChange={(e) => setAgent({ reviewModel: e.target.value })}
          />
        </div>
      </details>

      {!info ? (
        <section className="sec">
          <p className="row-desc">正在读取本地配置…</p>
        </section>
      ) : (
        <>
          <ProviderWizard
            config={info.config}
            providerKeys={info.providerKeys}
            editRequest={providerEdit}
            onNote={onNote}
            onRefresh={async () => {
              await refreshConfig()
            }}
          />

          <section className="sec">
            <h2>已配置的供应商</h2>
            <p className="row-desc">
              用表单改名称、连接地址、Key 和模型清单，不用编辑 JSON。实时语音等专用连接请到各自页面设置。
            </p>
            {Object.entries(info.config.models.providers).map(([id, provider]) => {
              const usedBy = Object.entries(info.config.models.roles)
                .filter(([, value]) => typeof value === 'string' && (value === id || value.startsWith(`${id}/`)))
                .map(([role]) => role)
              const editable = canStructuredEdit(provider)
              return (
                <div className="row" key={id}>
                  <div className="row-main">
                    <div className="row-label">
                      {provider.name ?? id} <code className="code">{id}</code>
                    </div>
                    <div className="row-desc">
                      {provider.models.length} 个模型
                      {usedBy.length ? ` · 用于 ${usedBy.join(' / ')}` : ''}
                      {provider.routerplus
                        ? ' · routerplus 连接'
                        : provider.baseUrl
                          ? ` · ${provider.baseUrl}`
                          : ''}
                    </div>
                  </div>
                  <button
                    className="btn btn--ghost btn--sm"
                    disabled={!editable}
                    title={
                      editable
                        ? '用表单编辑这个供应商'
                        : '这个连接比较特殊，请到对应功能页或高级配置（JSON）里编辑'
                    }
                    onClick={() =>
                      setProviderEdit({ providerId: id, nonce: Date.now() + Math.random() })
                    }
                  >
                    编辑
                  </button>
                </div>
              )
            })}
          </section>

          <details className="sec set-advanced">
            <summary>本地配置文件与模板（高级）</summary>
            <p className="row-desc">
              这里保存知了自己的配置：模型角色（选 Connection Catalog 的 id 和模型）、模型清单 /
              能力 / 价格 / 思考参数、身份提示词、工具和运行参数。
              模型 API 的 URL 与 Key 由 routerplus 的 Connection Catalog 管理。
              一般不需要打开文件：上面的表单已经覆盖了日常的供应商、模型和密钥设置。
            </p>
            <div className="config-file-box">
              <code className="code config-path">{info.path}</code>
              <div className="row-actions">
                <button className="btn btn--primary btn--sm" onClick={() => void openFile()}>
                  打开配置文件
                </button>
                <button className="btn btn--ghost btn--sm" onClick={() => void refreshConfig()}>
                  重新读取
                </button>
              </div>
            </div>
            <p className="row-desc">
              {info.connectionCatalog.active
                ? `routerplus Connection Catalog 已加载：${info.connectionCatalog.path}（${info.connectionCatalog.count} 条 connection）。它提供模型 API 的 URL 与 Key；这里的 config.json 只选模型和模型参数。`
                : info.connectionCatalog.exists
                  ? `routerplus Connection Catalog（${info.connectionCatalog.path}）无效：${
                      info.connectionCatalog.error ?? '未知错误'
                    }。当前没有可用的模型 API 配置。`
                  : `还没找到 routerplus Connection Catalog：${info.connectionCatalog.path}。可在「添加供应商 / 模型」里配置，或加载 routerplus 内置的常用模型 API 模板。`}
            </p>
            <div className="row-actions">
              <button
                className="btn btn--ghost btn--sm"
                disabled={saving}
                onClick={() => void loadConnectionCatalogTemplate()}
              >
                加载 routerplus 常用模型 API 模板
              </button>
            </div>
          </details>

          <section className="sec">
            <h2>模型角色</h2>
            <p className="row-desc">
              每个角色都可以单独换成任意供应商的模型。留空会跟随默认：Agent 跟随问答，规划 / 摘要 /
              复核跟随 Agent。默认配置就是当前版本的行为，不改也能照常使用。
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

          <section className="sec">
            <h2>供应商密钥</h2>
            <p className="row-desc">
              模型 API 的 Key 保存在 routerplus 的 Connection Catalog（默认
              <code className="code">~/.config/routerplus/config.json</code>）。这里可以给某条
              connection 填 / 换 Key；修改会写回 Connection Catalog，不是知了的 config.json。
            </p>
            {info.providerKeys.map((status) => {
              const provider = info.config.models.providers[status.provider]
              return (
                <div className="row" key={status.provider}>
                  <div className="row-main">
                    <div className="row-label">
                      {provider?.name ?? status.provider}
                      <span
                        className={`pill ${!status.requiresKey || status.hasKey ? 'pill--ok' : 'pill--warn'}`}
                      >
                        {!status.requiresKey ? '无需 Key' : status.hasKey ? '已设置' : '未设置'}
                      </span>
                    </div>
                    <div className="row-desc">
                      {keyRefLabel(status)}{status.apiKeyRef ? ` · ${status.apiKeyRef}` : ''}
                    </div>
                  </div>
                  {(status.managedBy === 'provider' || status.managedBy === 'catalog') && (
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

          <details className="set-advanced">
            <summary>高级：直接编辑 config.json（一般不需要）</summary>
            <p className="row-desc">
              日常改供应商、模型、密钥请用上面的表单。这里适合批量修改或调试：就是本地
              config.json 的完整内容，可以改供应商（routerplus 连接 / endpoint /
              params，或旧版 baseUrl / apiKey，以及模型清单和请求头）、模型角色、身份提示词、
              工具（禁用、覆盖、自定义命令工具）和运行时参数。
              保存前会校验，改错不会生效；保存 JSON 会把整份配置写入 config.json。
              共享 routerplus 连接单独存放在上面的共享文件里，不属于 config.json；保存这里不会改动共享文件。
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
              <button
                className="btn btn--primary btn--sm"
                disabled={saving}
                onClick={() => void saveJson()}
              >
                保存 JSON
              </button>
              <button
                className="btn btn--ghost btn--sm"
                disabled={saving}
                onClick={() => void reset()}
              >
                恢复默认
              </button>
            </div>
          </details>
        </>
      )}
    </>
  )
}

export function JevSettings({
  settings,
  patch,
  onNote,
  onNavigate
}: {
  settings: Settings
  patch: (p: Partial<Settings>) => Promise<void> | void
  onNote: (text: string) => void
  onNavigate?: (section: SettingsSectionId) => void
}) {
  const [jevKey, setJevKeyInput] = useState('')
  const [hasJev, setHasJev] = useState(false)
  const [testing, setTesting] = useState(false)
  const [info, setInfo] = useState<ConfigInfo | null>(null)
  const [providerId, setProviderId] = useState('typesafe')
  const [modelId, setModelId] = useState(settings.jevModel || 'jev-latest')
  const [judgeSaving, setJudgeSaving] = useState(false)
  const [providerKey, setProviderKeyInput] = useState('')
  const [quickProvider, setQuickProvider] = useState('')
  const initialized = useRef(false)

  const loadInfo = useCallback(
    async (init = false): Promise<void> => {
      const next = await window.zhiliao.configInfo()
      setInfo(next)
      if (init && !initialized.current) {
        initialized.current = true
        const ref =
          next.config.models.roles.judge || `typesafe/${settings.jevModel || 'jev-latest'}`
        const slash = ref.indexOf('/')
        const provider = slash >= 0 ? ref.slice(0, slash) : ref
        const model = slash >= 0 ? ref.slice(slash + 1) : ''
        setProviderId(provider || 'typesafe')
        setModelId(
          model ||
            (provider === 'typesafe'
              ? settings.jevModel || 'jev-latest'
              : next.config.models.providers[provider]?.models[0]?.id ?? '')
        )
      }
    },
    [settings.jevModel]
  )

  useEffect(() => {
    void window.zhiliao.hasJevKey().then(setHasJev).catch(() => undefined)
    void loadInfo(true).catch(() => undefined)
    const onFocus = (): void => {
      void loadInfo(false).catch(() => undefined)
    }
    window.addEventListener('focus', onFocus)
    return () => window.removeEventListener('focus', onFocus)
  }, [loadInfo])

  const saveJevKey = async (): Promise<void> => {
    const key = jevKey.trim()
    if (!key) {
      onNote('先粘贴 Jev 的 Key')
      return
    }
    const res = await window.zhiliao.setJevKey(key)
    setHasJev(res.hasKey)
    setJevKeyInput('')
    onNote('Jev Key 已保存')
  }

  const saveProviderKey = async (): Promise<void> => {
    const key = providerKey.trim()
    if (!key) {
      onNote('先粘贴一个 Key')
      return
    }
    const res = await window.zhiliao.setProviderKey(providerId, key)
    if (!res.ok) {
      onNote(res.error ?? '保存失败')
      return
    }
    setProviderKeyInput('')
    await loadInfo(false)
    onNote(`${info?.config.models.providers[providerId]?.name ?? providerId} 的 Key 已保存`)
  }

  const applyJudge = async (provider: string, model: string): Promise<void> => {
    const trimmed = model.trim()
    if (!trimmed) {
      onNote('先选择或填写判断模型')
      return
    }
    setJudgeSaving(true)
    try {
      const res = await window.zhiliao.saveConfig({
        models: { roles: { judge: `${provider}/${trimmed}` } }
      })
      if (!res.ok) {
        onNote(res.error ?? '保存失败')
        return
      }
      if (provider === 'typesafe') await patch({ jevModel: trimmed })
      await loadInfo(false)
      onNote(`判断模型已切换为 ${provider}/${trimmed}`)
    } finally {
      setJudgeSaving(false)
    }
  }

  const changeProvider = (nextProvider: string): void => {
    setProviderId(nextProvider)
    setProviderKeyInput('')
    const provider = info?.config.models.providers[nextProvider]
    const nextModel =
      nextProvider === 'typesafe'
        ? settings.jevModel || 'jev-latest'
        : provider?.models[0]?.id ?? ''
    setModelId(nextModel)
    if (nextModel) void applyJudge(nextProvider, nextModel)
  }

  const addPreset = async (): Promise<void> => {
    const preset = PROVIDER_PRESETS.find((p) => p.id === quickProvider)
    const firstModel = preset?.models[0]?.id
    if (!preset || !firstModel) {
      onNote('先选择一个提供商')
      return
    }
    const provider: ProviderConfig = {
      id: preset.id,
      name: preset.name,
      ...(preset.source === 'routerplus' && preset.routerplus
        ? {
            routerplus: {
              provider: preset.id,
              ...(preset.routerplus.defaultEndpoint
                ? { endpoint: preset.routerplus.defaultEndpoint }
                : {})
            }
          }
        : { baseUrl: preset.baseUrl }),
      apiKeyRef: `provider:${preset.id}`,
      auth: preset.auth ?? 'bearer',
      ...(preset.thinkingStyle ? { thinkingStyle: preset.thinkingStyle } : {}),
      ...(preset.reasoningEffort ? { reasoningEffort: preset.reasoningEffort } : {}),
      ...(preset.extraBody ? { extraBody: preset.extraBody } : {}),
      models: preset.models.map((m) => ({ ...m }))
    }
    setJudgeSaving(true)
    try {
      const res = await window.zhiliao.saveConfig({
        models: {
          providers: { [preset.id]: provider },
          roles: { judge: `${preset.id}/${firstModel}` }
        }
      })
      if (!res.ok) {
        onNote(res.error ?? '添加失败')
        return
      }
      setQuickProvider('')
      setProviderId(preset.id)
      setModelId(firstModel)
      await loadInfo(false)
      onNote(`已添加 ${preset.name}，并设为判断模型`)
    } finally {
      setJudgeSaving(false)
    }
  }

  const testJev = async (): Promise<void> => {
    setTesting(true)
    try {
      const r = await window.zhiliao.jevTest()
      onNote(
        r.ok
          ? `判断模型通了（这次用了 ${r.tokens ?? 0} 个 token）`
          : `判断模型没通：${r.error ?? '未知'}`
      )
    } finally {
      setTesting(false)
    }
  }

  const providers = info
    ? Object.values(info.config.models.providers).sort((a, b) => {
        if (a.id === 'typesafe') return -1
        if (b.id === 'typesafe') return 1
        return a.id.localeCompare(b.id)
      })
    : []
  const currentProvider = info?.config.models.providers[providerId]
  const currentStatus = info?.providerKeys.find((s) => s.provider === providerId)
  const availablePresets = info
    ? PROVIDER_PRESETS.filter(
        (p) => p.models.length > 0 && !info.config.models.providers[p.id]
      )
    : []

  return (
    <section className="sec">
      <h2>自动判断（Jev）</h2>
      <div className="row">
        <div className="row-main">
          <div className="row-label">
            用判断模型判断「做完了吗 / 界面状态」
            <span className={`pill ${settings.jevEnabled ? 'pill--ok' : 'pill--warn'}`}>
              {settings.jevEnabled ? '已开' : '关'}
            </span>
          </div>
          <div className="row-desc">
            TypeSafe Jev 用 System One 专用协议（只下判断、不生成文字）；也可以换成 DeepSeek、OpenAI、
            Claude、Gemini 等任意 Chat 模型，由模型只返回 JSON 判断。知了每轮把「界面元素 +
            已做动作」喂给它；CUA 和旧版快速桌面模式都会使用，开启后可用于减少主模型往返；官方 Jev 不支持图片输入。
          </div>
        </div>
        <Toggle value={settings.jevEnabled} onChange={(v) => void patch({ jevEnabled: v })} />
      </div>
      <div className="row">
        <div className="row-main">
          <div className="row-label">判断提供商</div>
          <div className="row-desc">
            TypeSafe Jev 走 System One 专用协议；其他提供商按 routerplus 解析出的协议调用，
            返回的判断 JSON 会解析成同一套结果。选择后会写入模型角色「判断模型（Jev）」。
          </div>
        </div>
        <select
          className="select"
          value={providerId}
          disabled={!info || judgeSaving}
          onChange={(e) => changeProvider(e.target.value)}
        >
          {providers.map((p) => (
            <option key={p.id} value={p.id}>
              {p.id === 'typesafe'
                ? 'TypeSafe Jev（专用协议）'
                : `${p.name ?? p.id}${p.id === 'deepseek' ? '（复用主 Key）' : ''}`}
            </option>
          ))}
        </select>
      </div>
      <div className="row">
        <div className="row-main">
          <div className="row-label">判断模型</div>
          <div className="row-desc">
            {providerId === 'typesafe'
              ? 'TypeSafe 的模型名，默认 jev-latest；改完按回车或离开输入框保存'
              : currentProvider?.models.length
                ? '从该供应商的模型清单里选择'
                : '该供应商没有声明模型，手动填写模型 id'}
          </div>
        </div>
        {providerId !== 'typesafe' && (currentProvider?.models.length ?? 0) > 0 ? (
          <select
            className="select"
            value={modelId}
            disabled={judgeSaving}
            onChange={(e) => {
              setModelId(e.target.value)
              void applyJudge(providerId, e.target.value)
            }}
          >
            {(currentProvider?.models ?? []).map((m) => (
              <option key={m.id} value={m.id}>
                {m.name ?? m.id}
              </option>
            ))}
          </select>
        ) : (
          <input
            className="input input--mini"
            value={modelId}
            disabled={judgeSaving}
            placeholder={providerId === 'typesafe' ? 'jev-latest' : '模型 id'}
            onChange={(e) => setModelId(e.target.value)}
            onBlur={() => {
              if (modelId.trim()) void applyJudge(providerId, modelId)
            }}
            onKeyDown={(e) => {
              if (e.key === 'Enter') void applyJudge(providerId, modelId)
            }}
          />
        )}
      </div>
      {providerId === 'typesafe' ? (
        <>
          <div className="key-row">
            <input
              className="input"
              type="password"
              placeholder={hasJev ? '已保存，粘贴新的可覆盖' : 'sk-…（typesafe.ai 控制台创建）'}
              value={jevKey}
              onChange={(e) => setJevKeyInput(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') void saveJevKey()
              }}
            />
            <button className="btn btn--primary" onClick={() => void saveJevKey()}>
              保存
            </button>
          </div>
          <div className="key-row">
            <input
              className="input"
              value={settings.jevBaseUrl}
              onChange={(e) => void patch({ jevBaseUrl: e.target.value })}
              placeholder="https://api.typesafe.ai"
            />
            <span className="row-desc" style={{ whiteSpace: 'nowrap' }}>
              官方端点
            </span>
          </div>
        </>
      ) : currentStatus?.managedBy === 'provider' ? (
        <div className="key-row">
          <input
            className="input"
            type="password"
            placeholder={
              currentStatus.hasKey ? '已保存，粘贴新的可覆盖' : '粘贴该供应商的 API Key'
            }
            value={providerKey}
            onChange={(e) => setProviderKeyInput(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') void saveProviderKey()
            }}
          />
          <button className="btn btn--primary" onClick={() => void saveProviderKey()}>
            保存
          </button>
        </div>
      ) : (
        <div className="row-desc">
          密钥来源：{currentStatus ? keyRefLabel(currentStatus) : '未找到该供应商的配置'}
          {currentStatus && !currentStatus.requiresKey ? '' : '。需要时可在「模型与密钥」里配置。'}
        </div>
      )}
      <div className="row">
        <div className="row-main">
          <div className="row-label">测试判断模型</div>
          <div className="row-desc">发一句简单判断给当前选中的提供商，确认 Key、端点与模型可用</div>
        </div>
        <div className="row-actions">
          <button className="btn btn--ghost" disabled={testing} onClick={() => void testJev()}>
            {testing ? '测试中…' : '测试'}
          </button>
          {providerId !== 'typesafe' && currentStatus?.managedBy === 'provider' && onNavigate ? (
            <button
              className="btn btn--ghost btn--sm"
              onClick={() => onNavigate('models/keys')}
            >
              去模型与密钥
            </button>
          ) : null}
        </div>
      </div>
      {availablePresets.length > 0 ? (
        <details className="set-advanced">
          <summary>添加更多判断提供商</summary>
          <p className="row-desc">
            从内置预设添加一个供应商（会写入 config.json 并设为判断模型），随后在上面填 Key。
            也可以到「模型与密钥」里添加自定义供应商。
          </p>
          <div className="key-row">
            <select
              className="select"
              value={quickProvider}
              onChange={(e) => setQuickProvider(e.target.value)}
            >
              <option value="">选择提供商…</option>
              {availablePresets.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name} · {p.description}
                </option>
              ))}
            </select>
            <button
              className="btn btn--primary btn--sm"
              disabled={!quickProvider || judgeSaving}
              onClick={() => void addPreset()}
            >
              添加并设为判断模型
            </button>
          </div>
        </details>
      ) : null}
    </section>
  )
}

/** 身份提示词：从旧「模型与配置」页拆出来，放到「使用方式与身份」的高级块。 */
export function IdentityPromptSettings({ onNote }: { onNote: (text: string) => void }) {
  const [identity, setIdentity] = useState<IdentityConfig | null>(null)
  const [saving, setSaving] = useState(false)

  const refresh = useCallback(async (): Promise<void> => {
    const next = await window.zhiliao.configInfo()
    setIdentity(next.config.identity)
  }, [])

  useEffect(() => {
    void refresh().catch(() => undefined)
  }, [refresh])

  const saveIdentity = async (): Promise<void> => {
    if (!identity) return
    setSaving(true)
    try {
      const res = await window.zhiliao.saveConfig({ identity })
      if (!res.ok) {
        onNote(res.error ?? '保存失败')
        return
      }
      await refresh()
      onNote('身份设置已保存')
    } finally {
      setSaving(false)
    }
  }

  if (!identity) {
    return (
      <section className="sec">
        <h2>身份提示词</h2>
        <p className="row-desc">正在读取身份设置…</p>
      </section>
    )
  }

  return (
    <details className="set-advanced">
      <summary>身份提示词（高级）</summary>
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
        <button
          className="btn btn--primary btn--sm"
          disabled={saving}
          onClick={() => void saveIdentity()}
        >
          保存身份设置
        </button>
      </div>
    </details>
  )
}
