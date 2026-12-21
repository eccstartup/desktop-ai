import type { ProbeModelsInput, ProbeModelsResult, ProviderConfig } from '../../shared/config'
import type { FetchLike } from 'routerplus'
import { listModelsFromConnection, ModelConfigError } from 'routerplus'
import { getConfig } from './index'
import { providerApiKey } from './models'
import { resolveRouterPlusConnection } from './routerplus'
import { friendlyError } from '../modelSupport'

function modelListError(err: unknown): string {
  if (err instanceof ModelConfigError) {
    const status = /HTTP (\d{3})/.exec(err.message)
    if (status && err.code === 'HTTP_ERROR') {
      const digit = Number(status[1])
      if (digit === 401) return '获取模型列表失败（401）：API Key 无效或没有权限'
      if (digit === 403) return '获取模型列表失败（403）：这个 Key 没有权限读取模型列表'
      if (digit === 404) return '获取模型列表失败（404）：这个供应商没有 /models 接口，请手动填写模型 ID'
      return `获取模型列表失败（${digit}）：${friendlyError(err)}`
    }
    if (err.code === 'MODEL_DISCOVERY_UNAVAILABLE') {
      return '这个供应商 / 端点不支持自动获取模型列表，请手动填写模型 ID'
    }
    return `获取模型列表失败：${friendlyError(err)}`
  }
  return `获取模型列表失败：${err instanceof Error ? err.message : String(err)}`
}

/**
 * 用 routerplus 的连接与模型发现元数据拉取模型列表。
 * 如果传了已有 providerId 且没有显式 apiKey，会使用该供应商已保存的地址和 Key；
 * 一旦显式传 apiKey，就使用传入的新地址，不把已保存的 Key 发到新地址。
 */
export async function probeProviderModels(input: ProbeModelsInput): Promise<ProbeModelsResult> {
  try {
    const config = getConfig()
    const existing = input.providerId ? config.models.providers[input.providerId] : undefined
    const explicitKey = (input.apiKey ?? '').trim()
    let provider: ProviderConfig | undefined

    if (existing && !explicitKey) {
      provider = existing
    } else if (input.routerplus) {
      provider = {
        ...(existing ?? { id: input.providerId ?? 'probe', models: [] }),
        id: input.providerId ?? existing?.id ?? 'probe',
        routerplus: input.routerplus,
        ...(explicitKey ? { apiKey: explicitKey } : {}),
        auth: input.auth ?? existing?.auth ?? 'bearer'
      }
    } else if (input.baseUrl !== undefined || !existing?.routerplus) {
      const rawBase = (input.baseUrl ?? existing?.baseUrl ?? '').trim()
      if (!rawBase) {
        return { ok: false, models: [], error: input.routerplus ? '缺少供应商端点' : '先填写 Base URL' }
      }
      try {
        const u = new URL(rawBase)
        if (u.protocol !== 'http:' && u.protocol !== 'https:') throw new Error('protocol')
      } catch {
        return { ok: false, models: [], error: 'Base URL 必须是 http(s) 地址' }
      }
      provider = {
        ...(existing ?? { id: input.providerId ?? 'probe', models: [] }),
        id: input.providerId ?? existing?.id ?? 'probe',
        baseUrl: rawBase,
        auth: input.auth ?? existing?.auth ?? 'bearer',
        ...(explicitKey ? { apiKey: explicitKey } : {})
      }
      delete provider.routerplus
    } else if (existing) {
      provider = { ...existing, ...(explicitKey ? { apiKey: explicitKey } : {}) }
    }

    if (!provider) return { ok: false, models: [], error: '缺少供应商配置' }

    const key = explicitKey || providerApiKey(provider)
    const resolved = resolveRouterPlusConnection(provider, key, 'routerplus-model-discovery')
    if (resolved.missingApiKey) {
      return { ok: false, models: [], error: '还没填 API Key' }
    }
    if (!resolved.connection.modelDiscovery) {
      return { ok: false, models: [], error: '这个供应商 / 端点不支持自动获取模型列表，请手动填写模型 ID' }
    }

    const ctrl = new AbortController()
    const timer = setTimeout(() => ctrl.abort(), 15_000)
    try {
      const fetchImpl: FetchLike = async (url, init) => {
        const res = await fetch(url, {
          method: init?.method ?? 'GET',
          headers: init?.headers,
          signal: ctrl.signal
        })
        return {
          ok: res.ok,
          status: res.status,
          text: () => res.text()
        }
      }
      const infos = await listModelsFromConnection(resolved.connection, fetchImpl)
      const ids = [...new Set(infos.map((info) => info.id.trim()).filter(Boolean))].sort((a, b) =>
        a.localeCompare(b)
      )
      if (!ids.length) {
        return {
          ok: false,
          models: [],
          error: '接口没有返回模型列表，可能是该供应商不支持 /models，请手动填写模型 ID'
        }
      }
      return { ok: true, models: ids.slice(0, 2000) }
    } finally {
      clearTimeout(timer)
    }
  } catch (err) {
    const e = err as { name?: string; message?: string }
    if (e.name === 'AbortError') return { ok: false, models: [], error: '获取模型列表超时' }
    return { ok: false, models: [], error: modelListError(err) }
  }
}
