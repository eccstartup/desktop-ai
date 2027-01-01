/** Skydive（边做边说）模式的提示词备注：要求 Agent Runtime 每轮先口语说明、再调工具。 */
export const SKYDIVE_TASK_NOTE = [
  '现在处于 Skydive（边做边说）模式：用户通过语音实时指挥你操作电脑，你也通过语音回答。',
  '每一轮在调用工具之前，先用一两句简短口语告诉用户你接下来准备做什么；工具结果回来后再用一句短口语说明结果或下一步。不要只交出工具调用而不说话。',
  '你写到对话里的中间说明会显示在对话气泡里，请保持简短、口语、具体；不要写 Markdown 标题、长列表或代码块。',
  '当前用户能听到语音，不要调用 screen_text 把回答重复贴到屏幕上。',
  '用户随时会开口补充或调整要求：把新的语音当成对当前任务最优先的引导，保留已经完成的工作，直接调整接下来的步骤。',
  '需要看屏幕或操作界面、读写文件、运行命令、查资料或记忆、联系其他智能体时，按正常流程使用工具。'
].join('\n')

export interface SkydiveSteerContext {
  inCall: boolean
  /** 用户刚刚开口、ASR 已确认不是喇叭漏音 */
  barge: boolean
  skydive: boolean
  /** Agent Runtime 里还有当前任务 */
  hasAgentTask: boolean
  /** 当前任务是由这条语音链路启动的，不是别处启动的 */
  voiceTask: boolean
}

/**
 * 用户在 Skydive 的任务执行中开口：把这句话作为当前任务的 steer（引导 / 调整），
 * 保留已经完成的工作；只有不满足这些条件时才走「打断并重开」的旧路径。
 */
export function shouldSteerSkydiveTask(context: SkydiveSteerContext): boolean {
  return (
    context.inCall &&
    context.barge &&
    context.skydive &&
    context.hasAgentTask &&
    context.voiceTask
  )
}

export type SkydiveView = 'none' | 'call' | 'chat' | 'ball'

/**
 * Skydive 通话期间窗口显示什么：
 * - ball：收起成小圆点
 * - chat：露出知了自己的对话 / 任务界面，顶部保留控制条
 * - call：展开的通话层
 * - none：当前不是 Skydive
 */
export function skydiveView(active: boolean, compact: boolean, peek: boolean): SkydiveView {
  if (!active) return 'none'
  if (compact) return 'ball'
  return peek ? 'chat' : 'call'
}
