import type { ProactiveSettings } from './types'

export interface DigestScheduleEntry {
  /** 当天本地时间 HH:MM */
  at: string
  label: string
  groupBy?: 'goal' | 'watch' | 'flat'
}

export interface DigestRuleState {
  /** 实际生效的时间表：配置了窗口就只用窗口，否则用每日默认时间 */
  entries: DigestScheduleEntry[]
  usesWindows: boolean
  /** 空内容策略：skip 跳过 / quiet 发安静摘要 */
  whenEmpty: 'skip' | 'quiet'
  groupBy: 'goal' | 'watch' | 'flat'
}

export interface DigestNextRun {
  at: number
  label: string
  atLabel: string
}

export const DIGEST_GROUP_LABEL: Record<'goal' | 'watch' | 'flat', string> = {
  goal: '按目标分组',
  watch: '按任务分组',
  flat: '平铺'
}

export function digestRuleState(proactive: ProactiveSettings): DigestRuleState {
  const windows = (proactive.digestWindows ?? []).filter((w) => w && w.at)
  const usesWindows = windows.length > 0
  const entries: DigestScheduleEntry[] = usesWindows
    ? windows.map((w, i) => ({
        at: w.at,
        label: w.label?.trim() || (i === 0 ? '晨报' : '晚报'),
        groupBy: w.groupBy
      }))
    : [{ at: proactive.digestAt || '09:00', label: '每日简报', groupBy: proactive.digestGroupBy }]
  return {
    entries,
    usesWindows,
    whenEmpty: proactive.digestWhenEmpty === 'quiet' ? 'quiet' : 'skip',
    groupBy: proactive.digestGroupBy ?? 'goal'
  }
}

function clockMinutes(value: string): number {
  const [h, m] = String(value ?? '').split(':').map((x) => Number(x))
  return (Number.isFinite(h) ? h : 0) * 60 + (Number.isFinite(m) ? m : 0)
}

function normalizeClock(value: string): string {
  const [h, m] = String(value ?? '').split(':')
  return `${String(Number(h) || 0).padStart(2, '0')}:${String(Number(m) || 0).padStart(2, '0')}`
}

function datetimeLabel(date: Date, now = new Date()): string {
  const time = `${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}`
  const sameDay =
    date.getFullYear() === now.getFullYear() &&
    date.getMonth() === now.getMonth() &&
    date.getDate() === now.getDate()
  if (sameDay) return `今天 ${time}`
  const tomorrow = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1)
  if (
    date.getFullYear() === tomorrow.getFullYear() &&
    date.getMonth() === tomorrow.getMonth() &&
    date.getDate() === tomorrow.getDate()
  ) {
    return `明天 ${time}`
  }
  return `${date.getMonth() + 1}月${date.getDate()}日 ${time}`
}

/** 下一次计划的简报时间（本地时间）。只用于界面展示，调度以主进程为准。 */
export function nextDigestRun(proactive: ProactiveSettings, now = new Date()): DigestNextRun | undefined {
  if (!proactive.enabled) return undefined
  const state = digestRuleState(proactive)
  const nowMinutes = now.getHours() * 60 + now.getMinutes()
  let best: { date: Date; label: string } | undefined
  for (const entry of state.entries) {
    const minutes = clockMinutes(entry.at)
    const candidate = new Date(now.getFullYear(), now.getMonth(), now.getDate())
    candidate.setMinutes(minutes)
    // 已经过了今天的这个时间点（或刚好到点）就排到明天
    if (minutes <= nowMinutes) candidate.setDate(candidate.getDate() + 1)
    if (!best || candidate.getTime() < best.date.getTime()) best = { date: candidate, label: entry.label }
  }
  if (!best) return undefined
  return {
    at: best.date.getTime(),
    label: best.label,
    atLabel: datetimeLabel(best.date, now)
  }
}

/** 例如「当前：每天 09:00，有内容才发送」或「当前：晨报 08:00、晚报 18:00」。 */
export function describeDigestRule(proactive: ProactiveSettings): string {
  const state = digestRuleState(proactive)
  const timeText = state.entries
    .map((e) => (state.usesWindows ? `${e.label} ${normalizeClock(e.at)}` : `每天 ${normalizeClock(e.at)}`))
    .join('、')
  const emptyText = state.whenEmpty === 'quiet' ? '没有内容也发安静摘要' : '有内容才发送'
  return `当前：${timeText}，${emptyText}${state.usesWindows ? '' : `，${DIGEST_GROUP_LABEL[state.groupBy]}`}`
}

/** 给今日页空态用的完整说明：明确「有内容才发送」的含义。 */
export function describeDigestRuleForEmpty(proactive: ProactiveSettings): string {
  const state = digestRuleState(proactive)
  const base = describeDigestRule(proactive)
  if (!proactive.enabled) return '主动智能体已关闭，每日简报不会自动生成。开启后才会按计划出现。'
  if (state.whenEmpty === 'quiet') {
    return `${base}。没有事项时也会生成一份安静摘要。`
  }
  return `${base}。没有事项时不会生成简报；事项出现后的下一个发送时间才会看到。`
}
