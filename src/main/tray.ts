import { app, dialog, Menu, Tray } from 'electron'
import { getStats } from './store'
import { askFromScreen, askFromSelection, toggleSkydive, toggleVoice, triggerLookAtScreen } from './actions'
import {
  openAbout,
  openBriefing,
  openInbox,
  openScripts,
  openSettings,
  showChat,
  showMessagesWindow,
  showMissionsWindow,
  showDocumentWindow,
  togglePanel
} from './windows'
import { notificationManager } from './proactive/notify'
import { briefingManager, localDateKey } from './proactive/briefings'
import { commitmentManager } from './proactive/commitments'
import { inboxPendingCount } from '../shared/inbox'
import { currentTrayIcon, refreshTrayIcon, registerTrayIconTarget } from './tray-icon'
import {
  AGENT_USAGE_MODE_LABELS,
  MAIN_AGENT_ID,
  isMultiAgentMode,
  type AgentIdentity,
  type AgentUsageMode
} from '../shared/agents'
import { SHORTCUTS } from './shortcuts'
import { IS_MAC, IS_WINDOWS, PLATFORM_INFO } from './platform'
import { listAgents } from './agents/identity-registry'
import { presenceManager } from './agents/presence'
import { targetDesktopKey } from './agents/desktop'
import {
  hideAgentEverywhere,
  hideAgentOnDesktop,
  previewModeSwitch,
  setCurrentAgent,
  showAgentOnDesktop,
  stopAllWork,
  stopCurrentDesktop,
  switchAgentMode
} from './agents/coordinator'
import { scriptManager } from './processes'
import { effectiveStopShortcut } from './shortcuts'
import { greetingManager } from './proactive/greeting'
import { showSpeechBubble } from './speech'
import { SPEECH_PREVIEW_TEXT } from '../shared/speech'
import { partitionAgentMenu } from '../shared/agent-menu'
import { messengerUnreadCount } from './agents/messenger'
import { listMissions, missionTotals } from './missions/store'

let tray: Tray | null = null
let refreshTimer: NodeJS.Timeout | null = null

const DESKTOP = PLATFORM_INFO.desktopUnit === 'space' ? '桌面' : '显示器'

function usageModeLabel(mode: AgentUsageMode): string {
  if (mode === 'multi-sync' && !IS_MAC) return '多智能体（全局一致）'
  return AGENT_USAGE_MODE_LABELS[mode]
}

function money(usd: number): string {
  return `¥${(usd * 7.2).toFixed(usd * 7.2 < 1 ? 3 : 2)}`
}

function buildMenu(): Menu {
  const stats = getStats()
  // 面板徽标、设置页和托盘用同一份“待处理”口径：观察候选 / 稍后提醒 / 每日简报不催办
  const pendingInbox = inboxPendingCount(
    notificationManager.list(1000),
    commitmentManager.list('pending')
  )
  const unreadBrief = briefingManager.latestUnread(localDateKey())
  const briefLabel = unreadBrief
    ? `今日简报 · ${unreadBrief.windowLabel}（${unreadBrief.count} 项）`
    : '今日简报'
  const desktopKey = targetDesktopKey()
  const presence = presenceManager.effectiveDesktop(desktopKey)
  const identities = listAgents()
  const mode = presenceManager.mode
  const nameOf = (id: string): string => identities.find((a) => a.id === id)?.name ?? id
  const runningScripts = scriptManager.listRunning()
  const messengerUnread = messengerUnreadCount()
  const missionStats = missionTotals(listMissions())
  const missionLabel =
    missionStats.total === 0
      ? '协作任务'
      : `协作任务 · ${missionStats.active} 个未结束${
          missionStats.waitingUser ? ` · ${missionStats.waitingUser} 个待处理` : ''
        }`
  const showSpeechPreview = (): void => {
    const agentId = presenceManager.currentAgent(desktopKey) ?? MAIN_AGENT_ID
    showSpeechBubble(agentId, SPEECH_PREVIEW_TEXT, desktopKey)
  }

  const confirmSwitchMode = async (targetMode: AgentUsageMode): Promise<void> => {
    const preview = previewModeSwitch(targetMode)
    const stopped = preview.result?.stoppedAgentIds ?? []
    if (stopped.length) {
      const res = await dialog.showMessageBox({
        type: 'question',
        buttons: ['切换并停止工作', '取消'],
        defaultId: 1,
        cancelId: 1,
        title: '切换智能体使用方式',
        message: `切换到${usageModeLabel(targetMode)}模式`,
        detail: `这些身份在新模式下不可见 / 不可用，它们当前的工作会停止：\n${stopped.map(nameOf).join('、')}\n\n身份定义、context、环境和各模式的显示布局都会保留；已停止的工作不会自动恢复。`
      })
      if (res.response !== 0) return
    }
    await switchAgentMode(targetMode)
  }

  const visibleIds =
    mode === 'single'
      ? presenceManager.activeAgentIds().includes(MAIN_AGENT_ID)
        ? [MAIN_AGENT_ID]
        : []
      : presence.visibleAgentIds
  const sortedIdentities: AgentIdentity[] =
    !isMultiAgentMode(mode)
      ? identities.filter((a) => a.id === MAIN_AGENT_ID)
      : identities.slice().sort((a, b) => {
          const fa = presenceManager.snapshot().favoriteAgentIds.includes(a.id) ? 0 : 1
          const fb = presenceManager.snapshot().favoriteAgentIds.includes(b.id) ? 0 : 1
          return fa - fb || a.name.localeCompare(b.name, 'zh-CN')
        })

  const agentItem = (agent: AgentIdentity): Electron.MenuItemConstructorOptions => {
    const visible = visibleIds.includes(agent.id)
    const current = presence.currentAgentId === agent.id && visible
    const mark = `${visible ? '●' : '○'} ${agent.name}${current ? '（当前）' : ''}`
    const syncVisibility = mode === 'multi-sync'
    const toggleLabel =
      mode === 'single'
        ? '全局显示 / 隐藏'
        : syncVisibility
          ? visible
            ? `在所有${DESKTOP}隐藏`
            : `在所有${DESKTOP}显示`
          : visible
            ? `从当前${DESKTOP}隐藏`
            : `在当前${DESKTOP}显示`
    const toggle = (): void => {
      if (visible) {
        if (syncVisibility) void hideAgentEverywhere(agent.id)
        else void hideAgentOnDesktop(agent.id, desktopKey)
      } else {
        showAgentOnDesktop(agent.id, desktopKey)
      }
    }
    const submenu: Electron.MenuItemConstructorOptions[] = [
      { label: toggleLabel, click: toggle },
      ...(mode === 'multi'
        ? [
            {
              label: '设为当前宠物',
              enabled: visible,
              click: () => setCurrentAgent(agent.id, desktopKey)
            },
            { type: 'separator' as const },
            {
              label: `在所有${DESKTOP}隐藏`,
              click: () => void hideAgentEverywhere(agent.id)
            }
          ]
        : syncVisibility
          ? [
              { type: 'separator' as const },
              {
                label: '设为当前宠物',
                enabled: visible,
                click: () => setCurrentAgent(agent.id, desktopKey)
              }
            ]
          : [])
    ]
    return {
      label: mark,
      submenu,
      click: toggle
    }
  }
  const { primary, more } = partitionAgentMenu(sortedIdentities)
  const primaryAgentItems = primary.map(agentItem)
  const moreAgentItems = more.map(agentItem)

  return Menu.buildFromTemplate([
    {
      label: '智能体',
      submenu: [
        ...primaryAgentItems,
        ...(moreAgentItems.length
          ? [
              {
                label: `更多智能体 · ${moreAgentItems.length}`,
                submenu: moreAgentItems
              }
            ]
          : []),
        { type: 'separator' },
        {
          label: '使用方式',
          submenu: [
            {
              label: '单智能体（只有知了）',
              type: 'radio',
              checked: mode === 'single',
              click: () => void confirmSwitchMode('single')
            },
            {
              label: `多智能体（按${DESKTOP}分别调出）`,
              type: 'radio',
              checked: mode === 'multi',
              click: () => void confirmSwitchMode('multi')
            },
            {
              label: usageModeLabel('multi-sync'),
              type: 'radio',
              checked: mode === 'multi-sync',
              click: () => void confirmSwitchMode('multi-sync')
            }
          ]
        },
        {
          label: '身份管理…',
          click: () => openSettings({ group: 'agents', section: 'agents/usage' })
        }
      ]
    },
    {
      label: `停止当前${DESKTOP}任务与脚本`,
      accelerator: effectiveStopShortcut(),
      click: () => void stopCurrentDesktop()
    },
    {
      label: `运行中的脚本 · ${runningScripts.length}`,
      submenu: [
        ...runningScripts.slice(0, 12).map((script) => ({
          label: `${script.label}${script.loop ? `（循环已跑 ${script.loop.runCount} 次）` : ''}`.slice(0, 80),
          click: () => scriptManager.stop(script.id)
        })),
        ...(runningScripts.length > 12
          ? [{ label: `另有 ${runningScripts.length - 12} 个，打开面板查看`, click: () => openScripts() }]
          : []),
        ...(runningScripts.length ? [{ type: 'separator' as const }] : []),
        { label: '全部停止', enabled: runningScripts.length > 0, click: () => scriptManager.stopAll() }
      ]
    },
    {
      label: '停止全部工作（所有桌面）',
      click: () => void stopAllWork()
    },
    { type: 'separator' },
    { label: '显示 / 收起完整对话窗口', accelerator: SHORTCUTS.panel, click: () => togglePanel() },
    {
      label: messengerUnread ? `消息 · ${messengerUnread} 条未读` : '消息',
      click: () => showMessagesWindow()
    },
    { label: missionLabel, click: () => showMissionsWindow() },
    { label: '文稿阅读器…', click: () => showDocumentWindow() },
    { label: '打开对话气泡', click: () => showChat('bubble') },
    { label: '在桌角显示说话气泡', click: showSpeechPreview },
    { label: '让知了打个招呼', click: () => greetingManager.show('manual') },
    { type: 'separator' },
    { label: '划词提问', accelerator: SHORTCUTS.ask, click: () => void askFromSelection() },
    { label: '框选提问', accelerator: SHORTCUTS.vision, click: () => void askFromScreen() },
    { label: '截取整个屏幕（挂到输入框）', accelerator: SHORTCUTS.screen, click: () => triggerLookAtScreen() },
    { label: '语音通话', accelerator: SHORTCUTS.voice, click: () => toggleVoice() },
    { label: 'Skydive · 边做边说（语音自动化）', click: () => toggleSkydive() },
    { type: 'separator' },
    { label: `今天花了 ${money(stats.today.costUsd)} · ${stats.today.count} 次`, enabled: false },
    { label: briefLabel, click: () => openBriefing(unreadBrief?.id) },
    { label: `收件箱 · ${pendingInbox} 条待处理`, click: () => openInbox() },
    { label: '设置…', accelerator: 'CommandOrControl+,', click: () => openSettings() },
    { label: `关于 ${PLATFORM_INFO.productName}`, click: () => openAbout() },
    { type: 'separator' },
    { label: `退出 ${PLATFORM_INFO.productName}`, accelerator: 'CommandOrControl+Q', click: () => app.quit() }
  ])
}

export function createTray(): Tray {
  if (tray) return tray
  tray = new Tray(currentTrayIcon())
  tray.setToolTip(`${PLATFORM_INFO.productName} · 划词问 AI`)
  tray.setContextMenu(buildMenu())
  if (IS_WINDOWS) {
    // Windows 托盘左键切换面板，右键由 setContextMenu 处理
    tray.on('click', () => togglePanel())
  }
  registerTrayIconTarget((image) => {
    if (tray && !tray.isDestroyed()) tray.setImage(image)
  })
  if (refreshTimer) clearInterval(refreshTimer)
  refreshTimer = setInterval(() => {
    try {
      refreshTrayIcon()
      tray?.setContextMenu(buildMenu())
    } catch {
      /* ignore */
    }
  }, 60_000)
  return tray
}

export function destroyTray(): void {
  if (refreshTimer) clearInterval(refreshTimer)
  refreshTimer = null
  tray?.destroy()
  tray = null
}

export function refreshTray(): void {
  try {
    refreshTrayIcon()
    tray?.setContextMenu(buildMenu())
  } catch {
    /* ignore */
  }
}

/** 宠物右键：与顶部状态栏菜单同一组动作；目标桌面按右键时光标所在桌面解析 */
export function popupAgentMenu(win?: Electron.BrowserWindow): void {
  try {
    buildMenu().popup({ window: win })
  } catch {
    /* ignore */
  }
}
