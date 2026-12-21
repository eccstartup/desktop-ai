import { ModelConfigError } from 'routerplus'
import type { Usage } from '../shared/types'
import type { ModelPricing } from '../shared/config'

export class ApiError extends Error {
  status: number
  constructor(status: number, message: string) {
    super(message)
    this.status = status
    this.name = 'ApiError'
  }
}

/** 高峰时段：UTC 周一至周五 01:00-04:00、06:00-10:00（中国法定节假日不计） */
export function isPeak(d = new Date()): boolean {
  const day = d.getUTCDay()
  if (day === 0 || day === 6) return false
  const h = d.getUTCHours()
  return (h >= 1 && h < 4) || (h >= 6 && h < 10)
}

export function prices(peak: boolean): { hit: number; miss: number; out: number } {
  return peak
    ? { hit: 0.006, miss: 0.3, out: 1.2 }
    : { hit: 0.003, miss: 0.15, out: 0.6 }
}

export function computeUsage(
  raw: Record<string, number> | undefined,
  pricing?: ModelPricing
): Usage | undefined {
  if (!raw) return undefined
  const peak = isPeak()
  const p = pricing
    ? {
        hit: peak ? (pricing.peakCacheHitPerMillion ?? pricing.cacheHitPerMillion) : pricing.cacheHitPerMillion,
        miss: peak ? (pricing.peakCacheMissPerMillion ?? pricing.cacheMissPerMillion) : pricing.cacheMissPerMillion,
        out: peak ? (pricing.peakOutputPerMillion ?? pricing.outputPerMillion) : pricing.outputPerMillion
      }
    : prices(peak)
  const promptTokens = Number(raw['prompt_tokens'] ?? 0)
  const completionTokens = Number(raw['completion_tokens'] ?? 0)
  const hit = Number(raw['prompt_cache_hit_tokens'] ?? 0)
  const miss = Number(raw['prompt_cache_miss_tokens'] ?? Math.max(0, promptTokens - hit))
  const costUsd = (hit * p.hit + miss * p.miss + completionTokens * p.out) / 1_000_000
  return {
    promptTokens,
    completionTokens,
    cacheHitTokens: hit,
    cacheMissTokens: miss,
    costUsd,
    peak
  }
}

function apiErrorFromRouterPlus(err: ModelConfigError): ApiError | null {
  if (err.code !== 'HTTP_ERROR') return null
  const match = /^HTTP (\d{3})(?::\s*([\s\S]*))?$/.exec(err.message)
  if (!match) return null
  return new ApiError(Number(match[1]), (match[2] || err.message).trim())
}

export function friendlyError(err: unknown): string {
  if (err instanceof ModelConfigError) {
    const api = apiErrorFromRouterPlus(err)
    if (api) return friendlyError(api)
    switch (err.code) {
      case 'MISSING_API_KEY':
        return '还没填 API Key'
      case 'MISSING_MODEL':
        return '还没有填写模型 id'
      case 'MISSING_PARAM':
        return `连接配置缺少 URL 参数：${err.message}`
      case 'INVALID_PARAM':
        return `连接参数不合法：${err.message}`
      case 'INVALID_PROVIDER':
        return `模型供应商配置不合法：${err.message}`
      case 'PROVIDER_NOT_FOUND':
        return `找不到模型供应商：${err.message}`
      case 'ENDPOINT_NOT_FOUND':
        return `找不到供应商端点：${err.message}`
      case 'MODEL_DISCOVERY_UNAVAILABLE':
        return '这个供应商不支持自动获取模型列表，请手动填写模型 ID'
      case 'UNSUPPORTED_API_STYLE':
        return '这个端点不支持当前调用方式（例如 System One 只能用于判断）'
      case 'INVALID_RESPONSE':
        return `模型返回的内容格式不对：${err.message}`
      default:
        return err.message
    }
  }
  if (err instanceof ApiError) {
    switch (err.status) {
      case 401:
        return 'API Key 无效或已过期，去「设置」里换一个'
      case 402:
        return '账户余额不足，请到服务商控制台充值'
      case 403:
        return '这个 Key 没有权限访问该模型'
      case 429:
        return '请求太频繁了，等一秒再问'
      case 400:
        return `请求有问题：${err.message}`
      case 503:
        return '服务商正忙，稍后再试'
      default:
        return `出错了（${err.status}）：${err.message}`
    }
  }
  const msg = err instanceof Error ? err.message : String(err)
  if (/abort/i.test(msg)) return '已停止'
  if (/fetch failed|ENOTFOUND|ECONNREFUSED|timeout/i.test(msg)) {
    return '连不上模型服务，检查一下网络和模型配置'
  }
  return msg
}
