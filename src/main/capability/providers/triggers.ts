/**
 * 触发器 Provider（只读）：把现有的关注任务（Watch）与自动化（Automation）
 * 翻译成 trigger 类型的 CapabilityDescriptor。
 *
 * 这一层只用于目录、任务计划和诊断，回答“这个任务为什么会被触发 /
 * 现在有哪些触发器”；不执行、不注册新触发器，也不开放第三方触发器。
 */

import type { Automation, Watch } from '../../../shared/agent'
import type { CapabilityDescriptor } from '../../../shared/capability'

export interface TriggerDescriptorInput {
  watches?: Watch[]
  automations?: Automation[]
  /** 用户全局暂停了所有关注任务 */
  watchesPausedAll?: boolean
}

function truncate(text: string, max = 200): string {
  const clean = text.replace(/\s+/g, ' ').trim()
  return clean.length > max ? `${clean.slice(0, max - 1)}…` : clean
}

function watchTypeLabel(watch: Watch): string {
  const t = watch.trigger as { type?: string; cron?: string; everyMs?: number }
  const kind = t.type ?? 'unknown'
  if (kind === 'schedule' && t.cron) return `schedule · ${t.cron}`
  if (kind === 'interval' && t.everyMs) return `interval · ${Math.round(t.everyMs / 1000)}s`
  if (kind === 'once' && typeof (watch.trigger as { at?: number }).at === 'number') {
    return `once · ${new Date((watch.trigger as { at: number }).at).toISOString()}`
  }
  return kind
}

export function watchTriggerDescriptor(
  watch: Watch,
  pausedAll = false
): CapabilityDescriptor {
  const active = watch.enabled && !pausedAll
  const autoPaused = watch.enabled && Boolean(watch.health?.autoPausedAt)
  const health: CapabilityDescriptor['health'] = !active || autoPaused ? 'disabled' : 'ready'
  const healthReason = autoPaused
    ? watch.health?.autoPauseReason ?? '关注任务因连续失败已自动暂停'
    : undefined
  return {
    id: `trigger:watch:${watch.id}`,
    kind: 'trigger',
    packageId: 'trigger:watch',
    origin: 'local',
    title: watch.name || watch.id,
    description: truncate(watch.goal),
    provides: [`watch:${watch.id}`],
    health,
    ...(healthReason ? { healthReason } : {}),
    enabled: active,
    ...(!active
      ? {
          disabledReason: pausedAll ? '所有关注任务已暂停' : '关注任务已停用'
        }
      : autoPaused
        ? { disabledReason: healthReason ?? '关注任务已自动暂停' }
        : {}),
    source: '关注任务（Watch）',
    keywords: [watchTypeLabel(watch), 'watch']
  }
}

export function automationTriggerDescriptor(automation: Automation): CapabilityDescriptor {
  const t = automation.trigger as {
    type?: string
    cron?: string
    everyMs?: number
    accelerator?: string
    app?: string
  }
  const label =
    t.type === 'schedule'
      ? `schedule · ${t.cron ?? ''}`
      : t.type === 'interval'
        ? `interval · ${Math.round((t.everyMs ?? 0) / 1000)}s`
        : t.type === 'hotkey'
          ? `hotkey · ${t.accelerator ?? ''}`
          : t.type === 'app'
            ? `app · ${t.app ?? ''}`
            : t.type ?? 'unknown'
  return {
    id: `trigger:automation:${automation.id}`,
    kind: 'trigger',
    packageId: 'trigger:automation',
    origin: 'local',
    title: automation.name || automation.id,
    description: truncate(automation.goal),
    provides: [`automation:${automation.id}`],
    health: automation.enabled ? 'ready' : 'disabled',
    enabled: automation.enabled,
    ...(automation.enabled ? {} : { disabledReason: '自动化已停用' }),
    source: '自动化（Automation）',
    keywords: [label, 'automation']
  }
}

/** 把 Watch / 自动化列表翻译成 trigger 描述符；无效条目跳过，不影响其他触发器。 */
export function triggerDescriptors(input: TriggerDescriptorInput): CapabilityDescriptor[] {
  const out: CapabilityDescriptor[] = []
  for (const watch of input.watches ?? []) {
    try {
      if (!watch || typeof watch.id !== 'string' || !watch.id) continue
      out.push(watchTriggerDescriptor(watch, Boolean(input.watchesPausedAll)))
    } catch {
      /* 单个触发器的坏数据不影响其他条目 */
    }
  }
  for (const automation of input.automations ?? []) {
    try {
      if (!automation || typeof automation.id !== 'string' || !automation.id) continue
      out.push(automationTriggerDescriptor(automation))
    } catch {
      /* 同上 */
    }
  }
  return out
}
