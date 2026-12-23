/** 五字段 cron（分 时 日 月 周），使用本地时区。 */
function parseField(field: string, min: number, max: number): Set<number> | null {
  const values = new Set<number>()
  for (const part of field.split(',')) {
    const match = /^(\*|\d+)(?:-(\d+))?(?:\/(\d+))?$/.exec(part)
    if (!match) return null
    const [, first, last, stride] = match
    if (first === '*' && last !== undefined) return null
    const start = first === '*' ? min : Number(first)
    const end = last !== undefined ? Number(last) : first === '*' || stride !== undefined ? max : start
    const step = stride === undefined ? 1 : Number(stride)
    if (start < min || end > max || start > end || !Number.isSafeInteger(step) || step < 1) return null
    for (let value = start; value <= end; value += step) values.add(value)
  }
  return values
}

function parseCron(expr: string) {
  const parts = (expr ?? '').trim().split(/\s+/)
  if (parts.length !== 5) return null
  const [min, hour, dom, month, dow] = parts
  const minutes = parseField(min, 0, 59)
  const hours = parseField(hour, 0, 23)
  const days = parseField(dom, 1, 31)
  const months = parseField(month, 1, 12)
  const weekdays = parseField(dow, 0, 7)
  if (!minutes || !hours || !days || !months || !weekdays) return null
  return { minutes, hours, days, months, weekdays, anyDay: dom === '*', anyWeekday: dow === '*' }
}

export function validateCron(expr: string): boolean {
  return parseCron(expr) !== null
}

function matches(fields: NonNullable<ReturnType<typeof parseCron>>, d: Date): boolean {
  if (!fields.minutes.has(d.getMinutes()) || !fields.hours.has(d.getHours()) || !fields.months.has(d.getMonth() + 1)) {
    return false
  }
  const day = fields.days.has(d.getDate())
  const weekday = d.getDay()
  const week = fields.weekdays.has(weekday) || (weekday === 0 && fields.weekdays.has(7))
  return fields.anyDay || fields.anyWeekday ? day && week : day || week
}

export function cronMatches(expr: string, d: Date): boolean {
  const fields = parseCron(expr)
  return fields !== null && matches(fields, d)
}

/** Node 的 setTimeout 超过 2^31-1ms 会变成 1ms，长周期需要分段等待 */
export const MAX_TIMER_MS = 24 * 60 * 60 * 1000

/** 从 from 之后第一分钟开始找下一次匹配（最多找 366 天） */
export function nextCronTime(expr: string, from = Date.now()): number | null {
  const fields = parseCron(expr)
  if (!fields) return null
  const d = new Date(from)
  d.setSeconds(0, 0)
  d.setMinutes(d.getMinutes() + 1)
  for (let i = 0; i < 366 * 24 * 60; i++) {
    if (matches(fields, d)) return d.getTime()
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
