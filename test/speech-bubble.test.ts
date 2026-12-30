import { afterEach, describe, expect, it } from 'vitest'
import type { PeerThread } from '../src/shared/agents'
import { MAX_SPEECH_BUBBLE_CHARS, normalizeSpeechBubbleText } from '../src/shared/speech'
import { registerExtraTools } from '../src/main/agent/runtime-extra-tools'
import { ToolRegistry } from '../src/main/agent/tools/registry'
import { presenceManager } from '../src/main/agents/presence'
import {
  listSpeechBubbles,
  pruneSpeechBubbles,
  resetSpeechBubblesForTest,
  showSpeechBubble,
  showThreadSpeechBubble
} from '../src/main/speech'
import { createPet } from '../src/main/windows'

function makeThread(text = '小工说：测试已经修好了。'): PeerThread {
  return {
    id: 'th_speech',
    conversationId: 'direct:zhiliao,xiagong',
    conversationKind: 'direct',
    participantAgentIds: ['zhiliao', 'xiagong'],
    title: '知了 ↔ 小工',
    sessionIndex: 1,
    callerAgentId: 'zhiliao',
    targetAgentId: 'xiagong',
    originDesktopKey: 'single',
    delivery: 'insert',
    kind: 'message',
    status: 'done',
    createdAt: 1,
    updatedAt: 1,
    messages: [
      {
        id: 'pm_speech',
        from: 'zhiliao',
        text,
        kind: 'message',
        recipients: ['xiagong'],
        ts: 1
      }
    ]
  } as PeerThread
}

describe('speech bubble text', () => {
  it('collapses whitespace and keeps two short sentences', () => {
    expect(normalizeSpeechBubbleText('  我去查一下。\n 等我回来！ ')).toBe('我去查一下。 等我回来！')
  })

  it('cuts at a sentence boundary when possible and otherwise ellipsizes', () => {
    const first = `${'一'.repeat(49)}。`
    const atBoundary = normalizeSpeechBubbleText(`${first}${'二'.repeat(200)}`)
    expect(atBoundary).toBe(first)
    const noBoundary = normalizeSpeechBubbleText('长'.repeat(300))
    expect(noBoundary.length).toBe(MAX_SPEECH_BUBBLE_CHARS)
    expect(noBoundary.endsWith('…')).toBe(true)
  })
})

describe('speech bubble role', () => {
  it('is not exposed as an agent tool for talking to the user', () => {
    for (const source of ['chat', 'watch', 'peer'] as const) {
      const registry = new ToolRegistry()
      registerExtraTools(registry, source)
      expect(registry.has('speech_bubble')).toBe(false)
    }
  })
})

describe('speech bubble placement state', () => {
  afterEach(() => {
    resetSpeechBubblesForTest()
    presenceManager.setMode('single')
    presenceManager.setSingleVisible(true)
  })

  function visiblePet(): void {
    presenceManager.setMode('single')
    presenceManager.setSingleVisible(true)
    createPet('zhiliao', 'single')
  }

  it('anchors an agent-to-agent message to the speaker and keeps its conversation link', () => {
    visiblePet()
    expect(showThreadSpeechBubble(makeThread())).toBe(true)
    expect(listSpeechBubbles()).toHaveLength(1)
    expect(listSpeechBubbles()[0]).toMatchObject({
      agentId: 'zhiliao',
      text: '小工说：测试已经修好了。',
      threadId: 'th_speech'
    })
    expect(listSpeechBubbles()[0].recipientNames).toHaveLength(1)
    expect(typeof listSpeechBubbles()[0].tailX).toBe('number')
  })

  it('keeps one latest bubble per agent and removes it when the agent is hidden', () => {
    visiblePet()
    expect(showSpeechBubble('zhiliao', '第一句。').ok).toBe(true)
    expect(listSpeechBubbles()).toHaveLength(1)
    expect(showSpeechBubble('zhiliao', '替换成第二句。').ok).toBe(true)
    expect(listSpeechBubbles()).toHaveLength(1)
    expect(listSpeechBubbles()[0].text).toBe('替换成第二句。')

    presenceManager.setSingleVisible(false)
    pruneSpeechBubbles()
    expect(listSpeechBubbles()).toHaveLength(0)
    expect(showSpeechBubble('zhiliao', '现在不能显示').ok).toBe(false)
  })
})
