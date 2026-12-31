import { ModelConfigError } from 'routerplus'
import { ApiError } from '../../vendor/zhiliao-core/src/modelSupport'
export * from '../../vendor/zhiliao-core/src/modelSupport'

function apiErrorFromRouterPlus(err: ModelConfigError): ApiError | null {
  if (err.code !== 'HTTP_ERROR') return null
  const match = /^HTTP (\d{3})(?::\s*([\s\S]*))?$/.exec(err.message)
  if (!match) return null
  return new ApiError(Number(match[1]), (match[2] || err.message).trim())
}

const NETWORK_FAILURE = /fetch failed|ENOTFOUND|ECONNREFUSED|ETIMEDOUT|ECONNRESET|EAI_AGAIN|EPIPE|socket hang up|other side closed|HTTP request failed|HTTP stream interrupted/i

/** 把底层网络错误翻译成能看出「连的是谁、断在哪」的说明，保留 cause 细节方便排查。 */
function networkFailureMessage(message: string): string | null {
  const interrupted = /^HTTP stream interrupted(?:\s*\(([^)]+)\))?:\s*([\s\S]*)$/.exec(message)
  if (interrupted) {
    const where = interrupted[1] ? `（${interrupted[1]}）` : ''
    return `模型回复中途断开${where}：${interrupted[2]}`
  }
  const failed = /^HTTP request failed(?:\s*\(([^)]+)\))?:\s*([\s\S]*)$/.exec(message)
  if (failed) {
    const where = failed[1] ? `（${failed[1]}）` : ''
    return `连不上模型服务${where}：${failed[2]}`
  }
  if (NETWORK_FAILURE.test(message)) return `连不上模型服务：${message}`
  return null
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
      default: {
        const network = networkFailureMessage(err.message)
        if (network) return `${network}。检查一下网络和模型配置`
        return err.message
      }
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
  const network = networkFailureMessage(msg)
  if (network) return `${network}。检查一下网络和模型配置`
  return msg
}
