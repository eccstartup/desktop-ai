import crypto from 'node:crypto'

const API_BASE = 'https://api.meeting.qq.com'

/**
 * 腾讯会议企业自建应用 AK/SK 签名。算法见官方文档：
 * https://cloud.tencent.com/document/product/1095/42413
 *
 * 注意：最终签名是「HMAC-SHA256 十六进制字符串的 ASCII 字节」再做 Base64，
 * 而不是直接把 HMAC 的二进制结果做 Base64。
 */
export function signAkSkRequest({
  secretId,
  secretKey,
  method,
  nonce,
  timestamp,
  requestUri,
  requestBody = ''
}) {
  const headerString = `X-TC-Key=${secretId}&X-TC-Nonce=${nonce}&X-TC-Timestamp=${timestamp}`
  const stringToSign = `${String(method).toUpperCase()}\n${headerString}\n${requestUri}\n${requestBody}`
  const digestHex = crypto
    .createHmac('sha256', String(secretKey))
    .update(stringToSign, 'utf8')
    .digest('hex')
  return Buffer.from(digestHex, 'utf8').toString('base64')
}

export class TencentMeetingApiError extends Error {
  constructor(message, options = {}) {
    super(message)
    this.name = 'TencentMeetingApiError'
    this.httpStatus = options.httpStatus
    this.code = options.code
  }
}

export function readTencentMeetingConfig(env = process.env) {
  const config = {
    appId: env.TMEET_AKSK_APP_ID?.trim() ?? '',
    sdkId: env.TMEET_AKSK_SDK_ID?.trim() ?? '',
    secretId: env.TMEET_AKSK_SECRET_ID?.trim() ?? '',
    secretKey: env.TMEET_AKSK_SECRET_KEY?.trim() ?? '',
    operatorId: env.TMEET_OPERATOR_ID?.trim() ?? '',
    operatorIdType: Number(env.TMEET_OPERATOR_ID_TYPE || 1),
    registered: '1'
  }
  const missing = []
  if (!config.appId) missing.push('TMEET_AKSK_APP_ID')
  if (!config.secretId) missing.push('TMEET_AKSK_SECRET_ID')
  if (!config.secretKey) missing.push('TMEET_AKSK_SECRET_KEY')
  if (!config.operatorId) missing.push('TMEET_OPERATOR_ID')
  if (![1, 2].includes(config.operatorIdType)) missing.push('TMEET_OPERATOR_ID_TYPE（只能是 1 或 2）')
  return { config, missing, configured: missing.length === 0 }
}

export function readTencentLiveConfig(env = process.env) {
  const base = readTencentMeetingConfig(env)
  const config = { ...base.config, instanceId: Number(env.TMEET_INSTANCE_ID || 1) }
  const missing = [...base.missing]
  if (!Number.isFinite(config.instanceId) || config.instanceId < 0) missing.push('TMEET_INSTANCE_ID')
  return { config, missing, configured: missing.length === 0 }
}

export class TencentMeetingApi {
  constructor(config, options = {}) {
    this.config = config
    this.base = options.baseUrl ?? API_BASE
    this.fetchImpl = options.fetch ?? globalThis.fetch
    this.nowSeconds = options.nowSeconds ?? (() => Math.floor(Date.now() / 1000))
    this.nonce = options.nonce ?? (() => String(crypto.randomInt(1, 2_147_483_647)))
    this.stsToken = options.stsToken ?? ''
  }

  /** 设置/清除企业自建应用票据（STS-Token）。读取逐字稿详情和回顾详情时使用。 */
  setStsToken(token) {
    this.stsToken = typeof token === 'string' ? token.trim() : ''
    return this
  }

  compactBody(body) {
    return body === undefined ? '' : JSON.stringify(body)
  }

  headersFor(method, requestUri, requestBody) {
    const timestamp = String(this.nowSeconds())
    const nonce = this.nonce()
    const config = this.config
    return {
      'Content-Type': 'application/json',
      'X-TC-Timestamp': timestamp,
      'X-TC-Nonce': nonce,
      'X-TC-Key': config.secretId,
      'X-TC-Signature': signAkSkRequest({
        secretId: config.secretId,
        secretKey: config.secretKey,
        method,
        nonce,
        timestamp,
        requestUri,
        requestBody
      }),
      AppId: config.appId,
      ...(config.sdkId ? { SdkId: config.sdkId } : {}),
      'X-TC-Registered': config.registered ?? '1',
      ...(this.stsToken ? { 'STS-Token': this.stsToken } : {})
    }
  }

  async request(method, requestUri, body) {
    const normalizedMethod = String(method).toUpperCase()
    const requestBody = this.compactBody(body)
    const headers = this.headersFor(normalizedMethod, requestUri, requestBody)
    const response = await this.fetchImpl(`${this.base}${requestUri}`, {
      method: normalizedMethod,
      headers,
      ...(requestBody ? { body: requestBody } : {})
    })
    const raw = await response.text().catch(() => '')
    let parsed
    try {
      parsed = raw ? JSON.parse(raw) : {}
    } catch {
      parsed = undefined
    }
    const errorInfo = parsed?.error_info
    if (!response.ok || errorInfo) {
      const message =
        errorInfo?.message ||
        (typeof parsed?.message === 'string' ? parsed.message : '') ||
        (typeof parsed?.error === 'string' ? parsed.error : '') ||
        `HTTP ${response.status}`
      throw new TencentMeetingApiError(`腾讯会议接口请求失败：${String(message).slice(0, 500)}`, {
        httpStatus: response.status,
        code: errorInfo?.new_error_code ?? errorInfo?.error_code ?? parsed?.code
      })
    }
    return parsed ?? {}
  }

  async setTranscript(meetingId, enabled) {
    const id = String(meetingId)
    return this.request(
      'PUT',
      `/v1/real-control/meetings/${encodeURIComponent(id)}/asr`,
      {
        operator_id: this.config.operatorId,
        operator_id_type: this.config.operatorIdType,
        instance_id: this.config.instanceId,
        is_open: Boolean(enabled),
        open_asr_view: 0
      }
    )
  }

  async setAsrPush(meetingId, enabled) {
    return this.request('POST', '/v1/asr/push-status', {
      meeting_id: String(meetingId),
      operator_id_type: this.config.operatorIdType,
      operator_id: this.config.operatorId,
      is_open: Boolean(enabled)
    })
  }

  async getMeeting(meetingId) {
    const query = new URLSearchParams({
      instanceid: String(this.config.instanceId),
      operator_id: this.config.operatorId,
      operator_id_type: String(this.config.operatorIdType)
    })
    return this.request('GET', `/v1/meetings/${encodeURIComponent(String(meetingId))}?${query.toString()}`)
  }

  /**
   * 查询会议回顾列表。时间范围最多 31 天，page_size 最大 20。
   * 官方文档：https://cloud.tencent.com/document/product/1095/51189
   */
  async listRecords({
    startTime,
    endTime,
    page = 1,
    pageSize = 20,
    meetingId,
    meetingCode
  } = {}) {
    const query = new URLSearchParams({
      start_time: String(startTime),
      end_time: String(endTime),
      operator_id: this.config.operatorId,
      operator_id_type: String(this.config.operatorIdType),
      page_size: String(Math.max(1, Math.min(20, Math.round(pageSize)))),
      page: String(Math.max(1, Math.round(page)))
    })
    if (meetingId) query.set('meeting_id', String(meetingId))
    if (meetingCode) query.set('meeting_code', String(meetingCode))
    return this.request('GET', `/v1/records?${query.toString()}`)
  }

  /**
   * 查询逐字稿详情。新创建的自建应用必须在 Header 携带 STS-Token（本类会带上已设置的票据）。
   * 官方文档：https://cloud.tencent.com/document/product/1095/65111
   */
  async getTranscriptDetails({ recordFileId, meetingId, pid, limit, transcriptsType } = {}) {
    const query = new URLSearchParams({
      record_file_id: String(recordFileId),
      operator_id: this.config.operatorId,
      operator_id_type: String(this.config.operatorIdType)
    })
    if (meetingId) query.set('meeting_id', String(meetingId))
    if (pid !== undefined && pid !== null && pid !== '') query.set('pid', String(pid))
    if (limit !== undefined && limit !== null) query.set('limit', String(limit))
    if (transcriptsType !== undefined && transcriptsType !== null) {
      query.set('transcripts_type', String(transcriptsType))
    }
    return this.request('GET', `/v1/records/transcripts/details?${query.toString()}`)
  }

  /**
   * 查询单个云录制的智能纪要（text_type=2 为 Markdown）。
   * 官方文档：https://cloud.tencent.com/document/product/1095/109458
   */
  async getSmartMinutes(recordFileId, { lang = 'zh', textType = 2 } = {}) {
    const query = new URLSearchParams({
      operator_id_type: String(this.config.operatorIdType),
      operator_id: this.config.operatorId,
      lang,
      text_type: String(textType)
    })
    return this.request(
      'GET',
      `/v1/smart/minutes/${encodeURIComponent(String(recordFileId))}?${query.toString()}`
    )
  }

  /**
   * 查询单个回顾详情（含音频/视频临时下载地址）。新创建的自建应用同样需要 STS-Token。
   * 官方文档：https://cloud.tencent.com/document/product/1095/51180
   */
  async getRecordAddress(recordFileId) {
    const query = new URLSearchParams({
      operator_id: this.config.operatorId,
      operator_id_type: String(this.config.operatorIdType)
    })
    return this.request(
      'GET',
      `/v1/addresses/${encodeURIComponent(String(recordFileId))}?${query.toString()}`
    )
  }

  /**
   * 触发生成企业自建应用 STS Token。腾讯不会在响应里返回票据，而是通过
   * common.sts-token Webhook 推送；调用方需要把结果保存在本地。
   * 官方文档：https://cloud.tencent.com/document/product/1095/127650
   */
  async requestStsToken(validTime = 6) {
    const hours = [6, 12, 24].includes(Number(validTime)) ? Number(validTime) : 6
    return this.request('POST', '/v1/app/sts-token', {
      operator_id: this.config.operatorId,
      operator_id_type: 1,
      valid_time: hours
    })
  }

  /**
   * 开启本场会议的实时逐字稿，并从腾讯会议开始推送 `meeting.asr-push`。
   * 只能用于用户本人主持、正在进行的会议。
   */
  async startLive(meetingId) {
    const id = String(meetingId)
    await this.setAsrPush(id, true)
    try {
      await this.setTranscript(id, true)
    } catch (error) {
      // 第二个接口没成功时，尽量收回第一个动作；失败时保留原始错误，不掩盖。
      await this.setAsrPush(id, false).catch(() => undefined)
      throw error
    }
    return { meetingId: id, pushEnabled: true, transcriptEnabled: true }
  }

  async stopLive(meetingId) {
    const id = String(meetingId)
    const results = await Promise.allSettled([this.setTranscript(id, false), this.setAsrPush(id, false)])
    const errors = results.filter((item) => item.status === 'rejected').map((item) => item.reason)
    if (errors.length) {
      throw new TencentMeetingApiError(
        `关闭实时逐字稿时有 ${errors.length} 个请求失败：${errors.map((item) => item?.message ?? String(item)).join('；').slice(0, 500)}`
      )
    }
    return { meetingId: id, pushEnabled: false, transcriptEnabled: false }
  }
}
