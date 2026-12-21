/**
 * 语音通话里的纯逻辑：流式回答分句、插话判定。
 *
 * 参考 OpenAI Realtime / 豆包实时语音的做法：
 * - 回答边生成边按句朗读，不等整段生成完；
 * - 用户一开口就停播、丢掉后面的朗读队列；
 * - 用 ASR 对「刚听到的声音」做一次确认，排除喇叭漏音和噪声；
 * - 插话确认后，用户刚才说的话直接作为下一轮输入，不需要重说。
 */

const BREAKS = new Set(['。', '！', '？', '!', '?', '；', ';', '\n'])
/** 没等到标点时，一句话最多攒这么长就先读 */
const MAX_PART = 80

/** 从文本里切出完整句子，返回 [句子, 剩余未完成的部分] */
function takeSentences(text: string, final: boolean): [string[], string] {
  const out: string[] = []
  let last = 0
  for (let i = 0; i < text.length; i++) {
    const hard = i - last + 1 >= MAX_PART
    if (!BREAKS.has(text[i]) && !hard) continue
    const piece = text.slice(last, i + 1).trim()
    if (piece) out.push(piece)
    last = i + 1
  }
  const rest = text.slice(last)
  if (final) {
    const tail = rest.trim()
    if (tail) out.push(tail)
    return [out, '']
  }
  return [out, rest]
}

/** 把整段回答切成一句一句（完整文本用，代码块会替换成一句提示） */
export function splitSentences(text: string): string[] {
  const clean = text.replace(/```[\s\S]*?```/g, '（这里有一段代码，跳过）')
  return takeSentences(clean, true)[0]
}

/** 字符重合度：用来识别 ASR 是不是把喇叭里刚念的句子又识别回来了 */
export function similarity(a: string, b: string): number {
  const left = new Set(Array.from(a.replace(/\s/g, '')))
  const right = new Set(Array.from(b.replace(/\s/g, '')))
  if (!left.size || !right.size) return 0
  let hit = 0
  for (const ch of left) if (right.has(ch)) hit++
  return hit / left.size
}

function cleanSpeech(text: string): string {
  return text
    .replace(/[\s，。！？、,.!?;；:：…"'“”‘’（）()【】\[\]<>《》]/g, '')
    .trim()
}

/**
 * 朗读/思考时听到一段声音并做了 ASR，判断是「用户在插话」还是「喇叭漏音/噪声」。
 * 与刚念的那句高度重合、或根本识别不出字，就当作误触发。
 */
export function decideInterruption(
  heard: string,
  spoken: string
): 'interrupt' | 'ignore' {
  const text = cleanSpeech(heard)
  if (text.length < 2) return 'ignore'
  const said = cleanSpeech(spoken)
  if (!said) return 'interrupt'
  // 喇叭漏音识别出来的是刚念过的句子；用户插话则会带来句子里没有的新字。
  // 只看「新增了多少字」比整句相似度稳：漏音里夹进用户的两三个字也能识别出来。
  const saidChars = new Set(Array.from(said))
  const heardChars = new Set(Array.from(text))
  let novel = 0
  for (const ch of heardChars) if (!saidChars.has(ch)) novel++
  return novel >= 2 && novel / heardChars.size >= 0.2 ? 'interrupt' : 'ignore'
}

/**
 * 流式回答 → 可朗读句子。
 *
 * - 收到增量就立刻吐出已经完整的句子；
 * - ``` 代码块 / actions 块里的内容不朗读，只保留跨块的前后文字；
 * - finish() 时把最后没标点的残句也吐出来。
 */
export class SentenceStream {
  private buffer = ''
  private held = ''
  private inCode = false

  push(delta: string): string[] {
    this.buffer += delta
    return this.drain(false)
  }

  finish(): string[] {
    const out = this.drain(true)
    this.reset()
    return out
  }

  reset(): void {
    this.buffer = ''
    this.held = ''
    this.inCode = false
  }

  private drain(final: boolean): string[] {
    const out: string[] = []
    for (;;) {
      if (this.inCode) {
        const close = this.buffer.indexOf('```')
        if (close >= 0) {
          this.buffer = this.buffer.slice(close + 3)
          this.inCode = false
          this.buffer = this.held + this.buffer
          this.held = ''
          continue
        }
        if (final) {
          // 代码块没闭合：丢掉代码内容，把块前的半句吐出来
          this.buffer = ''
          this.inCode = false
          const [sent] = takeSentences(this.held, true)
          out.push(...sent)
          this.held = ''
          break
        }
        // 保留末尾 2 个字符，下一个增量里可能是拆开的 ```
        this.buffer = this.buffer.slice(-2)
        break
      }

      const open = this.buffer.indexOf('```')
      if (open >= 0) {
        const [sent, rest] = takeSentences(this.buffer.slice(0, open), false)
        out.push(...sent)
        this.held = rest
        this.buffer = this.buffer.slice(open + 3)
        this.inCode = true
        continue
      }

      const [sent, rest] = takeSentences(this.buffer, final)
      out.push(...sent)
      this.buffer = rest
      break
    }
    return out
  }
}
