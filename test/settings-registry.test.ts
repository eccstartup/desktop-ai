import { describe, expect, it } from 'vitest'
import {
  SETTINGS_GROUPS,
  SETTINGS_SECTIONS,
  legacySettingsPageTarget,
  normalizeSettingsTarget,
  parseSettingsPage,
  searchSettings,
  settingsTarget
} from '../src/shared/settings-registry'
import {
  describeDigestRule,
  describeDigestRuleForEmpty,
  nextDigestRun
} from '../src/shared/digest'
import type { ProactiveSettings } from '../src/shared/types'

const baseProactive: ProactiveSettings = {
  enabled: true,
  quietHours: { from: '22:00', to: '08:00' },
  digestAt: '09:00',
  notifySystem: true,
  notifyInbox: true,
  dailyLimit: 20
}

describe('settings registry', () => {
  it('has seven top-level groups and every section belongs to one', () => {
    expect(SETTINGS_GROUPS).toHaveLength(7)
    expect(SETTINGS_GROUPS.map((g) => g.label)).toEqual([
      '外观与交互',
      '模型与判断',
      '智能体与协作',
      '能力与连接',
      '主动与自动化',
      '记忆与资料',
      '权限与数据'
    ])
    const groupIds = new Set(SETTINGS_GROUPS.map((g) => g.id))
    expect(SETTINGS_SECTIONS.every((s) => groupIds.has(s.group))).toBe(true)
    expect(new Set(SETTINGS_SECTIONS.map((s) => s.id)).size).toBe(SETTINGS_SECTIONS.length)
    expect(SETTINGS_SECTIONS.find((s) => s.group === 'proactive')?.label).toBe('每日简报')
  })

  it('builds targets from section ids and validates group/section pairs', () => {
    expect(settingsTarget('proactive/digest', 'digest-time')).toEqual({
      group: 'proactive',
      section: 'proactive/digest',
      highlight: 'digest-time'
    })
    expect(normalizeSettingsTarget({ group: 'proactive', section: 'proactive/digest' })).toEqual({
      group: 'proactive',
      section: 'proactive/digest'
    })
    // 省略 group 时按 section 推导
    expect(normalizeSettingsTarget({ section: 'models/keys' })).toEqual({
      group: 'models',
      section: 'models/keys'
    })
    // group 与 section 不匹配或 section 不存在时拒绝
    expect(normalizeSettingsTarget({ group: 'models', section: 'proactive/digest' })).toBeUndefined()
    expect(normalizeSettingsTarget({ section: 'nope/missing' })).toBeUndefined()
    expect(normalizeSettingsTarget('proactive/digest')).toBeUndefined()
  })

  it('migrates the old nine pages to the new sections', () => {
    expect(legacySettingsPageTarget('general').section).toBe('models/keys')
    expect(legacySettingsPageTarget('appearance').section).toBe('appearance/desktop')
    expect(legacySettingsPageTarget('agents').section).toBe('agents/usage')
    expect(legacySettingsPageTarget('agent').section).toBe('agents/runtime')
    expect(legacySettingsPageTarget('knowledge').section).toBe('knowledge/memory')
    expect(legacySettingsPageTarget('integration').section).toBe('capabilities/mcp')
    expect(legacySettingsPageTarget('automation').section).toBe('proactive/digest')
    expect(legacySettingsPageTarget('config').section).toBe('models/keys')
    expect(legacySettingsPageTarget('system').section).toBe('system/permissions')
    expect(parseSettingsPage('proactive/digest')?.section).toBe('proactive/digest')
    expect(parseSettingsPage('unknown')).toBeUndefined()
  })

  it('finds key settings by label and aliases', () => {
    const find = (query: string) => searchSettings(query)[0]?.section.id
    expect(find('每日简报')).toBe('proactive/digest')
    expect(find('日报')).toBe('proactive/digest')
    expect(find('记忆')).toBe('knowledge/memory')
    expect(find('MCP')).toBe('capabilities/mcp')
    expect(find('API Key')).toBe('models/keys')
    expect(find('初始化')).toBe('models/setup')
    expect(find('语音模型')).toBe('models/voice')
    expect(find('实时语音')).toBe('models/voice')
    expect(find('自动朗读')).toBe('appearance/voice')
    expect(find('检查更新')).toBe('system/update')
    expect(find('招呼卡')).toBe('appearance/greeting')
    expect(searchSettings('不存在的设置')).toHaveLength(0)
    expect(searchSettings('').length).toBe(0)
  })
})

describe('digest rule description', () => {
  it('describes the default daily time and empty policy', () => {
    expect(describeDigestRule(baseProactive)).toBe('当前：每天 09:00，有内容才发送，按目标分组')
    expect(describeDigestRuleForEmpty(baseProactive)).toContain('没有事项时不会生成简报')
    const quiet = describeDigestRuleForEmpty({ ...baseProactive, digestWhenEmpty: 'quiet' })
    expect(quiet).toContain('没有事项时也会生成一份安静摘要')
  })

  it('windows override the default daily time', () => {
    const withWindows: ProactiveSettings = {
      ...baseProactive,
      digestWindows: [
        { at: '08:00', label: '晨报' },
        { at: '18:00', label: '晚报', groupBy: 'flat' }
      ]
    }
    expect(describeDigestRule(withWindows)).toBe('当前：晨报 08:00、晚报 18:00，有内容才发送')
    const next = nextDigestRun(withWindows, new Date(2026, 11, 18, 7, 30))
    expect(next?.label).toBe('晨报')
    expect(next?.atLabel).toBe('今天 08:00')
    const afterMorning = nextDigestRun(withWindows, new Date(2026, 11, 18, 9, 0))
    expect(afterMorning?.label).toBe('晚报')
    expect(afterMorning?.atLabel).toBe('今天 18:00')
    const afterEvening = nextDigestRun(withWindows, new Date(2026, 11, 18, 19, 0))
    expect(afterEvening?.atLabel).toBe('明天 08:00')
  })

  it('returns no next run when proactive is disabled', () => {
    expect(nextDigestRun({ ...baseProactive, enabled: false })).toBeUndefined()
    expect(describeDigestRuleForEmpty({ ...baseProactive, enabled: false })).toContain('已关闭')
  })
})
