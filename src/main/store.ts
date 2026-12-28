import { app, safeStorage } from 'electron'
import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import type { HistoryItem, Settings, Stats, StatsRow, Usage } from '../shared/types'
import { IS_WINDOWS, PLATFORM_INFO } from './platform'

const DEFAULTS: Settings = {
  model: 'deepseek-flash',
  baseUrl: 'https://api.deepseek.com',
  voice: 'Tingting',
  rate: 180,
  ttsEnabled: true,
  ttsEngine: 'say',
  dsVoice: 'stella',
  autoRead: true,
  screenTextReplies: true,
  screenTextDurationSec: 0,
  asrEnabled: true,
  collapseOnBlur: false,
  topLevel: 'floating',
  theme: 'dark',
  chatPanelSize: null,
  openAtLogin: false,
  showTray: true,
  orbSize: 132,
  stopShortcut: PLATFORM_INFO.shortcuts.stop,
  stepDelay: 900,
  roundDelay: 1500,
  jevEnabled: false,
  jevModel: 'jev-latest',
  jevBaseUrl: 'https://api.typesafe.ai',
  position: null,
  agent: {
    enabled: true,
    cuaEnabled: true,
    nativeTools: true,
    // 0 = 不限制（按计划默认不设预算）
    maxRounds: 0,
    maxToolCalls: 0,
    maxWallMs: 0,
    maxConsecutiveFailures: 0,
    maxCostUsd: 0,
    pauseOnBudget: true,
    confirmMode: false,
    stepRounds: 10,
    stepToolCalls: 20,
    stepWallMs: 5 * 60_000,
    stepCostUsd: 1,
    stepWebSearches: 20,
    autoMemory: true,
    trace: true,
    mcpDeferThreshold: 24,
    keepRounds: 6,
    setOfMark: false,
    ocrFallback: false,
    thinkingDepth: 'off',
    planModel: '',
    summaryModel: '',
    reviewModel: ''
  },
  memory: {
    enabled: true,
    autoWrite: 'low-risk',
    injectBudgetTokens: 800,
    topK: 8
  },
  skills: {
    enabled: true,
    maxIndex: 30,
    confirmScripts: false
  },
  web: {
    enabled: true,
    maxResults: 5,
    includeContent: false,
    fetchMaxChars: 12000,
    cacheTtlMs: 10 * 60_000,
    perTaskSearchLimit: 20,
    confirmMode: 'auto'
  },
  context: {
    windowTokens: 200_000,
    reserveTokens: 16_000,
    compactThreshold: 200_000,
    targetRatio: 0.6,
    keepRounds: 6
  },
  evidence: {
    retentionDays: 7
  },
  proactive: {
    enabled: true,
    quietHours: { from: '22:00', to: '08:00' },
    digestAt: '09:00',
    digestWindows: [],
    digestGroupBy: 'goal',
    digestWhenEmpty: 'skip',
    notifySystem: true,
    notifyInbox: true,
    dailyLimit: 20,
    remote: {
      enabled: false,
      endpoint: '',
      token: '',
      notifyViaIm: false,
      leaseMs: 10 * 60_000
    }
  },
  petNet: {
    enabled: true,
    maxConcurrentReadonly: 3,
    failureHintMs: 1500,
    showAnimations: true,
    nodeSize: 56,
    allowPeerMessages: true,
    followPet: true,
    stageWidth: 900,
    stageHeight: 620
  },
  im: {
    enabled: true,
    remoteReadOnly: false,
    writeMemory: true
  },
  project: {
    enabled: false,
    root: '',
    instructions: ''
  },
  collaboration: {
    enabled: true,
    allowWorkAccess: true,
    autoShareSummary: true,
    maxMessagesPerThread: 24,
    maxThreadsPerPair: 12,
    maxDepth: 6,
    finishedRetentionDays: 30
  },
  greeting: {
    enabled: false,
    position: 'top-right',
    onStartup: false,
    onNewInfo: true,
    showSuggestions: true
  }
}

const dir = (): string => app.getPath('userData')
const file = (name: string): string => path.join(dir(), name)

function readJSON<T>(name: string, fallback: T): T {
  try {
    return JSON.parse(fs.readFileSync(file(name), 'utf8')) as T
  } catch {
    return fallback
  }
}

function writeJSON(name: string, data: unknown): void {
  try {
    fs.mkdirSync(dir(), { recursive: true })
    const target = file(name)
    const tmp = `${target}.${process.pid}.tmp`
    fs.writeFileSync(tmp, JSON.stringify(data, null, 2), { encoding: 'utf8', mode: 0o600 })
    fs.renameSync(tmp, target)
  } catch {
    /* 磁盘问题不该让应用崩掉 */
  }
}

/** 其它能力模块共用的数据目录与 JSON 读写（均带 0600 权限） */
export function dataDir(): string {
  const d = dir()
  try {
    fs.mkdirSync(d, { recursive: true })
  } catch {
    /* ignore */
  }
  return d
}

export function dataPath(...parts: string[]): string {
  return path.join(dataDir(), ...parts)
}

export function readDataJson<T>(name: string, fallback: T): T {
  try {
    return JSON.parse(fs.readFileSync(dataPath(name), 'utf8')) as T
  } catch {
    return fallback
  }
}

export function writeDataJson(name: string, data: unknown, mode = 0o600): void {
  try {
    writeDataJsonDurable(name, data, mode)
  } catch {
    /* ignore */
  }
}

function fsyncDirectory(dir: string): void {
  if (process.platform === 'win32') return
  let fd: number | undefined
  try {
    fd = fs.openSync(dir, 'r')
    fs.fsyncSync(fd)
  } finally {
    if (fd !== undefined) fs.closeSync(fd)
  }
}

/**
 * 把文本原子写到真实目标：临时文件 → fsync → rename → fsync 目录。
 * 失败直接抛出；调用方必须决定是停止任务还是明确报错，不能假装保存成功。
 */
export function writeFileAtomicDurable(
  target: string,
  data: string | Buffer,
  options: { mode?: number } = {}
): void {
  const absolute = path.resolve(target)
  fs.mkdirSync(path.dirname(absolute), { recursive: true })
  const tmp = `${absolute}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`
  let fd: number | undefined
  try {
    fd = fs.openSync(tmp, 'wx', options.mode ?? 0o600)
    fs.writeFileSync(fd, data, typeof data === 'string' ? 'utf8' : undefined)
    fs.fsyncSync(fd)
    fs.closeSync(fd)
    fd = undefined
    fs.renameSync(tmp, absolute)
    fsyncDirectory(path.dirname(absolute))
  } catch (err) {
    if (fd !== undefined) {
      try {
        fs.closeSync(fd)
      } catch {
        /* ignore cleanup failure */
      }
    }
    try {
      fs.rmSync(tmp, { force: true })
    } catch {
      /* ignore cleanup failure */
    }
    throw err
  }
}

/** 和 writeDataJson 相同的文件布局，但真正落盘并把错误交给调用方。 */
export function writeDataJsonDurable(name: string, data: unknown, mode = 0o600): void {
  writeFileAtomicDurable(dataPath(name), JSON.stringify(data, null, 2), { mode })
}

/** 仅给可丢弃的子代理辅助任务使用的快速原子替换：不 fsync，主任务/交付状态仍走 Durable。 */
export function writeDataJsonFast(name: string, data: unknown, mode = 0o600): void {
  fs.mkdirSync(path.dirname(dataPath(name)), { recursive: true })
  const target = dataPath(name)
  const tmp = `${target}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`
  try {
    fs.writeFileSync(tmp, JSON.stringify(data, null, 2), { encoding: 'utf8', mode })
    fs.renameSync(tmp, target)
  } catch (err) {
    try {
      fs.rmSync(tmp, { force: true })
    } catch {
      /* ignore cleanup failure */
    }
    throw err
  }
}

export function appendJsonl(name: string, rows: unknown[]): void {
  try {
    fs.mkdirSync(path.dirname(dataPath(name)), { recursive: true })
    if (!rows.length) return
    fs.appendFileSync(
      dataPath(name),
      rows.map((r) => JSON.stringify(r)).join('\n') + '\n',
      { encoding: 'utf8', mode: 0o600 }
    )
  } catch {
    /* ignore */
  }
}

/** 追加任务事件；写盘完成（fsync）后才返回，失败直接抛出。 */
export function appendJsonlDurable(name: string, rows: unknown[]): void {
  if (!rows.length) return
  const target = dataPath(name)
  fs.mkdirSync(path.dirname(target), { recursive: true })
  const existed = fs.existsSync(target)
  const fd = fs.openSync(target, 'a', 0o600)
  try {
    fs.writeFileSync(fd, rows.map((r) => JSON.stringify(r)).join('\n') + '\n', 'utf8')
    fs.fsyncSync(fd)
  } finally {
    fs.closeSync(fd)
  }
  // 新建文件时目录项也要落盘；已有文件的追加只需 fsync 文件本身，避免无谓的目录同步争用。
  if (!existed) fsyncDirectory(path.dirname(target))
}

export function readJsonl<T>(name: string): T[] {
  try {
    return fs
      .readFileSync(dataPath(name), 'utf8')
      .split('\n')
      .filter(Boolean)
      .flatMap((l) => {
        try {
          return [JSON.parse(l) as T]
        } catch {
          return []
        }
      })
  } catch {
    return []
  }
}

export function writeJsonl(name: string, rows: unknown[]): void {
  try {
    fs.mkdirSync(path.dirname(dataPath(name)), { recursive: true })
    const target = dataPath(name)
    const tmp = `${target}.${process.pid}.tmp`
    fs.writeFileSync(
      tmp,
      rows.map((r) => JSON.stringify(r)).join('\n') + (rows.length ? '\n' : ''),
      { encoding: 'utf8', mode: 0o600 }
    )
    fs.renameSync(tmp, target)
  } catch {
    /* ignore */
  }
}

/** 用设备密钥做 AES-256-GCM 加解密（MCP / IM 凭据复用） */
export function encryptSecret(plain: string): Buffer {
  const iv = crypto.randomBytes(12)
  const cipher = crypto.createCipheriv('aes-256-gcm', deviceKey(), iv)
  const encrypted = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()])
  const tag = cipher.getAuthTag()
  return Buffer.concat([iv, tag, encrypted])
}

export function decryptSecret(buf: Buffer): string {
  if (buf.length < 29) throw new Error('bad secret')
  const iv = buf.subarray(0, 12)
  const tag = buf.subarray(12, 28)
  const data = buf.subarray(28)
  const decipher = crypto.createDecipheriv('aes-256-gcm', deviceKey(), iv)
  decipher.setAuthTag(tag)
  return Buffer.concat([decipher.update(data), decipher.final()]).toString('utf8')
}

export function readSecretMap(name: string): Record<string, string> {
  try {
    const buf = fs.readFileSync(dataPath(name))
    if (!buf.length) return {}
    return JSON.parse(decryptSecret(buf)) as Record<string, string>
  } catch {
    return {}
  }
}

export function writeSecretMap(name: string, map: Record<string, string>): void {
  try {
    fs.mkdirSync(path.dirname(dataPath(name)), { recursive: true })
    const target = dataPath(name)
    const tmp = `${target}.${process.pid}.tmp`
    fs.writeFileSync(tmp, encryptSecret(JSON.stringify(map)), { mode: 0o600 })
    fs.renameSync(tmp, target)
  } catch {
    /* ignore */
  }
}

let cached: Settings | null = null

const SETTING_KEYS = Object.keys(DEFAULTS) as Array<keyof Settings>

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return Boolean(v) && typeof v === 'object' && !Array.isArray(v)
}

function mergePlain(base: unknown, patch: unknown): unknown {
  if (!isPlainObject(base) || !isPlainObject(patch)) return patch
  const out: Record<string, unknown> = { ...base }
  for (const [k, v] of Object.entries(patch)) {
    if (k === '__proto__' || k === 'constructor' || k === 'prototype') continue
    out[k] = isPlainObject(v) && isPlainObject(base[k]) ? mergePlain(base[k], v) : v
  }
  return out
}

/** 只接受已知顶层字段；嵌套配置做深合并，避免新加的默认字段被部分更新抹掉 */
function mergeSettings(base: Settings, patch: Partial<Settings> | Record<string, unknown>): Settings {
  const out = { ...base } as Record<string, unknown>
  for (const key of SETTING_KEYS) {
    if (!Object.prototype.hasOwnProperty.call(patch, key)) continue
    const value = (patch as Record<string, unknown>)[key]
    if (value === undefined) continue
    const def = DEFAULTS[key]
    if (isPlainObject(def)) {
      if (!isPlainObject(value)) continue
      out[key] = mergePlain(base[key], value)
    } else if (def === null) {
      if (value !== null && !isPlainObject(value)) continue
      out[key] = value
    } else if (typeof value !== typeof def) {
      continue
    } else if (key === 'theme' && value !== 'system' && value !== 'light' && value !== 'dark') {
      continue
    } else {
      out[key] = value
    }
  }
  return out as unknown as Settings
}

export function getSettings(): Settings {
  if (!cached) {
    const stored = readJSON<Record<string, unknown>>('settings.json', {})
    const agent = stored['agent']
    if (agent && typeof agent === 'object') {
      const legacy = agent as Record<string, unknown>
      // 兼容旧版 planningThinking 布尔项
      if (legacy['thinkingDepth'] === undefined && legacy['planningThinking'] === true) {
        legacy['thinkingDepth'] = 'plan'
      }
      delete legacy['planningThinking']
    }
    cached = mergeSettings(DEFAULTS, stored)
  }
  return cached
}

export function setSettings(patch: Partial<Settings>): Settings {
  const next = mergeSettings(getSettings(), patch)
  cached = next
  writeJSON('settings.json', next)
  return next
}

/* ---------------- API Key（Keychain） ---------------- */

const SECRET = 'secret.bin'
const DEVICE_KEY = 'device.key'

/**
 * API Key 存在应用私有目录里，用 AES-256-GCM 加密，密钥文件权限 600。
 * 不用系统钥匙串：ad-hoc 签名的应用每次重新打包都会触发那个又丑又吓人的
 * 「想要访问钥匙串」系统弹窗。
 */
function deviceKey(): Buffer {
  if (IS_WINDOWS) {
    try {
      const buf = fs.readFileSync(file(DEVICE_KEY))
      if (buf.length === 32) return buf
      const text = buf.toString('utf8').trim()
      if (text.startsWith('dpapi:') && safeStorage.isEncryptionAvailable()) {
        const plain = safeStorage.decryptString(Buffer.from(text.slice(6), 'base64'))
        const key = Buffer.from(plain, 'base64')
        if (key.length === 32) return key
      }
    } catch {
      /* 没有或损坏，下面重新生成 */
    }
    const key = crypto.randomBytes(32)
    try {
      fs.mkdirSync(dir(), { recursive: true })
      if (safeStorage.isEncryptionAvailable()) {
        const encrypted = safeStorage.encryptString(key.toString('base64'))
        fs.writeFileSync(file(DEVICE_KEY), `dpapi:${encrypted.toString('base64')}`, { mode: 0o600 })
      } else {
        fs.writeFileSync(file(DEVICE_KEY), key, { mode: 0o600 })
      }
    } catch {
      /* ignore */
    }
    return key
  }
  try {
    const buf = fs.readFileSync(file(DEVICE_KEY))
    if (buf.length === 32) return buf
  } catch {
    /* 还没有，下面生成 */
  }
  const key = crypto.randomBytes(32)
  try {
    fs.mkdirSync(dir(), { recursive: true })
    fs.writeFileSync(file(DEVICE_KEY), key, { mode: 0o600 })
  } catch {
    /* ignore */
  }
  return key
}

export function getApiKey(): string {
  try {
    const buf = fs.readFileSync(file(SECRET))
    if (buf.length < 29) throw new Error('bad secret')
    const iv = buf.subarray(0, 12)
    const tag = buf.subarray(12, 28)
    const data = buf.subarray(28)
    const decipher = crypto.createDecipheriv('aes-256-gcm', deviceKey(), iv)
    decipher.setAuthTag(tag)
    return Buffer.concat([decipher.update(data), decipher.final()]).toString('utf8')
  } catch {
    return process.env['DEEPSEEK_API_KEY'] ?? ''
  }
}

export function hasApiKey(): boolean {
  return getApiKey().trim().length > 0
}

export function setApiKey(key: string): void {
  const k = key.trim()
  try {
    fs.mkdirSync(dir(), { recursive: true })
    if (!k) {
      fs.rmSync(file(SECRET), { force: true })
      return
    }
    const iv = crypto.randomBytes(12)
    const cipher = crypto.createCipheriv('aes-256-gcm', deviceKey(), iv)
    const encrypted = Buffer.concat([cipher.update(k, 'utf8'), cipher.final()])
    const tag = cipher.getAuthTag()
    fs.writeFileSync(file(SECRET), Buffer.concat([iv, tag, encrypted]), { mode: 0o600 })
  } catch {
    /* ignore */
  }
}

const JEV_SECRET = 'jev.bin'

export function getJevKey(): string {
  try {
    const buf = fs.readFileSync(file(JEV_SECRET))
    if (buf.length < 29) throw new Error('bad')
    const iv = buf.subarray(0, 12)
    const tag = buf.subarray(12, 28)
    const data = buf.subarray(28)
    const decipher = crypto.createDecipheriv('aes-256-gcm', deviceKey(), iv)
    decipher.setAuthTag(tag)
    return Buffer.concat([decipher.update(data), decipher.final()]).toString('utf8')
  } catch {
    return process.env['JEVMODEL_API_KEY'] ?? ''
  }
}

export function hasJevKey(): boolean {
  return getJevKey().trim().length > 0
}

export function setJevKey(key: string): void {
  const k = key.trim()
  try {
    fs.mkdirSync(dir(), { recursive: true })
    if (!k) {
      fs.rmSync(file(JEV_SECRET), { force: true })
      return
    }
    const iv = crypto.randomBytes(12)
    const cipher = crypto.createCipheriv('aes-256-gcm', deviceKey(), iv)
    const encrypted = Buffer.concat([cipher.update(k, 'utf8'), cipher.final()])
    const tag = cipher.getAuthTag()
    fs.writeFileSync(file(JEV_SECRET), Buffer.concat([iv, tag, encrypted]), { mode: 0o600 })
  } catch {
    /* ignore */
  }
}

/* ---------------- 历史 ---------------- */

export function addHistory(item: HistoryItem): void {
  try {
    fs.mkdirSync(dir(), { recursive: true })
    fs.appendFileSync(file('history.jsonl'), JSON.stringify(item) + '\n', 'utf8')
  } catch {
    /* ignore */
  }
}

export function listHistory(limit = 100): HistoryItem[] {
  try {
    const raw = fs.readFileSync(file('history.jsonl'), 'utf8')
    return raw
      .split('\n')
      .filter(Boolean)
      .slice(-limit)
      .map((l) => JSON.parse(l) as HistoryItem)
      .reverse()
  } catch {
    return []
  }
}

export function clearHistory(): void {
  try {
    fs.rmSync(file('history.jsonl'), { force: true })
  } catch {
    /* ignore */
  }
}

/* ---------------- 对话历史 ---------------- */
// 会话与环境状态（Memory、共享、候选、版本）共用 userData/state.sqlite。
// 旧 sessions.json / sessions.<agentId>.json 在首次打开状态库时迁移到 legacy/sessions/。
export {
  listSessions,
  listSessionRecords,
  getSession,
  saveSession,
  deleteSession,
  clearSessions
} from './state/sessions'

/* ---------------- 用量与花费 ---------------- */

interface DayUsage {
  count: number
  promptTokens: number
  completionTokens: number
  costUsd: number
}

type UsageMap = Record<string, DayUsage>

function localDate(d = new Date()): string {
  const y = d.getFullYear()
  const m = String(d.getMonth() + 1).padStart(2, '0')
  const day = String(d.getDate()).padStart(2, '0')
  return `${y}-${m}-${day}`
}

export function recordUsage(u: Usage): void {
  const map = readJSON<UsageMap>('stats.json', {})
  const key = localDate()
  const row = map[key] ?? { count: 0, promptTokens: 0, completionTokens: 0, costUsd: 0 }
  row.count += 1
  row.promptTokens += u.promptTokens
  row.completionTokens += u.completionTokens
  row.costUsd += u.costUsd
  map[key] = row
  writeJSON('stats.json', map)
}

const emptyRow = (date: string): StatsRow => ({
  date,
  count: 0,
  promptTokens: 0,
  completionTokens: 0,
  costUsd: 0
})

export function getStats(): Stats {
  const map = readJSON<UsageMap>('stats.json', {})
  const todayKey = localDate()
  const monthPrefix = todayKey.slice(0, 7)
  const today = emptyRow(todayKey)
  const month = emptyRow(monthPrefix)
  const total = emptyRow('all')

  for (const [date, row] of Object.entries(map)) {
    const merge = (target: StatsRow): void => {
      target.count += row.count
      target.promptTokens += row.promptTokens
      target.completionTokens += row.completionTokens
      target.costUsd += row.costUsd
    }
    merge(total)
    if (date === todayKey) merge(today)
    if (date.startsWith(monthPrefix)) merge(month)
  }
  return { today, month, total }
}
