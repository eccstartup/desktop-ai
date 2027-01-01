// 把逐字稿格式化为 Markdown / 纯文本 / SRT / VTT。

function pad(value, width = 2) {
  return String(value).padStart(width, '0')
}

export function timecode(seconds, { milliseconds = false } = {}) {
  const value = Number(seconds)
  const totalMs = Math.max(0, Math.round((Number.isFinite(value) ? value : 0) * 1000))
  const ms = totalMs % 1000
  const totalSeconds = Math.floor(totalMs / 1000)
  const h = Math.floor(totalSeconds / 3600)
  const m = Math.floor((totalSeconds % 3600) / 60)
  const s = totalSeconds % 60
  if (milliseconds) return `${pad(h)}:${pad(m)}:${pad(s)},${pad(ms, 3)}`
  return `${pad(h)}:${pad(m)}:${pad(s)}`
}

export function vttTime(seconds) {
  return timecode(seconds, { milliseconds: true }).replace(',', '.')
}

export function formatDuration(seconds) {
  const value = Math.max(0, Number(seconds) || 0)
  return timecode(value)
}

function normalizeSegments(record) {
  return (Array.isArray(record.segments) ? record.segments : [])
    .map((segment) => ({
      text: String(segment.text ?? '').trim(),
      start: Math.max(0, Number(segment.start) || 0),
      end: Math.max(0, Number(segment.end) || 0)
    }))
    .filter((segment) => segment.text)
}

function formatDate(iso) {
  if (!iso) return ''
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return String(iso)
  return date.toLocaleString('zh-CN', { hour12: false })
}

export function toPlainText(record) {
  return `${normalizeSegments(record).map((segment) => segment.text).join('\n')}\n`
}

export function toMarkdown(record) {
  const lines = [`# ${record.title || '未命名转写'}`, '']
  lines.push(`- 语言：${record.language || '未知'}`)
  lines.push(`- 时长：${formatDuration(record.duration)}`)
  lines.push(`- 来源文件：${record.sourceName || record.sourcePath || '未知'}`)
  lines.push(`- 转写时间：${formatDate(record.createdAt)}`)
  lines.push('- 引擎：tinyasr（本机离线识别，不含说话人分离）')
  lines.push('')
  const minutes = typeof record.minutes === 'string' ? record.minutes.trim() : ''
  if (minutes) {
    lines.push('## 知了纪要', '', minutes, '')
  }
  lines.push('## 逐字稿', '')
  for (const segment of normalizeSegments(record)) {
    lines.push(`**[${timecode(segment.start)}]** ${segment.text}`)
    lines.push('')
  }
  return `${lines.join('\n').trimEnd()}\n`
}

export function toSrt(record) {
  const segments = normalizeSegments(record)
  return (
    segments
      .map((segment, index) => {
        const end = Math.max(segment.end, segment.start + 0.2)
        return `${index + 1}\n${timecode(segment.start, { milliseconds: true })} --> ${timecode(
          end,
          { milliseconds: true }
        )}\n${segment.text}\n`
      })
      .join('\n') || ''
  )
}

export function toVtt(record) {
  const cues = normalizeSegments(record)
    .map((segment) => {
      const end = Math.max(segment.end, segment.start + 0.2)
      return `${vttTime(segment.start)} --> ${vttTime(end)}\n${segment.text}\n`
    })
    .join('\n')
  return `WEBVTT\n\n${cues}`
}

const EXPORTERS = {
  md: { extension: 'md', render: toMarkdown },
  txt: { extension: 'txt', render: toPlainText },
  srt: { extension: 'srt', render: toSrt },
  vtt: { extension: 'vtt', render: toVtt }
}

export const EXPORT_FORMATS = Object.keys(EXPORTERS)

export function renderExport(record, format) {
  const exporter = EXPORTERS[String(format || '').toLowerCase()]
  if (!exporter) throw new Error(`不支持的导出格式「${format}」。可用格式：${EXPORT_FORMATS.join(' / ')}`)
  return { content: exporter.render(record), extension: exporter.extension }
}

export function safeFileStem(title, fallback = 'transcript') {
  const value = String(title || '')
    .normalize('NFKC')
    .replace(/[\\/:*?"<>|\u0000-\u001f]/g, ' ')
    .replace(/\s+/g, '-')
    .replace(/^[-.]+|[-.]+$/g, '')
    .slice(0, 40)
  return value || fallback
}
