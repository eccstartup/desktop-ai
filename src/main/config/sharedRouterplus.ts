import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { getProvider, parseConnectionConfig, providerToJson, resolveConnectionFromConfig } from 'routerplus'
import type { ConnectionConfig, Provider } from 'routerplus'
import type {
  GlobalConfig,
  ModelProfile,
  ProviderConfig,
  RouterPlusConnectionConfig,
  SharedRouterplusStatus
} from '../../shared/config'

/** 共享 routerplus 连接配置文件的环境变量覆盖（和知了自己的 config.json 无关）。 */
export const SHARED_ROUTERPLUS_ENV = 'ROUTERPLUS_CONFIG_PATH'

/**
 * 共享 routerplus Connection Config 的默认路径。
 *
 * 与 t+ 的 `TPLUS_CONNECTION_CONFIG` 不同，这里使用跨 App 约定的
 * `~/.config/routerplus/connection.json`；文件格式就是 routerplus 的
 * 标准 snake_case Connection Config。
 */
export function sharedRouterplusPath(): string {
  const override = process.env[SHARED_ROUTERPLUS_ENV]?.trim()
  if (override) {
    if (override === '~') return os.homedir()
    if (override.startsWith('~/')) return path.join(os.homedir(), override.slice(2))
    return override
  }
  return path.join(os.homedir(), '.config', 'routerplus', 'connection.json')
}

export interface LoadedSharedRouterplus {
  /** 供应商 id：内置 id，或内联 Provider Preset 的 id。 */
  providerId: string
  providerName: string
  /** 共享文件里的 model（可选）。 */
  model?: string
  apiKey: string
  routerplus: RouterPlusConnectionConfig
}

export interface SharedRouterplusLoad {
  status: SharedRouterplusStatus
  connection?: LoadedSharedRouterplus
}

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err)
}

function isProvider(value: string | Provider): value is Provider {
  return typeof value !== 'string'
}

function emptyStatus(file: string): SharedRouterplusStatus {
  return { path: file, exists: false, active: false }
}

/** 读取并校验共享 routerplus Connection Config；缺失或无效都不会影响正常使用。 */
export function loadSharedRouterplus(): SharedRouterplusLoad {
  const file = sharedRouterplusPath()
  let raw: string
  try {
    raw = fs.readFileSync(file, 'utf8')
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code
    if (code === 'ENOENT') return { status: emptyStatus(file) }
    return {
      status: { path: file, exists: true, active: false, error: errorMessage(err) },
      connection: undefined
    }
  }

  try {
    const parsed = parseConnectionConfig(raw)
    // 用 routerplus 自己的解析再校验一遍（未知供应商、端点、必填 URL 参数等），
    // 避免把一个 invalid 的共享文件带进后续请求。
    resolveConnectionFromConfig(parsed)
    return { status: { path: file, exists: true, active: true }, connection: toLoaded(parsed) }
  } catch (err) {
    return {
      status: { path: file, exists: true, active: false, error: errorMessage(err) }
    }
  }
}

function toLoaded(config: ConnectionConfig): LoadedSharedRouterplus {
  const provider = isProvider(config.provider) ? config.provider : getProvider(config.provider)
  const providerId = isProvider(config.provider) ? config.provider.id : config.provider
  const providerName = provider ? provider.displayName.zh || provider.displayName.en : providerId
  const routerplus: RouterPlusConnectionConfig = {
    provider: isProvider(config.provider) ? providerToJson(config.provider) : config.provider,
    ...(config.endpoint ? { endpoint: config.endpoint } : {}),
    ...(config.params && Object.keys(config.params).length ? { params: { ...config.params } } : {}),
    ...(config.extraHeaders && Object.keys(config.extraHeaders).length
      ? { extraHeaders: { ...config.extraHeaders } }
      : {})
  }
  return {
    providerId,
    providerName,
    ...(config.model ? { model: config.model } : {}),
    apiKey: config.apiKey,
    routerplus
  }
}

function sharedProfile(id: string): ModelProfile {
  // 和 model.ts 的 syntheticProfile 一致：没在知了 config.json 里声明的模型按
  // 「多数支持工具 / 视觉 / 思考」处理，能力不对时可在 config.json 里显式声明。
  return { id, name: id, tools: true, vision: true, thinking: true }
}

/**
 * 把共享 routerplus 连接叠加到已归一化的知了配置上：
 * - 同名（或同 id）供应商的 routerplus 连接与 API Key 以共享文件为准；
 * - 共享文件写了 model 时，问答与 Agent 角色指向 `provider/model`。
 * 其余角色（judge / asr / ...）、提示词、工具等知了自己的配置保持不变。
 */
export function applySharedRouterplus(config: GlobalConfig, loaded: LoadedSharedRouterplus): GlobalConfig {
  const { providerId, providerName, model, apiKey, routerplus } = loaded
  const providers = { ...config.models.providers }
  const existing = providers[providerId]
  const models = existing ? [...existing.models] : []
  if (model && !models.some((m) => m.id === model)) models.push(sharedProfile(model))
  const provider: ProviderConfig = {
    ...(existing ?? { id: providerId, models: [] }),
    id: providerId,
    name: existing?.name ?? providerName,
    routerplus,
    apiKey,
    models
  }
  providers[providerId] = provider

  const roles = { ...config.models.roles }
  if (model) {
    roles.chat = `${providerId}/${model}`
    roles.agent = `${providerId}/${model}`
  }
  return { ...config, models: { providers, roles } }
}

/**
 * 读取共享 routerplus 连接，并返回叠加后的生效配置。
 * 没有共享文件（或文件无效）时原样返回，不影响现有 config.json 的行为。
 */
export function withSharedRouterplus(config: GlobalConfig): {
  config: GlobalConfig
  status: SharedRouterplusStatus
} {
  const loaded = loadSharedRouterplus()
  if (!loaded.connection) return { config, status: loaded.status }
  return {
    config: applySharedRouterplus(config, loaded.connection),
    status: {
      ...loaded.status,
      provider: loaded.connection.providerId,
      ...(loaded.connection.model ? { model: loaded.connection.model } : {})
    }
  }
}
