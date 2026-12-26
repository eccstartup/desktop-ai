import fs from 'node:fs'
import path from 'node:path'
import { Readable, Transform } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { readTencentLiveConfig, TencentMeetingApi } from './tencent-api.mjs'
import {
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
    const parsed = Date.parse(value)
    if (Number.isFinite(parsed)) return parsed
  }
  return undefined
}

/** 通过腾讯会议官方 CLI 查询录制候选。默认只查看最近 7 天。 */
export async function findTencentRecordings(cli, args = {}) {
  const now = Date.now()
  const endMs = args.end ? Date.parse(String(args.end)) : now
  if (!Number.isFinite(endMs)) throw new Error('end 不是有效的时间')
  const startMs = args.start ? Date.parse(String(args.start)) : endMs - 7 * DAY_MS
  if (!Number.isFinite(startMs)) throw new Error('start 不是有效的时间')
  if (startMs > endMs) throw new Error('start 不能晚于 end')
  if (endMs - startMs > 31 * DAY_MS) throw new Error('腾讯会议接口一次最多查询 31 天，请缩短时间范围')
  const query = typeof args.query === 'string' ? args.query.trim().slice(0, 50) : ''
  const limit = Math.max(1, Math.min(30, Math.round(Number(args.limit) || 15)))
  const candidates = await cli.searchRecordings({
    query,
    start: new Date(startMs).toISOString(),
    end: new Date(endMs).toISOString(),
    limit
  })
  return {
    query,
    range: { start: new Date(startMs).toISOString(), end: new Date(endMs).toISOString() },
    candidates
  }
}

/** 从 tmeet 读取一场录制，并把逐字稿和腾讯智能纪要导入本地。 */
export async function importTencentRecording({ cli, store, args = {} }) {
  const recordFileId = validateId(args.recordFileId, '录制文件 ID')
  const meetingId = args.meetingId ? validateId(String(args.meetingId), '会议 ID') : undefined
  let lines = []
  let transcriptError
  try {
    lines = await cli.paragraphs(recordFileId, meetingId)
  } catch (paragraphsError) {
    try {
      lines = await cli.transcript(recordFileId)
    } catch (transcriptError) {
      throw new Error(
        `没有读到逐字稿。腾讯会议可能尚未生成逐字稿，或当前账号没有读取权限。${paragraphsError instanceof Error ? paragraphsError.message.slice(0, 220) : ''}${
          transcriptError instanceof Error ? `；${transcriptError.message.slice(0, 220)}` : ''
        }`
      )
    }
  }
  // 有的 CLI 版本把 content 返回成纯文本，这里再兜底一次，避免把“没有任何段落”误当成功。
  if (!lines.length) {
    transcriptError = '逐字稿内容为空'
    throw new Error('这场录制还没有可用的逐字稿。请确认会议中开启了逐字稿，并在腾讯会议生成后再试。')
  }
  const officialMinutes =
    args.includeOfficialMinutes === false ? undefined : await cli.minutes(recordFileId)
  const startedAt = timestampOf(args.startedAt ?? args.startTime)
  const endedAt = timestampOf(args.endedAt ?? args.endTime)
  const title =
    (typeof args.title === 'string' && args.title.trim()) ||
    (typeof args.subject === 'string' && args.subject.trim()) ||
    `腾讯会议 ${meetingId ?? recordFileId}`
  const meeting = store.upsertMeeting(
    {
      source: 'tencent-cli',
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
    officialMinutes: Boolean(officialMinutes),
    ...(transcriptError ? { note: transcriptError } : {})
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
 * 用官方 CLI 取得回顾的临时下载地址，并立即把录音/视频保存进插件自己的数据目录。
 * 只有用户明确要求保存时才调用，不自动下载。
 */
export async function downloadTencentRecording({
  cli,
  store,
  args = {},
  fetchImpl = globalThis.fetch,
  env = process.env
}) {
  const meeting = store.resolveMeeting({
    localId: args.meetingId ? String(args.meetingId) : undefined,
    meetingId: args.meetingId ? String(args.meetingId) : undefined,
    recordFileId: args.recordFileId ? String(args.recordFileId) : undefined,
    meetingRecordId: args.meetingRecordId ? String(args.meetingRecordId) : undefined
  })
  if (!meeting) {
    throw new Error('本地没有对应的会议记录。请先把这场会议的逐字稿导入本机，或传入 find_tencent_recordings 返回的 meetingRecordId。')
  }
  const meetingRecordId = args.meetingRecordId
    ? String(args.meetingRecordId)
    : meeting.meetingRecordId
  if (!meetingRecordId) {
    throw new Error('这场会议没有腾讯会议回顾 ID（meetingRecordId），无法查询录音。请先重新搜索录制，并把候选的 meetingRecordId 一起传入。')
  }
  const mediaList = extractRecordingMedia(await cli.recordingAddress(meetingRecordId))
  const mode = args.media === 'audio' || args.media === 'video' ? args.media : 'auto'
  const media =
    mode === 'auto'
      ? mediaList[0]
      : mediaList.find((item) => item.kind === mode)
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
    meetingRecordId,
    downloadedAt: Date.now()
  }
  store.upsertMeeting(
    {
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
