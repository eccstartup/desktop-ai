import fs from 'node:fs'
import path from 'node:path'
import { Readable, Transform } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { readTencentMeetingConfig, readTencentLiveConfig, TencentMeetingApi } from './tencent-api.mjs'
import {
  extractOfficialMinutes,
  extractRecordCandidates,
  extractRecordingMedia,
  normalizeTranscriptData
} from './normalize.mjs'

const DAY_MS = 24 * 60 * 60 * 1000
const ID_RE = /^[A-Za-z0-9._:-]{1,300}$/

function validateId(value, label) {
  if (typeof value !== 'string' || !ID_RE.test(value.trim())) {
    throw new Error(`${label} 不合法`)
  }
  return value.trim()
}

function isoOrUndefined(value) {
  if (value === undefined || value === null || value === '') return undefined
  const parsed = Date.parse(String(value))
  if (!Number.isFinite(parsed)) throw new Error('时间格式不合法，请使用 ISO 8601')
  return new Date(parsed).toISOString()
}

function timestampOf(value) {
  if (typeof value === 'number' && Number.isFinite(value)) {
    return value >= 100_000_000_000 ? Math.round(value) : Math.round(value * 1000)
  }
  if (typeof value === 'string' && value.trim()) {
    const raw = value.trim()
    if (/^\d+(?:\.\d+)?$/.test(raw)) {
      const n = Number(raw)
      if (Number.isFinite(n)) return n >= 100_000_000_000 ? Math.round(n) : Math.round(n * 1000)
    }
    const parsed = Date.parse(raw)
    if (Number.isFinite(parsed)) return parsed
  }
  return undefined
}

function tencentConfigMessage(missing) {
  return `腾讯会议 API 尚未配置完整：缺少 ${missing.join('、')}。请在知了的 MCP 设置里为 tencent-meeting-minutes.minutes 填写企业自建应用的 AppId、SecretId、SecretKey 和操作者 userid 等密钥；不要把密钥写进插件文件。`
}

/**
 * 直接从腾讯会议开放平台 REST API 取数（AK/SK 鉴权），不经过官方 CLI、客户端或网页。
 * 如果本地存有仍在有效期内的 STS Token，也会一并带上。
 */
export function createTencentApi({ env = process.env, stsTokenStore, fetchImpl } = {}) {
  const { config, missing, configured } = readTencentMeetingConfig(env)
  if (!configured) throw new Error(tencentConfigMessage(missing))
  const api = new TencentMeetingApi(config, fetchImpl ? { fetch: fetchImpl } : {})
  if (stsTokenStore) {
    const token = stsTokenStore.validToken()
    if (token) api.setStsToken(token)
  }
  return api
}

function applyStsToken(api, stsTokenStore) {
  if (api && typeof api.setStsToken === 'function' && stsTokenStore) {
    const token = stsTokenStore.validToken()
    if (token) api.setStsToken(token)
  }
  return api
}

function timeValue(value) {
  if (typeof value === 'number' && Number.isFinite(value)) return value
  if (typeof value === 'string' && value.trim()) {
    if (/^\d+(?:\.\d+)?$/.test(value.trim())) return Number(value)
    const parsed = Date.parse(value)
    if (Number.isFinite(parsed)) return parsed
  }
  return 0
}

/** 直接调用腾讯会议「查询会议回顾列表」接口查询候选。默认只看最近 7 天。 */
export async function findTencentRecordings(api, args = {}) {
  const now = Date.now()
  const endMs = args.end ? Date.parse(String(args.end)) : now
  if (!Number.isFinite(endMs)) throw new Error('end 不是有效的时间')
  const startMs = args.start ? Date.parse(String(args.start)) : endMs - 7 * DAY_MS
  if (!Number.isFinite(startMs)) throw new Error('start 不是有效的时间')
  if (startMs > endMs) throw new Error('start 不能晚于 end')
  if (endMs - startMs > 31 * DAY_MS) throw new Error('腾讯会议接口一次最多查询 31 天，请缩短时间范围')
  const query = typeof args.query === 'string' ? args.query.trim().slice(0, 50) : ''
  const limit = Math.max(1, Math.min(30, Math.round(Number(args.limit) || 15)))
  const needle = query.toLowerCase()

  const matched = new Map()
  let page = 1
  let totalPage = 1
  let scanned = 0
  while (page <= totalPage && page <= 50 && matched.size < limit) {
    const data = await api.listRecords({
      startTime: Math.floor(startMs / 1000),
      endTime: Math.floor(endMs / 1000),
      page,
      pageSize: Math.min(20, limit)
    })
    const meetings = Array.isArray(data?.record_meetings) ? data.record_meetings : []
    scanned += meetings.length
    totalPage = Math.max(1, Number(data?.total_page) || 1)
    for (const candidate of extractRecordCandidates(data, 1000)) {
      if (matched.has(candidate.recordFileId)) continue
      if (needle) {
        const haystack = [
          candidate.title,
          candidate.fileName,
          candidate.meetingCode,
          candidate.meetingId
        ]
          .filter(Boolean)
          .join(' ')
          .toLowerCase()
        if (!haystack.includes(needle)) continue
      }
      matched.set(candidate.recordFileId, candidate)
      if (matched.size >= limit) break
    }
    page += 1
  }

  const candidates = [...matched.values()]
    .sort((a, b) => timeValue(b.startTime) - timeValue(a.startTime))
    .slice(0, limit)
  return {
    query,
    range: { start: new Date(startMs).toISOString(), end: new Date(endMs).toISOString() },
    scanned,
    candidates
  }
}

function transcriptErrorDetail(error) {
  return error instanceof Error ? error.message.slice(0, 400) : String(error).slice(0, 400)
}

async function fetchTranscriptLines(api, recordFileId, meetingId) {
  const lines = []
  const seen = new Set()
  let pid
  for (let page = 0; page < 200; page++) {
    const data = await api.getTranscriptDetails({
      recordFileId,
      meetingId,
      ...(pid !== undefined ? { pid } : {}),
      limit: 200
    })
    const chunk = normalizeTranscriptData(data)
    for (const line of chunk) {
      if (seen.has(line.id)) continue
      seen.add(line.id)
      lines.push(line)
    }
    if (!data?.more) break
    const paragraphs = Array.isArray(data?.minutes?.paragraphs) ? data.minutes.paragraphs : []
    const lastPid = paragraphs.length ? paragraphs[paragraphs.length - 1]?.pid : undefined
    if (!lastPid) break
    if (pid !== undefined && String(lastPid) === String(pid)) break
    pid = String(lastPid)
  }
  return lines
}

function stsTokenHint(api, stsTokenStore) {
  const hasToken = Boolean(api?.stsToken || stsTokenStore?.validToken?.())
  if (hasToken) return ''
  return ' 如果这是新建的企业自建应用，腾讯要求读取逐字稿详情时携带 STS-Token：请调用 refresh_tencent_sts_token 触发，并确认事件订阅把 common.sts-token 推送到本插件的 Webhook 后重试。'
}

/** 通过腾讯会议开放平台 API 读取一场录制的逐字稿和腾讯智能纪要，导入本地。 */
export async function importTencentRecording({ api, store, stsTokenStore, args = {} }) {
  applyStsToken(api, stsTokenStore)
  const recordFileId = validateId(args.recordFileId, '录制文件 ID')
  const meetingId = args.meetingId ? validateId(String(args.meetingId), '会议 ID') : undefined
  let lines = []
  try {
    lines = await fetchTranscriptLines(api, recordFileId, meetingId)
  } catch (error) {
    throw new Error(`读取腾讯会议逐字稿失败：${transcriptErrorDetail(error)}${stsTokenHint(api, stsTokenStore)}`)
  }
  if (!lines.length) {
    throw new Error('这场录制还没有可用的逐字稿。请确认会议中开启了逐字稿，并在腾讯会议生成后再试。')
  }

  let officialMinutes
  if (args.includeOfficialMinutes !== false) {
    try {
      const data = await api.getSmartMinutes(recordFileId)
      const markdown = extractOfficialMinutes(data)
      if (typeof markdown === 'string' && markdown.trim()) {
        officialMinutes = { markdown, raw: data }
      }
    } catch {
      // 会议没有智能纪要、套餐没有该功能时，不应该阻止逐字稿导入。
    }
  }

  const startedAt = timestampOf(args.startedAt ?? args.startTime)
  const endedAt = timestampOf(args.endedAt ?? args.endTime)
  const title =
    (typeof args.title === 'string' && args.title.trim()) ||
    (typeof args.subject === 'string' && args.subject.trim()) ||
    `腾讯会议 ${meetingId ?? recordFileId}`
  const meeting = store.upsertMeeting(
    {
      source: 'tencent-api',
      recordFileId,
      meetingId,
      meetingRecordId: args.meetingRecordId ? String(args.meetingRecordId) : undefined,
      title: title.slice(0, 240),
      startedAt,
      endedAt
    },
    lines,
    {
      ...(officialMinutes
        ? { officialMinutes: { markdown: officialMinutes.markdown, raw: officialMinutes.raw } }
        : {}),
      ...(args.fileName ? { sourceMeta: { fileName: String(args.fileName) } } : {})
    }
  )
  return {
    ok: true,
    meeting: store.summary(meeting),
    importedLines: lines.length,
    officialMinutes: Boolean(officialMinutes)
  }
}

/**
 * 触发生成企业自建应用 STS Token。票据不会在 POST 响应里返回，
 * 而是通过 common.sts-token Webhook 下发，由面板的 Webhook 入口验签并保存。
 */
export async function requestTencentStsToken({ env = process.env, fetchImpl } = {}) {
  const api = createTencentApi({ env, fetchImpl })
  const created = await api.requestStsToken(6)
  return {
    ok: true,
    reqId: typeof created?.req_id === 'string' ? created.req_id : '',
    note: '已请求腾讯会议生成 STS Token。腾讯会通过事件订阅 Webhook（common.sts-token）回调本插件的 /webhook/tencent；收到并验签后会保存 6 小时有效的票据，之后可重试读取逐字稿。请确认开放平台已订阅「STS Token 生成」事件，并已把公网回调转发到本机。'
  }
}

function missingLiveMessage(missing) {
  return `实时模式尚未配置完整：缺少 ${missing.join('、')}。请在知了的 MCP 设置里为 tencent-meeting-minutes.minutes 配置对应的密钥，或通过环境变量提供；不要把密钥写进插件文件。`
}

export function assertLiveReady(env) {
  const live = readTencentLiveConfig(env)
  const missing = [...live.missing]
  if (!env.TMEET_WEBHOOK_TOKEN?.trim()) missing.push('TMEET_WEBHOOK_TOKEN')
  if (missing.length) throw new Error(missingLiveMessage(missing))
  return live.config
}

/**
 * 开启一场腾讯会议的实时逐字稿推送。不会打开公网隧道；用户需要把腾讯回调接到
 * 返回的本地 /webhook/tencent 路径（通常是 HTTPS 中继）。
 */
export async function startTencentLive({ env, store, server, args = {}, fetchImpl }) {
  const meetingId = validateId(String(args.meetingId ?? ''), '会议 ID')
  const config = assertLiveReady(env)
  const api = new TencentMeetingApi(config, { fetch: fetchImpl })
  const existing = store.resolveMeeting({ meetingId })
  const title =
    (typeof args.title === 'string' && args.title.trim()) || existing?.title || `腾讯会议 ${meetingId}（实时）`
  const record = store.upsertMeeting(
    { source: 'tencent-live', meetingId, title: title.slice(0, 240) },
    []
  )
  const created = existing?.id !== record.id
  try {
    await api.startLive(meetingId)
  } catch (error) {
    // 不要留下一个看起来“已开始”的空会议。只有刚才这个调用新建的才回收。
    if (created && !store.getMeeting(record.id)?.lines?.length) store.deleteMeeting(record.id)
    throw error
  }
  const panel = await server.openPanel()
  return {
    ok: true,
    meeting: store.summary(store.getMeeting(record.id)),
    panelUrl: panel.url,
    opened: panel.opened,
    webhookLocalUrl: server.webhookUrl(),
    webhookPublicHint: `腾讯会议必须能把 HTTPS 回调转发到本机 ${server.webhookUrl()}；127.0.0.1 本身无法被腾讯服务器访问。你还需要在腾讯会议开放平台订阅 meeting.asr-push，并使用与本地相同的 Token${env.TMEET_WEBHOOK_AES_KEY ? ' 和 EncodingAESKey' : ''}。`,
    note: '已通过腾讯会议接口开启本场逐字稿和逐字稿推送。该模式不下载录音；录音请使用腾讯会议云录制。'
  }
}

export async function stopTencentLive({ env, args = {}, fetchImpl }) {
  const meetingId = validateId(String(args.meetingId ?? ''), '会议 ID')
  const config = assertLiveReady(env)
  const api = new TencentMeetingApi(config, { fetch: fetchImpl })
  return { ok: true, ...(await api.stopLive(meetingId)) }
}

function mediaExtension(media) {
  const names = `${media.fileType ?? ''} ${media.fileName ?? ''}`
  const fromName = /\.([A-Za-z0-9]{2,5})(?:$|\?)/.exec(
    (() => {
      try {
        return new URL(media.url).pathname
      } catch {
        return ''
      }
    })()
  )?.[1]
  const fromType = /\b(m4a|mp3|aac|wav|mp4|mov|webm)\b/i.exec(names)?.[1]
  const extension = (fromName || fromType || (media.kind === 'audio' ? 'm4a' : 'mp4')).toLowerCase()
  return /^(m4a|mp3|aac|wav|mp4|mov|webm)$/.test(extension) ? extension : 'bin'
}

/**
 * 用腾讯会议「查询单个回顾详情」接口取得临时下载地址，并立即把录音/视频保存进插件数据目录。
 * 只有用户明确要求保存时才调用，不自动下载。
 */
export async function downloadTencentRecording({
  api,
  store,
  stsTokenStore,
  args = {},
  fetchImpl = globalThis.fetch,
  env = process.env
}) {
  applyStsToken(api, stsTokenStore)
  const meeting = store.resolveMeeting({
    localId: args.meetingId ? String(args.meetingId) : undefined,
    meetingId: args.meetingId ? String(args.meetingId) : undefined,
    recordFileId: args.recordFileId ? String(args.recordFileId) : undefined,
    meetingRecordId: args.meetingRecordId ? String(args.meetingRecordId) : undefined
  })
  if (!meeting) {
    throw new Error('本地没有对应的会议记录。请先把这场会议的逐字稿导入本机，或传入 find_tencent_recordings 返回的 recordFileId。')
  }
  const recordFileId = args.recordFileId
    ? String(args.recordFileId)
    : meeting.recordFileId || meeting.recording?.recordFileId
  if (!recordFileId) {
    throw new Error('这场会议没有腾讯会议录制文件 ID（recordFileId），无法查询录音。请先重新搜索录制，并把候选的 recordFileId 一起传入。')
  }
  let address
  try {
    address = await api.getRecordAddress(recordFileId)
  } catch (error) {
    throw new Error(
      `查询腾讯会议录制下载地址失败：${transcriptErrorDetail(error)}${stsTokenHint(api, stsTokenStore)}`
    )
  }
  const mediaList = extractRecordingMedia(address)
  const usable = mediaList.filter((item) => item.kind === 'audio' || item.kind === 'video')
  const mode = args.media === 'audio' || args.media === 'video' ? args.media : 'auto'
  const media =
    mode === 'auto'
      ? (usable.find((item) => item.kind === 'audio') ?? usable.find((item) => item.kind === 'video'))
      : usable.find((item) => item.kind === mode)
  if (!media) {
    throw new Error(
      mode === 'audio'
        ? '腾讯会议没有返回可下载的音频地址。它可能没有生成录音，或当前账号没有下载权限。'
        : mode === 'video'
          ? '腾讯会议没有返回可下载的视频地址。'
          : '腾讯会议没有返回录音或视频下载地址；可能没有生成录制，或当前账号没有下载权限。'
    )
  }
  const response = await fetchImpl(media.url, {
    redirect: 'follow',
    signal: AbortSignal.timeout(30 * 60 * 1000)
  })
  if (!response.ok || !response.body) {
    throw new Error(`下载腾讯会议录制失败：HTTP ${response.status}`)
  }
  const maxBytes = Math.max(
    1,
    Number(env.TMEET_MAX_DOWNLOAD_BYTES) || 2 * 1024 * 1024 * 1024
  )
  const announced = Number(response.headers.get('content-length') || 0)
  if (announced > maxBytes) {
    throw new Error(
      `这个录制文件约 ${Math.ceil(announced / 1024 / 1024)} MB，超过下载上限。可以调大 MCP 环境变量 TMEET_MAX_DOWNLOAD_BYTES，或使用腾讯会议客户端保存。`
    )
  }
  const extension = mediaExtension(media)
  const recordingsDir = path.join(store.dataDir, 'recordings')
  fs.mkdirSync(recordingsDir, { recursive: true, mode: 0o700 })
  const target = path.join(recordingsDir, `${meeting.id.replace(/[^A-Za-z0-9._-]/g, '_')}.${extension}`)
  const part = `${target}.${process.pid}.part`
  let bytes = 0
  try {
    const limiter = new Transform({
      transform(chunk, _encoding, callback) {
        bytes += chunk.length
        if (bytes > maxBytes) callback(new Error('录制文件超过下载上限，已停止'))
        else callback(null, chunk)
      }
    })
    await pipeline(
      Readable.fromWeb(response.body),
      limiter,
      fs.createWriteStream(part, { mode: 0o600 })
    )
    fs.renameSync(part, target)
  } catch (error) {
    try {
      fs.rmSync(part, { force: true })
    } catch {
      /* ignore cleanup failure */
    }
    throw new Error(`保存腾讯会议录制失败：${error instanceof Error ? error.message : String(error)}`)
  }
  const recording = {
    localPath: target,
    bytes,
    fileName: path.basename(target),
    kind: media.kind,
    fileType: media.fileType,
    recordFileId,
    ...(meeting.meetingRecordId ? { meetingRecordId: meeting.meetingRecordId } : {}),
    downloadedAt: Date.now()
  }
  store.upsertMeeting(
    {
      source: 'tencent-api',
      recordFileId: meeting.recordFileId,
      meetingId: meeting.meetingId,
      title: meeting.title
    },
    [],
    { recording }
  )
  return {
    ok: true,
    meetingId: meeting.id,
    localPath: target,
    bytes,
    kind: media.kind,
    note: '录音只保存在这台电脑的插件数据目录；腾讯会议的下载链接过期后仍可从这里读取文件。'
  }
}

export { extractRecordCandidates, normalizeTranscriptData }
