import crypto from 'node:crypto'

export class TencentWebhookError extends Error {
  constructor(message, status = 400) {
    super(message)
    this.name = 'TencentWebhookError'
    this.status = status
  }
}

function strings(value) {
  if (typeof value === 'string') return value
  if (Array.isArray(value)) return value.join(',')
  return ''
}

/** 官方签名：sha1(sort(token, timestamp, nonce, data) 拼接)。 */
export function tencentWebhookSignature({ token, timestamp, nonce, data }) {
  return crypto
    .createHash('sha1')
    .update([token, timestamp, nonce, data].map((value) => strings(value)).sort().join(''), 'utf8')
    .digest('hex')
}

export function verifyTencentWebhookSignature({ token, timestamp, nonce, data, signature }) {
  if (!token) throw new TencentWebhookError('未配置腾讯会议回调 Token', 503)
  const expected = tencentWebhookSignature({ token, timestamp, nonce, data })
  const provided = strings(signature).toLowerCase()
  if (expected.length !== provided.length) return false
  return crypto.timingSafeEqual(Buffer.from(expected, 'utf8'), Buffer.from(provided, 'utf8'))
}

function aesKeyFrom(encodingAESKey) {
  let key
  try {
    key = Buffer.from(`${encodingAESKey}=`, 'base64')
  } catch {
    throw new TencentWebhookError('腾讯会议回调 EncodingAESKey 不是有效的 Base64')
  }
  if (key.length !== 32) {
    throw new TencentWebhookError('腾讯会议回调 EncodingAESKey 应为 43 个字符，解码后是 32 字节')
  }
  return key
}

/** AES-256-CBC，IV 取 AESKey 前 16 字节，PKCS#7 填充。 */
export function decryptTencentWebhookData(encryptedBase64, encodingAESKey) {
  const key = aesKeyFrom(encodingAESKey)
  let encrypted
  try {
    encrypted = Buffer.from(encryptedBase64, 'base64')
  } catch {
    throw new TencentWebhookError('腾讯会议回调数据不是有效的 Base64')
  }
  if (!encrypted.length || encrypted.length % 16 !== 0) {
    throw new TencentWebhookError('腾讯会议回调密文长度不合法')
  }
  try {
    const decipher = crypto.createDecipheriv('aes-256-cbc', key, key.subarray(0, 16))
    return Buffer.concat([decipher.update(encrypted), decipher.final()]).toString('utf8')
  } catch {
    throw new TencentWebhookError('腾讯会议回调数据无法解密，请检查 EncodingAESKey')
  }
}

/**
 * 官方说明加密前的明文是 `msg + $key`。不同接入版本里后缀可能有差异，
 * 所以先直接解析；失败后再截取第一个 `{` 到最后一个 `}`。不把后缀当业务数据。
 */
export function parseTencentEventText(text) {
  const value = String(text ?? '').replace(/\0+$/g, '').trim()
  try {
    const parsed = JSON.parse(value)
    if (parsed && typeof parsed === 'object') return parsed
  } catch {
    /* 继续尝试截取 JSON 部分 */
  }
  const start = value.indexOf('{')
  const end = value.lastIndexOf('}')
  if (start >= 0 && end > start) {
    try {
      const parsed = JSON.parse(value.slice(start, end + 1))
      if (parsed && typeof parsed === 'object') return parsed
    } catch {
      /* 下面统一报错 */
    }
  }
  throw new TencentWebhookError('腾讯会议回调数据解密后不是有效的 JSON')
}

export function decodeTencentWebhookData(data, encodingAESKey) {
  if (!data || typeof data !== 'string') throw new TencentWebhookError('腾讯会议回调缺少 data')
  if (!encodingAESKey) {
    let text
    try {
      text = Buffer.from(data, 'base64').toString('utf8')
    } catch {
      throw new TencentWebhookError('腾讯会议回调 data 不是有效的 Base64')
    }
    return parseTencentEventText(text)
  }
  return parseTencentEventText(decryptTencentWebhookData(data, encodingAESKey))
}

function headerOf(headers, name) {
  const value = headers?.[name] ?? headers?.[name.toLowerCase()]
  return Array.isArray(value) ? value[0] : value
}

/**
 * 处理事件订阅 URL 的 GET 验证请求。成功时返回值就是腾讯要求原样响应的明文。
 */
export function answerTencentWebhookChallenge({ query, headers, token, encodingAESKey }) {
  const checkStr = strings(query?.check_str)
  const timestamp = strings(headerOf(headers, 'timestamp'))
  const nonce = strings(headerOf(headers, 'nonce'))
  const signature = strings(headerOf(headers, 'signature'))
  if (!checkStr || !timestamp || !nonce || !signature) {
    throw new TencentWebhookError('腾讯会议 URL 验证参数不完整')
  }
  if (
    !verifyTencentWebhookSignature({
      token,
      timestamp,
      nonce,
      data: checkStr,
      signature
    })
  ) {
    throw new TencentWebhookError('腾讯会议 URL 验证签名不通过', 403)
  }
  if (!encodingAESKey) {
    return Buffer.from(checkStr, 'base64').toString('utf8')
  }
  return decryptTencentWebhookData(checkStr, encodingAESKey)
}

/**
 * 校验并解开一次 POST 回调。headers 参数按 Node/Web 两种大小写习惯都能读。
 * body 必须是已经解析的 JSON 对象。
 */
export function decodeTencentWebhookPost({ body, headers, token, encodingAESKey }) {
  const data = strings(body?.data)
  const timestamp = strings(headerOf(headers, 'timestamp'))
  const nonce = strings(headerOf(headers, 'nonce'))
  const signature = strings(headerOf(headers, 'signature'))
  if (!data || !timestamp || !nonce || !signature) {
    throw new TencentWebhookError('腾讯会议回调参数不完整')
  }
  if (
    !verifyTencentWebhookSignature({
      token,
      timestamp,
      nonce,
      data,
      signature
    })
  ) {
    throw new TencentWebhookError('腾讯会议回调签名不通过', 403)
  }
  return decodeTencentWebhookData(data, encodingAESKey)
}

/** 测试或本地中继模拟用；生产 HTTP 路径仍会完整校验签名与加密。 */
export function sealTencentWebhookPost({ event, token, timestamp, nonce, encodingAESKey }) {
  const text = JSON.stringify(event)
  let data
  if (encodingAESKey) {
    const key = aesKeyFrom(encodingAESKey)
    const cipher = crypto.createCipheriv('aes-256-cbc', key, key.subarray(0, 16))
    data = Buffer.concat([cipher.update(text, 'utf8'), cipher.final()]).toString('base64')
  } else {
    data = Buffer.from(text, 'utf8').toString('base64')
  }
  const signature = tencentWebhookSignature({ token, timestamp, nonce, data })
  return { body: { data }, headers: { timestamp, nonce, signature } }
}
