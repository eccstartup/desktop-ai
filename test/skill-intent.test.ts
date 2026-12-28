import { describe, expect, it } from 'vitest'
import {
  looksLikeSkillRequest,
  skillMatchScore,
  sortSkillsForText
} from '../src/shared/skill-intent'

const recording = {
  name: 'tencent-meeting-minutes',
  description: '用户要录音、看实时逐字稿或整理会议纪要时使用。',
  triggers: ['录音', '会议纪要', '逐字稿']
}

describe('skill request routing', () => {
  it('recognises a request that matches a skill trigger without saying「技能」', () => {
    expect(looksLikeSkillRequest('关闭录音服务', [recording])).toBe(true)
    expect(looksLikeSkillRequest('帮我整理这份会议纪要', [recording])).toBe(true)
    expect(looksLikeSkillRequest('看看实时逐字稿', [recording])).toBe(true)
  })

  it('matches the skill name case-insensitively', () => {
    expect(looksLikeSkillRequest('用 TENCENT-MEETING-MINUTES 处理', [recording])).toBe(true)
  })

  it('leaves ordinary questions and empty input alone', () => {
    expect(looksLikeSkillRequest('今天上海天气怎么样', [recording])).toBe(false)
    expect(looksLikeSkillRequest('', [recording])).toBe(false)
    expect(looksLikeSkillRequest('关闭录音服务', [])).toBe(false)
  })

  it('ignores empty triggers and scores matching skills first', () => {
    const other = { name: 'other', description: '无关', triggers: ['', '  '] }
    expect(skillMatchScore('普通问题', other)).toBe(0)
    expect(sortSkillsForText([other, recording], '关闭录音服务').map((skill) => skill.name)).toEqual([
      'tencent-meeting-minutes',
      'other'
    ])
  })
})
