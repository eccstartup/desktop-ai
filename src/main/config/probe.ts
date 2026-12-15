import type { ProbeModelsInput, ProbeModelsResult, ProviderConfig } from '../../shared/config'
import { getConfig } from './index'
import { resolveProviderConnection } from './models'

function extractModelIds(json: unknown): string[] {
  let list: unknown = json
  if (list && typeof list === 'object' && !Array.isArray(list)) {
    const obj = list as Record<string, unknown>
    list = obj['data'] ?? obj['models'] ?? []
  }
  if (!Array.isArray(list)) return []
  const ids: string[] = []
  const seen = new Set<string>()
  for (const item of list) {
    let id = ''
    if (typeof item === 'string') id = item
    else if (item && typeof item === 'object') {
      const o = item as Record<string, unknown>
      id = typeof o['id'] === 'string' ? o['id'] : typeof o['name'] === 'string' ? o['name'] : ''
    }
    id = id.trim()
    if (!id || seen.has(id)) continue
    seen.add(id)
    ids.push(id)
    if (ids.length >= 2000) break
  }
  return ids.sort((a, b) => a.localeCompare(b))
}

/**
 * 向兼容 OpenAI 的供应商查询 /models 列表，给「添加模型」向导用。
 * 如果传了已有 providerId 且没有显式 apiKey，会使用该供应商已保存的地址和 Key；
 * 一旦显式传 apiKey，就使用传入的 baseUrl，不把已保存的 Key 发到新地址。
 */
export async function probeProviderModels(input: ProbeModelsInput): Promise<ProbeModelsResult> {
  try {
    const config = getConfig()
    const existing = input.providerId ? config.models.providers[input.providerId] : undefined
    const explicitKey = (input.apiKey ?? '').trim()
    let provider: ProviderConfig

    if (existing && !explicitKey) {
      provider = existing
    } else {
      const rawBase = (input.baseUrl ?? existing?.baseUrl ?? '').trim()
      if (!rawBase) return { ok: false, models: [], error: '先填写 Base URL' }
      try {
        const u = new URL(rawBase)
        if (u.protocol !== 'http:' && u.protocol !== 'https:') throw new Error('protocol')
      } catch {
        return { ok: false, models: [], error: 'Base URL 必须是 http(s) 地址' }
      }
      provider = {
        ...(existing ?? { id: input.providerId ?? 'probe', models: [] }),
        baseUrl: rawBase,
        auth: input.auth ?? existing?.auth ?? 'bearer',
        apiKey: explicitKey
      }
    }

    const conn = resolveProviderConnection(provider)
    const url = `${conn.baseUrl}${provider.paths?.models || '/models'}`
    const headers: Record<string, string> = { Accept: 'application/json', ...conn.headers }
    const ctrl = new AbortController()
    const timer = setTimeout(() => ctrl.abort(), 15_000)
    try {
      const res = await fetch(url, { headers, signal: ctrl.signal })
      const text = await res.text()
      if (!res.ok) {
        let detail = text.slice(0, 300)
        try {
          const err = JSON.parse(text) as { error?: { message?: string }; message?: string }
          detail = err.error?.message ?? err.message ?? detail
        } catch {
          /* ignore */
        }
        return { ok: false, models: [], error: `获取模型列表失败（${res.status}）：${detail}` }
      }
      let json: unknown
      try {
        json = JSON.parse(text)
      } catch {
        return { ok: false, models: [], error: '供应商返回的内容不是 JSON' }
      }
      const models = extractModelIds(json)
      if (!models.length) {
        return { ok: false, models: [], error: '接口没有返回模型列表，可能是该供应商不支持 /models，请手动填写模型 ID' }
      }
      return { ok: true, models }
    } finally {
      clearTimeout(timer)
    }
  } catch (err) {
    const e = err as { name?: string; message?: string }
    if (e.name === 'AbortError') return { ok: false, models: [], error: '获取模型列表超时' }
    return { ok: false, models: [], error: `获取模型列表失败：${(e.message ?? String(err)).slice(0, 300)}` }
  }
}
