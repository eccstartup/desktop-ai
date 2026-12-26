import type { ModelMessage } from './model'

const OBSERVATION_MARKER = '<<<EXTERNAL: 当前屏幕观察>>>'
const OBSERVATION_IMAGE_CAPTION = '当前屏幕截图（最近一次 observe）'

/** 较早屏幕观察在模型上下文里的占位。原始截图和 AX 仍在本地证据库中。 */
export const OMITTED_OBSERVATION_NOTE =
  '（较早的屏幕观察已省略以节省模型上下文；需要回看时可用 recall_observation。界面动作只依据最新一次观察。）'

function messageText(message: ModelMessage): string {
  if (typeof message.content === 'string') return message.content
  if (!Array.isArray(message.content)) return ''
  return message.content
    .filter((part) => part.type === 'text')
    .map((part) => part.text)
    .join('\n')
}

/** 是否由桌面 observe 写入模型上下文的消息（不是用户自己上传的截图）。 */
export function isScreenObservationMessage(message: ModelMessage): boolean {
  if (message.role === 'tool') {
    // 失败的 observe 只有「失败：…」，不是一次观察；不能让它顶掉上一条有效观察。
    return message.name === 'observe' && messageText(message).includes(OBSERVATION_MARKER)
  }
  if (message.role !== 'user') return false
  const text = messageText(message).trim()
  // 不兼容原生 function calling 的文本协议会把一整批工具结果拼成一条 user 消息；
  // 只因为里面含 observe 就整条裁掉，会把同批的 shell / 文件读取结果一起丢掉。
  if (text.startsWith('工具执行结果：')) return false
  return text.includes(OBSERVATION_MARKER) || text === OBSERVATION_IMAGE_CAPTION
}

export interface ScreenObservationContextResult {
  messages: ModelMessage[]
  omitted: number
  imagesDropped: number
}

/**
 * 让模型上下文只保留最近一次屏幕观察（含截图）。
 *
 * UI 动作只允许依据最新一次观察；旧坐标和旧元素 id 反而会误导模型。旧观察的文字、
 * 截图仍保存在任务证据里，需要时通过 recall_observation 回看。
 *
 * 注意：只裁剪运行时生成的观察消息，用户随问题附上的截图保持原样。
 */
export function pruneScreenObservationContext(messages: ModelMessage[]): ScreenObservationContextResult {
  const userObservations: number[] = []
  const toolObservations: number[] = []

  for (let i = 0; i < messages.length; i++) {
    const message = messages[i]
    if (!isScreenObservationMessage(message)) continue
    if (message.role === 'tool') toolObservations.push(i)
    else userObservations.push(i)
  }

  if (userObservations.length + toolObservations.length < 2) {
    return { messages, omitted: 0, imagesDropped: 0 }
  }

  const lastUser = userObservations[userObservations.length - 1]
  const lastTool = toolObservations[toolObservations.length - 1]
  const keep = new Set<number>()

  // 显式 observe（带图）会在工具结果后紧跟一条固定文案的截图消息，两者属于同一批观察。
  // 自动观察则是更新的、自带上文和截图的一整条消息，此时旧 observe 的工具结果也过期了。
  const lastUserIsObserveCaption =
    lastUser !== undefined &&
    messageText(messages[lastUser]).trim() === OBSERVATION_IMAGE_CAPTION
  const toolFollowedByCaption =
    lastUser !== undefined &&
    lastTool !== undefined &&
    lastUserIsObserveCaption &&
    lastTool < lastUser &&
    !messages
      .slice(lastTool + 1, lastUser)
      .some((message) => message.role === 'assistant')

  if (lastTool !== undefined && (lastUser === undefined || lastTool > lastUser || toolFollowedByCaption)) {
    keep.add(lastTool)
  }
  // 若最新的只有 withImage:false 的工具观察，旧截图消息不再代表当前界面。
  if (lastUser !== undefined && !(lastTool !== undefined && lastTool > lastUser)) {
    keep.add(lastUser)
  }

  let omitted = 0
  let imagesDropped = 0
  const next = messages.map((message, index) => {
    if (!isScreenObservationMessage(message) || keep.has(index)) return message
    omitted += 1
    if (
      Array.isArray(message.content) &&
      message.content.some((part) => part.type === 'image_url')
    ) {
      imagesDropped += 1
    }
    return { ...message, content: OMITTED_OBSERVATION_NOTE }
  })

  return { messages: next, omitted, imagesDropped }
}

/**
 * 进入长时间等待时清掉所有运行时屏幕观察（用户自己上传的截图不动）。
 * 等待结束后界面很可能已经变化，旧截图和旧 AX 结果不能作为动作依据。
 */
export function omitScreenObservationsForWait(
  messages: ModelMessage[]
): ScreenObservationContextResult {
  let omitted = 0
  let imagesDropped = 0
  const next = messages.map((message) => {
    if (!isScreenObservationMessage(message)) return message
    omitted += 1
    if (
      Array.isArray(message.content) &&
      message.content.some((part) => part.type === 'image_url')
    ) {
      imagesDropped += 1
    }
    return { ...message, content: OMITTED_OBSERVATION_NOTE }
  })
  return { messages: next, omitted, imagesDropped }
}
