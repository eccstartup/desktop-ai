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
  lastStatusAt: 0
}

const $ = (selector) => document.querySelector(selector)
const els = {
  apiDot: $('#apiDot'),
  liveDot: $('#liveDot'),
  apiStatus: $('#apiStatus'),
  liveStatus: $('#liveStatus'),
  stsDot: $('#stsDot'),
  stsStatus: $('#stsStatus'),
  statusDetail: $('#statusDetail'),
  search: $('#meetingSearch'),
  count: $('#meetingCount'),
  list: $('#meetingList'),
  content: $('.content'),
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
  speakerSummary: $('#speakerSummary'),
  livePill: $('#livePill'),
  minutesEmpty: $('#minutesEmpty'),
  minutesContent: $('#minutesContent'),
  minutesMeta: $('#minutesMeta'),
  officialEmpty: $('#officialEmpty'),
  officialContent: $('#officialContent')
}

let toastTimer = 0

function toast(message) {
  if (!message) return
  els.toast.textContent = message
  els.toast.hidden = false
  clearTimeout(toastTimer)
  toastTimer = window.setTimeout(() => {
    els.toast.hidden = true
  }, 3600)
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
  'tencent-api': '腾讯会议 · API',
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

function lineTime(line) {
  if (typeof line.startMs === 'number') return fmtOffset(line.startMs)
  if (typeof line.at === 'number') return fmtDateTime(line.at)
  return ''
}

function setDot(element, tone) {
  element.className = `dot${tone ? ` is-${tone}` : ''}`
}

function renderStatus() {
  const status = state.status
  if (!status) return
  const api = status.api || {}
  const sts = status.sts || {}
  if (!api.configured) {
    setDot(els.apiDot, 'bad')
    els.apiStatus.textContent = '腾讯会议 API 未配置'
    const missing = Array.isArray(api.missing) && api.missing.length ? api.missing.join('、') : 'AppId、SecretId、SecretKey、操作者 userid'
    els.statusDetail.textContent = `在知了的 MCP 设置里为 tencent-meeting-minutes.minutes 填写：${missing}。`
  } else {
    setDot(els.apiDot, 'good')
    els.apiStatus.textContent = '腾讯会议 API 已配置'
  }

  if (sts.valid) {
    setDot(els.stsDot, 'good')
    els.stsStatus.textContent = sts.expiresAt ? `STS Token 有效（至 ${fmtDateTime(sts.expiresAt, true)}）` : 'STS Token 有效'
  } else if (sts.present) {
    setDot(els.stsDot, 'warn')
    els.stsStatus.textContent = 'STS Token 已过期'
  } else {
    setDot(els.stsDot, '')
    els.stsStatus.textContent = 'STS Token 未获取（新自建应用读取逐字稿时需要）'
  }

  const live = status.live || {}
  const ready = Boolean(live.configured && live.webhookTokenConfigured)
  if (ready) {
    setDot(els.liveDot, 'good')
    els.liveStatus.textContent = '实时纪要已配置'
    els.statusDetail.textContent = `回调用 ${live.webhookEncryption} 校验。开启实时记录时还需把公网回调转发到本机的 ${live.webhookLocalPath}。`
  } else if (live.configured || live.webhookTokenConfigured) {
    setDot(els.liveDot, 'warn')
    els.liveStatus.textContent = '实时模式配置不完整'
    const missing = [...(live.missing || [])]
    if (!live.webhookTokenConfigured) missing.push('TMEET_WEBHOOK_TOKEN')
    els.statusDetail.textContent = `还缺：${missing.join('、')}。点右上角 ? 查看如何填写。`
  } else {
    setDot(els.liveDot, '')
    els.liveStatus.textContent = '实时模式未配置'
    if (api.configured) {
      els.statusDetail.textContent = '会后导入通过腾讯会议开放平台 REST API 完成；会中实时文字还需要配置事件订阅与公网回调。'
    }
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
    empty.textContent = state.search ? '没有匹配的本机会议' : '导入的会议会出现在这里'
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
    tag.className = `tag${meeting.source === 'tencent-live' ? ' is-live' : ''}`
    tag.textContent =
      meeting.source === 'tencent-live'
        ? '实时'
        : meeting.source === 'tencent-api' || meeting.source === 'tencent-cli'
          ? '腾讯'
          : '本机'
    meta.append(tag)
    const count = document.createElement('span')
    count.textContent = `${meeting.lineCount} 段`
    meta.append(count)
    button.append(title, meta)
    els.list.append(button)
  }
  els.list.scrollTop = scrollTop
}

function setVisible(element, visible) {
  element.hidden = !visible
}

function renderHeader() {
  const detail = state.detail
  const summary = state.meetings.find((meeting) => meeting.id === state.selectedId)
  if (!detail || !summary) {
    els.title.textContent = '腾讯会议纪要'
    els.meta.replaceChildren()
    setVisible(els.emptyState, true)
    setVisible(els.meetingView, false)
    setVisible(els.copyButton, false)
    setVisible(els.deleteButton, false)
    return
  }
  setVisible(els.emptyState, false)
  setVisible(els.meetingView, true)
  els.title.textContent = detail.title

  const pieces = []
  const when = detail.startedAt || detail.createdAt
  if (when) pieces.push(fmtDateTime(when, true))
  pieces.push(SOURCE_LABEL[detail.source] || '本机会议')
  pieces.push(`${summary.lineCount} 段逐字稿`)
  pieces.push(`${summary.speakerCount} 位发言人`)
  if (detail.recording?.localPath) pieces.push('录音已保存到本机')
  if (detail.meetingId) pieces.push(`会议 ID ${detail.meetingId}`)
  els.meta.replaceChildren()
  pieces.forEach((text, index) => {
    const span = document.createElement('span')
    span.textContent = text
    els.meta.append(span)
  })
  setVisible(els.copyButton, Boolean(detail.minutes?.markdown))
  setVisible(els.deleteButton, true)
}

function renderTranscript() {
  const detail = state.detail
  if (!detail) return
  const lines = detail.lines || []
  setVisible(els.transcriptEmpty, lines.length === 0)
  setVisible(els.livePill, detail.source === 'tencent-live')
  els.speakerSummary.textContent = lines.length
    ? `${lines.length} 段 · ${new Set(lines.map((line) => line.speaker || line.speakerId || '未标注')).size} 位发言人`
    : ''
  els.transcriptLines.replaceChildren()
  const fragment = document.createDocumentFragment()
  for (const line of lines) {
    const row = document.createElement('div')
    row.className = 'line'

    const avatar = document.createElement('div')
    avatar.className = 'avatar'
    avatar.setAttribute('aria-hidden', 'true')
    const speaker = line.speaker || (line.speakerId ? `发言人 ${line.speakerId.slice(0, 6)}` : '未标注发言人')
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
    const text = document.createElement('div')
    text.className = 'line-text'
    text.textContent = line.text
    body.append(head, text)
    row.append(avatar, body)
    fragment.append(row)
  }
  els.transcriptLines.append(fragment)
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
      // 不是列表项的续行：按 Markdown 常见行为并入上一项。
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
  renderTranscript()
  renderMinutes()
  renderOfficial()
  setTab(state.tab, false)
}

function setTab(tab, moveScroll = true) {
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

function scrollToBottomIfNeeded(previousHeight) {
  const wasNearBottom = els.content.scrollHeight - previousHeight <= 130
  if (wasNearBottom) els.content.scrollTop = els.content.scrollHeight
}

async function loadSelected(options = {}) {
  if (!state.selectedId) {
    state.detail = null
    state.lastDetailStamp = ''
    renderSelected()
    return
  }
  const previousHeight = els.content.scrollTop + els.content.clientHeight
  try {
    const payload = await api(`api/meetings/${encodeURIComponent(state.selectedId)}`)
    const sameMeeting = state.detail?.id === payload.meeting.id
    state.detail = payload.meeting
    state.lastDetailStamp = String(payload.meeting.updatedAt)
    renderSelected()
    if (state.tab === 'transcript' && (options.initial || sameMeeting)) {
      if (options.initial || els.content.scrollHeight - previousHeight <= 130) {
        els.content.scrollTop = els.content.scrollHeight
      }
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
    const listSignature = JSON.stringify(meetings)
    if (listSignature !== JSON.stringify(state.meetings)) {
      state.meetings = meetings
      renderMeetingList()
    }
    if (statusPayload) {
      state.status = statusPayload
      state.lastStatusAt = Date.now()
      renderStatus()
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
      }
    } else if (String(summary.updatedAt) !== state.lastDetailStamp) {
      await loadSelected()
    }
  } catch (error) {
    toast(error.message)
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
  renderHeader()
  if (state.selectedId) await loadSelected({ initial: true })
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
  els.copyButton.addEventListener('click', async () => {
    const minutes = state.detail?.minutes?.markdown
    if (!minutes) return
    try {
      await navigator.clipboard.writeText(minutes)
      els.copyButton.textContent = '已复制'
      window.setTimeout(() => {
        els.copyButton.textContent = '复制纪要'
      }, 1500)
    } catch {
      toast('浏览器没有允许访问剪贴板，请手动选中纪要文字复制。')
    }
  })
  els.deleteButton.addEventListener('click', async () => {
    if (!state.detail) return
    if (
      !window.confirm(
        `从本机删除《${state.detail.title}》的逐字稿、智能纪要、知了纪要和已保存的录音？\n这不会删除腾讯会议里的云端录制，但本机这份数据无法恢复。`
      )
    ) {
      return
    }
    try {
      await api(`api/meetings/${encodeURIComponent(state.detail.id)}`, { method: 'DELETE' })
      const removed = state.detail.id
      state.selectedId = ''
      state.detail = null
      state.meetings = state.meetings.filter((meeting) => meeting.id !== removed)
      localStorage.removeItem('tmm.selected')
      if (state.meetings.length) {
        state.selectedId = state.meetings[0].id
        localStorage.setItem('tmm.selected', state.selectedId)
      }
      renderMeetingList()
      await loadSelected({ initial: true })
      toast('已删除本机这场会议的全部文字记录。')
    } catch (error) {
      toast(error.message)
    }
  })
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden) void refreshMeetings()
  })
}

async function start() {
  bindEvents()
  try {
    await bootstrap()
  } catch (error) {
    toast(`无法连接本地面板服务：${error.message}。插件可能已停用，或 MCP 服务没有启动。`)
    return
  }
  window.setInterval(() => {
    if (!document.hidden) void refreshMeetings()
  }, 2000)
}

void start()
