import { describe, expect, it } from 'vitest'
import { buildChatSkillPrompt, buildMessages } from '../src/main/prompts'
import type { SkillMeta } from '../src/shared/agent'

function skill(name: string, description: string, triggers: string[]): SkillMeta {
  return {
    name,
    description,
    version: 1,
    triggers,
    tools: [],
    risk: 'network',
    builtin: false,
    updatedAt: 0
  }
}

const recording = skill(
  'tencent-meeting-minutes',
  '用户要录音、看实时逐字稿或整理会议纪要时使用。',
  ['录音', '会议纪要']
)
const browser = skill('browser-search', '在浏览器中搜索关键词并读取结果摘要', ['搜索'])

describe('lightweight chat skill awareness', () => {
  it('adds the relevant skill index and tells the model to check it proactively', () => {
    const messages = buildMessages({
      text: '关闭录音服务',
      mode: 'quick',
      source: 'typed',
      skills: [browser, recording]
    })
    const system = messages[0].content as string
    expect(system).toContain('# 可用 Skills')
    expect(system).toContain('- tencent-meeting-minutes：')
    expect(system).toContain('不要等用户提醒')
    expect(system).toContain('交给知了执行')
    // 命中的 Skill 排在前面。
    expect(system.indexOf('- tencent-meeting-minutes：')).toBeLessThan(
      system.indexOf('- browser-search：')
    )
  })

  it('adds no skill section when there are no usable skills', () => {
    const messages = buildMessages({
      text: '你好',
      mode: 'quick',
      source: 'typed',
      skills: []
    })
    expect(messages[0].content as string).not.toContain('# 可用 Skills')
  })

  it('honours the index limit', () => {
    expect(buildChatSkillPrompt([browser, recording], '关闭录音服务', 1)).toContain(
      '- tencent-meeting-minutes：'
    )
    expect(buildChatSkillPrompt([browser, recording], '关闭录音服务', 1)).not.toContain(
      '- browser-search：'
    )
    expect(buildChatSkillPrompt([browser], '搜索', 0)).toBe('')
  })
})
