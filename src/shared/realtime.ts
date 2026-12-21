/**
 * 千问（Qwen-Audio-Realtime）实时语音通话的共享类型与纯逻辑。
 *
 * 协议参考：千问AI平台 Qwen-Audio-Realtime WebSocket 接入。
 * - 输入：16kHz / 16bit / 单声道 PCM
 * - 输出：24kHz / 16bit / 单声道 PCM
 */

export type RealtimeRegion = 'beijing' | 'singapore'

export type RealtimeTurnDetection = 'smart_turn_v2' | 'server_vad'

export interface VoiceRealtimeConfig {
  /** 打电话时优先使用实时语音模型；没有 Key 时自动回退旧链路 */
  enabled: boolean
  model: string
  region: RealtimeRegion
  /** 百炼业务空间 ID；填了会用业务空间专属域名，留空用旧域名 */
  workspaceId: string
  /** 音色；留空用服务端默认（3.1 为 longanqian_v3.1） */
  voice: string
  turnDetection: RealtimeTurnDetection
  maxHistoryTurns: number
}

/** 实时语音 API Key 存在供应商密钥表里的 key（不写进 config.json） */
export const REALTIME_PROVIDER_ID = 'qwen-realtime'

export const DEFAULT_REALTIME_MODEL = 'qwen-audio-3.1-realtime-flash'

export const DEFAULT_VOICE_REALTIME: VoiceRealtimeConfig = {
  enabled: true,
  model: DEFAULT_REALTIME_MODEL,
  region: 'beijing',
  workspaceId: '',
  voice: '',
  turnDetection: 'smart_turn_v2',
  maxHistoryTurns: 20
}

const WORKSPACE_RE = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?$/

export function validWorkspaceId(id: string): boolean {
  return !id.trim() || WORKSPACE_RE.test(id.trim())
}

const REGION_HOST: Record<RealtimeRegion, string> = {
  beijing: 'cn-beijing.maas.qianwenaiapi.com',
  singapore: 'ap-southeast-1.maas.qianwenaiapi.com'
}

/**
 * 千问AI平台实时语音 WebSocket 主机名。
 * Token Plan 的专属 Key（sk-sp- 开头）要走 Token Plan 专属域名（仅北京）。
 */
export function realtimeHost(
  config: Pick<VoiceRealtimeConfig, 'region'>,
  apiKey = ''
): string {
  if (apiKey.trim().startsWith('sk-sp-')) return 'token-plan.maas.qianwenaiapi.com'
  return REGION_HOST[config.region]
}

export function realtimeUrl(
  config: Pick<VoiceRealtimeConfig, 'region' | 'model'>,
  apiKey = ''
): string {
  return `wss://${realtimeHost(config, apiKey)}/api-ws/v1/realtime?model=${encodeURIComponent(config.model)}`
}

export type RealtimeVoicePhase = 'connecting' | 'listening' | 'thinking' | 'speaking' | 'off'

/**
 * 主进程 → 渲染进程的实时语音事件。
 * 音频是服务端返回的 24kHz PCM（base64），由渲染进程排队播放。
 */
export type RealtimeVoiceEvent =
  | { kind: 'state'; state: RealtimeVoicePhase; error?: string }
  | { kind: 'audio'; audio: string }
  /** 用户开口/手动打断：立即停播并清空缓冲 */
  | { kind: 'clear' }
  /** 当前这一轮正在变化（还没定稿） */
  | { kind: 'live'; id: string; user: string; assistant: string }
  /** 一轮结束，渲染进程会把它放进聊天记录 */
  | { kind: 'turn'; id: string; user: string; assistant: string; interrupted?: boolean; error?: string }
  /** 一轮结束后又补到了最终转写 */
  | { kind: 'turn-update'; id: string; user?: string; assistant?: string }
  /** smart_turn 判定为无效轮（嗯/啊/噪音），把它清掉 */
  | { kind: 'drop'; id: string }
  | { kind: 'error'; message: string; fatal?: boolean }
  | { kind: 'closed'; reason?: string }

export interface RealtimeVoiceInfo {
  config: VoiceRealtimeConfig
  hasKey: boolean
  url: string
}
