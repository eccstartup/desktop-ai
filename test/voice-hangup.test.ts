import { describe, expect, it } from 'vitest'
import { extractVoiceHangup } from '../src/shared/voiceHangup'

describe('voice call hangup marker', () => {
  it('strips an end_call block after the spoken goodbye', () => {
    const result = extractVoiceHangup('好的，拜拜。\n\n```end_call\n```')
    expect(result).toEqual({ text: '好的，拜拜。', hangup: true })
  })

  it('leaves a normal answer alone', () => {
    expect(extractVoiceHangup('好的，拜拜。')).toEqual({
      text: '好的，拜拜。',
      hangup: false
    })
  })

  it('does not treat an ordinary code block as a hangup request', () => {
    const text = '看一下这段：\n```js\nconst value = end_call()\n```\n就是这样。'
    const result = extractVoiceHangup(text)
    expect(result.hangup).toBe(false)
    expect(result.text).toContain('const value = end_call()')
  })

  it('handles an unclosed control block and keeps the spoken part', () => {
    expect(extractVoiceHangup('再见。\n```end_call')).toEqual({
      text: '再见。',
      hangup: true
    })
  })
})
