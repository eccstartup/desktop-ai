import crypto from 'node:crypto'
import http from 'node:http'
import type { AddressInfo } from 'node:net'
import type { InboxFeedInfo } from '../../shared/api'
import { readDataJson, writeDataJson } from '../store'
import { notificationManager } from './notify'
import { setInboxAccess, clearInboxAccess } from './inbox-access'
import type { NotifyInput } from './notify'

/**
 * 收件箱消息接口：任何本机的「活动完成」「抓到的新闻」「邮件 / 订阅」「插件产出的消息」
 * 都可以 POST 进来。知了只保留用户自己的一个收件箱。
 *
 *   POST http://127.0.0.1:<port>/v1/inbox
 *   Authorization: Bearer <token>
 *   Content-Type: application/json
 *   { "title": "晨跑完成", "summary": "5.2 公里 · 31 分钟", "source": "activity", "sourceName": "健身记录" }
 *
 * `to` 可以省略或写 `shared`；其它值会被拒绝。
 * 只监听 127.0.0.1，令牌在首次启动时随机生成并保存到数据目录（inbox-feed.json，0600）。
 * 消息写进 notificationManager（kind: 'feed'），因此收件箱、每日简报和统计都会自动带上它；
 * 默认不响系统通知，也不占用每日提醒额度。
 */

const STATE_FILE = 'inbox-feed.json'
const PREFERRED_PORT = 45913
const MAX_BODY_BYTES = 128 * 1024
const MAX_ITEMS = 50
const RATE_LIMIT_PER_MINUTE = 240

interface FeedState {
  version?: number
  token?: string
  port?: number
}

interface FeedItemResult {
  ok: boolean
  id?: string
  duplicate?: boolean
  error?: string
}

/** 程序内投递一条收件箱消息（活动完成 / 抓到新闻 / 智能体收尾）时可直接用的形状；HTTP 接口也一样。 */
export interface InboxFeedMessageInput {
  title: string
  summary?: string
  reason?: string
  evidence?: string
  source?: string
  sourceName?: string
  url?: string
  priority?: 'low' | 'normal' | 'high'
  dedupeKey?: string
  actions?: unknown
  /** 来源智能体 / 任务，仅作为溯源信息，不影响投递目标。 */
  agentId?: string
  taskId?: string
  watchId?: string
  briefingId?: string
}

class HttpError extends Error {
  status: number
  constructor(status: number, message: string) {
    super(message)
    this.status = status
  }
}

function text(value: unknown, max: number): string | undefined {
  if (typeof value !== 'string') return undefined
  const trimmed = value.trim()
  if (!trimmed) return undefined
  return trimmed.slice(0, max)
}

/** 把接口传入的一条消息规范化成 notificationManager.notify 的输入。 */
function normalizeFeedItem(
  raw: unknown
): { ok: true; input: NotifyInput } | { ok: false; error: string } {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { ok: false, error: '每条消息必须是 JSON 对象' }
  }
  const o = raw as Record<string, unknown>
  const title = text(o['title'], 160)
  if (!title) return { ok: false, error: 'title 必填（1–160 字）' }
  const rawUrl = text(o['url'], 2000)
  if (rawUrl && !/^https?:\/\//i.test(rawUrl)) {
    return { ok: false, error: 'url 只支持 http(s) 链接' }
  }
  const rawSource = text(o['source'], 40)
  const source = !rawSource || rawSource === 'digest' ? 'inbox-api' : rawSource
  const priority = o['priority'] === 'high' || o['priority'] === 'low' ? o['priority'] : 'normal'
  const rawTo = text(o['to'], 100)
  if (rawTo && rawTo !== 'shared') {
    return { ok: false, error: '收件箱只有一个（用户自己的），to 只能省略或写 shared' }
  }
  return {
    ok: true,
    input: {
      title,
      summary: text(o['summary'], 2000),
      reason: text(o['reason'], 500),
      evidence: text(o['evidence'], 1000),
      source,
      sourceName: text(o['sourceName'], 60),
      url: rawUrl,
      priority,
      kind: 'feed',
      dedupeKey: text(o['dedupeKey'], 120),
      // actions 会在 notificationManager.notify 里被逐项校验（只允许白名单 kind / http(s) open）。
      actions: Array.isArray(o['actions']) ? o['actions'] : undefined,
      agentId: text(o['agentId'], 80),
      taskId: text(o['taskId'], 80),
      watchId: text(o['watchId'], 80),
      briefingId: text(o['briefingId'], 80),
      // 收件箱消息是安静投递：不弹系统通知、不受安静时段和每日提醒额度影响。
      silent: true,
      quietHours: { from: '00:00', to: '00:00' }
    }
  }
}

class InboxFeedServer {
  private server: http.Server | null = null
  private starting: Promise<void> | null = null
  private token = ''
  private port = 0
  private hits: number[] = []

  async start(): Promise<void> {
    if (this.server) return
    if (this.starting) return this.starting
    this.starting = this.doStart().finally(() => {
      this.starting = null
    })
    return this.starting
  }

  private async doStart(): Promise<void> {
    const state = this.readState()
    this.token = state.token
    const preferred =
      typeof state.port === 'number' && state.port >= 1024 && state.port <= 65535
        ? state.port
        : PREFERRED_PORT
    for (let offset = 0; offset < 20; offset++) {
      const port = preferred + offset
      if (port > 65535) break
      try {
        await this.listen(port)
        this.port = port
        this.saveState()
        setInboxAccess(`http://127.0.0.1:${port}/v1/inbox`, this.token)
        console.log(`[知了] 收件箱消息接口已启动：http://127.0.0.1:${port}/v1/inbox`)
        return
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code !== 'EADDRINUSE') {
          console.warn('[知了] 收件箱消息接口启动失败：', err)
          return
        }
      }
    }
    // 常用端口都被占用时由系统分配一个；实际端口仍写进 inbox-feed.json，设置页会实时显示。
    try {
      await this.listen(0)
      this.port = (this.server?.address() as AddressInfo).port
      this.saveState()
      setInboxAccess(`http://127.0.0.1:${this.port}/v1/inbox`, this.token)
      console.log(`[知了] 收件箱消息接口已启动：http://127.0.0.1:${this.port}/v1/inbox`)
    } catch (err) {
      console.warn('[知了] 收件箱消息接口启动失败：', err)
    }
  }

  async stop(): Promise<void> {
    const server = this.server
    this.server = null
    clearInboxAccess()
    if (!server) return
    await new Promise<void>((resolve) => {
      server.close(() => resolve())
      const closable = server as http.Server & { closeAllConnections?: () => void }
      closable.closeAllConnections?.()
    })
  }

  private readState(): { token: string; port?: number } {
    const raw = readDataJson<FeedState>(STATE_FILE, {})
    let token = typeof raw.token === 'string' ? raw.token.trim() : ''
    if (token.length < 24) token = crypto.randomBytes(24).toString('hex')
    return {
      token,
      port: typeof raw.port === 'number' && Number.isFinite(raw.port) ? raw.port : undefined
    }
  }

  private saveState(): void {
    writeDataJson(STATE_FILE, { version: 1, token: this.token, port: this.port })
  }

  private listen(port: number): Promise<void> {
    return new Promise((resolve, reject) => {
      const server = http.createServer((req, res) => this.handle(req, res))
      const onError = (err: Error): void => {
        server.removeListener('listening', onListening)
        reject(err)
      }
      const onListening = (): void => {
        server.removeListener('error', onError)
        server.on('error', (err) => console.warn('[知了] 收件箱消息接口错误：', err))
        this.server = server
        resolve()
      }
      server.once('error', onError)
      server.once('listening', onListening)
      server.listen(port, '127.0.0.1')
    })
  }

  info(): InboxFeedInfo {
    const token = this.token || this.readState().token
    if (this.server && this.port) {
      return { running: true, url: `http://127.0.0.1:${this.port}`, token, port: this.port }
    }
    return { running: false, url: '', token, port: 0 }
  }

  /**
   * 供设置页「发送一条测试消息」使用。与 HTTP 接口走同一条规范化 + 入库路径。
   */
  test(): FeedItemResult {
    const r = this.pushItem({
      title: '收件箱消息接口测试成功',
      summary: '这条消息来自「设置 → 主动与自动化 → 提醒与安静 → 收件箱消息接口」。活动完成或抓到新闻时，也可以这样把消息放进收件箱。',
      source: 'activity',
      sourceName: '收件箱消息接口测试',
      dedupeKey: `inbox-feed-test:${Date.now()}`
    })
    return r
  }

  pushItem(raw: unknown): FeedItemResult {
    const parsed = normalizeFeedItem(raw)
    if (!parsed.ok) return { ok: false, error: parsed.error }
    const r = notificationManager.notify(parsed.input)
    if (!r.ok) return { ok: false, error: r.error ?? '写入收件箱失败' }
    if (r.duplicate) return { ok: true, duplicate: true }
    return { ok: true, id: r.notification?.id }
  }

  private isAuthorized(req: http.IncomingMessage): boolean {
    const header = String(req.headers['authorization'] ?? '')
    const bearer = header.toLowerCase().startsWith('bearer ') ? header.slice(7).trim() : ''
    const alt = String(req.headers['x-zhiliao-inbox-token'] ?? '').trim()
    const got = bearer || alt
    if (!got || !this.token) return false
    const a = Buffer.from(got)
    const b = Buffer.from(this.token)
    return a.length === b.length && crypto.timingSafeEqual(a, b)
  }

  private withinRateLimit(): boolean {
    const now = Date.now()
    this.hits = this.hits.filter((t) => now - t < 60_000)
    if (this.hits.length >= RATE_LIMIT_PER_MINUTE) return false
    this.hits.push(now)
    return true
  }

  private handle(req: http.IncomingMessage, res: http.ServerResponse): void {
    const method = req.method ?? 'GET'
    let pathname = '/'
    try {
      pathname = new URL(req.url ?? '/', 'http://127.0.0.1').pathname
    } catch {
      /* 保持根路径 */
    }
    const send = (status: number, body: unknown): void => {
      if (res.writableEnded) return
      res.statusCode = status
      res.setHeader('content-type', 'application/json; charset=utf-8')
      res.setHeader('cache-control', 'no-store')
      res.end(JSON.stringify(body))
    }

    if (method === 'GET' && pathname === '/v1/health') {
      send(200, { ok: true, service: 'zhiliao-inbox', version: 1 })
      return
    }
    if (pathname !== '/v1/inbox') {
      send(404, { ok: false, error: '接口不存在；请 POST /v1/inbox' })
      return
    }
    if (method !== 'POST') {
      send(405, { ok: false, error: '只支持 POST /v1/inbox' })
      return
    }
    if (!this.isAuthorized(req)) {
      send(401, { ok: false, error: '未授权：请带 Authorization: Bearer <token>' })
      return
    }
    if (!this.withinRateLimit()) {
      send(429, { ok: false, error: '请求太频繁，请稍后再试' })
      return
    }
    this.readBody(req)
      .then((body) => this.handlePost(body, send))
      .catch((err: unknown) => {
        const status = err instanceof HttpError ? err.status : 400
        send(status, { ok: false, error: err instanceof Error ? err.message : '请求失败' })
      })
  }

  private readBody(req: http.IncomingMessage): Promise<unknown> {
    return new Promise((resolve, reject) => {
      const declared = Number(req.headers['content-length'] ?? 0)
      if (Number.isFinite(declared) && declared > MAX_BODY_BYTES) {
        reject(new HttpError(413, '请求体太大（上限 128 KB）'))
        return
      }
      const chunks: Buffer[] = []
      let size = 0
      let tooLarge = false
      req.on('data', (chunk: Buffer) => {
        if (tooLarge) return
        size += chunk.length
        if (size > MAX_BODY_BYTES) {
          tooLarge = true
          reject(new HttpError(413, '请求体太大（上限 128 KB）'))
          return
        }
        chunks.push(chunk)
      })
      req.on('end', () => {
        if (tooLarge) return
        const raw = Buffer.concat(chunks).toString('utf8').trim()
        if (!raw) {
          reject(new HttpError(400, '请求体不能为空'))
          return
        }
        try {
          resolve(JSON.parse(raw))
        } catch {
          reject(new HttpError(400, '请求体必须是合法 JSON'))
        }
      })
      req.on('error', (err) => reject(err))
    })
  }

  private handlePost(
    body: unknown,
    send: (status: number, body: unknown) => void
  ): void {
    const record =
      body && typeof body === 'object' && !Array.isArray(body)
        ? (body as Record<string, unknown>)
        : null
    const rawItems: unknown[] = Array.isArray(body)
      ? body
      : Array.isArray(record?.['items'])
        ? (record?.['items'] as unknown[])
        : [body]
    if (rawItems.length === 0) {
      send(400, { ok: false, error: '至少提供一条消息' })
      return
    }
    if (rawItems.length > MAX_ITEMS) {
      send(400, { ok: false, error: `一次最多 ${MAX_ITEMS} 条` })
      return
    }
    const ids: string[] = []
    let duplicates = 0
    const errors: string[] = []
    rawItems.forEach((raw, index) => {
      const r = this.pushItem(raw)
      if (r.ok) {
        if (r.duplicate) duplicates += 1
        else if (r.id) ids.push(r.id)
      } else {
        errors.push(`第 ${index + 1} 条：${r.error ?? '无效消息'}`)
      }
    })
    if (!ids.length && !duplicates) {
      send(400, { ok: false, error: errors[0] ?? '没有写入任何消息', errors })
      return
    }
    send(ids.length ? 201 : 200, {
      ok: true,
      added: ids.length,
      duplicates,
      ids,
      ...(errors.length ? { skipped: errors } : {})
    })
  }
}

export const inboxFeedServer = new InboxFeedServer()

/**
 * 本机其他模块往收件箱投递消息的程序内入口；和 HTTP 接口共用规范化与去重、
 * sourceName / kind: feed 的处理。返回新增提醒的 id（重复投递时 duplicate: true）。
 */
export function pushInboxMessage(input: InboxFeedMessageInput): FeedItemResult {
  return inboxFeedServer.pushItem(input)
}
