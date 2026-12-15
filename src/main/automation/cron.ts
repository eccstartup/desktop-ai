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

export function validateCron(expr: string): boolean {
  const parts = (expr ?? '').trim().split(/\s+/)
  return parts.length === 5
}

export function cronMatches(expr: string, d: Date): boolean {
  const parts = (expr ?? '').trim().split(/\s+/)
  if (parts.length !== 5) return false
  const [min, hour, dom, month, dow] = parts
  if (!matchField(min, d.getMinutes(), 0, 59)) return false
  if (!matchField(hour, d.getHours(), 0, 23)) return false
  if (!matchField(dom, d.getDate(), 1, 31)) return false
  if (!matchField(month, d.getMonth() + 1, 1, 12)) return false
  // cron 里 0 和 7 都是周日
  const weekday = d.getDay()
  if (!(matchField(dow, weekday, 0, 7) || (weekday === 0 && matchField(dow, 7, 0, 7)))) return false
  return true
}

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
