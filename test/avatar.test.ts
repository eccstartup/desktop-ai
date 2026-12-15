import { describe, expect, it } from 'vitest'
import { pickSubagentAvatar } from '../src/main/agent/avatar'
import { SUBAGENT_AVATAR_IDS } from '../src/shared/agent'

describe('subagent avatar picker', () => {
  it('keeps keyword-based avatars and does not consume the rotation cursor', () => {
    const picked = pickSubagentAvatar('research', '联网搜索一下上海天气', 3)
    expect(picked.avatar).toBe('xiaoqing')
    expect(picked.nextCursor).toBe(3)
  })

  it('rotates through all subagent avatars when no keyword matches', () => {
    let cursor = 0
    const seen: string[] = []
    for (let i = 0; i < SUBAGENT_AVATAR_IDS.length; i++) {
      const picked = pickSubagentAvatar('research', '调研一下这个主题', cursor)
      seen.push(picked.avatar)
      cursor = picked.nextCursor
    }
    expect(seen).toEqual([...SUBAGENT_AVATAR_IDS])
    expect(new Set(seen).size).toBe(SUBAGENT_AVATAR_IDS.length)
    expect(cursor).toBe(0)
  })

  it('keeps review roles and lets worker fallback rotate too', () => {
    expect(pickSubagentAvatar('review', '检查这个改动', 7).avatar).toBe('xiaopiao')
    expect(pickSubagentAvatar('review', '检查安全边界', 7).avatar).toBe('xiaoxiao')
    const workerA = pickSubagentAvatar('worker', '完成这个子任务', 0)
    const workerB = pickSubagentAvatar('worker', '完成这个子任务', workerA.nextCursor)
    expect(workerA.avatar).not.toBe(workerB.avatar)
  })
})
