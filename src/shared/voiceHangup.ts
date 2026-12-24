/**
 * 普通语音链路（未走千问实时语音时）里，模型主动结束通话的协议。
 *
 * 实时语音有 end_call 函数工具；普通语音没有工具调用通道，所以让模型在
 * 告别后单独输出一个 ```end_call``` 代码块。SentenceStream 会把代码块跳过，
 * 因此这段控制标记不会被念出来；ChatApp 在回答收尾时把它剥掉并结束通话。
 */
export const LEGACY_VOICE_HANGUP_NOTE = [
  '如果用户明确要结束这次语音通话（例如说「拜拜」「再见」「退出」「挂断」「先这样」「没事了」），先用一句简短自然的话告别。',
  '然后在回答最后另起一行，单独输出下面的代码块标记，告诉系统结束通话：',
  '```end_call',
  '```',
  '标记块里不要写内容，也不要把标记念出来。只有用户确实要结束当前通话时才输出；只是结束一个话题、说「好的」「知道了」时不要输出。',
  '不要只口头说「我退出了」「挂断了」却不输出标记。'
].join('\n')

/**
 * 去掉普通语音里的 end_call 标记，并告诉调用方这一轮是否要求挂断。
 * 只识别专属的 end_call 代码块，不会误伤普通 ```js / ```json 代码块。
 */
export function extractVoiceHangup(text: string): { text: string; hangup: boolean } {
  let hangup = false
  const closed = /```[ \t]*end[_-]?call\b[\s\S]*?```/gi
  let cleaned = text.replace(closed, () => {
    hangup = true
    return ''
  })
  // 模型偶尔会忘记闭合代码块：从标记开始到结尾都当作控制标记丢掉。
  const unclosed = /```[ \t]*end[_-]?call\b[\s\S]*$/i
  cleaned = cleaned.replace(unclosed, () => {
    hangup = true
    return ''
  })
  cleaned = cleaned.replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim()
  return { text: cleaned, hangup }
}
