/**
 * 给用户看的「现在可以让我做什么」建议。
 *
 * 这些不是模型能力清单的原文，而是把 Agent Runtime / Skills / MCP / 关注任务 /
 * 自动化 / 脚本 / 多智能体这些能力翻译成一句用户可以立刻试的具体任务。
 */
export type CapabilityCategory =
  | 'ask'
  | 'desktop'
  | 'script'
  | 'proactive'
  | 'skill'
  | 'mcp'
  | 'memory'
  | 'materials'
  | 'documents'
  | 'collaboration'
  | 'terms'

export interface CapabilitySuggestion {
  id: string
  /** 芯片 / 招呼卡上的短标签 */
  label: string
  /** 点一下后放进输入框的完整任务描述 */
  prompt: string
  category: CapabilityCategory
}

export const CAPABILITY_SUGGESTIONS: CapabilitySuggestion[] = [
  {
    id: 'intro',
    label: '你能帮我做什么？',
    prompt: '结合我现在装好的技能和工具，告诉我你可以帮我做哪些事，给我 3 个现在就能试的具体建议。',
    category: 'ask'
  },
  {
    id: 'organize-folder',
    label: '整理下载文件夹',
    prompt: '帮我整理下载文件夹，按文件类型分好，先给我看计划再动手。',
    category: 'desktop'
  },
  {
    id: 'loop-script',
    label: '写个循环脚本',
    prompt:
      '帮我写一个循环脚本，每 10 分钟把系统时间写进 ~/Desktop/zhiliao-loop.log，跑 6 次就自动停；我可以在运行列表里随时停掉它。',
    category: 'script'
  },
  {
    id: 'watch-web',
    label: '盯一个网页',
    prompt: '帮我关注这个网页，内容有变化时通知我：<粘贴网址>',
    category: 'proactive'
  },
  {
    id: 'schedule-task',
    label: '安排一个自动化',
    prompt: '每天早上 9 点帮我查一下今天的日程，把需要我处理的事项整理到简报里。',
    category: 'proactive'
  },
  {
    id: 'desktop-terms',
    label: '解释桌面术语',
    prompt: '我不太懂 macOS 的菜单栏、状态栏、程序坞这些叫法，用表格帮我对照一下。',
    category: 'terms'
  },
  {
    id: 'memory-preference',
    label: '记住我的偏好',
    prompt: '记住：回答我问题时先给结论，再展开，尽量用生活里的例子。',
    category: 'memory'
  },
  {
    id: 'use-skill',
    label: '用我装好的 Skill',
    prompt: '看看我装了哪些 Skill，挑一个现在能用的告诉我怎么用。',
    category: 'skill'
  },
  {
    id: 'use-mcp',
    label: '用 MCP 做件事',
    prompt: '列出我现在的 MCP 服务器和可用工具，告诉我哪些可以直接用来做日常任务。',
    category: 'mcp'
  },
  {
    id: 'multi-agent',
    label: '让几个智能体分工',
    prompt: '让小美帮我查资料，让小工负责改文件，最后把结果汇总给我。',
    category: 'collaboration'
  },
  {
    id: 'peer-work',
    label: '看看大家现在在做什么',
    prompt: '看看现在有哪些智能体在忙，各自在做什么。',
    category: 'collaboration'
  },
  {
    id: 'materials',
    label: '查我的资料',
    prompt: '先从我的资料库里查一下…，引用时带上资料编号。',
    category: 'materials'
  },
  {
    id: 'documents',
    label: '读 / 改一份文稿',
    prompt: '帮我用 document_read 读一下这份文稿并总结；如果要改，先用 document_edit 给我看具体改了什么：<文件路径>',
    category: 'documents'
  },
  {
    id: 'run-status',
    label: '看看在跑的任务',
    prompt: '列出当前正在运行的任务和脚本，告诉我它们在做什么、怎么停。',
    category: 'script'
  },
  {
    id: 'stop-scripts',
    label: '停掉所有脚本',
    prompt: '帮我停掉现在所有运行中的脚本，并告诉我停了哪些。',
    category: 'script'
  },
  {
    id: 'subagents',
    label: '派子代理并行查',
    prompt: '派两个子代理并行查一下「…」的优缺点，分别给我结论和依据，最后汇总。',
    category: 'collaboration'
  }
]

export const CAPABILITY_SUGGESTION_MAP: Record<string, CapabilitySuggestion> = Object.fromEntries(
  CAPABILITY_SUGGESTIONS.map((s) => [s.id, s])
)
