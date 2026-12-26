import crypto from 'node:crypto'
import fs from 'node:fs'
import http from 'node:http'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { StsTokenStore } from './sts-token.mjs'
import { readTencentLiveConfig, readTencentMeetingConfig } from './tencent-api.mjs'
import { normalizeAsrPush, normalizeStsTokenEvent } from './normalize.mjs'
import {
  TencentWebhookError,
  answerTencentWebhookChallenge,
  decodeTencentWebhookPost
} from './tencent-webhook.mjs'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const PANEL_DIR = path.join(HERE, 'panel')
const MAX_API_BODY = 512 * 1024
const MAX_WEBHOOK_BODY = 2 * 1024 * 1024
const WEBHOOK_PATH = '/webhook/tencent'

const SECURITY_HEADERS = {
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
  'Permissions-Policy': 'camera=(), microphone=(), geolocation=()',
  'Cache-Control': 'no-store'
}

function securityHeaders(contentType) {
  return {
    ...SECURITY_HEADERS,
    'Content-Type': contentType,
    'Content-Security-Policy':
      "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; font-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'"
  }
}

function send(res, status, body, contentType = 'text/plain; charset=utf-8', extra = {}) {
  const headers = contentType ? securityHeaders(contentType) : {}
  res.writeHead(status, {
    ...headers,
    ...extra,
    ...(contentType ? { 'Content-Length': Buffer.byteLength(body) } : {})
  })
  res.end(body)
}

function sendJson(res, status, value) {
  send(res, status, JSON.stringify(value), 'application/json; charset=utf-8')
}

async function readBody(req, limit) {
  const chunks = []
  let size = 0
  for await (const chunk of req) {
    size += chunk.length
    if (size > limit) {
      const error = new Error('请求体过大')
      error.status = 413
      throw error
    }
    chunks.push(chunk)
  }
  return Buffer.concat(chunks).toString('utf8')
}

async function readJsonBody(req, limit) {
  const raw = await readBody(req, limit)
  if (!raw) return {}
  try {
    return JSON.parse(raw)
  } catch {
    const error = new Error('请求体不是有效的 JSON')
    error.status = 400
    throw error
  }
}

function firstHeader(headers, name) {
  const value = headers[name]
  return Array.isArray(value) ? value[0] : value
}

/**
 * 启动仅监听 127.0.0.1 的会议面板与腾讯 Webhook 入口。
 * 面板访问地址里带每次启动随机生成的路径令牌；Webhook 则必须通过腾讯签名校验。
 */
export async function startPanelServer(options) {
  const { store } = options
  const env = options.env ?? process.env
  const version = options.version ?? '0.1.0'
  const stsTokenStore = options.stsTokenStore ?? new StsTokenStore(store.dataDir)
  const openBrowser = options.openBrowser ?? (() => false)
  const accessToken = options.accessToken ?? crypto.randomBytes(24).toString('base64url')
  const rawPanelPort = env.TMEET_PANEL_PORT
  const parsedPanelPort =
    rawPanelPort !== undefined && rawPanelPort !== '' ? Number(rawPanelPort) : 17653
  const desiredPort = Number.isFinite(parsedPanelPort)
    ? Math.max(0, Math.min(65_535, Math.round(parsedPanelPort)))
    : 17653
  const webhookToken = env.TMEET_WEBHOOK_TOKEN?.trim() ?? ''
  const webhookAesKey = env.TMEET_WEBHOOK_AES_KEY?.trim() ?? ''
  const apiConfig = readTencentMeetingConfig(env)
  const live = readTencentLiveConfig(env)
  let actualPort = 0
  let statusCache = { at: 0, value: undefined }

  async function status(force = false) {
    if (!force && statusCache.value && Date.now() - statusCache.at < 10_000) return statusCache.value
    const value = {
      version,
      panelPort: actualPort,
      api: { configured: apiConfig.configured, missing: apiConfig.missing },
      sts: stsTokenStore.describe(),
      live: {
        configured: live.configured,
        missing: live.missing,
        webhookTokenConfigured: Boolean(webhookToken),
        webhookEncryption: webhookAesKey ? 'AES-256-CBC' : 'none（只校验签名）',
        webhookLocalPath: WEBHOOK_PATH,
        webhookPublicHint: `请将公网 HTTPS 中继指向本机 http://127.0.0.1:${actualPort || desiredPort}${WEBHOOK_PATH}`
      },
      loadWarning: store.loadWarning || undefined
    }
    statusCache = { at: Date.now(), value }
    return value
  }

  function isLocalHost(req) {
    const host = String(firstHeader(req.headers, 'host') ?? '').toLowerCase()
    return host === `127.0.0.1:${actualPort}` || host === `localhost:${actualPort}`
  }

  function panelUrl() {
    return `http://127.0.0.1:${actualPort}/p/${accessToken}/`
  }

  async function handleWebhook(req, res, url) {
    if (!webhookToken) {
      sendJson(res, 503, { error: '未配置 TMEET_WEBHOOK_TOKEN，Webhook 未启用' })
      return
    }
    if (req.method === 'GET') {
      try {
        const text = answerTencentWebhookChallenge({
          query: Object.fromEntries(url.searchParams),
          headers: req.headers,
          token: webhookToken,
          encodingAESKey: webhookAesKey
        })
        send(res, 200, text)
      } catch (error) {
        send(res, error instanceof TencentWebhookError ? error.status : 400, 'webhook verification failed')
      }
      return
    }
    if (req.method !== 'POST') {
      send(res, 405, 'method not allowed')
      return
    }
    try {
      const body = await readJsonBody(req, MAX_WEBHOOK_BODY)
      const event = decodeTencentWebhookPost({
        body,
        headers: req.headers,
        token: webhookToken,
        encodingAESKey: webhookAesKey
      })
      if (event.event === 'meeting.asr-push') {
        for (const meeting of normalizeAsrPush(event)) {
          // 即使本次没有文本（例如事件重试或空内容），也更新会议元数据；
          // 同一 sid 在 store 里覆盖，不会重复追加。
          store.upsertMeeting(
            {
              source: 'tencent-live',
              meetingId: meeting.meetingId,
              meetingCode: meeting.meetingCode,
              title: meeting.title,
              startedAt: meeting.startedAt
            },
            meeting.lines
          )
        }
      }
      if (event.event === 'common.sts-token') {
        for (const token of normalizeStsTokenEvent(event)) {
          stsTokenStore.save(token)
        }
      }
      // 官方要求 200 + 这串固定文本，不能换成 JSON。
      send(res, 200, 'successfully received callback')
    } catch (error) {
      const statusCode = error instanceof TencentWebhookError ? error.status : error?.status ?? 400
      console.error('[tencent-meeting-minutes] 拒绝回调:', error?.message ?? String(error))
      send(res, statusCode, 'webhook rejected')
    }
  }

  async function handleApi(req, res, pathname) {
    if (!isLocalHost(req)) {
      sendJson(res, 403, { error: '只允许本机回环地址访问面板' })
      return
    }
    if (req.method === 'GET' && pathname === 'bootstrap') {
      sendJson(res, 200, {
        version,
        panelUrl: panelUrl(),
        meetings: store.listMeetings({ limit: 100 }),
        status: await status()
      })
      return
    }
    if (req.method === 'GET' && pathname === 'status') {
      sendJson(res, 200, await status(true))
      return
    }
    if (req.method === 'GET' && pathname === 'meetings') {
      sendJson(res, 200, { meetings: store.listMeetings({ limit: 100 }) })
      return
    }
    const match = /^meetings\/([^/]+)(?:\/(minutes))?$/.exec(pathname)
    if (match) {
      let id
      try {
        id = decodeURIComponent(match[1])
      } catch {
        sendJson(res, 400, { error: '会议 ID 不合法' })
        return
      }
      if (!match[2] && req.method === 'GET') {
        const meeting = store.getMeeting(id)
        if (!meeting) {
          sendJson(res, 404, { error: '本地没有这场会议' })
          return
        }
        sendJson(res, 200, { meeting })
        return
      }
      if (match[2] === 'minutes' && req.method === 'POST') {
        try {
          const body = await readJsonBody(req, MAX_API_BODY)
          const minutes = store.saveMinutes(id, body.markdown)
          sendJson(res, 200, { ok: true, minutes })
        } catch (error) {
          sendJson(res, error?.message === '本地没有这场会议' ? 404 : 400, {
            error: error?.message ?? String(error)
          })
        }
        return
      }
      if (!match[2] && req.method === 'DELETE') {
        if (!store.deleteMeeting(id)) {
          sendJson(res, 404, { error: '本地没有这场会议' })
          return
        }
        sendJson(res, 200, { ok: true })
        return
      }
    }
    sendJson(res, 404, { error: '接口不存在' })
  }

  async function handle(req, res) {
    let url
    try {
      url = new URL(req.url ?? '/', 'http://127.0.0.1')
    } catch {
      sendJson(res, 400, { error: '请求地址不合法' })
      return
    }
    if (url.pathname === WEBHOOK_PATH) {
      await handleWebhook(req, res, url)
      return
    }
    if (req.method === 'GET' && url.pathname === '/healthz') {
      sendJson(res, 200, { ok: true })
      return
    }
    const prefix = `/p/${accessToken}`
    if (!url.pathname.startsWith(prefix)) {
      sendJson(res, 404, { error: '没有这个地址' })
      return
    }
    // 只比较前缀还不够：/p/<token>xxx 也必须拒绝。
    const rest = url.pathname.slice(prefix.length)
    if (rest !== '/' && !rest.startsWith('/')) {
      sendJson(res, 404, { error: '没有这个地址' })
      return
    }
    if (!isLocalHost(req)) {
      sendJson(res, 403, { error: '只允许本机回环地址访问面板' })
      return
    }
    if (rest === '') {
      res.writeHead(308, { Location: `${url.pathname}/` })
      res.end()
      return
    }
    if (req.method === 'GET' && rest === '/') {
      send(res, 200, fs.readFileSync(path.join(PANEL_DIR, 'index.html'), 'utf8'), 'text/html; charset=utf-8')
      return
    }
    if (req.method === 'GET' && (rest === '/app.js' || rest === '/app.css')) {
      const fileName = rest === '/app.js' ? 'app.js' : 'app.css'
      const type = rest === '/app.js' ? 'text/javascript; charset=utf-8' : 'text/css; charset=utf-8'
      send(res, 200, fs.readFileSync(path.join(PANEL_DIR, fileName), 'utf8'), type)
      return
    }
    if (rest.startsWith('/api/')) {
      await handleApi(req, res, rest.slice('/api/'.length))
      return
    }
    sendJson(res, 404, { error: '没有这个地址' })
  }

  const server = http.createServer((req, res) => {
    handle(req, res).catch((error) => {
      console.error('[tencent-meeting-minutes] 面板请求失败:', error?.message ?? String(error))
      if (!res.headersSent) sendJson(res, error?.status ?? 500, { error: error?.message ?? '服务器错误' })
      else res.end()
    })
  })

  async function listen(port) {
    await new Promise((resolve, reject) => {
      const onError = (error) => {
        server.off('listening', onListening)
        reject(error)
      }
      const onListening = () => {
        server.off('error', onError)
        resolve()
      }
      server.once('error', onError)
      server.once('listening', onListening)
      server.listen(port, '127.0.0.1')
    })
    const address = server.address()
    actualPort = typeof address === 'object' && address ? address.port : 0
  }

  try {
    await listen(desiredPort)
  } catch (error) {
    if (desiredPort === 0 || !['EADDRINUSE', 'EACCES'].includes(error?.code)) throw error
    console.error(
      `[tencent-meeting-minutes] 面板端口 ${desiredPort} 不可用（${error.code}），改用随机本地端口。需要固定 Webhook 端口时请设置 TMEET_PANEL_PORT。`
    )
    await listen(0)
  }

  return {
    port: actualPort,
    accessToken,
    panelUrl,
    webhookPath: WEBHOOK_PATH,
    webhookUrl: () => `http://127.0.0.1:${actualPort}${WEBHOOK_PATH}`,
    status,
    openPanel: async () => {
      const url = panelUrl()
      const opened = await openBrowser(url)
      return { url, opened }
    },
    close: () =>
      new Promise((resolve) => {
        server.close(() => resolve())
        server.closeAllConnections?.()
      })
  }
}
