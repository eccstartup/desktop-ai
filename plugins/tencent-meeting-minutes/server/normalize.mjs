import crypto from 'node:crypto'

const MAX_LINE_CHARS = 10_000

function textOf(value) {
  return typeof value === 'string' ? value : ''
}

function finiteNumber(value) {
  if (typeof value === 'number' && Number.isFinite(value)) return value
  if (typeof value === 'string' && value.trim() && Number.isFinite(Number(value))) return Number(value)
  return undefined
}

function timestamp(value) {
  if (typeof value === 'string' && !/^\d+(?:\.\d+)?$/.test(value.trim())) {
    const parsed = Date.parse(value)
    return Number.isFinite(parsed) ? parsed : undefined
  }
  const n = finiteNumber(value)
  if (n === undefined) return undefined
  // 腾讯会议的绝对时间戳通常是秒或毫秒。相对时间、短数字不在这里猜。
  if (n >= 100_000_000_000) return Math.round(n)
  if (n >= 100_000_000) return Math.round(n * 1000)
  return undefined
}

/** 把 "01:02:03"、"01:02" 或数字毫秒转成会议内的毫秒偏移。 */
export function parseClock(value) {
  if (typeof value === 'number' && Number.isFinite(value)) return Math.max(0, Math.round(value))
  if (typeof value !== 'string') return undefined
  const raw = value.trim()
  if (!raw) return undefined
  if (/^\d+(?:\.\d+)?$/.test(raw)) return Math.max(0, Math.round(Number(raw)))
  const parts = raw.split(':').map((part) => Number(part))
  if (!parts.length || parts.length > 3 || parts.some((part) => !Number.isFinite(part))) return undefined
  return Math.max(0, Math.round(parts.reduce((total, part) => total * 60 + part, 0) * 1000))
}

function speakerOf(raw) {
  const speaker = raw?.speaker
  if (typeof speaker === 'string') {
    return {
      name: speaker.trim() || undefined,
      id:
        textOf(
          raw?.speaker_open_id ??
            raw?.speakerOpenId ??
            raw?.speaker_id ??
            raw?.speakerId
        ).trim() || undefined
    }
  }
  if (speaker && typeof speaker === 'object') {
    return {
      name:
        textOf(speaker.user_name ?? speaker.nickname ?? speaker.name ?? speaker.userName).trim() ||
        undefined,
      id:
        textOf(
          speaker.open_id ??
            speaker.openId ??
            speaker.userid ??
            speaker.user_id ??
            speaker.userId ??
            speaker.ms_open_id ??
            speaker.speakerId
        ).trim() || undefined
    }
  }
  return {
    name:
      textOf(raw?.speaker_name ?? raw?.speakerName ?? raw?.nickname ?? raw?.user_name).trim() ||
      undefined,
    id:
      textOf(raw?.speaker_open_id ?? raw?.speakerOpenId ?? raw?.speaker_id ?? raw?.speakerId).trim() ||
      undefined
  }
}

function paragraphText(raw) {
  const direct = raw?.text ?? raw?.content?.text ?? raw?.content
  if (typeof direct === 'string') return direct
  const fromWords = (list) =>
    Array.isArray(list)
      ? list
          .map((item) => (typeof item === 'string' ? item : textOf(item?.text ?? item?.word)))
          .join('')
      : ''
  if (Array.isArray(raw?.sentences)) {
    return raw.sentences
      .map((sentence) => fromWords(sentence?.words) || textOf(sentence?.text))
      .join('')
  }
  if (Array.isArray(raw?.words)) return fromWords(raw.words)
  return ''
}

function lineKey(raw, startMs, text, speakerId) {
  const pid = textOf(raw?.pid ?? raw?.id ?? raw?.sid).trim()
  if (pid) return `pid:${pid}`
  return `hash:${crypto
    .createHash('sha1')
    .update(`${speakerId ?? ''}\u0000${startMs ?? ''}\u0000${text}`)
    .digest('hex')
    .slice(0, 20)}`
}

/** 把一个腾讯逐字稿段落（CLI 精简格式或 API 原始格式）统一成插件内部的行。 */
export function normalizeParagraph(raw, options = {}) {
  if (!raw || typeof raw !== 'object') return null
  const text = paragraphText(raw).replace(/\s+/g, ' ').trim()
  if (!text) return null
  const speaker = speakerOf(raw)
  const startMs = parseClock(raw.start_time ?? raw.startTime ?? raw.begin_time)
  const endMs = parseClock(raw.end_time ?? raw.endTime ?? raw.end_time_ms)
  const line = {
    id: lineKey(raw, startMs, text, speaker.id),
    text: text.slice(0, MAX_LINE_CHARS),
    ...(speaker.name ? { speaker: speaker.name.slice(0, 120) } : {}),
    ...(speaker.id ? { speakerId: speaker.id.slice(0, 160) } : {}),
    ...(startMs !== undefined ? { startMs } : {}),
    ...(endMs !== undefined ? { endMs } : {})
  }
  if (!line.startMs && typeof options.meetingStartMs === 'number' && Number.isFinite(options.meetingStartMs)) {
    // 只有能确定是相对时间的 ISO 线索时才补，缺少时间就保持缺少，不伪造。
    if (typeof raw.at === 'string' || typeof raw.at === 'number') {
      const at = timestamp(raw.at)
      if (at !== undefined) {
        line.at = at
        if (at >= options.meetingStartMs) line.startMs = Math.max(0, at - options.meetingStartMs)
      }
    }
  }
  return line
}

function paragraphArray(data) {
  if (Array.isArray(data)) {
    return data.every(
      (item) =>
        item &&
        typeof item === 'object' &&
        (typeof item.text === 'string' ||
          Array.isArray(item.sentences) ||
          Array.isArray(item.words) ||
          typeof item.speaker === 'string' ||
          item.speaker?.user_name)
    )
      ? data
      : null
  }
  if (!data || typeof data !== 'object') return null
  const candidates = [
    data.paragraphs,
    data.transcript?.paragraphs,
    data.minutes?.paragraphs,
    data.transcript,
    data.transcripts?.paragraphs
  ]
  for (const candidate of candidates) {
    if (Array.isArray(candidate)) {
      if (
        candidate.length === 0 ||
        candidate.every((item) => item && typeof item === 'object' && (item.pid || item.speaker || item.sentences))
      ) {
        return candidate
      }
    }
  }
  for (const value of Object.values(data)) {
    if (value && typeof value === 'object') {
      const found = paragraphArray(value)
      if (found && found.length) return found
    }
  }
  return null
}

/** 从 `tmeet record content` 的各种返回形态中找出逐字稿段落。 */
export function normalizeTranscriptData(data, options = {}) {
  const paragraphs = paragraphArray(data)
  if (!paragraphs) return []
  const seen = new Set()
  const lines = []
  for (const paragraph of paragraphs) {
    const line = normalizeParagraph(paragraph, options)
    if (!line || seen.has(line.id)) continue
    seen.add(line.id)
    lines.push(line)
  }
  return lines
}

/** 从腾讯会议官方纪要返回中尽量取出一段可读的纯文本，同时保留 raw JSON 供以后适配。 */
export function extractOfficialMinutes(data) {
  let best = ''
  const visit = (value, depth) => {
    if (depth > 6 || best.length >= 200_000) return
    if (typeof value === 'string') {
      const trimmed = value.trim()
      if (trimmed.length > best.length && trimmed.length < 200_000) best = trimmed
      return
    }
    if (Array.isArray(value)) {
      for (const item of value) visit(item, depth + 1)
      return
    }
    if (!value || typeof value !== 'object') return
    for (const key of ['markdown', 'content', 'text', 'minutes', 'summary', 'smart_minutes']) {
      if (key in value) visit(value[key], depth + 1)
    }
    for (const [key, item] of Object.entries(value)) {
      if (typeof item === 'object') visit(item, depth + 1)
    }
  }
  visit(data, 0)
  return best || (typeof data === 'string' ? data : JSON.stringify(data, null, 2))
}

function asArray(value) {
  if (Array.isArray(value)) return value
  if (value && typeof value === 'object') return [value]
  return []
}

/**
 * 把 `meeting.asr-push` 事件转成会议元数据和逐字稿行。
 * 官方示例的 payload 是数组；同一事件里可能带多场会议和多段文字。
 */
export function normalizeAsrPush(event) {
  const name = textOf(event?.event ?? event?.sub_event)
  if (name !== 'meeting.asr-push') return []
  const meetings = []
  for (const payload of asArray(event?.payload)) {
    const info = payload?.meeting_info ?? payload?.meetingInfo
    if (!info || !info.meeting_id) continue
    const startedAt = timestamp(info.start_time ?? info.startTime)
    const meeting = {
      meetingId: String(info.meeting_id),
      meetingCode: info.meeting_code ? String(info.meeting_code) : undefined,
      title: textOf(info.subject ?? info.meeting_title ?? info.title).trim() || '腾讯会议（实时）',
      startedAt,
      source: 'tencent-live',
      lines: []
    }
    const pieces = asArray(payload?.asr_content ?? payload?.asrContent)
    for (const piece of pieces) {
      const content = piece?.content
      const text = (textOf(content?.text) || textOf(piece?.text)).replace(/\s+/g, ' ').trim()
      if (!text) continue
      const speaker = speakerOf({ speaker: piece?.speaker })
      const rawTime = finiteNumber(piece?.speech_time ?? piece?.speechTime)
      const at = rawTime !== undefined && rawTime >= 100_000_000_000 ? Math.round(rawTime) : undefined
      const startMs =
        rawTime === undefined
          ? undefined
          : at !== undefined && startedAt !== undefined
            ? Math.max(0, at - startedAt)
            : Math.round(rawTime)
      const sid = textOf(piece?.sid ?? piece?.id)
      const line = {
        id: sid ? `sid:${meeting.meetingId}:${sid}` : `hash:${crypto.createHash('sha1').update(`${meeting.meetingId}\u0000${speaker.id ?? speaker.name ?? ''}\u0000${rawTime ?? ''}\u0000${text}`).digest('hex').slice(0, 20)}`,
        text: text.slice(0, MAX_LINE_CHARS),
        ...(speaker.name ? { speaker: speaker.name.slice(0, 120) } : {}),
        ...(speaker.id ? { speakerId: speaker.id.slice(0, 160) } : {}),
        ...(startMs !== undefined ? { startMs } : {}),
        ...(at !== undefined ? { at } : {}),
        ...(textOf(content?.language) ? { language: textOf(content.language).slice(0, 32) } : {})
      }
      meeting.lines.push(line)
    }
    if (meeting.lines.length || meeting.meetingId) {
      // 只更新标题和时间，即使这次没有文本，也能让面板看到会议已经出现。
      meetings.push(meeting)
    }
  }
  return meetings
}

function firstString(...values) {
  for (const value of values) {
    if (typeof value === 'string' && value.trim()) return value.trim()
    if (typeof value === 'number' && Number.isFinite(value)) return String(value)
  }
  return undefined
}

function scrubCandidate(value) {
  if (typeof value === 'string') return value.slice(0, 120)
  if (typeof value === 'number' || typeof value === 'boolean') return value
  return undefined
}

/**
 * 从 tmeet record search 的响应中保留有用的录制候选。
 * CLI 的响应有几层嵌套（回顾 -> 录制文件），且版本间字段名会变；这里不依赖唯一形状。
 */
export function extractRecordCandidates(data, limit = 30) {
  const found = new Map()
  const visit = (node, inherited = {}, depth = 0) => {
    if (!node || depth > 8) return
    if (Array.isArray(node)) {
      for (const item of node) visit(item, inherited, depth + 1)
      return
    }
    if (typeof node !== 'object') return
    const local = { ...inherited }
    const fields = [
      'subject',
      'title',
      'meeting_id',
      'meeting_code',
      'meeting_record_id',
      'meeting_record_name',
      'start_time',
      'end_time',
      'record_start_time',
      'record_end_time'
    ]
    for (const key of fields) {
      if (node[key] !== undefined) local[key] = node[key]
    }
    const recordFileId = firstString(node.record_file_id)
    if (recordFileId) {
      const candidate = {
        recordFileId,
        meetingRecordId: firstString(local.meeting_record_id),
        meetingId: firstString(local.meeting_id),
        meetingCode: firstString(local.meeting_code),
        title:
          firstString(local.subject, local.title, local.meeting_record_name, node.record_file_name, node.file_name) ??
          '未命名录制',
        fileName: firstString(node.record_file_name, node.file_name),
        fileType: firstString(node.file_type, node.record_file_type),
        startTime: firstString(node.start_time, local.record_start_time, local.start_time),
        endTime: firstString(node.end_time, local.record_end_time, local.end_time),
        transcriptState: firstString(node.transcript_state)
      }
      if (!found.has(recordFileId)) found.set(recordFileId, candidate)
      else {
        const old = found.get(recordFileId)
        for (const [key, value] of Object.entries(candidate)) {
          if ((old[key] === undefined || old[key] === '未命名录制') && value !== undefined) old[key] = value
        }
      }
    }
    for (const [key, value] of Object.entries(node)) {
      if (key === 'record_file_id') continue
      if (value && typeof value === 'object') visit(value, local, depth + 1)
    }
  }
  visit(data)
  const list = [...found.values()]
  const numericTime = (value) => {
    const n = finiteNumber(value)
    if (n !== undefined) return n
    const parsed = Date.parse(value ?? '')
    return Number.isFinite(parsed) ? parsed : 0
  }
  list.sort((a, b) => numericTime(b.startTime) - numericTime(a.startTime))
  return list.slice(0, Math.max(1, Math.min(100, limit)))
}

/**
 * 从 tmeet record access --action address 里提取可下载的录音/视频地址。
 * 不猜测下载链接的结构，只收集带 http(s) 地址的对象，并按 audio > video > 其它排序。
 */
export function extractRecordingMedia(data) {
  const items = []
  const seen = new Set()
  const urlKeys = [
    'audio_address',
    'download_address',
    'video_address',
    'download_url',
    'play_address',
    'view_address'
  ]
  const visit = (node, context = {}, depth = 0) => {
    if (!node || depth > 8) return
    if (Array.isArray(node)) {
      for (const value of node) visit(value, context, depth + 1)
      return
    }
    if (typeof node !== 'object') return
    const local = { ...context }
    for (const key of [
      'file_type',
      'record_file_type',
      'record_file_name',
      'file_name',
      'file_id',
      'record_file_id',
      'name'
    ]) {
      if (typeof node[key] === 'string' && node[key].trim()) local[key] = node[key].trim()
    }
    for (const key of urlKeys) {
      const value = node[key]
      if (typeof value !== 'string' || !/^https:\/\//i.test(value) || seen.has(value)) continue
      seen.add(value)
      const fileType = local.file_type ?? local.record_file_type ?? ''
      const fileName = local.record_file_name ?? local.file_name ?? local.name ?? ''
      const haystack = `${key} ${fileType} ${fileName}`.toLowerCase()
      const kind = /audio|m4a|mp3|aac|wav/.test(haystack)
        ? 'audio'
        : /video|mp4|mov/.test(haystack)
          ? 'video'
          : 'other'
      items.push({
        url: value,
        urlField: key,
        kind,
        fileType: fileType || undefined,
        fileName: fileName || undefined,
        fileId: local.record_file_id ?? local.file_id,
        priority: key === 'audio_address' ? 0 : key === 'download_address' ? 1 : key === 'video_address' ? 2 : 3
      })
    }
    for (const value of Object.values(node)) {
      if (value && typeof value === 'object') visit(value, local, depth + 1)
    }
  }
  visit(data)
  const rank = { audio: 0, video: 1, other: 2 }
  return items.sort((a, b) => rank[a.kind] - rank[b.kind] || a.priority - b.priority)
}
