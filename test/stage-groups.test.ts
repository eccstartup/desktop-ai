import { describe, expect, it } from 'vitest'
import { groupStageSubagents, stageGroupKey } from '../src/main/agents/stage-groups'

describe('subagent stage grouping', () => {
  it('keeps one shared stage in single-agent mode', () => {
    const subs = [
      { subagentId: 'a', desktopKey: 'space:1' },
      { subagentId: 'b', desktopKey: 'space:2' },
      { subagentId: 'c', desktopKey: 'system' }
    ]
    expect(stageGroupKey('single', 'space:1')).toBe('single')
    expect(stageGroupKey('single', undefined)).toBe('single')
    const groups = groupStageSubagents('single', subs)
    expect([...groups.keys()]).toEqual(['single'])
    expect(groups.get('single')?.map((s) => s.subagentId)).toEqual(['a', 'b', 'c'])
  })

  it('splits stages per parent desktop in multi-agent mode', () => {
    const subs = [
      { subagentId: 'a', desktopKey: 'space:1' },
      { subagentId: 'b', desktopKey: 'space:2' },
      { subagentId: 'c', desktopKey: 'space:1' },
      { subagentId: 'd' }
    ]
    expect(stageGroupKey('multi', 'space:1')).toBe('space:1')
    expect(stageGroupKey('multi', undefined)).toBe('system')
    const groups = groupStageSubagents('multi', subs)
    expect([...groups.keys()]).toEqual(['space:1', 'space:2', 'system'])
    expect(groups.get('space:1')?.map((s) => s.subagentId)).toEqual(['a', 'c'])
    expect(groups.get('space:2')?.map((s) => s.subagentId)).toEqual(['b'])
    expect(groups.get('system')?.map((s) => s.subagentId)).toEqual(['d'])
  })

  it('regroups running subagents when the mode changes', () => {
    const subs = [
      { subagentId: 'a', desktopKey: 'space:1' },
      { subagentId: 'b', desktopKey: 'space:2' }
    ]
    expect([...groupStageSubagents('multi', subs).keys()]).toEqual(['space:1', 'space:2'])
    expect([...groupStageSubagents('single', subs).keys()]).toEqual(['single'])
  })

  it('splits stages per desktop in the synchronized multi-agent mode too', () => {
    const subs = [
      { subagentId: 'a', desktopKey: 'space:1' },
      { subagentId: 'b', desktopKey: 'space:2' }
    ]
    expect(stageGroupKey('multi-sync', 'space:1')).toBe('space:1')
    expect([...groupStageSubagents('multi-sync', subs).keys()]).toEqual(['space:1', 'space:2'])
  })
})
