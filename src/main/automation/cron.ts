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
  if (typeof expr !== 'string') return null
  const parts = expr.trim().split(/\s+/)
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

type CronFields = NonNullable<ReturnType<typeof parseCron>>

function matchesDay(fields: CronFields, d: Date): boolean {
  if (!fields.months.has(d.getMonth() + 1)) return false
  const day = fields.days.has(d.getDate())
  const weekday = d.getDay()
  const week = fields.weekdays.has(weekday) || (weekday === 0 && fields.weekdays.has(7))
  return fields.anyDay || fields.anyWeekday ? day && week : day || week
}

function matchesTime(fields: CronFields, d: Date): boolean {
  return fields.hours.has(d.getHours()) && fields.minutes.has(d.getMinutes())
}

export function cronMatches(expr: string, d: Date): boolean {
  const fields = parseCron(expr)
  return fields !== null && matchesDay(fields, d) && matchesTime(fields, d)
}

/** Node 的 setTimeout 超过 2^31-1ms 会变成 1ms，长周期需要分段等待 */
export const MAX_TIMER_MS = 24 * 60 * 60 * 1000

/** 跳过不匹配的日期。8 年覆盖公历世纪交界处两个闰日之间的间隔。 */
export function nextCronTime(expr: string, from = Date.now()): number | null {
  const fields = parseCron(expr)
  if (!fields || !Number.isFinite(from)) return null
  const minuteMs = 60_000
  const firstMinute = new Date((Math.floor(from / minuteMs) + 1) * minuteMs)
  let day = new Date(firstMinute)
  day.setHours(0, 0, 0, 0)
  const lastDay = new Date(day)
  lastDay.setFullYear(day.getFullYear() + 8)
  while (day <= lastDay) {
    const nextDay = new Date(day)
    nextDay.setDate(day.getDate() + 1)
    nextDay.setHours(0, 0, 0, 0)
    if (matchesDay(fields, day)) {
      // 沿实际时间前进，遇到夏令时回拨时仍能找到重复出现的本地时刻。
      for (let time = Math.max(firstMinute.getTime(), day.getTime()); time < nextDay.getTime(); time += minuteMs) {
        if (matchesTime(fields, new Date(time))) return time
      }
    }
    day = nextDay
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
