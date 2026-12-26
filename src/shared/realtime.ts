/**
 * 千问（Qwen-Audio-Realtime）实时语音通话的共享类型与纯逻辑。
 *
 * 协议参考：千问AI平台 Qwen-Audio-Realtime WebSocket 接入。
 * - 输入：16kHz / 16bit / 单声道 PCM
 * - 输出：24kHz / 16bit / 单声道 PCM
 *
 * 2026-12 起，连接信息（provider / endpoint / 地域 / 业务空间 / API Key / URL）
 * 由 routerplus 的 Connection Catalog 统一管理；这里的 VoiceRealtimeConfig 只保留
 * 通话本身的模型参数。
 */

export type RealtimeTurnDetection = 'smart_turn_v2' | 'server_vad'

/**
 * 决定现在能不能向实时语音服务发送 response.create。
 *
 * 工具结果写回会话后需要请求下一轮回答，但 Qwen-Audio-Realtime 在用户说话时
 * 会拒绝（「Cannot create response while user is speaking.」）；已有回答在生成、
 * 已经发过 create 或通话即将收尾时也不能重复请求。
 */
export interface RealtimeResponseGateState {
  ready: boolean
  closed: boolean
  speechActive: boolean
  /** true 或正在生成 / 播放的 response id；空值表示当前没有回答在生成。 */
  responseActive: boolean | string | null
  responseRequested: boolean
  responseRequestInFlight: boolean
  hangupNotified: boolean
}

export function canCreateRealtimeResponse(state: RealtimeResponseGateState): boolean {
  return (
    state.ready &&
    !state.closed &&
    state.responseRequested &&
    !state.speechActive &&
    !state.responseActive &&
    !state.responseRequestInFlight &&
    !state.hangupNotified
  )
}

export interface VoiceRealtimeConfig {
  /** 打电话时优先使用实时语音模型；没配置好 Key 时自动回退旧链路 */
  enabled: boolean
  model: string
  /** 音色；留空用服务端默认（3.1 为 longanqian_v3.1） */
  voice: string
  turnDetection: RealtimeTurnDetection
  maxHistoryTurns: number
}

/**
 * routerplus Connection Catalog 里为实时语音预留的 connection id。
 * provider / endpoint / 业务空间 / api_key 都在这条 connection 上管理。
 */
export const REALTIME_CONNECTION_ID = 'qwen-realtime'
/** 兼容旧名：Connection Catalog 的 id 同时也是旧版的 provider id。 */
export const REALTIME_PROVIDER_ID = REALTIME_CONNECTION_ID

export const DEFAULT_REALTIME_MODEL = 'qwen-audio-3.1-realtime-flash'
/** routerplus 目录里千问AI平台 provider 的 id（realtime 端点在其下）。 */
export const REALTIME_CATALOG_PROVIDER = 'qianwen'
/** 新建 qwen-realtime connection 时默认选的 routerplus 端点（华北2·北京）。 */
export const DEFAULT_REALTIME_ENDPOINT = 'realtime_beijing'

export const DEFAULT_VOICE_REALTIME: VoiceRealtimeConfig = {
  enabled: true,
  model: DEFAULT_REALTIME_MODEL,
  voice: '',
  turnDetection: 'smart_turn_v2',
  maxHistoryTurns: 20
}

const WORKSPACE_RE = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?$/

/** 业务空间 ID 校验（写入 connection 的 extra_headers 前用）。空串表示不使用。 */
export function validWorkspaceId(id: string): boolean {
  return !id.trim() || WORKSPACE_RE.test(id.trim())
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
  /** 模型已经告别并调用 end_call；渲染端等最后一段音频播完再结束通话 */
  | { kind: 'hangup' }
  | { kind: 'error'; message: string; fatal?: boolean }
  | { kind: 'closed'; reason?: string }

export interface RealtimeEndpointOption {
  id: string
  label: string
}

export interface RealtimeVoiceInfo {
  config: VoiceRealtimeConfig
  /** Connection Catalog 里实时语音 connection 的 id（固定为 qwen-realtime）。 */
  connectionId: string
  /** 连接已解析好，可以直接开打：connection 是 Qwen realtime WebSocket，且 Key 非空。 */
  ready: boolean
  hasKey: boolean
  url: string
  /** 不能打电话的原因（没有 connection / Key / 端点不是 Qwen realtime 等）。 */
  error?: string
  providerLabel: string
  endpointId: string
  endpointLabel: string
  /** 当前 connection 的 example_models；模型名仍由知了 config 选。 */
  models: string[]
  /** 同一 provider 下可选的 Qwen realtime 端点（地域切换写回 Connection Catalog）。 */
  endpoints: RealtimeEndpointOption[]
  /** Connection Catalog 连接里的业务空间（X-DashScope-WorkSpace），没有为空。 */
  workspaceId: string
}


/** 设置页写回 qwen-realtime connection 的字段（都存 Connection Catalog，不进 config.json）。 */
export interface RealtimeConnectionPatch {
  endpoint?: string
  workspaceId?: string
}
