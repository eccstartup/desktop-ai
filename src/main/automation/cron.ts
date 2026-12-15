/** 极简 5 字段 cron（分 时 日 月 周），本地时区；支持星号、星号步长、a-b、a,b。 */
function matchField(field: string, value: number, min: number, max: number): boolean {
  if (field === '*') return true
  for (const part of field.split(',')) {
    const p = part.trim()
    if (!p) continue
    if (p.includes('/')) {
      const [range, stepStr] = p.split('/')
      const step = Math.max(1, Number(stepStr) || 1)
      let start = min
      let end = max
      if (range !== '*') {
        const [a, b] = range.split('-')
        start = Number(a)
        end = b !== undefined ? Number(b) : max
      }
      if (!Number.isFinite(start) || !Number.isFinite(end)) continue
      for (let v = start; v <= end; v += step) if (v === value) return true
    } else if (p.includes('-')) {
      const [a, b] = p.split('-').map(Number)
      if (Number.isFinite(a) && Number.isFinite(b) && value >= a && value <= b) return true
    } else {
      const n = Number(p)
      if (Number.isFinite(n) && n === value) return true
    }
  }
  return false
}

function validField(field: string, min: number, max: number): boolean {
  if (!field) return false
  for (const part of field.split(',')) {
    const p = part.trim()
    if (!p) return false
    const [range, stepStr, extra] = p.split('/')
    if (extra !== undefined) return false
    if (stepStr !== undefined) {
      const step = Number(stepStr)
      if (!Number.isInteger(step) || step < 1) return false
    }
    if (range === '*') continue
    const [a, b, more] = range.split('-')
    if (more !== undefined) return false
    const start = Number(a)
    const end = b === undefined ? start : Number(b)
    if (!Number.isInteger(start) || !Number.isInteger(end)) return false
    if (start < min || end > max || start > end) return false
  }
  return true
}

export function validateCron(expr: string): boolean {
  const parts = (expr ?? '').trim().split(/\s+/)
  if (parts.length !== 5) return false
  return (
    validField(parts[0], 0, 59) &&
    validField(parts[1], 0, 23) &&
    validField(parts[2], 1, 31) &&
    validField(parts[3], 1, 12) &&
    validField(parts[4], 0, 7)
  )
}

export function cronMatches(expr: string, d: Date): boolean {
  const parts = (expr ?? '').trim().split(/\s+/)
  if (parts.length !== 5) return false
  const [min, hour, dom, month, dow] = parts
  if (!matchField(min, d.getMinutes(), 0, 59)) return false
  if (!matchField(hour, d.getHours(), 0, 23)) return false
  if (!matchField(month, d.getMonth() + 1, 1, 12)) return false
  // cron 里 0 和 7 都是周日
  const weekday = d.getDay()
  const domMatch = matchField(dom, d.getDate(), 1, 31)
  const dowMatch = matchField(dow, weekday, 0, 7) || (weekday === 0 && matchField(dow, 7, 0, 7))
  // 标准 cron：日期和星期都受限时满足任意一个即可
  if (dom !== '*' && dow !== '*') {
    if (!domMatch && !dowMatch) return false
  } else if (!domMatch || !dowMatch) {
    return false
  }
  return true
}

/** Node 的 setTimeout 超过 2^31-1ms 会变成 1ms，长周期需要分段等待 */
export const MAX_TIMER_MS = 24 * 60 * 60 * 1000

/** 从 from 之后第一分钟开始找下一次匹配（最多找 366 天） */
export function nextCronTime(expr: string, from = Date.now()): number | null {
  if (!validateCron(expr)) return null
  const d = new Date(from)
  d.setSeconds(0, 0)
  d.setMinutes(d.getMinutes() + 1)
  for (let i = 0; i < 366 * 24 * 60; i++) {
    if (cronMatches(expr, d)) return d.getTime()
    d.setMinutes(d.getMinutes() + 1)
  }
  return null
}

/** 每天 HH:mm 转为 cron */
export function dailyCron(hhmm: string): string {
  const m = /^(\d{1,2}):(\d{2})$/.exec(hhmm.trim())
  if (!m) return '0 9 * * *'
  const h = Math.min(23, Math.max(0, Number(m[1])))
  const min = Math.min(59, Math.max(0, Number(m[2])))
  return `${min} ${h} * * *`
}
