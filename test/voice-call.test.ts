import { describe, expect, it } from 'vitest'
import {
  SentenceStream,
  decideInterruption,
  similarity,
  splitSentences
} from '../src/renderer/src/lib/voiceCall'

describe('voice call sentence stream', () => {
  it('emits a sentence as soon as the terminator arrives, not waiting for the full answer', () => {
    const stream = new SentenceStream()
    expect(stream.push('边际成本')).toEqual([])
    expect(stream.push('是每多生产一件多花的钱。')).toEqual(['边际成本是每多生产一件多花的钱。'])
    expect(stream.push('比如')).toEqual([])
    expect(stream.finish()).toEqual(['比如'])
  })

  it('handles several sentences in one chunk and paragraphs', () => {
    const stream = new SentenceStream()
    expect(stream.push('第一句。第二句！\n第三句')).toEqual(['第一句。', '第二句！'])
    expect(stream.finish()).toEqual(['第三句'])
  })

  it('splits a long sentence without punctuation so speech can start early', () => {
    const stream = new SentenceStream()
    const emitted = stream.push('啊'.repeat(170))
    expect(emitted.map((s) => s.length)).toEqual([80, 80])
    expect(stream.finish()).toEqual(['啊'.repeat(10)])
  })

  it('skips fenced code and actions blocks, including a fence split across deltas', () => {
    const stream = new SentenceStream()
    expect(stream.push('先看这个结论。```actions')).toEqual(['先看这个结论。'])
    expect(stream.push('[{"type":"click"}]```后面这句')).toEqual([])
    expect(stream.push('话也要读。')).toEqual(['后面这句话也要读。'])
    expect(stream.finish()).toEqual([])
  })

  it('drops an unclosed code block at the end but keeps the sentence before it', () => {
    const stream = new SentenceStream()
    expect(stream.push('结论是这样。```json\n{"a":1}')).toEqual(['结论是这样。'])
    expect(stream.finish()).toEqual([])
  })

  it('does not break normal text when a fence appears mid-sentence', () => {
    const stream = new SentenceStream()
    expect(stream.push('前面半句')).toEqual([])
    expect(stream.push('```py\nprint(1)\n```像这样。')).toEqual(['前面半句' + '像这样。'])
  })
})

describe('voice call interruption decision', () => {
  it('ignores short noise / empty ASR', () => {
    expect(decideInterruption('', '边际成本是每多生产一件多花的钱。')).toBe('ignore')
    expect(decideInterruption('嗯', '边际成本是每多生产一件多花的钱。')).toBe('ignore')
  })

  it('ignores speaker bleed that ASR recognizes as the sentence being read', () => {
    expect(
      decideInterruption('边际成本是每多生产一件多花的钱', '边际成本是每多生产一件多花的钱。')
    ).toBe('ignore')
    expect(similarity('边际成本是什么', '边际成本是什么？')).toBe(1)
  })

  it('treats a different utterance as a real interruption', () => {
    expect(decideInterruption('等等，换个例子', '边际成本是每多生产一件多花的钱。')).toBe(
      'interrupt'
    )
  })

  it('still detects the user when a bit of the sentence being read leaked into the mic', () => {
    expect(decideInterruption('每多生产一件 等一下', '边际成本是每多生产一件多花的钱。')).toBe(
      'interrupt'
    )
  })

  it('treats speech while thinking (no sentence being read) as an interruption', () => {
    expect(decideInterruption('先别讲了', '')).toBe('interrupt')
  })
})

describe('full-answer splitting', () => {
  it('replaces code blocks with a spoken hint', () => {
    expect(splitSentences('看这里。```js\n1+1\n```就这样。')).toEqual([
      '看这里。',
      '（这里有一段代码，跳过）就这样。'
    ])
  })
})
