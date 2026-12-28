import { CAPABILITY_SUGGESTION_MAP, type CapabilitySuggestion } from '../shared/capabilities'
import { isMultiAgentMode } from '../shared/agents'
import { getSettings } from './store'
import { skillManager } from './skills/manager'
import { mcpManager } from './mcp/manager'
import { watchManager } from './proactive/watches'
import { automationManager } from './automation/manager'
import { materialManager } from './materials/manager'
import { presenceManager } from './agents/presence'
import { scriptManager } from './processes'

function pick(id: keyof typeof CAPABILITY_SUGGESTION_MAP): CapabilitySuggestion | null {
  return CAPABILITY_SUGGESTION_MAP[id] ?? null
}

function safe<T>(fn: () => T, fallback: T): T {
  try {
    return fn()
  } catch {
    return fallback
  }
}

/**
 * 结合当前已配置的能力，返回一小撮具体可做的事。
 * 相同小时内的顺序稳定，跨小时会轮换，避免每次打开都是同一句。
 */
export function listCapabilitySuggestions(limit = 3, now = new Date()): CapabilitySuggestion[] {
  const settings = getSettings()
  const items: Array<CapabilitySuggestion | null> = []
  if (settings.agent?.enabled !== false) {
    items.push(
      pick('intro'),
      pick('organize-folder'),
      pick('loop-script'),
      pick('run-status'),
      pick('subagents'),
      pick('documents')
    )
    if (safe(() => scriptManager.runningCount(), 0) > 0) {
      items.push(pick('stop-scripts'))
    }
  }
  if (settings.proactive?.enabled !== false) {
    items.push(pick('watch-web'), pick('schedule-task'))
  }
  if (settings.skills?.enabled !== false) {
    const skills = safe(() => skillManager.list().filter((s) => skillManager.isEnabled(s.name)), [])
    if (skills.length) items.push(pick('use-skill'))
  }
  const mcpReady = safe(
    () => mcpManager.list().filter((s) => s.status === 'ready' && s.tools.length > 0),
    []
  )
  if (mcpReady.length) items.push(pick('use-mcp'))
  if (settings.memory?.enabled !== false) items.push(pick('memory-preference'))
  const materials = safe(() => materialManager.list(), [])
  if (materials.length) items.push(pick('materials'))
  if (isMultiAgentMode(presenceManager.mode)) items.push(pick('multi-agent'), pick('peer-work'))
  const watches = safe(() => watchManager.list(), [])
  if (watches.length) items.push(pick('watch-web'))
  const automations = safe(() => automationManager.list(), [])
  if (automations.length) items.push(pick('schedule-task'))
  items.push(pick('desktop-terms'))

  const unique: CapabilitySuggestion[] = []
  for (const item of items) {
    if (!item || unique.some((x) => x.id === item.id)) continue
    unique.push(item)
  }
  if (!unique.length) return []
  const start = Math.abs(Math.floor(now.getTime() / 3_600_000)) % unique.length
  const rotated = [...unique.slice(start), ...unique.slice(0, start)]
  return rotated.slice(0, Math.max(1, Math.min(8, limit)))
}
