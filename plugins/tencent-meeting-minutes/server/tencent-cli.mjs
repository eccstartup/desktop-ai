import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import {
  extractOfficialMinutes,
  extractRecordCandidates,
  normalizeTranscriptData
} from './normalize.mjs'

const execFileAsync = promisify(execFile)

function messageOf(error) {
  if (error instanceof Error) return error.message
  return String(error)
}

function safeEnvelope(value) {
  if (!value || typeof value !== 'object') return undefined
  return {
    ok: value.ok,
    code: value.code,
    message: typeof value.message === 'string' ? value.message.slice(0, 500) : undefined,
    hints: Array.isArray(value.hints)
      ? value.hints.map((item) => String(item).slice(0, 200)).slice(0, 10)
      : undefined
  }
}

export class TmeetCliError extends Error {
  constructor(message, options = {}) {
    super(message)
    this.name = 'TmeetCliError'
    this.code = options.code
  }
}

/**
 * 腾讯会议官方 CLI 的薄封装。
 *
 * 登录、令牌刷新、密钥存储由官方 CLI 自己负责；本插件只调用已登录的 CLI 读取录制与逐字稿，
 * 从不读取它的凭据文件。所有参数用 argv 传递，不经过 shell 拼接。
 */
export class TmeetCli {
  constructor(options = {}) {
    this.command = options.command || process.env.TMEET_CLI_PATH || 'tmeet'
    this.timeoutMs = options.timeoutMs ?? 45_000
    this.resolved = null
    this.env = {
      ...process.env,
      ...(options.env ?? {}),
      PATH: [
        options.env?.PATH ?? process.env.PATH ?? '',
        '/opt/homebrew/bin',
        '/usr/local/bin',
        '/usr/bin',
        '/bin'
      ]
        .filter(Boolean)
        .join(':')
    }
  }

  async resolve() {
    if (this.resolved) return this.resolved
    if (this.command.includes('/')) {
      this.resolved = this.command
      return this.resolved
    }
    try {
      const { stdout } = await execFileAsync('/bin/zsh', ['-lc', 'command -v tmeet'], {
        env: this.env,
        timeout: 3000
      })
      const found = stdout.trim().split('\n').pop()
      if (found) {
        this.resolved = found
        return found
      }
    } catch {
      /* 继续尝试在常见目录里找 */
    }
    return this.command
  }

  async raw(args, options = {}) {
    const command = await this.resolve()
    try {
      const result = await execFileAsync(command, args, {
        env: this.env,
        timeout: options.timeoutMs ?? this.timeoutMs,
        maxBuffer: options.maxBuffer ?? 32 * 1024 * 1024
      })
      return { stdout: String(result.stdout ?? ''), stderr: String(result.stderr ?? '') }
    } catch (error) {
      if (error?.code === 'ENOENT') {
        this.resolved = null
        throw new TmeetCliError(
          '没有找到腾讯会议官方 CLI（tmeet）。请先执行 npm install -g @tencentcloud/tmeet，然后执行 tmeet auth login。'
        )
      }
      const stderr = String(error?.stderr ?? '')
      let envelope
      try {
        envelope = JSON.parse(stderr.trim())
      } catch {
        /* 不是 JSON 错误信封 */
      }
      const safe = safeEnvelope(envelope)
      const detail =
        safe?.message ||
        stderr.trim().slice(0, 500) ||
        messageOf(error).slice(0, 500)
      throw new TmeetCliError(`腾讯会议 CLI 调用失败：${detail}`, { code: safe?.code })
    }
  }

  async json(args, options = {}) {
    const { stdout, stderr } = await this.raw(args, options)
    let parsed
    try {
      parsed = JSON.parse(stdout)
    } catch {
      if (stderr.trim()) {
        try {
          parsed = JSON.parse(stderr.trim())
        } catch {
          /* fall through */
        }
      }
      if (!parsed) {
        throw new TmeetCliError('腾讯会议 CLI 返回了无法识别的内容。请先执行 tmeet auth status 检查登录状态。')
      }
    }
    if (parsed?.ok === false) {
      const safe = safeEnvelope(parsed)
      const hints = safe?.hints?.length ? `（${safe.hints.join('；')}）` : ''
      throw new TmeetCliError(
        `腾讯会议 CLI 返回错误：${safe?.message || `code ${safe?.code ?? '未知'}`}${hints}`,
        { code: safe?.code }
      )
    }
    return parsed?.data ?? parsed
  }

  async version() {
    try {
      const { stdout, stderr } = await this.raw(['-V'], { timeoutMs: 5000 })
      return (stdout || stderr).trim().split('\n').pop()?.slice(0, 120) ?? ''
    } catch {
      return ''
    }
  }

  async authStatus() {
    try {
      const { stdout, stderr } = await this.raw(['auth', 'status'], { timeoutMs: 6000 })
      const text = `${stdout}\n${stderr}`.trim().slice(0, 600)
      const normalized = text.toLowerCase()
      const loggedIn =
        !/not logged in|未登录|no login|未授权|not authorized/.test(normalized) &&
        /(logged in|已登录|open[_ ]?id|access.?token|expire|过期|剩余)/.test(normalized)
      return { available: true, loggedIn, message: text }
    } catch (error) {
      return {
        available: !/没有找到腾讯会议官方 CLI/.test(messageOf(error)),
        loggedIn: false,
        message: messageOf(error).slice(0, 400)
      }
    }
  }

  async status() {
    const version = await this.version()
    if (!version) return { available: false, loggedIn: false, version: '', message: '未找到 tmeet' }
    const auth = await this.authStatus()
    return { available: true, version, ...auth }
  }

  async searchRecordings(options = {}) {
    const args = ['record', 'search']
    if (options.query) args.push('--query', String(options.query).slice(0, 50), '--query-field', 'all')
    if (options.start) args.push('--start', String(options.start))
    if (options.end) args.push('--end', String(options.end))
    args.push('--page-size', String(Math.min(30, Math.max(1, Number(options.limit) || 20))))
    args.push('--format', 'json-pretty')
    const data = await this.json(args)
    return extractRecordCandidates(data, options.limit ?? 20)
  }

  async paragraphs(recordFileId, meetingId, options = {}) {
    if (!/^[\w.-]{1,200}$/.test(String(recordFileId))) throw new TmeetCliError('录制文件 ID 不合法')
    const args = ['record', 'content', '--action', 'paragraphs', '--record-file-id', String(recordFileId)]
    if (meetingId) args.push('--meeting-id', String(meetingId))
    args.push('--format', 'json-pretty')
    const data = await this.json(args, { timeoutMs: options.timeoutMs ?? 50_000 })
    const lines = normalizeTranscriptData(data)
    if (lines.length) return lines
    return this.transcript(recordFileId, options)
  }

  async transcript(recordFileId, options = {}) {
    const args = [
      'record',
      'content',
      '--action',
      'transcript',
      '--record-file-id',
      String(recordFileId),
      '--limit',
      '200',
      '--format',
      'json-pretty'
    ]
    const data = await this.json(args, { timeoutMs: options.timeoutMs ?? 50_000 })
    return normalizeTranscriptData(data)
  }

  async minutes(recordFileId) {
    try {
      const data = await this.json([
        'record',
        'content',
        '--action',
        'minutes',
        '--record-file-id',
        String(recordFileId),
        '--lang',
        'zh',
        '--format',
        'json-pretty'
      ])
      return { markdown: extractOfficialMinutes(data), raw: data }
    } catch {
      // 会议没有智能纪要、套餐没有该功能时，不应该阻止逐字稿导入。
      return undefined
    }
  }

  async recordingAddress(meetingRecordId) {
    if (!/^[\w.-]{1,200}$/.test(String(meetingRecordId))) {
      throw new TmeetCliError('会议录制 ID 不合法')
    }
    return this.json([
      'record',
      'access',
      '--action',
      'address',
      '--meeting-record-id',
      String(meetingRecordId),
      '--page-size',
      '30',
      '--format',
      'json-pretty'
    ])
  }
}
