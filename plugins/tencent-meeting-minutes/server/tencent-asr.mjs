import crypto from 'node:crypto'

export const DEFAULT_TENCENT_ASR_ENGINE = '16k_zh_en_speaker_2.0'
export const TENCENT_ASR_HOST = 'asr.cloud.tencent.com'

const ASR_PATH = '/asr/v2/'
const SIGNATURE_TTL_SECONDS = 24 * 60 * 60

function envText(value) {
  return typeof value === 'string' ? value.trim() : ''
}

/**
 * 读取腾讯云语音识别（实时 WebSocket V2）的配置。
 *
 * 这里用的是腾讯云账号的 AppID / SecretId / SecretKey，不是腾讯会议企业自建应用的
 * AppId / SecretId / SecretKey。两套凭据不能混用。
 */
export function readTencentAsrConfig(env = process.env) {
  const config = {
    appId: envText(env.TENCENT_ASR_APP_ID),
    secretId: envText(env.TENCENT_ASR_SECRET_ID),
    secretKey: envText(env.TENCENT_ASR_SECRET_KEY),
    engine: envText(env.TENCENT_ASR_ENGINE) || DEFAULT_TENCENT_ASR_ENGINE,
    sentenceStrategy: envText(env.TENCENT_ASR_SENTENCE_STRATEGY) || '1'
  }
  const missing = []
  if (!config.appId) missing.push('TENCENT_ASR_APP_ID')
  if (!config.secretId) missing.push('TENCENT_ASR_SECRET_ID')
  if (!config.secretKey) missing.push('TENCENT_ASR_SECRET_KEY')
  if (!['0', '1'].includes(config.sentenceStrategy)) {
    missing.push('TENCENT_ASR_SENTENCE_STRATEGY（只能是 0 或 1）')
  }
  const requestedDiarization = envText(env.TENCENT_ASR_SPEAKER_DIARIZATION)
  config.speakerDiarization =
    requestedDiarization && ['0', '1'].includes(requestedDiarization)
      ? requestedDiarization
      : config.engine.includes('speaker')
        ? '1'
        : '0'
  return { config, missing, configured: missing.length === 0 }
}

export function missingTencentAsrMessage(missing = []) {
  return `腾讯云实时语音识别尚未配置完整：缺少 ${missing.join('、') || '凭据'}。请在知了「设置 → 能力与连接 → MCP 服务器 → tencent-meeting-minutes.minutes → 编辑」的密钥里填写腾讯云账号的 AppID、SecretId、SecretKey（不是腾讯会议企业自建应用的凭据）；保存后重启插件。`
}

/**
 * 生成腾讯云实时语音识别 V2 的签名 WebSocket 地址。
 *
 * 签名原文 = asr.cloud.tencent.com/asr/v2/<appid>?<按参数名字典序排列的原始参数>。
 * 用 SecretKey 做 HMAC-SHA1 后 Base64，再对整个 signature 做 URL 编码。真正的
 * SecretKey 只留在本进程里，永远不进入浏览器或面板。
 */
export function buildTencentAsrUrl(
  config,
  {
    voiceId = crypto.randomUUID(),
    nowSeconds = Math.floor(Date.now() / 1000),
    nonce = String(crypto.randomInt(1, 2_147_483_647)),
    host = TENCENT_ASR_HOST
  } = {}
) {
  if (!config?.appId || !config?.secretId || !config?.secretKey) {
    throw new Error('腾讯云实时语音识别缺少 AppID / SecretId / SecretKey')
  }
  const timestamp = Math.max(0, Math.round(Number(nowSeconds)))
  const params = {
    expired: String(timestamp + SIGNATURE_TTL_SECONDS),
    secretid: config.secretId,
    engine_model_type: config.engine || DEFAULT_TENCENT_ASR_ENGINE,
    nonce: String(nonce),
    timestamp: String(timestamp),
    voice_format: '1',
    voice_id: String(voiceId),
    needvad: '1',
    result_mod: '1',
    convert_num_mode: '1',
    reinforce_hotword: '0',
    speaker_diarization: config.speakerDiarization ?? (config.engine.includes('speaker') ? '1' : '0'),
    sentence_strategy: config.sentenceStrategy ?? '1'
  }
  const sortedKeys = Object.keys(params).sort()
  const canonicalQuery = sortedKeys
    .map((key) => `${key}=${params[key]}`)
    .join('&')
  const signString = `${host}${ASR_PATH}${config.appId}?${canonicalQuery}`
  const signature = crypto
    .createHmac('sha1', config.secretKey)
    .update(signString, 'utf8')
    .digest('base64')
  const encodedQuery = sortedKeys
    .map((key) => `${encodeURIComponent(key)}=${encodeURIComponent(params[key])}`)
    .join('&')
  return `wss://${host}${ASR_PATH}${encodeURIComponent(config.appId)}?${encodedQuery}&signature=${encodeURIComponent(signature)}`
}

function textOf(value) {
  return typeof value === 'string' ? value.trim() : ''
}

function finite(value, fallback) {
  if (typeof value === 'number' && Number.isFinite(value)) return value
  if (typeof value === 'string' && value.trim() && Number.isFinite(Number(value))) return Number(value)
  return fallback
}

/**
 * 把实时语音识别 V2 的 sentences.sentence_list 转成插件逐字稿行。
 * 同一句的非稳态文字和最终文字使用同一个 id，后到的内容覆盖先到的内容。
 */
export function normalizeAsrSentences(response, options = {}) {
  const rawSentences = response?.sentences
  const list = Array.isArray(rawSentences?.sentence_list)
    ? rawSentences.sentence_list
    : Array.isArray(rawSentences)
      ? rawSentences
      : Array.isArray(response?.sentence_list)
        ? response.sentence_list
        : []
  const voiceId = options.voiceId || response?.voice_id || 'live'
  const lines = []
  for (let index = 0; index < list.length; index++) {
    const sentence = list[index]
    if (!sentence || typeof sentence !== 'object') continue
    const text = textOf(sentence.sentence ?? sentence.text ?? sentence.voice_text_str)
    if (!text) continue
    const sentenceId = sentence.sentence_id ?? sentence.id ?? index
    const speakerValue = finite(sentence.speaker_id ?? sentence.speakerId, -1)
    const startMs = finite(sentence.start_time ?? sentence.startTime ?? sentence.start_ms, undefined)
    const endMs = finite(sentence.end_time ?? sentence.endTime ?? sentence.end_ms, undefined)
    const isFinal = finite(sentence.sentence_type ?? sentence.sentenceType ?? sentence.type, 0) === 1
    lines.push({
      id: `asr:${voiceId}:${sentenceId}`,
      text: text.slice(0, 10_000),
      ...(speakerValue >= 0
        ? {
            speaker: `说话人 ${Math.floor(speakerValue) + 1}`,
            speakerId: `tencent-speaker-${Math.floor(speakerValue)}`
          }
        : {}),
      ...(startMs !== undefined && startMs >= 0 ? { startMs: Math.round(startMs) } : {}),
      ...(endMs !== undefined && endMs >= 0 ? { endMs: Math.round(endMs) } : {}),
      final: isFinal
    })
  }
  return lines
}

export class TencentAsrError extends Error {
  constructor(message, options = {}) {
    super(message)
    this.name = 'TencentAsrError'
    this.code = options.code
  }
}

function openState(value) {
  return value === 1 || value === 'open'
}

/**
 * 一条实时语音识别连接。输入是 16k / 16bit / 单声道的小端 PCM，
 * 输出是带说话人编号和确定/非确定状态的句子列表。
 */
export class TencentRealtimeAsr {
  constructor({
    config,
    voiceId = crypto.randomUUID(),
    WebSocketImpl = globalThis.WebSocket,
    onSentences = () => {},
    onState = () => {},
    connectTimeoutMs = 8000,
    endTimeoutMs = 8000,
    nowSeconds,
    nonce,
    host
  }) {
    this.config = config
    this.voiceId = voiceId
    this.WebSocketImpl = WebSocketImpl
    this.onSentences = onSentences
    this.onState = onState
    this.connectTimeoutMs = connectTimeoutMs
    this.endTimeoutMs = endTimeoutMs
    this.nowSeconds = nowSeconds
    this.nonce = nonce
    this.host = host
    this.socket = undefined
    this.ended = false
    this.finished = false
    this.failure = undefined
    this._connectWaiters = []
    this._endWaiters = []
    this._state = 'idle'
  }

  setState(state, detail) {
    this._state = state
    try {
      this.onState(state, detail)
    } catch {
      // 状态回调不应该打断正在进行的音频流。
    }
  }

  _settleConnect(error) {
    for (const waiter of this._connectWaiters.splice(0)) {
      if (error) waiter.reject(error)
      else waiter.resolve()
    }
  }

  _settleEnd(value = { complete: this.ended }) {
    for (const waiter of this._endWaiters.splice(0)) waiter.resolve(value)
  }

  _fail(error) {
    if (this.failure) return
    const failure = error instanceof Error ? error : new Error(String(error))
    this.failure = failure
    this.setState('error', { message: failure.message, code: failure.code })
    this._settleConnect(failure)
    this._settleEnd({ complete: false, error: failure })
    this._closeSocket()
  }

  _closeSocket() {
    const socket = this.socket
    if (!socket) return
    try {
      const state = socket.readyState
      if (state === 0 || state === 1 || state === 'connecting' || state === 'open') {
        socket.close(1000, 'client finished')
      }
    } catch {
      // 连接已经被对方关闭时，close() 也可能报错。
    }
  }

  connect() {
    if (this.socket) return Promise.reject(new Error('这条实时语音识别连接已经开始'))
    if (typeof this.WebSocketImpl !== 'function') {
      return Promise.reject(
        new Error('实时语音识别需要 Node.js 22+ 内置的 WebSocket；请升级知了运行环境使用的 Node.js。')
      )
    }
    const url = buildTencentAsrUrl(this.config, {
      voiceId: this.voiceId,
      ...(this.nowSeconds !== undefined ? { nowSeconds: this.nowSeconds } : {}),
      ...(this.nonce !== undefined ? { nonce: this.nonce } : {}),
      ...(this.host ? { host: this.host } : {})
    })
    this.setState('connecting')
    return new Promise((resolve, reject) => {
      this._connectWaiters.push({ resolve, reject })
      let opened = false
      let socket
      try {
        socket = new this.WebSocketImpl(url)
      } catch (error) {
        this._fail(error)
        return
      }
      this.socket = socket
      try {
        socket.binaryType = 'arraybuffer'
      } catch {
        // 某些 WebSocket 实现不允许改 binaryType。
      }
      const timer = setTimeout(() => {
        if (!opened) this._fail(new Error('连接腾讯云实时语音识别超时'))
      }, this.connectTimeoutMs)
      timer.unref?.()
      socket.addEventListener('open', () => {
        opened = true
        clearTimeout(timer)
        if (this.failure) return
        this.setState('active')
        this._settleConnect()
      })
      socket.addEventListener('message', (event) => {
        this._handleMessage(event?.data)
      })
      socket.addEventListener('error', () => {
        clearTimeout(timer)
        if (this.finished) return
        this._fail(new Error('腾讯云实时语音识别连接出错；请检查网络、凭据、引擎名和账号是否已开通语音识别'))
      })
      socket.addEventListener('close', (event) => {
        clearTimeout(timer)
        if (this.finished || this.failure) return
        if (!opened) {
          this._fail(new Error('腾讯云实时语音识别连接被拒绝；请检查凭据、AppID、引擎名和账号是否已开通语音识别'))
          return
        }
        if (this.ended) {
          this.finished = true
          this._settleEnd({ complete: true })
          this.setState('ended')
          return
        }
        this._fail(
          new Error(`腾讯云实时语音识别连接中断（${event?.code ?? 'unknown'}）；已保存的录音和文字仍在，可停止后重新开始。`)
        )
      })
    })
  }

  _handleMessage(data) {
    let payload
    try {
      const text =
        typeof data === 'string'
          ? data
          : data instanceof ArrayBuffer
            ? new TextDecoder().decode(new Uint8Array(data))
            : data instanceof Uint8Array
              ? new TextDecoder().decode(data)
              : String(data)
      payload = JSON.parse(text)
    } catch {
      this._fail(new Error('腾讯云实时语音识别返回了无法解析的消息'))
      return
    }
    if (!payload || typeof payload !== 'object') return
    if (payload.code !== undefined && Number(payload.code) !== 0) {
      this._fail(
        new TencentAsrError(
          `腾讯云实时语音识别返回错误 ${payload.code}：${payload.message || '未提供错误说明'}`,
          { code: payload.code }
        )
      )
      return
    }
    const lines = normalizeAsrSentences(payload, { voiceId: this.voiceId })
    if (lines.length) {
      try {
        this.onSentences(lines, payload)
      } catch (error) {
        this._fail(error)
        return
      }
    }
    if (Number(payload.final) === 1) {
      this.ended = true
      this.finished = true
      this.setState('ended')
      this._settleEnd({ complete: true })
      this._closeSocket()
    }
  }

  write(chunk) {
    if (this.failure || this.ended || this.finished) return false
    const socket = this.socket
    if (!socket || !openState(socket.readyState)) return false
    try {
      socket.send(chunk)
      return true
    } catch {
      return false
    }
  }

  async finish(endTimeoutMs = this.endTimeoutMs) {
    if (this.finished) return { complete: this.ended, ...(this.failure ? { error: this.failure } : {}) }
    if (this.failure) return { complete: false, error: this.failure }
    const socket = this.socket
    if (!socket || !openState(socket.readyState)) {
      this._closeSocket()
      return { complete: false }
    }
    try {
      socket.send(JSON.stringify({ type: 'end' }))
    } catch (error) {
      this._fail(error)
      return { complete: false, error: this.failure }
    }
    const result = await new Promise((resolve) => {
      let timer
      const timeout = new Promise((resolveTimeout) => {
        timer = setTimeout(
          () => resolveTimeout({ complete: false, timedOut: true }),
          Math.max(1, Number(endTimeoutMs) || this.endTimeoutMs)
        )
        timer.unref?.()
      })
      this._endWaiters.push({
        resolve: (value) => {
          clearTimeout(timer)
          resolve(value)
        }
      })
      void timeout.then((value) => {
        if (value.timedOut) resolve(value)
      })
    })
    this.finished = true
    if (!this.ended) {
      this.setState('ended', { timedOut: true })
      this._closeSocket()
    }
    return result
  }

  abort(reason = 'stopped') {
    if (this.finished) return
    this.finished = true
    this._settleConnect(new Error(reason))
    this._settleEnd({ complete: false, aborted: true })
    this.setState('closed', { reason })
    this._closeSocket()
  }
}
