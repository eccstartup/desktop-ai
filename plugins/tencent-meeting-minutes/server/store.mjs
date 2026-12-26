import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'

const STORE_VERSION = 1
const MAX_MINUTES_CHARS = 120_000

function clone(value) {
  return value === undefined ? undefined : JSON.parse(JSON.stringify(value))
}

function safeKey(value) {
  const raw = String(value ?? '').trim()
  if (!raw) return ''
  if (/^[A-Za-z0-9._-]{1,120}$/.test(raw)) return raw
  return crypto.createHash('sha1').update(raw).digest('hex').slice(0, 20)
}

function localId(input) {
  if (input.recordFileId) return `tm-record-${safeKey(input.recordFileId)}`
  if (input.meetingId) return `tm-meeting-${safeKey(input.meetingId)}-${input.source === 'tencent-live' ? 'live' : 'local'}`
  return `tm-local-${crypto.randomUUID()}`
}

function lineOrder(line, fallback) {
  if (typeof line.startMs === 'number') return line.startMs
  if (typeof line.at === 'number') return line.at
  return fallback
}

function sortLines(lines) {
  return lines
    .map((line, index) => ({ line, index }))
    .sort((a, b) => lineOrder(a.line, a.index) - lineOrder(b.line, b.index) || a.index - b.index)
    .map(({ line }) => line)
}

function trimLine(line) {
  if (!line || typeof line !== 'object' || typeof line.text !== 'string') return null
  const text = line.text.trim()
  if (!text) return null
  return {
    id: String(line.id ?? `hash:${crypto.createHash('sha1').update(text).digest('hex').slice(0, 20)}`),
    text: text.slice(0, 10_000),
    ...(typeof line.speaker === 'string' && line.speaker.trim()
      ? { speaker: line.speaker.trim().slice(0, 120) }
      : {}),
    ...(typeof line.speakerId === 'string' && line.speakerId.trim()
      ? { speakerId: line.speakerId.trim().slice(0, 160) }
      : {}),
    ...(typeof line.startMs === 'number' && Number.isFinite(line.startMs)
      ? { startMs: Math.max(0, Math.round(line.startMs)) }
      : {}),
    ...(typeof line.endMs === 'number' && Number.isFinite(line.endMs)
      ? { endMs: Math.max(0, Math.round(line.endMs)) }
      : {}),
    ...(typeof line.at === 'number' && Number.isFinite(line.at) ? { at: Math.round(line.at) } : {}),
    ...(typeof line.language === 'string' && line.language ? { language: line.language.slice(0, 32) } : {}),
    ...(typeof line.final === 'boolean' ? { final: line.final } : {})
  }
}

function normalizeMinutesInput(minutes) {
  if (minutes === undefined || minutes === null) return undefined
  if (typeof minutes === 'string') return { markdown: minutes.trim(), raw: minutes }
  if (typeof minutes !== 'object') return undefined
  const markdown = typeof minutes.markdown === 'string' ? minutes.markdown.trim() : ''
  const raw = minutes.raw === undefined ? undefined : minutes.raw
  if (!markdown && raw === undefined) return undefined
  return {
    ...(markdown ? { markdown } : {}),
    ...(raw !== undefined ? { raw } : {}),
    updatedAt: Date.now()
  }
}

export class MeetingStore {
  constructor(dataDir) {
    if (!dataDir || typeof dataDir !== 'string') throw new Error('没有配置插件数据目录（PLUGIN_DATA）')
    this.dataDir = path.resolve(dataDir)
    this.file = path.join(this.dataDir, 'meetings.json')
    this.data = { version: STORE_VERSION, meetings: [] }
    this.loadWarning = ''
    fs.mkdirSync(this.dataDir, { recursive: true, mode: 0o700 })
    this.load()
  }

  load() {
    if (!fs.existsSync(this.file)) return
    try {
      const parsed = JSON.parse(fs.readFileSync(this.file, 'utf8'))
      const list = Array.isArray(parsed?.meetings) ? parsed.meetings : []
      this.data = {
        version: STORE_VERSION,
        meetings: list.filter((item) => item && typeof item.id === 'string' && Array.isArray(item.lines))
      }
    } catch (error) {
      const backup = `${this.file}.corrupt-${Date.now()}`
      try {
        fs.renameSync(this.file, backup)
      } catch {
        /* 读取失败也不覆盖原文件；只是本次不加载 */
      }
      this.loadWarning = `本地会议数据无法读取，原文件已保留${fs.existsSync(backup) ? `为 ${backup}` : ''}`
      this.data = { version: STORE_VERSION, meetings: [] }
    }
  }

  persist() {
    fs.mkdirSync(this.dataDir, { recursive: true, mode: 0o700 })
    const tmp = `${this.file}.${process.pid}.tmp`
    fs.writeFileSync(tmp, JSON.stringify(this.data, null, 2), { encoding: 'utf8', mode: 0o600 })
    fs.renameSync(tmp, this.file)
  }

  privateMeeting({ id, recordFileId, meetingId, source }) {
    if (id) {
      const found = this.data.meetings.find((item) => item.id === String(id))
      if (found) return found
    }
    if (recordFileId) {
      const found = this.data.meetings.find(
        (item) => item.recordFileId === recordFileId || item.recording?.recordFileId === recordFileId
      )
      if (found) return found
      if (meetingId) {
        return this.data.meetings.find(
          (item) =>
            item.meetingId === meetingId &&
            !item.recordFileId &&
            item.source === 'tencent-live'
        )
      }
      return undefined
    }
    if (!meetingId) return undefined
    const same = this.data.meetings.filter((item) => item.meetingId === meetingId)
    if (source === 'tencent-live') {
      return same.find((item) => item.source === 'tencent-live') ?? same.find((item) => !item.recordFileId)
    }
    return same.find((item) => !item.recordFileId)
  }

  privateEmpty(input) {
    const now = Date.now()
    const id = input.id ?? localId(input)
    return {
      id,
      source: input.source ?? 'manual',
      title: String(input.title ?? '未命名会议').trim().slice(0, 240) || '未命名会议',
      ...(input.meetingId ? { meetingId: String(input.meetingId) } : {}),
      ...(input.meetingCode ? { meetingCode: String(input.meetingCode) } : {}),
      ...(input.recordFileId ? { recordFileId: String(input.recordFileId) } : {}),
      ...(input.meetingRecordId ? { meetingRecordId: String(input.meetingRecordId) } : {}),
      ...(typeof input.startedAt === 'number' ? { startedAt: input.startedAt } : {}),
      ...(typeof input.endedAt === 'number' ? { endedAt: input.endedAt } : {}),
      createdAt: now,
      updatedAt: now,
      lines: []
    }
  }

  /**
   * 合并一场腾讯会议（来自开放平台 API、实时推送或测试导入）。同 id、recordFileId 或
   * 同一场未绑定录制的实时会议会合并；不同录制文件不会被合并。
   */
  upsertMeeting(input, lines = [], extra = {}, options = {}) {
    let meeting = this.privateMeeting(input)
    if (!meeting) {
      meeting = this.privateEmpty(input)
      this.data.meetings.push(meeting)
    }
    const fields = ['title', 'meetingId', 'meetingCode', 'recordFileId', 'meetingRecordId']
    for (const key of fields) {
      if (input[key] !== undefined && input[key] !== '') {
        if (meeting.title === '未命名会议' || meeting.title === '腾讯会议（实时）' || key !== 'title') {
          meeting[key] = key === 'title' ? String(input[key]).slice(0, 240) : String(input[key])
        }
      }
    }
    if (input.source === 'tencent-api' || input.source === 'tencent-cli') meeting.source = input.source
    else if (!meeting.source) meeting.source = input.source ?? 'manual'
    if (typeof input.startedAt === 'number' && Number.isFinite(input.startedAt)) {
      meeting.startedAt = input.startedAt
    }
    if (typeof input.endedAt === 'number' && Number.isFinite(input.endedAt)) {
      meeting.endedAt = input.endedAt
    }
    const lineMap = new Map(meeting.lines.map((line) => [line.id, line]))
    for (const incoming of lines) {
      const line = trimLine(incoming)
      if (!line) continue
      const prior = lineMap.get(line.id)
      lineMap.set(line.id, prior ? { ...prior, ...line } : line)
    }
    meeting.lines = sortLines([...lineMap.values()])
    if (extra.officialMinutes !== undefined) {
      const official = normalizeMinutesInput(extra.officialMinutes)
      if (official) meeting.officialMinutes = official
    }
    if (extra.recording !== undefined) {
      meeting.recording = { ...(meeting.recording ?? {}), ...clone(extra.recording) }
    }
    if (extra.audioCapture !== undefined) {
      meeting.audioCapture = { ...(meeting.audioCapture ?? {}), ...clone(extra.audioCapture) }
    }
    if (extra.transcription !== undefined) {
      meeting.transcription = { ...(meeting.transcription ?? {}), ...clone(extra.transcription) }
    }
    if (extra.sourceMeta !== undefined) meeting.sourceMeta = clone(extra.sourceMeta)
    meeting.updatedAt = Date.now()
    if (options.persist !== false) this.persist()
    return clone(meeting)
  }

  /** 创建一场本地录音，返回创建后的会议。 */
  createLocalRecording({ title, startedAt = Date.now() } = {}) {
    return this.upsertMeeting(
      {
        source: 'local-recording',
        title: typeof title === 'string' && title.trim() ? title.trim().slice(0, 240) : '未命名录音',
        startedAt
      },
      [],
      {
        audioCapture: { state: 'recording', startedAt, sampleRate: 16000, channels: 1 },
        transcription: { provider: 'tencent-cloud-asr', state: 'starting', updatedAt: Date.now() }
      }
    )
  }

  /** 合并本地录音的生命周期字段，不覆盖其它会议字段。 */
  patchMeeting(id, patch = {}) {
    const meeting = this.data.meetings.find((item) => item.id === id)
    if (!meeting) throw new Error('本地没有这场会议')
    for (const [key, value] of Object.entries(patch)) {
      if (value === undefined) continue
      if (['recording', 'audioCapture', 'transcription'].includes(key)) {
        meeting[key] = { ...(meeting[key] ?? {}), ...clone(value) }
      } else {
        meeting[key] = clone(value)
      }
    }
    meeting.updatedAt = Date.now()
    this.persist()
    return clone(meeting)
  }

  /** 服务启动时把上次进程异常退出遗留的“录音中”场次标成中断，并修好 WAV 头。 */
  recoverInterruptedRecordings() {
    const repaired = []
    for (const meeting of this.data.meetings) {
      if (meeting.audioCapture?.state !== 'recording') continue
      let localPath = meeting.recording?.localPath
      let bytes = Number(meeting.recording?.bytes) || 0
      let durationMs = Number(meeting.recording?.durationMs) || 0
      if (typeof localPath === 'string' && localPath && fs.existsSync(localPath)) {
        const recordingsRoot = path.resolve(this.dataDir, 'recordings')
        const resolved = path.resolve(localPath)
        const relative = path.relative(recordingsRoot, resolved)
        if (!relative || relative.startsWith('..') || path.isAbsolute(relative)) {
          // 不修补插件数据目录之外的文件；仍把这场录音标成中断。
          localPath = undefined
        }
      }
      if (typeof localPath === 'string' && localPath && fs.existsSync(localPath)) {
        try {
          const stat = fs.statSync(localPath)
          if (stat.size >= 44) {
            const fd = fs.openSync(localPath, 'r+')
            try {
              const dataSize = stat.size - 44
              const headerSize = Buffer.alloc(4)
              headerSize.writeUInt32LE(Math.min(0xffffffff, dataSize + 36), 0)
              fs.writeSync(fd, headerSize, 0, 4, 4)
              headerSize.writeUInt32LE(Math.min(0xffffffff, dataSize), 0)
              fs.writeSync(fd, headerSize, 0, 4, 40)
              bytes = stat.size
              durationMs = Math.round((dataSize / (16000 * 2)) * 1000)
            } finally {
              fs.closeSync(fd)
            }
          }
        } catch {
          // 文件损坏时仍标记中断，避免下一场录音永远被上一次占住。
        }
      }
      const endedAt = meeting.endedAt || meeting.updatedAt || Date.now()
      meeting.audioCapture = { ...meeting.audioCapture, state: 'interrupted', endedAt }
      meeting.transcription = {
        ...(meeting.transcription ?? {}),
        state: meeting.transcription?.state === 'error' ? 'error' : 'interrupted',
        updatedAt: Date.now()
      }
      if (meeting.recording) {
        meeting.recording = { ...meeting.recording, bytes, durationMs, inProgress: false }
      }
      if (!meeting.endedAt) meeting.endedAt = endedAt
      meeting.updatedAt = Date.now()
      repaired.push(meeting.id)
    }
    if (repaired.length) this.persist()
    return repaired
  }

  addLiveMeeting(input) {
    return this.upsertMeeting(
      {
        source: 'tencent-live',
        meetingId: input.meetingId,
        meetingCode: input.meetingCode,
        title: input.title ?? '腾讯会议（实时）',
        startedAt: input.startedAt
      },
      input.lines ?? []
    )
  }

  listMeetings(options = {}) {
    const query = typeof options.query === 'string' ? options.query.trim().toLowerCase() : ''
    const limit = Number.isFinite(options.limit) ? Math.max(1, Math.min(100, Math.round(options.limit))) : 50
    return this.data.meetings
      .filter((meeting) => {
        if (!query) return true
        if (meeting.title?.toLowerCase().includes(query)) return true
        if (meeting.meetingId?.includes(query) || meeting.meetingCode?.includes(query)) return true
        return meeting.lines.some(
          (line) =>
            line.speaker?.toLowerCase().includes(query) || line.text.toLowerCase().includes(query)
        )
      })
      .sort((a, b) => b.updatedAt - a.updatedAt)
      .slice(0, limit)
      .map((meeting) => this.summary(meeting))
  }

  summary(meeting) {
    const speakers = new Set(
      meeting.lines.map((line) => line.speaker || line.speakerId).filter(Boolean)
    )
    return {
      id: meeting.id,
      title: meeting.title,
      source: meeting.source,
      meetingId: meeting.meetingId,
      meetingCode: meeting.meetingCode,
      recordFileId: meeting.recordFileId,
      meetingRecordId: meeting.meetingRecordId,
      startedAt: meeting.startedAt,
      endedAt: meeting.endedAt,
      createdAt: meeting.createdAt,
      updatedAt: meeting.updatedAt,
      lineCount: meeting.lines.length,
      finalLineCount: meeting.lines.filter((line) => line.final !== false).length,
      draftLineCount: meeting.lines.filter((line) => line.final === false).length,
      speakerCount: speakers.size,
      hasMinutes: Boolean(meeting.minutes?.markdown),
      hasOfficialMinutes: Boolean(meeting.officialMinutes?.markdown || meeting.officialMinutes?.raw),
      hasLocalRecording: Boolean(meeting.recording?.localPath),
      recordingState: meeting.audioCapture?.state ?? (meeting.recording?.localPath ? 'completed' : undefined),
      transcriptionState: meeting.transcription?.state,
      durationMs: meeting.recording?.durationMs ?? meeting.audioCapture?.durationMs
    }
  }

  getMeeting(id) {
    const meeting = this.data.meetings.find((item) => item.id === id)
    return meeting ? clone(meeting) : undefined
  }

  resolveMeeting({ meetingId, recordFileId, meetingRecordId, localId }) {
    if (localId) {
      const found = this.getMeeting(String(localId))
      if (found) return found
    }
    if (recordFileId) {
      const found = this.data.meetings.find((item) => item.recordFileId === String(recordFileId))
      if (found) return clone(found)
    }
    if (meetingRecordId) {
      const found = this.data.meetings.find(
        (item) => item.meetingRecordId === String(meetingRecordId)
      )
      if (found) return clone(found)
    }
    if (meetingId) {
      const found = this.data.meetings
        .filter((item) => item.meetingId === String(meetingId))
        .sort((a, b) => b.updatedAt - a.updatedAt)[0]
      if (found) return clone(found)
    }
    return undefined
  }

  transcriptPage(meeting, options = {}) {
    const offset = Math.max(0, Math.round(Number(options.offset) || 0))
    const limit = Math.max(1, Math.min(200, Math.round(Number(options.limit) || 120)))
    const filter = typeof options.speaker === 'string' ? options.speaker.trim().toLowerCase() : ''
    const includeDrafts = options.includeDrafts === true
    const sourceLines = includeDrafts
      ? meeting.lines
      : meeting.lines.filter((line) => line.final !== false)
    const matching = filter
      ? sourceLines.filter(
          (line) =>
            line.speaker?.toLowerCase().includes(filter) || line.speakerId?.toLowerCase().includes(filter)
        )
      : sourceLines
    return {
      lines: clone(matching.slice(offset, offset + limit)),
      offset,
      limit,
      total: matching.length,
      totalLines: meeting.lines.length,
      draftCount: meeting.lines.filter((line) => line.final === false).length,
      hasMore: offset + limit < matching.length
    }
  }

  saveMinutes(id, markdown) {
    const meeting = this.data.meetings.find((item) => item.id === id)
    if (!meeting) throw new Error('本地没有这场会议')
    const text = typeof markdown === 'string' ? markdown.trim() : ''
    if (!text) throw new Error('纪要不能为空')
    if (text.length > MAX_MINUTES_CHARS) {
      throw new Error(`纪要超过 ${MAX_MINUTES_CHARS} 字上限，请精简后重试`)
    }
    meeting.minutes = { markdown: text, updatedAt: Date.now() }
    meeting.updatedAt = Date.now()
    this.persist()
    return clone(meeting.minutes)
  }

  deleteMeeting(id) {
    const index = this.data.meetings.findIndex((item) => item.id === id)
    if (index < 0) return false
    const localPath = this.data.meetings[index].recording?.localPath
    if (typeof localPath === 'string' && localPath) {
      const recordingsRoot = path.join(this.dataDir, 'recordings')
      const target = path.resolve(localPath)
      const relative = path.relative(recordingsRoot, target)
      if (relative && !relative.startsWith('..') && !path.isAbsolute(relative)) {
        try {
          fs.rmSync(target, { force: true })
        } catch {
          /* 文件删不掉时仍然删除索引；不要留下无法通过界面移除的会议 */
        }
      }
    }
    this.data.meetings.splice(index, 1)
    this.persist()
    return true
  }
}
