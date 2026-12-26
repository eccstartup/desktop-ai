const state = {
  meetings: [],
  filteredMeetings: [],
  selectedId: '',
  detail: null,
  tab: 'transcript',
  search: '',
  status: null,
  lastDetailStamp: '',
  pollBusy: false,
  lastStatusAt: 0,
  audioSig: '',
  lastPollError: ''
}

let capture = null
let starting = false
let recorderTimer = 0

const $ = (selector) => document.querySelector(selector)
const els = {
  asrDot: $('#asrDot'),
  asrStatus: $('#asrStatus'),
  statusDetail: $('#statusDetail'),
  search: $('#meetingSearch'),
  count: $('#meetingCount'),
  list: $('#meetingList'),
  content: $('#content'),
  refresh: $('#refreshButton'),
  title: $('#meetingTitle'),
  meta: $('#meetingMeta'),
  emptyState: $('#emptyState'),
  meetingView: $('#meetingView'),
  copyButton: $('#copyMinutesButton'),
  deleteButton: $('#deleteMeetingButton'),
  helpButton: $('#helpButton'),
  helpDialog: $('#helpDialog'),
  closeHelp: $('#closeHelpButton'),
  toast: $('#toast'),
  transcriptPanel: $('#tab-transcript'),
  minutesPanel: $('#tab-minutes'),
  officialPanel: $('#tab-official'),
  transcriptLines: $('#transcriptLines'),
  transcriptEmpty: $('#transcriptEmpty'),
  transcriptNotice: $('#transcriptNotice'),
  speakerSummary: $('#speakerSummary'),
  livePill: $('#livePill'),
  livePillText: $('#livePillText'),
  minutesEmpty: $('#minutesEmpty'),
  minutesContent: $('#minutesContent'),
  minutesMeta: $('#minutesMeta'),
  minutesPromptExample: $('#minutesPromptExample'),
  copyMinutesPromptButton: $('#copyMinutesPromptButton'),
  officialEmpty: $('#officialEmpty'),
  officialContent: $('#officialContent'),
  officialTabButton: document.querySelector('.tab[data-tab="official"]'),
  audioPlayerRow: $('#audioPlayerRow'),
  audioPlayer: $('#audioPlayer'),
  audioMeta: $('#audioMeta'),
  downloadAudioButton: $('#downloadAudioButton'),
  recordingTitle: $('#recordingTitle'),
  micSource: $('#micSource'),
  systemSource: $('#systemSource'),
  startRecordingButton: $('#startRecordingButton'),
  stopRecordingButton: $('#stopRecordingButton'),
  recordingDot: $('#recordingDot'),
  recordingTimer: $('#recordingTimer'),
  recordingState: $('#recordingState'),
  recorderNotice: $('#recorderNotice')
}

let toastTimer = 0
let noticeTimer = 0

function toast(message) {
  if (!message) return
  els.toast.textContent = message
  els.toast.hidden = false
  clearTimeout(toastTimer)
  toastTimer = window.setTimeout(() => {
    els.toast.hidden = true
  }, 4200)
}

function showRecorderNotice(message, isError = false) {
  if (!message) {
    els.recorderNotice.hidden = true
    return
  }
  els.recorderNotice.textContent = message
  els.recorderNotice.className = `recorder-notice${isError ? ' is-error' : ''}`
  els.recorderNotice.hidden = false
}

function hideRecorderNoticeAfter(ms) {
  clearTimeout(noticeTimer)
  noticeTimer = window.setTimeout(() => {
    if (!capture) showRecorderNotice('')
  }, ms)
}

async function api(pathname, options = {}) {
  const response = await fetch(pathname, {
    ...options,
    headers: {
      ...(options.body ? { 'Content-Type': 'application/json' } : {}),
      ...(options.headers || {})
    }
  })
  let payload = null
  try {
    payload = await response.json()
  } catch {
    throw new Error(`本地服务返回了无法识别的内容（HTTP ${response.status}）`)
  }
  if (!response.ok) throw new Error(payload?.error || `请求失败（HTTP ${response.status}）`)
  return payload
}

const SOURCE_LABEL = {
  'local-recording': '本机录音',
  'tencent-api': '腾讯会议 · 云录制',
  'tencent-cli': '腾讯会议 · 会后导入',
  'tencent-live': '腾讯会议 · 实时',
  manual: '本机会议'
}

function fmtDateTime(value, withYear = false) {
  if (!value) return ''
  const date = new Date(value)
  if (!Number.isFinite(date.getTime())) return ''
  return new Intl.DateTimeFormat('zh-CN', {
    ...(withYear ? { year: 'numeric' } : {}),
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit'
  }).format(date)
}

function fmtOffset(ms) {
  const total = Math.max(0, Math.floor(ms / 1000))
  const h = Math.floor(total / 3600)
  const m = Math.floor((total % 3600) / 60)
  const s = total % 60
  return h > 0
    ? `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`
    : `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`
}

function fmtBytes(bytes) {
  const value = Number(bytes) || 0
  if (value < 1024) return `${value} B`
  if (value < 1024 * 1024) return `${Math.round(value / 1024)} KB`
  return `${(value / 1024 / 1024).toFixed(1)} MB`
}

function lineTime(line) {
  if (typeof line.startMs === 'number') return fmtOffset(line.startMs)
  if (typeof line.at === 'number') return fmtDateTime(line.at)
  return ''
}

function setDot(element, tone) {
  element.className = `dot${tone ? ` is-${tone}` : ''}`
}

function setVisible(element, visible) {
  element.hidden = !visible
}

function renderStatus() {
  const status = state.status
  if (!status) return
  const asr = status.asr || {}
  const active = Array.isArray(asr.active) ? asr.active : []
  if (asr.configured) {
    setDot(els.asrDot, 'good')
    els.asrStatus.textContent = '腾讯云实时语音识别已配置'
    els.statusDetail.textContent = `实时转写使用 ${asr.engine || '腾讯云 ASR'}；录音和逐字稿保存在本机。${
      active.length ? ` 正在录音：${active.map((item) => item.title).join('、')}。` : ''
    }`
  } else {
    setDot(els.asrDot, 'bad')
    els.asrStatus.textContent = '实时语音识别未配置'
    const missing = Array.isArray(asr.missing) && asr.missing.length ? asr.missing.join('、') : '腾讯云 ASR 凭据'
    els.statusDetail.textContent = `还缺 ${missing}。在 MCP 密钥里填写 tencent_asr_app_id、tencent_asr_secret_id、tencent_asr_secret_key 后可以实时出字；现在也能录音，只是没有实时文字。`
  }
  if (status.loadWarning) toast(status.loadWarning)
}

function meetingSearchMatches(meeting) {
  const query = state.search.trim().toLowerCase()
  if (!query) return true
  return [meeting.title, meeting.meetingId, meeting.meetingCode].some((value) =>
    String(value || '').toLowerCase().includes(query)
  )
}

function renderMeetingList() {
  const scrollTop = els.list.scrollTop
  els.list.replaceChildren()
  state.filteredMeetings = state.meetings.filter(meetingSearchMatches)
  els.count.textContent = String(state.filteredMeetings.length)
  if (!state.filteredMeetings.length) {
    const empty = document.createElement('div')
    empty.className = 'empty-list'
    empty.textContent = state.search ? '没有匹配的录音' : '录音会出现在这里'
    els.list.append(empty)
    return
  }
  for (const meeting of state.filteredMeetings) {
    const button = document.createElement('button')
    button.type = 'button'
    button.className = `meeting-item${meeting.id === state.selectedId ? ' is-active' : ''}`
    button.dataset.id = meeting.id
    const title = document.createElement('span')
    title.className = 'meeting-item-title'
    title.textContent = meeting.title
    title.title = meeting.title
    const meta = document.createElement('span')
    meta.className = 'meeting-item-meta'
    const time = document.createElement('span')
    time.textContent = fmtDateTime(meeting.startedAt || meeting.updatedAt)
    meta.append(time)
    const tag = document.createElement('span')
    const isRecording = meeting.recordingState === 'recording'
    tag.className = `tag${isRecording ? ' is-live' : ''}`
    tag.textContent = isRecording
      ? '录音中'
      : meeting.source === 'local-recording'
        ? meeting.recordingState === 'interrupted'
          ? '中断'
          : '录音'
        : meeting.source === 'tencent-live'
          ? '实时'
          : meeting.source?.startsWith('tencent-')
            ? '导入'
            : '本机'
    meta.append(tag)
    const count = document.createElement('span')
    count.textContent = `${meeting.finalLineCount ?? meeting.lineCount} 段`
    meta.append(count)
    button.append(title, meta)
    els.list.append(button)
  }
  els.list.scrollTop = scrollTop
}

function renderRecorderUi() {
  const busy = starting || Boolean(capture)
  els.recordingTitle.disabled = busy
  els.micSource.disabled = busy
  els.systemSource.disabled = busy
  els.startRecordingButton.disabled = starting
  els.startRecordingButton.hidden = Boolean(capture)
  els.stopRecordingButton.hidden = !capture
  els.stopRecordingButton.disabled = starting || Boolean(capture?.stopping)
  els.recordingDot.hidden = !capture

  if (starting) {
    els.recordingState.textContent = '正在请求音频权限并连接识别…'
  } else if (capture?.stopping) {
    els.recordingState.textContent = '正在结束并保存…'
  } else if (capture) {
    els.recordingState.textContent = capture.asrConfigured ? '正在录音 · 实时识别' : '正在录音 · 仅保存音频'
  } else if (state.status?.asr?.active?.length) {
    els.recordingState.textContent = '检测到另一场录音正在进行'
  } else {
    els.recordingState.textContent = '准备就绪'
  }
  updateTimerDisplay()
}

function updateTimerDisplay() {
  els.recordingTimer.textContent = capture ? fmtOffset(Date.now() - capture.startedAt) : '00:00'
}

function renderHeader() {
  const detail = state.detail
  if (!detail) {
    els.title.textContent = '录音纪要'
    els.meta.replaceChildren()
    setVisible(els.emptyState, true)
    setVisible(els.meetingView, false)
    setVisible(els.copyButton, false)
    setVisible(els.deleteButton, false)
    setVisible(els.audioPlayerRow, false)
    state.audioSig = ''
    return
  }
  setVisible(els.emptyState, false)
  setVisible(els.meetingView, true)
  els.title.textContent = detail.title

  const lines = detail.lines || []
  const finalCount = lines.filter((line) => line.final !== false).length
  const draftCount = lines.length - finalCount
  const speakers = new Set(
    lines.map((line) => line.speaker || (line.final !== false ? line.speakerId : '')).filter(Boolean)
  )
  const pieces = []
  const when = detail.startedAt || detail.createdAt
  if (when) pieces.push(fmtDateTime(when, true))
  pieces.push(SOURCE_LABEL[detail.source] || '本机录音')
  const duration = detail.recording?.durationMs ?? detail.audioCapture?.durationMs
  if (typeof duration === 'number' && Number.isFinite(duration)) pieces.push(`时长 ${fmtOffset(duration)}`)
  pieces.push(`${finalCount} 段已定稿${draftCount ? ` · ${draftCount} 段识别中` : ''}`)
  pieces.push(`${speakers.size} 位发言人`)
  const captureState = detail.audioCapture?.state
  if (captureState === 'recording') pieces.push('正在录音')
  else if (captureState === 'interrupted') pieces.push('录音中断')
  else if (detail.transcription?.state === 'error') pieces.push('实时识别有错误')
  els.meta.replaceChildren()
  for (const text of pieces) {
    const span = document.createElement('span')
    span.textContent = text
    els.meta.append(span)
  }
  setVisible(els.copyButton, Boolean(detail.minutes?.markdown))
  setVisible(els.deleteButton, true)
  renderAudio(detail)
}

function renderAudio(detail) {
  const rec = detail.recording
  const playable = Boolean(rec?.localPath) && !rec.inProgress && detail.audioCapture?.state !== 'recording'
  if (!playable) {
    setVisible(els.audioPlayerRow, false)
    if (state.audioSig) {
      els.audioPlayer.pause()
      els.audioPlayer.removeAttribute('src')
      els.audioPlayer.load()
    }
    state.audioSig = ''
    return
  }
  setVisible(els.audioPlayerRow, true)
  const signature = [detail.id, rec.localPath, rec.bytes, rec.mimeType, rec.updatedAt || detail.updatedAt].join('|')
  const url = `api/meetings/${encodeURIComponent(detail.id)}/audio?t=${encodeURIComponent(rec.updatedAt || detail.updatedAt || Date.now())}`
  if (signature !== state.audioSig) {
    state.audioSig = signature
    els.audioPlayer.src = url
    const extension = /\.([A-Za-z0-9]{2,5})$/.exec(rec.localPath)?.[1] || 'webm'
    const safeTitle = String(detail.title || '录音').replace(/[\\/:*?"<>|]/g, '_').slice(0, 120)
    els.downloadAudioButton.href = url
    els.downloadAudioButton.download = `${safeTitle}.${extension}`
  }
  const bytes = Number(rec.bytes) || 0
  const meta = []
  if (bytes) meta.push(fmtBytes(bytes))
  if (typeof rec.durationMs === 'number') meta.push(fmtOffset(rec.durationMs))
  els.audioMeta.textContent = meta.join(' · ')
}

function renderTranscript() {
  const detail = state.detail
  if (!detail) return
  const lines = detail.lines || []
  const isRecording = detail.audioCapture?.state === 'recording'
  const finalLines = lines.filter((line) => line.final !== false)
  const draftLines = lines.filter((line) => line.final === false)
  const speakers = new Set(
    lines.map((line) => line.speaker || (line.final !== false ? line.speakerId : '')).filter(Boolean)
  )
  setVisible(els.livePill, isRecording)
  els.livePillText.textContent =
    detail.transcription?.state === 'active' ? '正在录音 · 实时识别' : '正在录音'
  els.speakerSummary.textContent = lines.length
    ? `${finalLines.length} 段已定稿${draftLines.length ? ` · ${draftLines.length} 段识别中` : ''} · ${speakers.size} 位发言人`
    : ''

  const notice = transcriptNoticeFor(detail)
  setVisible(els.transcriptNotice, Boolean(notice))
  if (notice) {
    els.transcriptNotice.textContent = notice.text
    els.transcriptNotice.className = `transcription-notice${notice.error ? ' is-error' : ''}`
  }

  setVisible(els.transcriptEmpty, lines.length === 0)
  els.transcriptLines.replaceChildren()
  const fragment = document.createDocumentFragment()
  for (const line of lines) {
    const row = document.createElement('div')
    row.className = `line${line.final === false ? ' is-draft' : ''}`

    const avatar = document.createElement('div')
    avatar.className = 'avatar'
    avatar.setAttribute('aria-hidden', 'true')
    const speaker =
      line.speaker ||
      (line.speakerId ? `发言人 ${line.speakerId.slice(0, 6)}` : line.final === false ? '识别中' : '未标注发言人')
    avatar.textContent = [...speaker][0]?.toUpperCase() || '?'

    const body = document.createElement('div')
    const head = document.createElement('div')
    head.className = 'line-head'
    const name = document.createElement('span')
    name.className = 'speaker'
    name.textContent = speaker
    const time = document.createElement('span')
    time.className = 'time'
    time.textContent = lineTime(line)
    head.append(name, time)
    if (line.final === false) {
      const draft = document.createElement('span')
      draft.className = 'draft-tag'
      draft.textContent = '识别中'
      head.append(draft)
    }
    const text = document.createElement('div')
    text.className = 'line-text'
    text.textContent = line.text
    body.append(head, text)
    row.append(avatar, body)
    fragment.append(row)
  }
  els.transcriptLines.append(fragment)
}

function transcriptNoticeFor(detail) {
  const transcription = detail.transcription || {}
  const stateName = transcription.state
  if (stateName === 'unconfigured') {
    return {
      text: '实时语音识别尚未配置：现在只保存录音，不会自动出字。点右上角 ? 查看如何填写腾讯云 ASR 的三个密钥。',
      error: false
    }
  }
  if (stateName === 'error') {
    return {
      text: `实时语音识别出错${transcription.error ? `：${transcription.error}` : ''}。已录的音频和已有文字会保留；修正后可以重新开始录音。`,
      error: true
    }
  }
  if (stateName === 'connecting' || stateName === 'starting') {
    return { text: '正在连接腾讯云实时语音识别…', error: false }
  }
  if (stateName === 'interrupted' || detail.audioCapture?.state === 'interrupted') {
    return {
      text: `这场录音提前结束${detail.audioCapture?.reason ? `（${detail.audioCapture.reason}）` : ''}。已经保存的音频和文字仍可查看。`,
      error: false
    }
  }
  if (transcription.warning) return { text: transcription.warning, error: false }
  return null
}

function appendInline(target, text) {
  const pattern = /\*\*([^*]+)\*\*|`([^`]+)`|\[([^\]]+)\]\((https?:\/\/[^)\s]+)\)/g
  let last = 0
  let match
  while ((match = pattern.exec(text))) {
    if (match.index > last) target.append(document.createTextNode(text.slice(last, match.index)))
    if (match[1] !== undefined) {
      const strong = document.createElement('strong')
      strong.textContent = match[1]
      target.append(strong)
    } else if (match[2] !== undefined) {
      const code = document.createElement('code')
      code.textContent = match[2]
      target.append(code)
    } else if (match[3] !== undefined) {
      const link = document.createElement('a')
      try {
        const url = new URL(match[4])
        if (!['http:', 'https:'].includes(url.protocol)) throw new Error('unsupported')
        link.href = url.toString()
        link.target = '_blank'
        link.rel = 'noopener noreferrer'
        link.textContent = match[3]
        target.append(link)
      } catch {
        target.append(document.createTextNode(match[0]))
      }
    }
    last = pattern.lastIndex
  }
  if (last < text.length) target.append(document.createTextNode(text.slice(last)))
}

function appendInlineLines(container, lines) {
  lines.forEach((line, index) => {
    if (index) container.append(document.createElement('br'))
    appendInline(container, line)
  })
}

function listMatch(line) {
  return /^(\s*)([-*+]|\d+\.)\s+(.*)$/.exec(line)
}

function renderMarkdown(markdown) {
  const fragment = document.createDocumentFragment()
  const lines = String(markdown || '').replace(/\r\n/g, '\n').split('\n')
  let i = 0
  let paragraph = []
  let list = null

  const flushParagraph = () => {
    if (!paragraph.length) return
    const p = document.createElement('p')
    appendInlineLines(p, paragraph)
    fragment.append(p)
    paragraph = []
  }
  const flushList = () => {
    if (!list) return
    fragment.append(list.element)
    list = null
  }
  const flush = () => {
    flushParagraph()
    flushList()
  }

  while (i < lines.length) {
    const raw = lines[i]
    const line = raw.trimEnd()
    const trimmed = line.trim()
    if (/^```/.test(trimmed)) {
      flush()
      i++
      const code = []
      while (i < lines.length && !/^```/.test(lines[i].trim())) {
        code.push(lines[i])
        i++
      }
      i++
      const pre = document.createElement('pre')
      const codeEl = document.createElement('code')
      codeEl.textContent = code.join('\n')
      pre.append(codeEl)
      fragment.append(pre)
      continue
    }
    if (!trimmed) {
      flush()
      i++
      continue
    }
    const heading = /^(#{1,4})\s+(.+)$/.exec(trimmed)
    if (heading) {
      flush()
      const h = document.createElement(`h${heading[1].length}`)
      appendInline(h, heading[2])
      fragment.append(h)
      i++
      continue
    }
    if (/^(-{3,}|\*{3,})$/.test(trimmed)) {
      flush()
      fragment.append(document.createElement('hr'))
      i++
      continue
    }
    if (/^>\s?/.test(trimmed)) {
      flush()
      const quote = document.createElement('blockquote')
      const quoteLines = []
      while (i < lines.length && /^>\s?/.test(lines[i].trim())) {
        quoteLines.push(lines[i].trim().replace(/^>\s?/, ''))
        i++
      }
      appendInlineLines(quote, quoteLines)
      fragment.append(quote)
      continue
    }
    const item = listMatch(line)
    if (item) {
      flushParagraph()
      const ordered = /\d+\./.test(item[2])
      if (!list || list.ordered !== ordered) {
        flushList()
        const element = document.createElement(ordered ? 'ol' : 'ul')
        list = { element, ordered }
        fragment.append(element)
      }
      const li = document.createElement('li')
      const task = /^\[([ xX])\]\s+(.*)$/.exec(item[3])
      if (task) {
        li.className = 'task-item'
        const checkbox = document.createElement('input')
        checkbox.type = 'checkbox'
        checkbox.disabled = true
        checkbox.checked = task[1].toLowerCase() === 'x'
        li.append(checkbox)
        appendInline(li, task[2])
      } else {
        appendInline(li, item[3])
      }
      list.element.append(li)
      i++
      continue
    }
    if (list) {
      const last = list.element.lastElementChild
      if (last) {
        last.append(document.createElement('br'))
        appendInline(last, trimmed)
        i++
        continue
      }
    }
    flushList()
    paragraph.push(line)
    i++
  }
  flush()
  return fragment
}

function renderMinutes() {
  const detail = state.detail
  if (!detail) return
  const minutes = detail.minutes?.markdown
  setVisible(els.minutesEmpty, !minutes)
  setVisible(els.minutesContent, Boolean(minutes))
  els.minutesContent.replaceChildren()
  els.minutesPromptExample.textContent = `“把《${detail.title}》整理成会议纪要。”`
  if (minutes) {
    els.minutesContent.append(renderMarkdown(minutes))
    els.minutesMeta.textContent = `知了整理 · ${fmtDateTime(detail.minutes.updatedAt, true)}`
  } else {
    els.minutesMeta.textContent = ''
  }
}

function renderOfficial() {
  const detail = state.detail
  if (!detail) return
  const official = detail.officialMinutes
  const content = official?.markdown || official?.raw || ''
  setVisible(els.officialEmpty, !content)
  setVisible(els.officialContent, Boolean(content))
  els.officialContent.replaceChildren()
  if (!content) return
  const text = typeof content === 'string' ? content : JSON.stringify(content, null, 2)
  const trimmed = text.trim()
  if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
    const pre = document.createElement('pre')
    pre.className = 'raw-json'
    pre.textContent = trimmed
    els.officialContent.append(pre)
  } else {
    els.officialContent.append(renderMarkdown(text))
  }
}

function renderSelected() {
  renderHeader()
  if (!state.detail) return
  els.officialTabButton.hidden = !state.detail.officialMinutes
  renderTranscript()
  renderMinutes()
  renderOfficial()
  setTab(state.tab, false)
}

function setTab(tab, moveScroll = true) {
  if (tab === 'official' && !state.detail?.officialMinutes) tab = 'transcript'
  state.tab = tab
  for (const button of document.querySelectorAll('.tab')) {
    const active = button.dataset.tab === tab
    button.classList.toggle('is-active', active)
    button.setAttribute('aria-selected', active ? 'true' : 'false')
  }
  els.transcriptPanel.hidden = tab !== 'transcript'
  els.minutesPanel.hidden = tab !== 'minutes'
  els.officialPanel.hidden = tab !== 'official'
  if (moveScroll && els.content) els.content.scrollTop = 0
}

async function loadSelected(options = {}) {
  if (!state.selectedId) {
    state.detail = null
    state.lastDetailStamp = ''
    renderSelected()
    return
  }
  const wasAtBottom =
    els.content.scrollHeight - els.content.scrollTop - els.content.clientHeight < 170
  const previousId = state.detail?.id
  try {
    const payload = await api(`api/meetings/${encodeURIComponent(state.selectedId)}`)
    state.detail = payload.meeting
    state.lastDetailStamp = String(payload.meeting.updatedAt)
    renderSelected()
    if (
      state.tab === 'transcript' &&
      previousId === payload.meeting.id &&
      wasAtBottom
    ) {
      els.content.scrollTop = els.content.scrollHeight
    }
  } catch (error) {
    if (String(error.message).includes('没有这场会议')) {
      state.selectedId = ''
      localStorage.removeItem('tmm.selected')
      state.detail = null
      renderHeader()
    }
    toast(error.message)
  }
}

async function refreshMeetings(options = {}) {
  if (state.pollBusy) return
  state.pollBusy = true
  try {
    const [{ meetings }, statusPayload] = await Promise.all([
      api('api/meetings'),
      Date.now() - state.lastStatusAt > 18_000 || options.forceStatus
        ? api('api/status')
        : Promise.resolve(null)
    ])
    state.lastPollError = ''
    const listSignature = JSON.stringify(meetings)
    if (listSignature !== JSON.stringify(state.meetings)) {
      state.meetings = meetings
      renderMeetingList()
    }
    if (statusPayload) {
      state.status = statusPayload
      state.lastStatusAt = Date.now()
      renderStatus()
      renderRecorderUi()
    }
    const summary = meetings.find((meeting) => meeting.id === state.selectedId)
    if (!summary) {
      if (state.selectedId) {
        state.selectedId = meetings[0]?.id || ''
        localStorage.setItem('tmm.selected', state.selectedId)
        renderMeetingList()
        await loadSelected({ initial: true })
      } else if (meetings.length) {
        state.selectedId = meetings[0].id
        localStorage.setItem('tmm.selected', state.selectedId)
        renderMeetingList()
        await loadSelected({ initial: true })
      } else {
        state.detail = null
        state.lastDetailStamp = ''
        renderHeader()
      }
    } else if (String(summary.updatedAt) !== state.lastDetailStamp) {
      await loadSelected()
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    if (message !== state.lastPollError) {
      state.lastPollError = message
      toast(message)
    }
  } finally {
    state.pollBusy = false
  }
}

async function selectMeeting(id) {
  if (!id || id === state.selectedId) return
  state.selectedId = id
  localStorage.setItem('tmm.selected', id)
  state.detail = null
  state.lastDetailStamp = ''
  state.tab = 'transcript'
  for (const button of document.querySelectorAll('.meeting-item')) {
    button.classList.toggle('is-active', button.dataset.id === id)
  }
  await loadSelected({ initial: true })
}

function describeMediaError(error, label) {
  const name = error?.name || ''
  if (label === '麦克风') {
    if (name === 'NotAllowedError' || name === 'SecurityError') {
      return '浏览器没有允许麦克风权限。请点地址栏左侧的权限图标允许麦克风；macOS 还需要在「系统设置 → 隐私与安全性 → 麦克风」里给浏览器权限。'
    }
    if (name === 'NotFoundError') return '没有找到可用的麦克风。'
    if (name === 'NotReadableError') return '麦克风正被其它程序占用，或者无法读取。'
  }
  if (label === '电脑声音') {
    if (name === 'NotAllowedError' || name === 'SecurityError') return '已取消共享，或浏览器没有允许共享电脑声音。'
    if (name === 'NotFoundError') return '没有可共享的音频来源。'
  }
  return `${label}无法开始：${error instanceof Error ? error.message : String(error)}`
}

function chooseRecorderMimeType() {
  if (typeof MediaRecorder === 'undefined') return ''
  const candidates = [
    'audio/webm;codecs=opus',
    'audio/webm',
    'audio/mp4',
    'audio/ogg;codecs=opus'
  ]
  for (const type of candidates) {
    try {
      if (MediaRecorder.isTypeSupported(type)) return type
    } catch {
      // 某些浏览器没有实现 isTypeSupported。
    }
  }
  return ''
}

async function createMediaRecorder(stream) {
  if (typeof MediaRecorder === 'undefined') return { recorder: null, mimeType: '' }
  const mimeType = chooseRecorderMimeType()
  try {
    const recorder = mimeType ? new MediaRecorder(stream, { mimeType }) : new MediaRecorder(stream)
    return { recorder, mimeType: recorder.mimeType || mimeType }
  } catch {
    return { recorder: null, mimeType: '' }
  }
}

function scheduleChunk(buffer) {
  if (!capture || capture.uploadClosed) return
  const current = capture
  current.uploadSeq += 1
  const seq = current.uploadSeq
  const job = current.uploadChain.then(async () => {
    const response = await fetch(
      `api/recording/${encodeURIComponent(current.meetingId)}/chunk?seq=${seq}`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/octet-stream' },
        body: buffer
      }
    )
    if (!response.ok) {
      let detail = ''
      try {
        detail = (await response.json())?.error || ''
      } catch {
        // 非 JSON 错误体时使用状态码。
      }
      throw new Error(detail || `上传音频分片失败（HTTP ${response.status}）`)
    }
  })
  current.uploadChain = job.catch((error) => {
    if (!current.uploadError) {
      current.uploadError = error instanceof Error ? error.message : String(error)
      showRecorderNotice(`音频上传中断：${current.uploadError}。正在结束并保存已经收到的部分。`, true)
      void stopRecording('音频分片上传失败')
    }
  })
}

function flushWorklet(current) {
  return new Promise((resolve) => {
    let settled = false
    const finish = () => {
      if (settled) return
      settled = true
      current.flushResolve = null
      resolve()
    }
    current.flushResolve = finish
    try {
      current.worklet.port.postMessage({ type: 'flush' })
    } catch {
      finish()
      return
    }
    setTimeout(finish, 600)
  })
}

function stopMediaRecorder(recorder) {
  return new Promise((resolve) => {
    if (!recorder || recorder.state === 'inactive') {
      resolve()
      return
    }
    let settled = false
    const finish = () => {
      if (settled) return
      settled = true
      resolve()
    }
    recorder.addEventListener('stop', finish, { once: true })
    recorder.addEventListener('error', finish, { once: true })
    try {
      recorder.stop()
    } catch {
      finish()
    }
    setTimeout(finish, 2000)
  })
}

function disconnectCapture(current) {
  for (const source of current.sources || []) {
    try {
      source.disconnect()
    } catch {
      // 节点可能已经断开。
    }
  }
  for (const node of current.nodes || []) {
    try {
      node.disconnect()
    } catch {
      // 节点可能已经断开。
    }
  }
  for (const stream of current.streams || []) {
    for (const track of stream.getTracks()) {
      try {
        track.stop()
      } catch {
        // ignore
      }
    }
  }
  if (current.ctx) void current.ctx.close().catch(() => undefined)
}

async function startRecording() {
  if (starting || capture) return
  const wantMic = els.micSource.checked
  const wantSystem = els.systemSource.checked
  if (!wantMic && !wantSystem) {
    toast('至少选择一种声音来源：麦克风或电脑声音。')
    return
  }
  if (!navigator.mediaDevices?.getUserMedia) {
    showRecorderNotice('这个浏览器不支持本机音频采集。请用较新版本的 Chrome / Edge 打开这个本地面板。', true)
    return
  }
  starting = true
  showRecorderNotice('')
  renderRecorderUi()
  let streams = []
  let ctx = null
  let sources = []
  let nodes = []
  try {
    if (wantMic) {
      try {
        const stream = await navigator.mediaDevices.getUserMedia({
          audio: {
            channelCount: 1,
            echoCancellation: true,
            noiseSuppression: true,
            autoGainControl: true
          }
        })
        streams.push(stream)
      } catch (error) {
        throw new Error(describeMediaError(error, '麦克风'))
      }
    }
    if (wantSystem) {
      if (!navigator.mediaDevices.getDisplayMedia) {
        throw new Error('这个浏览器不支持共享电脑声音；请换 Chrome / Edge，或只勾选麦克风。')
      }
      let displayStream
      try {
        displayStream = await navigator.mediaDevices.getDisplayMedia({
          video: true,
          audio: {
            channelCount: 1,
            echoCancellation: false,
            noiseSuppression: false,
            autoGainControl: false
          },
          systemAudio: 'include',
          selfBrowserSurface: 'exclude',
          surfaceSwitching: 'exclude'
        })
      } catch (error) {
        throw new Error(describeMediaError(error, '电脑声音'))
      }
      const audioTracks = displayStream.getAudioTracks()
      for (const track of displayStream.getVideoTracks()) track.stop()
      if (!audioTracks.length) {
        for (const track of displayStream.getTracks()) track.stop()
        throw new Error(
          '这次共享没有拿到音频。请用 Chrome / Edge 选择正在播放声音的标签页，并勾选「分享音频」；如果没有这个选项，可以只勾选麦克风，或换一个标签页重试。'
        )
      }
      streams.push(new MediaStream(audioTracks))
    }

    const AudioCtor = window.AudioContext || window.webkitAudioContext
    if (!AudioCtor) throw new Error('这个浏览器不支持 Web Audio，无法把声音整理成 16 kHz PCM。')
    ctx = new AudioCtor({ sampleRate: 16000, latencyHint: 'interactive' })
    if (Math.abs(ctx.sampleRate - 16000) > 1) {
      throw new Error(`浏览器把音频上下文开在了 ${ctx.sampleRate} Hz，无法以 16 kHz 录音。请用 Chrome / Edge 试一下。`)
    }
    if (!ctx.audioWorklet) throw new Error('这个浏览器不支持 AudioWorklet。请用较新版本的 Chrome / Edge。')
    await ctx.audioWorklet.addModule(new URL('pcm-worklet.js', window.location.href).href)

    const mix = ctx.createGain()
    mix.gain.value = streams.length > 1 ? 0.65 : 1
    for (const stream of streams) {
      const source = ctx.createMediaStreamSource(stream)
      source.connect(mix)
      sources.push(source)
    }
    const worklet = new AudioWorkletNode(ctx, 'pcm-recorder', {
      numberOfInputs: 1,
      numberOfOutputs: 1,
      outputChannelCount: [1]
    })
    const silentGain = ctx.createGain()
    silentGain.gain.value = 0
    nodes.push(mix, worklet, silentGain)
    const mediaDestination = ctx.createMediaStreamDestination()
    nodes.push(mediaDestination)
    const { recorder: mediaRecorder, mimeType } = await createMediaRecorder(mediaDestination.stream)
    await ctx.resume()

    const title = els.recordingTitle.value.trim()
    // 先让本地服务准备好会议、WAV 文件和实时识别连接，再把音频接上。
    const started = await api('api/recording/start', {
      method: 'POST',
      body: JSON.stringify({ title })
    })
    capture = {
      meetingId: started.meeting.id,
      title: started.meeting.title,
      startedAt: Date.now(),
      ctx,
      streams,
      sources,
      nodes,
      worklet,
      silentGain,
      mix,
      mediaDestination,
      mediaRecorder,
      mimeType,
      chunks: [],
      uploadSeq: 0,
      uploadChain: Promise.resolve(),
      uploadError: '',
      uploadClosed: false,
      flushResolve: null,
      stopping: false,
      stopReason: '',
      asrConfigured: Boolean(started.asr?.configured),
      asrState: started.asr?.state || ''
    }
    const current = capture
    worklet.port.onmessage = (event) => {
      if (event.data?.type === 'pcm' && event.data.buffer) scheduleChunk(event.data.buffer)
      else if (event.data?.type === 'flushed') current.flushResolve?.()
    }
    // 服务端已经准备好会议和 ASR 连接，这时才把声音真正接入采集图和压缩录音器。
    mix.connect(worklet)
    worklet.connect(silentGain)
    silentGain.connect(ctx.destination)
    mix.connect(mediaDestination)
    await ctx.resume().catch(() => undefined)
    if (mediaRecorder) {
      mediaRecorder.addEventListener('dataavailable', (event) => {
        if (event.data && event.data.size) current.chunks.push(event.data)
      })
      mediaRecorder.addEventListener('error', () => {
        if (!current.uploadError) {
          current.uploadError = '浏览器的压缩录音器出错（WAV 录音仍会保留）'
          showRecorderNotice(current.uploadError, true)
        }
      })
      mediaRecorder.start(1000)
    }
    for (const stream of streams) {
      for (const track of stream.getAudioTracks()) {
        track.addEventListener('ended', () => {
          if (capture === current && !current.stopping) {
            void stopRecording('声源已经停止共享')
          }
        })
      }
    }
    if (started.asr?.state === 'unconfigured') {
      showRecorderNotice('实时语音识别未配置：这次只保存录音，不会有实时文字。点右上角 ? 查看如何填写腾讯云 ASR 密钥。')
    } else if (started.asr?.state === 'error') {
      showRecorderNotice(`实时语音识别连接失败：${started.asr.error || '请检查腾讯云 ASR 凭据、额度和引擎设置'}。录音仍在继续。`, true)
    }

    starting = false
    els.recordingTitle.value = ''
    state.selectedId = started.meeting.id
    localStorage.setItem('tmm.selected', state.selectedId)
    renderRecorderUi()
    await refreshMeetings({ forceStatus: true })
  } catch (error) {
    starting = false
    if (capture) {
      // 服务端已经开始录音，但浏览器这一侧的音频图/录音器启动失败：把服务端也收尾。
      await stopRecording('启动录音时出错').catch(() => undefined)
      starting = false
    }
    for (const stream of streams) for (const track of stream.getTracks()) track.stop()
    if (ctx) void ctx.close().catch(() => undefined)
    renderRecorderUi()
    const message = error instanceof Error ? error.message : String(error)
    showRecorderNotice(message, true)
    toast(message)
  }
}

async function stopRecording(reason = '') {
  const current = capture
  if (!current || current.stopping) return
  current.stopping = true
  current.stopReason = reason || current.stopReason
  renderRecorderUi()
  let compressedBlob = null
  try {
    // 先把 AudioWorklet 里最后不足 200ms 的声音也发出去，再结束采集。
    for (const source of current.sources || []) {
      try {
        source.disconnect()
      } catch {
        // ignore
      }
    }
    await flushWorklet(current)
    await current.uploadChain
    if (current.mediaRecorder && current.mediaRecorder.state !== 'inactive') {
      await stopMediaRecorder(current.mediaRecorder)
    }
    if (current.chunks.length) {
      compressedBlob = new Blob(current.chunks, {
        type: current.mediaRecorder?.mimeType || current.mimeType || current.chunks[0]?.type || ''
      })
    }
    current.uploadClosed = true
    const serverState =
      current.uploadError || current.stopReason ? 'interrupted' : 'completed'
    const stopped = await api(`api/recording/${encodeURIComponent(current.meetingId)}/stop`, {
      method: 'POST',
      body: JSON.stringify({
        state: serverState,
        reason: current.stopReason || current.uploadError || ''
      })
    })
    if (compressedBlob && compressedBlob.size > 0) {
      try {
        const response = await fetch(`api/meetings/${encodeURIComponent(current.meetingId)}/audio`, {
          method: 'POST',
          headers: { 'Content-Type': compressedBlob.type || 'audio/webm' },
          body: compressedBlob
        })
        if (!response.ok) {
          let detail = ''
          try {
            detail = (await response.json())?.error || ''
          } catch {
            // ignore
          }
          throw new Error(detail || `HTTP ${response.status}`)
        }
      } catch (error) {
        toast(
          `压缩录音回传失败：${error instanceof Error ? error.message : String(error)}。已保留 WAV 录音。`
        )
      }
    }
    if (stopped?.meeting?.transcription?.state === 'error') {
      toast('录音已保存，但实时识别有错误；可在逐字稿标签里查看具体原因。')
    }
  } catch (error) {
    toast(`结束录音时出错：${error instanceof Error ? error.message : String(error)}`)
  } finally {
    try {
      if (current.mediaRecorder && current.mediaRecorder.state !== 'inactive') current.mediaRecorder.stop()
    } catch {
      // ignore
    }
    disconnectCapture(current)
    if (capture === current) capture = null
    starting = false
    state.audioSig = ''
    renderRecorderUi()
    await refreshMeetings({ forceStatus: true }).catch(() => undefined)
  }
}

async function copyMinutesPrompt() {
  if (!state.detail) return
  const prompt = `把《${state.detail.title}》整理成会议纪要。`
  try {
    await navigator.clipboard.writeText(prompt)
    els.copyMinutesPromptButton.textContent = '已复制'
    window.setTimeout(() => {
      els.copyMinutesPromptButton.textContent = '复制整理指令'
    }, 1600)
  } catch {
    toast('浏览器没有允许访问剪贴板，请手动选中上面的整理指令复制。')
  }
}

async function bootstrap() {
  const data = await api('api/bootstrap')
  state.meetings = data.meetings || []
  state.status = data.status
  state.lastStatusAt = Date.now()
  const saved = localStorage.getItem('tmm.selected') || ''
  state.selectedId = state.meetings.some((meeting) => meeting.id === saved)
    ? saved
    : state.meetings[0]?.id || ''
  renderStatus()
  renderMeetingList()
  renderRecorderUi()
  if (state.selectedId) await loadSelected({ initial: true })
  else renderSelected()
}

function bindEvents() {
  els.list.addEventListener('click', (event) => {
    const button = event.target.closest('.meeting-item')
    if (button) void selectMeeting(button.dataset.id)
  })
  els.search.addEventListener('input', () => {
    state.search = els.search.value
    renderMeetingList()
  })
  els.refresh.addEventListener('click', () => {
    void refreshMeetings({ forceStatus: true })
  })
  els.helpButton.addEventListener('click', () => els.helpDialog.showModal())
  els.closeHelp.addEventListener('click', () => els.helpDialog.close())
  els.helpDialog.addEventListener('click', (event) => {
    if (event.target === els.helpDialog) els.helpDialog.close()
  })
  for (const tabButton of document.querySelectorAll('.tab')) {
    tabButton.addEventListener('click', () => setTab(tabButton.dataset.tab))
  }
  els.startRecordingButton.addEventListener('click', () => void startRecording())
  els.stopRecordingButton.addEventListener('click', () => void stopRecording())
  els.copyMinutesPromptButton.addEventListener('click', () => void copyMinutesPrompt())
  els.copyButton.addEventListener('click', async () => {
    const minutes = state.detail?.minutes?.markdown
    if (!minutes) return
    try {
      await navigator.clipboard.writeText(minutes)
      els.copyButton.textContent = '已复制'
      window.setTimeout(() => {
        els.copyButton.textContent = '复制纪要'
      }, 1600)
    } catch {
      toast('浏览器没有允许访问剪贴板，请手动选中纪要文字复制。')
    }
  })
  els.deleteButton.addEventListener('click', async () => {
    if (!state.detail) return
    if (capture?.meetingId === state.detail.id) {
      toast('这场录音还在进行中，请先停止录音再删除。')
      return
    }
    if (
      !window.confirm(
        `从本机删除《${state.detail.title}》的录音、逐字稿和会议纪要？\n这台电脑上的这份数据无法恢复。`
      )
    ) {
      return
    }
    try {
      await api(`api/meetings/${encodeURIComponent(state.detail.id)}`, { method: 'DELETE' })
      const removed = state.detail.id
      state.selectedId = ''
      state.detail = null
      state.lastDetailStamp = ''
      state.audioSig = ''
      state.meetings = state.meetings.filter((meeting) => meeting.id !== removed)
      localStorage.removeItem('tmm.selected')
      if (state.meetings.length) {
        state.selectedId = state.meetings[0].id
        localStorage.setItem('tmm.selected', state.selectedId)
      }
      renderMeetingList()
      await loadSelected({ initial: true })
      toast('已删除本机这场录音的全部记录。')
    } catch (error) {
      toast(error.message)
    }
  })
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden) void refreshMeetings()
  })
  window.addEventListener('beforeunload', (event) => {
    if (!capture) return
    event.preventDefault()
    event.returnValue = ''
  })
}

async function start() {
  bindEvents()
  const requestedTitle = new URLSearchParams(window.location.search).get('title')
  if (requestedTitle && els.recordingTitle) els.recordingTitle.value = requestedTitle.slice(0, 120)
  try {
    await bootstrap()
  } catch (error) {
    toast(`无法连接本地面板服务：${error.message}。插件可能已停用，或 MCP 服务没有启动。`)
    return
  }
  window.setInterval(() => {
    if (!document.hidden) void refreshMeetings()
  }, 1000)
  recorderTimer = window.setInterval(() => {
    if (capture) updateTimerDisplay()
  }, 250)
}

void start()
