import { useEffect, useMemo, useRef, useState } from 'react'
import type {
  GlobalConfig,
  ModelProfile,
  ProviderConfig,
  ProviderKeyStatus,
  RouterPlusConnectionConfig
} from '../../../shared/config'
import {
  PROVIDER_PRESETS,
  getProviderPreset,
  type ProviderPreset,
  type ProviderPresetModel
} from '../../../shared/providerPresets'

interface Props {
  config: GlobalConfig
  providerKeys: ProviderKeyStatus[]
  onNote: (text: string) => void
  onRefresh: () => Promise<void>
  /** 从「已配置的供应商」点编辑时传入；nonce 变化就打开该供应商的表单 */
  editRequest?: { providerId: string; nonce: number } | null
}

interface Candidate extends ProviderPresetModel {
  checked: boolean
  existing?: boolean
  source: 'existing' | 'preset' | 'remote' | 'custom'
}

interface WizardForm {
  id: string
  name: string
  baseUrl: string
  auth: 'bearer' | 'none'
  thinkingStyle: 'deepseek' | 'openai' | 'none'
  reasoningEffort: string
  keyUrl?: string
  source: 'routerplus' | 'legacy'
  endpoint: string
  params: Record<string, string>
}

type RoleTarget = 'chat+agent' | 'chat' | 'agent' | 'none'
type ProviderPatch = Omit<ProviderConfig, 'routerplus'> & {
  routerplus?: RouterPlusConnectionConfig | null
}

const ID_RE = /^[A-Za-z0-9][A-Za-z0-9_-]*$/

function toCandidate(model: ProviderPresetModel, patch: Partial<Candidate>): Candidate {
  return {
    ...model,
    checked: patch.checked ?? true,
    source: patch.source ?? 'custom',
    ...patch
  }
}

function profileFromCandidate(c: Candidate): ModelProfile {
  const profile: ModelProfile = {
    id: c.id,
    name: c.name || c.id,
    vision: c.vision === true,
    tools: c.tools !== false,
    thinking: c.thinking === true
  }
  if (c.contextWindow !== undefined) profile.contextWindow = c.contextWindow
  if (c.omitTemperature) profile.omitTemperature = true
  if (c.pricing) profile.pricing = c.pricing
  return profile
}

function candidateFromProfile(m: ModelProfile): Candidate {
  return {
    id: m.id,
    name: m.name,
    contextWindow: m.contextWindow,
    vision: m.vision,
    tools: m.tools,
    thinking: m.thinking,
    omitTemperature: m.omitTemperature,
    pricing: m.pricing,
    checked: true,
    existing: true,
    source: 'existing'
  }
}

function tagsFor(c: Candidate): string[] {
  const tags: string[] = []
  if (c.vision) tags.push('看图')
  if (c.thinking) tags.push('思考')
  if (c.tools === false) tags.push('无工具')
  if (c.omitTemperature) tags.push('不发温度')
  return tags
}

function candidatesFor(
  preset: ProviderPreset | undefined,
  existing: ProviderConfig | undefined
): Candidate[] {
  const map = new Map<string, Candidate>()
  for (const m of existing?.models ?? []) map.set(m.id, candidateFromProfile(m))
  const presetModels =
    preset?.models.length && preset.models.length > 0
      ? preset.models
      : (preset?.routerplus?.endpoints.find((e) => e.id === preset.routerplus?.defaultEndpoint)
          ?.exampleModels ?? []).map((id) => ({ id, name: id, tools: true, vision: false, thinking: false }))
  for (const m of presetModels) {
    if (!map.has(m.id)) map.set(m.id, toCandidate(m, { checked: true, source: 'preset' }))
  }
  return [...map.values()]
}

function compactParams(params: Record<string, string>): Record<string, string> {
  const out: Record<string, string> = {}
  for (const [key, value] of Object.entries(params)) {
    const trimmed = value.trim()
    if (trimmed) out[key] = trimmed
  }
  return out
}

function sameParams(a: Record<string, string> | undefined, b: Record<string, string> | undefined): boolean {
  const left = compactParams(a ?? {})
  const right = compactParams(b ?? {})
  const leftKeys = Object.keys(left)
  const rightKeys = Object.keys(right)
  return (
    leftKeys.length === rightKeys.length &&
    leftKeys.every((key) => right[key] !== undefined && left[key] === right[key])
  )
}

export function ProviderWizard({ config, providerKeys, onNote, onRefresh, editRequest }: Props) {
  const [show, setShow] = useState(false)
  const [showAllProviders, setShowAllProviders] = useState(false)
  const [presetId, setPresetId] = useState('')
  const [form, setForm] = useState<WizardForm | null>(null)
  const [candidates, setCandidates] = useState<Candidate[]>([])
  const [keyInput, setKeyInput] = useState('')
  const [keyStorage, setKeyStorage] = useState<'encrypted' | 'inline'>('encrypted')
  const [roleTarget, setRoleTarget] = useState<RoleTarget>('chat+agent')
  const [roleModel, setRoleModel] = useState('')
  const [customModel, setCustomModel] = useState('')
  const [filter, setFilter] = useState('')
  const [fetching, setFetching] = useState(false)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const appliedEditRef = useRef(0)

  const existing = form ? config.models.providers[form.id] : undefined
  const preset = presetId && presetId !== '__custom__' ? getProviderPreset(presetId) : undefined
  const keyStatus = form ? providerKeys.find((s) => s.provider === form.id) : undefined
  const existingHasKey = Boolean(existing?.apiKey?.trim()) || Boolean(keyStatus?.hasKey)
  const requiresKey = form ? form.source === 'routerplus' || form.auth !== 'none' : false
  const meta = preset?.routerplus
  // 「添加模型 / 供应商」只配对话模型；各 provider 的 realtime / tts / embeddings 等端点留给对应的功能页。
  const endpoints = meta?.endpoints.filter((endpoint) => endpoint.family === 'chat') ?? []
  const selectedEndpoint = endpoints.find((endpoint) => endpoint.id === form?.endpoint)
  const endpointParams = useMemo(
    () => (meta?.urlParams ?? []).filter((param) => selectedEndpoint?.params.includes(param.id)),
    [meta, selectedEndpoint]
  )

  const filtered = useMemo(() => {
    const q = filter.trim().toLowerCase()
    if (!q) return candidates
    return candidates.filter((c) => c.id.toLowerCase().includes(q) || (c.name ?? '').toLowerCase().includes(q))
  }, [candidates, filter])

  const selectedIds = useMemo(
    () => candidates.filter((c) => c.checked).map((c) => c.id),
    [candidates]
  )

  const visiblePresets = useMemo(
    () => PROVIDER_PRESETS.filter((p) => p.source === 'legacy' || p.routerplus?.chatCapable),
    []
  )

  const commonProviders = ['deepseek', 'openai', 'anthropic', 'gemini', 'qianwen', 'ollama']
    .map((id) => visiblePresets.find((provider) => provider.id === id))
    .filter((provider): provider is ProviderPreset => provider !== undefined)
  const shownProviders = showAllProviders || !commonProviders.length ? visiblePresets : commonProviders

  useEffect(() => {
    if (!selectedIds.length) {
      if (roleModel) setRoleModel('')
      return
    }
    if (!selectedIds.includes(roleModel)) setRoleModel(selectedIds[0] ?? '')
  }, [selectedIds, roleModel])

  // 结构化编辑已有供应商：复用添加向导，但不把它当成「新建」。
  useEffect(() => {
    if (!editRequest || editRequest.nonce === appliedEditRef.current) return
    appliedEditRef.current = editRequest.nonce
    const provider = config.models.providers[editRequest.providerId]
    if (!provider) return
    const rp = provider.routerplus
    const preset =
      rp && typeof rp.provider === 'string'
        ? getProviderPreset(rp.provider)
        : getProviderPreset(provider.id)
    const sameRoute = Boolean(rp && preset && rp.provider === preset.id)
    if (rp && !sameRoute) {
      // 连接不是向导支持的 routerplus preset（比如自定义内联连接）：不冒险用表单覆盖
      return
    }
    setPresetId(sameRoute && preset ? preset.id : '__custom__')
    setForm({
      id: provider.id,
      name: provider.name ?? preset?.name ?? provider.id,
      baseUrl: provider.baseUrl ?? (sameRoute ? '' : preset?.baseUrl ?? ''),
      auth: provider.auth ?? preset?.auth ?? 'bearer',
      thinkingStyle: provider.thinkingStyle ?? preset?.thinkingStyle ?? 'none',
      reasoningEffort: provider.reasoningEffort ?? preset?.reasoningEffort ?? '',
      keyUrl: preset?.keyUrl,
      source: sameRoute ? 'routerplus' : 'legacy',
      endpoint: sameRoute
        ? provider.routerplus?.endpoint ?? preset?.routerplus?.defaultEndpoint ?? ''
        : '',
      params: sameRoute ? { ...(provider.routerplus?.params ?? {}) } : {}
    })
    setKeyStorage(provider.apiKey ? 'inline' : 'encrypted')
    setRoleTarget('none')
    // 编辑时只保留已有模型为已选；预设里多出来的模型先不勾，避免保存时悄悄加模型
    setCandidates(
      candidatesFor(sameRoute ? preset : undefined, provider).map((c) =>
        c.existing ? c : { ...c, checked: false }
      )
    )
    setRoleModel(provider.models[0]?.id ?? '')
    setCustomModel('')
    setFilter('')
    setKeyInput('')
    setShowAllProviders(false)
    setError(null)
    setShow(true)
  }, [editRequest, config])

  const clearForm = (): void => {
    setPresetId('')
    setForm(null)
    setCandidates([])
    setKeyInput('')
    setKeyStorage('encrypted')
    setRoleTarget('chat+agent')
    setRoleModel('')
    setCustomModel('')
    setFilter('')
    setError(null)
  }

  const reset = (): void => {
    setShow(false)
    setShowAllProviders(false)
    clearForm()
    setFetching(false)
    setSaving(false)
  }

  const choosePreset = (value: string): void => {
    setError(null)
    setFilter('')
    setCustomModel('')
    setKeyInput('')
    setCandidates([])
    setRoleTarget('chat+agent')
    setRoleModel('')
    if (value === '__custom__') {
      setPresetId('__custom__')
      setForm({
        id: '',
        name: '',
        baseUrl: '',
        auth: 'bearer',
        thinkingStyle: 'openai',
        reasoningEffort: '',
        keyUrl: undefined,
        source: 'legacy',
        endpoint: '',
        params: {}
      })
      setKeyStorage('encrypted')
      return
    }
    const p = getProviderPreset(value)
    if (!p) return
    const ex = config.models.providers[p.id]
    const meta = p.routerplus
    const sameRoute = Boolean(meta && ex?.routerplus?.provider === p.id)
    const endpoint = sameRoute
      ? ex?.routerplus?.endpoint ?? meta?.defaultEndpoint ?? ''
      : meta?.defaultEndpoint ?? ''
    setPresetId(p.id)
    setForm({
      id: p.id,
      name: ex?.name ?? p.name,
      baseUrl: ex?.baseUrl ?? p.baseUrl ?? '',
      auth: ex?.auth ?? p.auth ?? 'bearer',
      thinkingStyle: ex?.thinkingStyle ?? p.thinkingStyle ?? 'none',
      reasoningEffort: ex?.reasoningEffort ?? p.reasoningEffort ?? '',
      keyUrl: p.keyUrl,
      source: p.source,
      endpoint,
      params: sameRoute ? { ...(ex?.routerplus?.params ?? {}) } : {}
    })
    setKeyStorage(ex?.apiKey ? 'inline' : 'encrypted')
    setRoleTarget(ex ? 'none' : 'chat+agent')
    setCandidates(candidatesFor(p, ex))
    setRoleModel(ex?.models?.[0]?.id ?? p.models[0]?.id ?? candidatesFor(p, ex)[0]?.id ?? '')
  }

  const changeEndpoint = (endpoint: string): void => {
    if (!preset) return
    const nextMeta = preset.routerplus
    const nextEndpoint = nextMeta?.endpoints.find((entry) => entry.id === endpoint)
    setForm((cur) =>
      cur
        ? {
            ...cur,
            endpoint,
            params: Object.fromEntries(
              Object.entries(cur.params).filter(([key]) =>
                nextEndpoint?.params.includes(key)
              )
            )
          }
        : cur
    )
    setCandidates(candidatesFor(preset, existing))
    setError(null)
  }

  const addCustomModel = (): void => {
    const id = customModel.trim()
    if (!id) return
    if (candidates.some((c) => c.id === id)) {
      setError(`模型 ${id} 已经在列表里`)
      return
    }
    const presetModel = preset?.models.find((m) => m.id === id)
    const model: ProviderPresetModel = presetModel ?? {
      id,
      name: id,
      tools: true,
      vision: false,
      thinking: false
    }
    setCandidates((cur) => [...cur, toCandidate(model, { checked: true, source: 'custom' })])
    setRoleModel((cur) => cur || id)
    setCustomModel('')
    setError(null)
  }

  const fetchRemoteModels = async (): Promise<void> => {
    if (!form) return
    setError(null)
    const key = keyInput.trim()
    if (form.source === 'routerplus' && preset?.routerplus) {
      const meta = preset.routerplus
      const endpoint = form.endpoint || meta.defaultEndpoint
      const params = compactParams(form.params)
      const sameRoute =
        existing?.routerplus?.provider === preset.id &&
        (existing.routerplus.endpoint ?? meta.defaultEndpoint) === endpoint &&
        sameParams(existing.routerplus.params, params)
      if (!sameRoute && requiresKey && !key) {
        setError('端点或 URL 参数改了，需要重新输入这个供应商的 API Key 才能获取模型列表（或先保存再获取）')
        return
      }
      if (!existing && requiresKey && !key) {
        setError('先填写 API Key / Access Token')
        return
      }
      setFetching(true)
      try {
        const res = await window.zhiliao.probeModels({
          ...(sameRoute ? { providerId: form.id } : {}),
          routerplus: {
            provider: preset.id,
            ...(endpoint ? { endpoint } : {}),
            ...(Object.keys(params).length ? { params } : {})
          },
          apiKey: key || undefined,
          auth: form.auth
        })
        if (!res.ok) {
          setError(res.error ?? '获取模型列表失败')
          return
        }
        applyRemoteModels(res.models)
      } finally {
        setFetching(false)
      }
      return
    }

    const baseUrl = form.baseUrl.trim()
    if (!baseUrl) {
      setError('先填写 Base URL')
      return
    }
    const differsFromExisting = Boolean(
      existing &&
        baseUrl.replace(/\/+$/, '') !== (existing.baseUrl ?? '').replace(/\/+$/, '')
    )
    if (differsFromExisting && requiresKey && !key) {
      setError('Base URL 改了，需要重新输入这个供应商的 API Key 才能获取模型列表（或先保存再获取）')
      return
    }
    if (!existing && requiresKey && !key) {
      setError('先填写 API Key')
      return
    }
    setFetching(true)
    try {
      const providerId = existing && (key || !differsFromExisting) ? form.id : undefined
      const res = await window.zhiliao.probeModels({
        providerId,
        baseUrl,
        apiKey: key || undefined,
        auth: form.auth
      })
      if (!res.ok) {
        setError(res.error ?? '获取模型列表失败')
        return
      }
      applyRemoteModels(res.models)
    } finally {
      setFetching(false)
    }
  }

  const applyRemoteModels = (ids: string[]): void => {
    setCandidates((cur) => {
      const known = new Set(cur.map((c) => c.id))
      const next = [...cur]
      for (const id of ids) {
        if (known.has(id)) continue
        known.add(id)
        const presetModel = preset?.models.find((m) => m.id === id)
        const model: ProviderPresetModel = presetModel ?? {
          id,
          name: id,
          tools: true,
          vision: false,
          thinking: false
        }
        next.push(toCandidate(model, { checked: false, source: 'remote' }))
      }
      return next
    })
    setFilter('')
    onNote(`已获取 ${ids.length} 个模型，请勾选要添加的`)
  }

  const save = async (): Promise<void> => {
    if (!form) return
    setError(null)
    const id = form.id.trim()
    if (!ID_RE.test(id)) {
      setError('供应商 id 只能用字母、数字、下划线和连字符，且以字母或数字开头')
      return
    }
    if (form.source === 'legacy') {
      const baseUrlRaw = form.baseUrl.trim()
      try {
        const u = new URL(baseUrlRaw)
        if (u.protocol !== 'http:' && u.protocol !== 'https:') throw new Error('protocol')
      } catch {
        setError('Base URL 必须是 http(s) 地址')
        return
      }
    }
    if (form.source === 'routerplus' && preset?.routerplus) {
      for (const param of endpointParams) {
        if (!(form.params[param.id] ?? '').trim()) {
          setError(`先填写 ${param.label}（${param.id}）`)
          return
        }
      }
    }
    const selected = candidates.filter((c) => c.checked)
    if (!selected.length) {
      setError('至少勾选一个模型；本机服务可以先点「获取接口模型列表」，或手动填写模型 ID')
      return
    }
    const key = keyInput.trim()
    if (requiresKey && !key && !existingHasKey) {
      setError(
        form.source === 'routerplus'
          ? '这个供应商需要 API Key / Access Token，请粘贴后再保存'
          : '这个供应商需要 API Key，请粘贴 Key；如果是本机无需 Key 的服务，请把认证方式改成「无需认证」'
      )
      return
    }
    const current = config.models.providers[id]
    const models = new Map<string, ModelProfile>()
    for (const m of current?.models ?? []) models.set(m.id, m)
    for (const c of selected) {
      if (!models.has(c.id)) models.set(c.id, profileFromCandidate(c))
    }

    let provider: ProviderPatch
    if (form.source === 'routerplus' && preset?.routerplus) {
      const endpoint = form.endpoint || preset.routerplus.defaultEndpoint
      const params = compactParams(form.params)
      provider = {
        ...(current ?? { id, models: [] }),
        id,
        name: form.name.trim() || id,
        models: [...models.values()],
        routerplus: {
          ...(current?.routerplus?.extraHeaders
            ? { extraHeaders: current.routerplus.extraHeaders }
            : {}),
          provider: preset.id,
          ...(endpoint ? { endpoint } : {}),
          ...(Object.keys(params).length ? { params } : {})
        }
      }
      delete provider.thinkingStyle
      if (form.reasoningEffort.trim()) provider.reasoningEffort = form.reasoningEffort.trim()
      else delete provider.reasoningEffort
    } else {
      const baseUrl = form.baseUrl.trim().replace(/\/+$/, '')
      provider = {
        ...(current ?? { id, models: [] }),
        id,
        name: form.name.trim() || id,
        baseUrl,
        auth: form.auth,
        thinkingStyle: form.thinkingStyle,
        models: [...models.values()],
        routerplus: null
      }
      if (form.reasoningEffort.trim()) provider.reasoningEffort = form.reasoningEffort.trim()
      else delete provider.reasoningEffort
      if (!current && preset?.extraBody) provider.extraBody = preset.extraBody
    }

    let keyToStore: string | null = null
    if (requiresKey && key) {
      provider.apiKeyRef = `provider:${id}`
      if (keyStorage === 'inline') {
        provider.apiKey = key
      } else {
        provider.apiKey = ''
        keyToStore = key
      }
    }

    const target = selected.find((c) => c.id === roleModel)?.id ?? selected[0]!.id
    const rolePatch: Record<string, string> = {}
    if (roleTarget === 'chat' || roleTarget === 'chat+agent') rolePatch['chat'] = `${id}/${target}`
    if (roleTarget === 'agent' || roleTarget === 'chat+agent') rolePatch['agent'] = `${id}/${target}`

    setSaving(true)
    try {
      const res = await window.zhiliao.saveConfig({
        models: {
          providers: { [id]: provider },
          ...(Object.keys(rolePatch).length ? { roles: rolePatch } : {})
        }
      })
      if (!res.ok) {
        setError(res.error ?? '保存失败')
        return
      }
      if (keyToStore) {
        const keyRes = await window.zhiliao.setProviderKey(id, keyToStore)
        if (!keyRes.ok) {
          setError(keyRes.error ?? 'API Key 保存失败（供应商已写入）')
          await onRefresh()
          return
        }
      }
      await onRefresh()
      const added = selected.filter((c) => !c.existing).length
      onNote(
        `已添加供应商「${provider.name}」，新增 ${added} 个模型${rolePatch['chat'] ? `，${roleTarget === 'chat+agent' ? '对话和 Agent' : roleTarget === 'chat' ? '对话' : 'Agent'}已切换到 ${id}/${target}` : ''}`
      )
      reset()
    } finally {
      setSaving(false)
    }
  }

  const selectedCount = selectedIds.length
  const requiresOAuth = preset?.routerplus?.requiresOAuth === true
  const localOllama = preset?.id === 'ollama' && form?.source === 'routerplus'
  const discoveryUnsupported =
    form?.source === 'routerplus' && preset?.routerplus && !preset.routerplus.discovery

  return (
    <section className="sec" data-page="config">
      <h2>添加模型 / 供应商</h2>
      <p className="row-desc">选择供应商，按提示填写 Key，再选择要用的模型。</p>
      {!show ? (
        <div className="row-actions">
          <button className="btn btn--primary btn--sm" onClick={() => setShow(true)}>
            添加供应商 / 模型
          </button>
        </div>
      ) : (
        <div className="wizard">
          <div className="wizard-top">
            <span className="wizard-note">保存后新请求立即生效</span>
            <button className="btn btn--ghost btn--sm" onClick={reset}>
              关闭
            </button>
          </div>

          <div className="wizard-step">
            <div className="wizard-step-head">
              <span className="wizard-step-index">1</span>
              <strong>选择供应商</strong>
            </div>
            {form ? (
              <div className="wizard-selected">
                <div className="wizard-selected-main">
                  <strong>{preset?.name ?? '自定义供应商'}</strong>
                  <span>
                    {preset?.description ??
                      (form.source === 'routerplus'
                        ? 'routerplus 内置供应商'
                        : 'OpenAI 兼容接口，手动填写地址和模型')}
                  </span>
                </div>
                <button className="btn btn--ghost btn--sm" onClick={clearForm}>
                  更换供应商
                </button>
              </div>
            ) : (
              <div className="wizard-presets">
                {shownProviders.map((p) => (
                  <button
                    key={p.id}
                    type="button"
                    className={`wizard-preset ${presetId === p.id ? 'wizard-preset--on' : ''}`}
                    onClick={() => choosePreset(p.id)}
                  >
                    <strong>
                      {p.name}
                      {p.source === 'routerplus' && p.routerplus?.requiresOAuth ? (
                        <span className="wizard-tag">OAuth</span>
                      ) : null}
                    </strong>
                    <span>{p.description}</span>
                  </button>
                ))}
                <button
                  type="button"
                  className="wizard-preset"
                  onClick={() => choosePreset('__custom__')}
                >
                  <strong>自定义</strong>
                  <span>其它 OpenAI 兼容服务</span>
                </button>
              </div>
            )}
            {!form && commonProviders.length > 0 && visiblePresets.length > commonProviders.length && (
              <button
                type="button"
                className="link wizard-provider-toggle"
                aria-expanded={showAllProviders}
                onClick={() => setShowAllProviders((shown) => !shown)}
              >
                {showAllProviders ? '收起其他供应商' : '查看全部供应商'}
              </button>
            )}
          </div>

          {form && (
            <>
              <div className="wizard-step">
                <div className="wizard-step-head">
                  <span className="wizard-step-index">2</span>
                  <strong>连接供应商</strong>
                  {existing && <span className="wizard-tag">已存在 · 保留原配置</span>}
                </div>
                <div className="wizard-grid">
                  {!preset && (
                    <label className="wizard-field">
                      供应商 id
                      <input
                        className="input"
                        value={form.id}
                        placeholder="例如 openai"
                        onChange={(e) => setForm({ ...form, id: e.target.value })}
                      />
                    </label>
                  )}
                  {form.source === 'routerplus' && meta ? (
                    <>
                      {endpoints.length > 1 && (
                        <label className="wizard-field">
                          端点
                          <select
                            className="select"
                            value={form.endpoint}
                            onChange={(e) => changeEndpoint(e.target.value)}
                          >
                            {endpoints.map((endpoint) => (
                              <option key={endpoint.id} value={endpoint.id}>
                                {endpoint.label}
                              </option>
                            ))}
                          </select>
                        </label>
                      )}
                      {endpointParams.map((param) => (
                        <label className="wizard-field" key={param.id}>
                          {param.label}
                          <input
                            className="input"
                            value={form.params[param.id] ?? ''}
                            placeholder={param.placeholder ?? param.id}
                            onChange={(e) =>
                              setForm({
                                ...form,
                                params: { ...form.params, [param.id]: e.target.value }
                              })
                            }
                          />
                        </label>
                      ))}
                      {requiresKey && (
                        <label className="wizard-field">
                          {requiresOAuth ? 'OAuth Access Token' : 'API Key'}
                          <input
                            className="input"
                            type="password"
                            value={keyInput}
                            placeholder={
                              existingHasKey
                                ? '已保存，留空保持不变'
                                : localOllama
                                  ? '本地 Ollama 可填 ollama'
                                  : requiresOAuth
                                    ? '粘贴 Access Token'
                                    : '粘贴供应商的 API Key'
                            }
                            onChange={(e) => setKeyInput(e.target.value)}
                          />
                        </label>
                      )}
                    </>
                  ) : (
                    <>
                      <label className="wizard-field">
                        连接地址（Base URL）
                        <input
                          className="input"
                          value={form.baseUrl}
                          placeholder="https://api.example.com/v1"
                          onChange={(e) => setForm({ ...form, baseUrl: e.target.value })}
                        />
                      </label>
                      <label className="wizard-field">
                        认证方式
                        <select
                          className="select"
                          value={form.auth}
                          onChange={(e) =>
                            setForm({ ...form, auth: e.target.value as 'bearer' | 'none' })
                          }
                        >
                          <option value="bearer">需要 API Key（Bearer）</option>
                          <option value="none">无需认证（本地/免 Key 服务）</option>
                        </select>
                      </label>
                      {form.auth !== 'none' && (
                        <label className="wizard-field">
                          API Key
                          <input
                            className="input"
                            type="password"
                            value={keyInput}
                            placeholder={existingHasKey ? '已保存，留空保持不变' : '粘贴供应商的 API Key'}
                            onChange={(e) => setKeyInput(e.target.value)}
                          />
                        </label>
                      )}
                    </>
                  )}
                </div>
                <details className="set-advanced wizard-advanced">
                  <summary>供应商名称、存储和推理设置</summary>
                  <div className="wizard-grid">
                    {selectedEndpoint?.description && (
                      <div className="wizard-field wizard-field--wide">
                        <span>{selectedEndpoint.label}</span>
                        <span className="wizard-note">{selectedEndpoint.description}</span>
                      </div>
                    )}
                    {preset && (
                        <label className="wizard-field">
                          供应商 id
                          <input
                            className="input"
                            value={form.id}
                            placeholder="例如 openai"
                            onChange={(e) => setForm({ ...form, id: e.target.value })}
                          />
                        </label>
                    )}
                    <label className="wizard-field">
                      显示名称
                      <input
                        className="input"
                        value={form.name}
                        placeholder="例如 OpenAI"
                        onChange={(e) => setForm({ ...form, name: e.target.value })}
                      />
                    </label>
                    {requiresKey && (
                      <label className="wizard-field">
                        Key 保存方式
                        <select
                          className="select"
                          value={keyStorage}
                          onChange={(e) => setKeyStorage(e.target.value as 'encrypted' | 'inline')}
                        >
                          <option value="encrypted">加密保存到本机</option>
                          <option value="inline">明文写进 config.json</option>
                        </select>
                      </label>
                    )}
                    {form.source === 'legacy' && (
                      <label className="wizard-field">
                        思考参数
                        <select
                          className="select"
                          value={form.thinkingStyle}
                          onChange={(e) => setForm({ ...form, thinkingStyle: e.target.value as WizardForm['thinkingStyle'] })}
                        >
                          <option value="none">不发送</option>
                          <option value="openai">OpenAI / reasoning_effort</option>
                          <option value="deepseek">DeepSeek / thinking</option>
                        </select>
                      </label>
                    )}
                    {(form.source === 'routerplus' || form.thinkingStyle === 'openai') && (
                      <label className="wizard-field">
                        推理强度
                        <input
                          className="input"
                          value={form.reasoningEffort}
                          placeholder="默认 medium"
                          onChange={(e) => setForm({ ...form, reasoningEffort: e.target.value })}
                        />
                      </label>
                    )}
                  </div>
                </details>
                {form.keyUrl && requiresKey && (
                  <div className="wizard-toolbar">
                    <span className="wizard-note">
                      {requiresOAuth ? 'OAuth 授权完成后拿到 Access Token？' : '还没有 Key？'}
                    </span>
                    <button
                      className="btn btn--ghost btn--sm"
                      onClick={() => void window.zhiliao.openExternal(form.keyUrl!)}
                    >
                      {requiresOAuth ? '去授权' : '去申请 API Key'}
                    </button>
                  </div>
                )}
              </div>

              <div className="wizard-step">
                <div className="wizard-step-head">
                  <span className="wizard-step-index">3</span>
                  <strong>选择模型</strong>
                  <span className="wizard-count">{selectedCount} 个已选</span>
                </div>
                <div className="wizard-toolbar">
                  <button
                    className="btn btn--ghost btn--sm"
                    disabled={fetching || Boolean(discoveryUnsupported)}
                    onClick={() => void fetchRemoteModels()}
                  >
                    {fetching ? '获取中…' : '从接口获取模型列表'}
                  </button>
                  <input
                    className="input wizard-grow"
                    placeholder="搜索模型 id…"
                    value={filter}
                    onChange={(e) => setFilter(e.target.value)}
                  />
                </div>
                {discoveryUnsupported && (
                  <span className="wizard-note">该供应商 / 端点不支持自动获取模型列表，请手动填写模型 ID。</span>
                )}

                <div className="wizard-models">
                  {filtered.length === 0 ? (
                    <span className="wizard-note">
                      {candidates.length
                        ? '没有匹配的模型'
                        : '还没有候选模型，点「从接口获取模型列表」或手动填写模型 ID'}
                    </span>
                  ) : (
                    filtered.map((c) => (
                      <label className="wizard-model" key={c.id}>
                        <input
                          type="checkbox"
                          checked={c.checked}
                          disabled={c.existing}
                          onChange={(e) =>
                            setCandidates((cur) =>
                              cur.map((x) => (x.id === c.id ? { ...x, checked: e.target.checked } : x))
                            )
                          }
                        />
                        <code className="code">{c.id}</code>
                        {c.name && c.name !== c.id && <span>{c.name}</span>}
                        {tagsFor(c).map((t) => (
                          <span className="wizard-tag" key={t}>
                            {t}
                          </span>
                        ))}
                        {c.existing && <span className="wizard-tag">已存在</span>}
                      </label>
                    ))
                  )}
                </div>

                <div className="wizard-toolbar">
                  <input
                    className="input wizard-grow"
                    placeholder="手动填写模型 ID（如 gpt-5.2）"
                    value={customModel}
                    onChange={(e) => setCustomModel(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') {
                        e.preventDefault()
                        addCustomModel()
                      }
                    }}
                  />
                  <button className="btn btn--ghost btn--sm" onClick={addCustomModel}>
                    添加模型
                  </button>
                  <button
                    className="btn btn--ghost btn--sm"
                    onClick={() =>
                      setCandidates((cur) =>
                        cur.map((c) =>
                          c.existing
                            ? c
                            : filtered.some((f) => f.id === c.id)
                              ? { ...c, checked: true }
                              : c
                        )
                      )
                    }
                  >
                    勾选筛选结果
                  </button>
                  <button
                    className="btn btn--ghost btn--sm"
                    onClick={() =>
                      setCandidates((cur) => cur.map((c) => (c.existing ? c : { ...c, checked: false })))
                    }
                  >
                    清空
                  </button>
                </div>
              </div>

              <details className="wizard-step set-advanced wizard-advanced">
                <summary>
                  保存后的用途 · {roleTarget === 'none' ? '保留当前模型' : roleTarget === 'chat+agent' ? '问答和自动执行' : roleTarget === 'chat' ? '普通问答' : '自动执行'}
                </summary>
                <div className="wizard-grid">
                  <label className="wizard-field">
                    同时切换角色
                    <select
                      className="select"
                      value={roleTarget}
                      onChange={(e) => setRoleTarget(e.target.value as RoleTarget)}
                    >
                      <option value="chat+agent">普通问答 + Agent 主模型</option>
                      <option value="chat">普通问答</option>
                      <option value="agent">Agent 主模型</option>
                      <option value="none">先不切换（稍后在「模型角色」里选）</option>
                    </select>
                  </label>
                  {roleTarget !== 'none' && (
                    <label className="wizard-field">
                      使用哪个模型
                      <select
                        className="select"
                        value={selectedIds.includes(roleModel) ? roleModel : selectedIds[0] ?? ''}
                        onChange={(e) => setRoleModel(e.target.value)}
                      >
                        {selectedIds.map((id) => (
                          <option key={id} value={id}>
                            {id}
                          </option>
                        ))}
                      </select>
                    </label>
                  )}
                </div>
                <p className="wizard-note">
                  规划 / 摘要 / 复核 / Jev / 语音 / 联网这些角色之后可以在「模型角色」里单独设置。
                </p>
              </details>

              {error && <div className="config-error">{error}</div>}

              <div className="wizard-footer">
                <button className="btn btn--primary btn--sm" disabled={saving || fetching} onClick={() => void save()}>
                  {saving ? '保存中…' : '保存模型'}
                </button>
                <button className="btn btn--ghost btn--sm" onClick={reset}>
                  取消
                </button>
              </div>
            </>
          )}
        </div>
      )}
    </section>
  )
}
