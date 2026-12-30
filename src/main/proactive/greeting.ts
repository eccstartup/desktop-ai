import type { CapabilitySuggestion } from '../../shared/capabilities'
import { MAIN_AGENT_ID } from '../../shared/agents'
import { isLegacyAgentInbox } from '../../shared/inbox'
import type { AppNotification } from '../../shared/agent'
import type {
  GreetingAction,
  GreetingContent,
  GreetingReason
} from '../../shared/nudge'
import { getSettings } from '../store'
import { briefingManager } from './briefings'
import { inQuietHours, notificationManager } from './notify'
import { scriptManager } from '../processes'
import { listCapabilitySuggestions } from '../capabilities'
import { targetDesktopKey } from '../agents/desktop'
import { showScreenText } from '../screenText'
import {
  hideGreetingWindow,
  isChatVisible,
  isGreetingVisible,
  openInbox,
  openBriefing,
  openChatWithPrefill,
  openScripts,
  showChat,
  showGreetingWindow
} from '../windows'

export interface GreetingSnapshot {
  unreadNotifications: number
  unreadBriefings: number
  briefingId?: string
  runningScripts: number
  suggestions: CapabilitySuggestion[]
}

export function timeGreeting(now = new Date()): string {
  const hour = now.getHours()
  if (hour < 5) return '夜深了'
  if (hour < 9) return '早上好'
  if (hour < 12) return '上午好'
  if (hour < 14) return '中午好'
  if (hour < 18) return '下午好'
  if (hour < 23) return '晚上好'
  return '夜深了'
}

/**
 * 招呼卡只承接「新内容」：每日简报、外部投喂的新闻 / 邮件，以及关注任务发现的新事项。
 * 任务完成、待你确认、承诺候选和内部智能体消息走各自的通知 / 消息中心，不借这张卡当入口。
 */
export function isNewContentNotification(n: AppNotification): boolean {
  if (n.observed || n.status === 'candidate') return false
  if (n.kind === 'budget' || n.kind === 'task' || n.kind === 'ask' || n.kind === 'commitment') {
    return false
  }
  if (n.source === 'chat' || n.source === 'peer' || n.source === 'mission' || n.source === 'subagent') {
    return false
  }
  if (n.source === 'digest' || Boolean(n.briefingId)) return true
  return n.kind === 'feed' || n.kind === 'watch'
}

export function buildGreetingContent(input: {
  reason: GreetingReason
  snapshot: GreetingSnapshot
  now?: Date
}): GreetingContent {
  const now = input.now ?? new Date()
  const { unreadNotifications, unreadBriefings, runningScripts, suggestions, briefingId } = input.snapshot
  const facts: string[] = []
  if (unreadNotifications > 0) facts.push(`${unreadNotifications} 条新提醒`)
  if (unreadBriefings > 0) facts.push(`${unreadBriefings} 份未读简报`)
  if (runningScripts > 0) facts.push(`${runningScripts} 个脚本在运行`)
  const hasNews = facts.length > 0
  const actions: GreetingAction[] = []
  if (unreadBriefings > 0) {
    actions.push({
      id: 'briefing',
      label: '看简报',
      kind: 'briefing',
      ...(briefingId ? { briefingId } : {})
    })
  }
  if (unreadNotifications > 0) actions.push({ id: 'inbox', label: '看新提醒', kind: 'inbox' })
  if (runningScripts > 0) actions.push({ id: 'scripts', label: '看运行脚本', kind: 'scripts' })
  actions.push({ id: 'chat', label: '问知了', kind: 'chat' })

  return {
    id: `g_${now.getTime().toString(36)}_${Math.random().toString(36).slice(2, 6)}`,
    reason: input.reason,
    greeting: `${timeGreeting(now)}，我是知了`,
    title: hasNews ? `有 ${facts.join('、')}` : '今天想让我做点什么？',
    message: hasNews ? '点开看看，或者直接问我。' : '点下面的建议，或者直接说一句目标。',
    suggestions,
    actions,
    counts: {
      inbox: unreadNotifications,
      briefings: unreadBriefings,
      scripts: runningScripts
    },
    at: now.getTime()
  }
}

function currentSnapshot(): GreetingSnapshot {
  const settings = getSettings()
  const unreadNotifications = notificationManager
    .list(1000)
    .filter((n) => n.status === 'new' && !n.read).length
  const unreadBriefings = briefingManager.unreadCount()
  const latestBriefing = unreadBriefings ? briefingManager.latestUnread() : null
  return {
    unreadNotifications,
    unreadBriefings,
    ...(latestBriefing ? { briefingId: latestBriefing.id } : {}),
    runningScripts: scriptManager.runningCount(),
    suggestions: settings.greeting.showSuggestions ? listCapabilitySuggestions(3) : []
  }
}

const GREETING_HIDE_MS = 25_000
const NEW_INFO_MIN_GAP_MS = 20_000

export class GreetingManager {
  private started = false
  private offNotification: (() => void) | null = null
  private hideTimer: NodeJS.Timeout | null = null
  private lastShownAt = 0

  start(): void {
    if (this.started) return
    this.started = true
    this.offNotification = notificationManager.onNotification((n, queued) => {
      if (queued) return
      if (isLegacyAgentInbox(n)) return
      if (!isNewContentNotification(n)) return
      this.show('new-info')
    })
  }

  stop(): void {
    this.started = false
    this.offNotification?.()
    this.offNotification = null
    this.dismiss()
  }

  private scheduleHide(): void {
    if (this.hideTimer) clearTimeout(this.hideTimer)
    this.hideTimer = setTimeout(() => {
      this.hideTimer = null
      hideGreetingWindow()
    }, GREETING_HIDE_MS)
    this.hideTimer.unref?.()
  }

  show(reason: GreetingReason): boolean {
    const settings = getSettings().greeting
    // 「打个招呼」「弹一下」是用户明确点的，即使自动招呼卡关着也照样显示。
    if (reason !== 'manual' && !settings.enabled) return false
    if (reason === 'new-info' && !settings.onNewInfo) return false
    const visible = isGreetingVisible()
    if (reason === 'new-info') {
      if (inQuietHours(new Date(), getSettings().proactive.quietHours)) return false
      if (isChatVisible()) return false
      if (!visible && this.lastShownAt && Date.now() - this.lastShownAt < NEW_INFO_MIN_GAP_MS) {
        return false
      }
    }
    const content = buildGreetingContent({
      reason,
      snapshot: currentSnapshot()
    })
    const shown = showGreetingWindow(content)
    if (!shown) return false
    if (getSettings().screenTextReplies) {
      showScreenText(
        MAIN_AGENT_ID,
        `${content.greeting}\n${content.title}`,
        targetDesktopKey(),
        { durationMs: GREETING_HIDE_MS + 500 }
      )
    }
    this.lastShownAt = Date.now()
    this.scheduleHide()
    return true
  }

  dismiss(): void {
    if (this.hideTimer) clearTimeout(this.hideTimer)
    this.hideTimer = null
    hideGreetingWindow()
  }

  handleAction(action: GreetingAction): { ok: boolean } {
    this.dismiss()
    switch (action.kind) {
      case 'inbox':
        openInbox()
        break
      case 'briefing':
        if (action.briefingId && action.briefingId !== 'latest') openBriefing(action.briefingId)
        else openBriefing()
        break
      case 'scripts':
        openScripts()
        break
      case 'prefill':
        openChatWithPrefill(action.text ?? '')
        break
      case 'chat':
      default:
        showChat('panel')
        break
    }
    return { ok: true }
  }
}

export const greetingManager = new GreetingManager()
