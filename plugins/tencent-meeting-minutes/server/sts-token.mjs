import fs from 'node:fs'
import path from 'node:path'

const STORE_VERSION = 1
const EXPIRY_MARGIN_MS = 60_000

function normalizeExpiry(value) {
  const n = Number(value)
  if (!Number.isFinite(n) || n <= 0) return 0
  // 腾讯的 expire_ts 文档没有写单位；毫秒时间戳大于 10^12，秒级时间戳则需要 *1000。
  return n >= 1_000_000_000_000 ? Math.round(n) : Math.round(n * 1000)
}

/**
 * 企业自建应用 STS Token 的本地存储。
 *
 * 由腾讯通过 `common.sts-token` Webhook 下发。插件不把它暴露给面板或模型工具，
 * 只在调用需要 STS-Token 的接口时放进请求 Header。文件权限 0600，原子替换写入。
 */
export class StsTokenStore {
  constructor(dataDir) {
    if (!dataDir || typeof dataDir !== 'string') throw new Error('没有配置插件数据目录（PLUGIN_DATA）')
    this.dataDir = path.resolve(dataDir)
    this.file = path.join(this.dataDir, 'tencent-sts.json')
  }

  read() {
    try {
      if (!fs.existsSync(this.file)) return undefined
      const parsed = JSON.parse(fs.readFileSync(this.file, 'utf8'))
      if (!parsed || typeof parsed.token !== 'string' || !parsed.token.trim()) return undefined
      return {
        token: parsed.token.trim(),
        expiresAt: normalizeExpiry(parsed.expiresAt),
        ...(typeof parsed.reqId === 'string' && parsed.reqId ? { reqId: parsed.reqId } : {}),
        ...(Number.isFinite(parsed.savedAt) ? { savedAt: parsed.savedAt } : {})
      }
    } catch {
      return undefined
    }
  }

  save({ token, expiresAt, reqId } = {}) {
    const value = typeof token === 'string' ? token.trim() : ''
    if (!value) throw new Error('STS Token 不能为空')
    const record = {
      version: STORE_VERSION,
      token: value,
      expiresAt: normalizeExpiry(expiresAt),
      ...(typeof reqId === 'string' && reqId ? { reqId } : {}),
      savedAt: Date.now()
    }
    fs.mkdirSync(this.dataDir, { recursive: true, mode: 0o700 })
    const tmp = `${this.file}.${process.pid}.tmp`
    fs.writeFileSync(tmp, JSON.stringify(record, null, 2), { encoding: 'utf8', mode: 0o600 })
    fs.renameSync(tmp, this.file)
    return record
  }

  clear() {
    try {
      fs.rmSync(this.file, { force: true })
    } catch {
      /* ignore */
    }
  }

  validToken(now = Date.now()) {
    const record = this.read()
    if (!record?.token) return ''
    if (!record.expiresAt || record.expiresAt - EXPIRY_MARGIN_MS <= now) return ''
    return record.token
  }

  /** 供状态/面板展示：只给是否存在、是否有效、过期时间，绝不返回 token。 */
  describe(now = Date.now()) {
    const record = this.read()
    if (!record?.token) return { present: false, valid: false }
    return {
      present: true,
      valid: record.expiresAt - EXPIRY_MARGIN_MS > now,
      ...(record.expiresAt ? { expiresAt: record.expiresAt } : {}),
      ...(record.savedAt ? { savedAt: record.savedAt } : {})
    }
  }
}
