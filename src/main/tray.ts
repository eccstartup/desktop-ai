import { app, dialog, Menu, Tray, nativeImage } from 'electron'
import { getStats } from './store'
import { askFromScreen, askFromSelection, toggleVoice, triggerLookAtScreen } from './actions'
import { openBriefing, openSettings, showChat, togglePanel } from './windows'
import { notificationManager } from './proactive/notify'
import { briefingManager, localDateKey } from './proactive/briefings'
import { TRAY_ICON_PNG_BASE64 } from './tray-icon-data'
import {
  AGENT_USAGE_MODE_LABELS,
  MAIN_AGENT_ID,
  isMultiAgentMode,
  type AgentIdentity,
  type AgentUsageMode
} from '../shared/agents'
import { listAgents } from './agents/identity-registry'
import { presenceManager } from './agents/presence'
import { targetDesktopKey } from './agents/desktop'
import {
  hideAgentEverywhere,
  hideAgentOnDesktop,
  previewModeSwitch,
  setCurrentAgent,
  showAgentOnDesktop,
  stopCurrentDesktop,
  switchAgentMode
} from './agents/coordinator'

let tray: Tray | null = null
let refreshTimer: NodeJS.Timeout | null = null

let cachedTrayIcon: Electron.NativeImage | null = null

function trayIcon(): Electron.NativeImage {
  if (!cachedTrayIcon) {
    // 小美（三花猫），36px = 18pt @2x；彩色图标，不设 template
    cachedTrayIcon = nativeImage.createFromBuffer(
      Buffer.from(TRAY_ICON_PNG_BASE64, 'base64'),
      { scaleFactor: 2 }
    )
  }
  return cachedTrayIcon
}

function money(usd: number): string {
  return `¥${(usd * 7.2).toFixed(usd * 7.2 < 1 ? 3 : 2)}`
}

function buildMenu(): Menu {
  const stats = getStats()
  // 观察候选不算未读：它们只给用户翻看，不应该形成徽标压力
  const unread = notificationManager.list(1000).filter((n) => !n.read && n.status !== 'candidate').length
  const unreadBrief = briefingManager.latestUnread(localDateKey())
  const briefLabel = unreadBrief
    ? `今日简报 · ${unreadBrief.windowLabel}（${unreadBrief.count} 项）`
    : '今日简报'
  const desktopKey = targetDesktopKey()
  const presence = presenceManager.effectiveDesktop(desktopKey)
  const identities = listAgents()
  const mode = presenceManager.mode
  const nameOf = (id: string): string => identities.find((a) => a.id === id)?.name ?? id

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
        message: `切换到${AGENT_USAGE_MODE_LABELS[targetMode]}模式`,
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

  const agentItems: Electron.MenuItemConstructorOptions[] = sortedIdentities.map((agent) => {
    const visible = visibleIds.includes(agent.id)
    const current = presence.currentAgentId === agent.id && visible
    const mark = `${visible ? '●' : '○'} ${agent.name}${current ? '（当前）' : ''}`
    const syncVisibility = mode === 'multi-sync'
    const toggleLabel =
      mode === 'single'
        ? '全局显示 / 隐藏'
        : syncVisibility
          ? visible
            ? '在所有桌面隐藏'
            : '在所有桌面显示'
          : visible
            ? '从当前桌面隐藏'
            : '在当前桌面显示'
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
              label: '在所有桌面隐藏',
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
  })

  return Menu.buildFromTemplate([
    {
      label: '智能体',
      submenu: [
        ...agentItems,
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
              label: '多智能体（按桌面分别调出）',
              type: 'radio',
              checked: mode === 'multi',
              click: () => void confirmSwitchMode('multi')
            },
            {
              label: AGENT_USAGE_MODE_LABELS['multi-sync'],
              type: 'radio',
              checked: mode === 'multi-sync',
              click: () => void confirmSwitchMode('multi-sync')
            }
          ]
        },
        { label: '身份管理…', click: () => openSettings() }
      ]
    },
    {
      label: '停止当前桌面工作',
      accelerator: 'Alt+Shift+Escape',
      click: () => void stopCurrentDesktop()
    },
    { type: 'separator' },
    { label: '打开面板', accelerator: 'Alt+Z', click: () => togglePanel() },
    { label: '对话气泡', click: () => showChat('bubble') },
    { type: 'separator' },
    { label: '划词提问', accelerator: 'Alt+Space', click: () => void askFromSelection() },
    { label: '框选提问', accelerator: 'Alt+Shift+Space', click: () => void askFromScreen() },
    { label: '看屏幕（给建议/操作）', accelerator: 'Alt+A', click: () => triggerLookAtScreen() },
    { label: '语音通话', accelerator: 'Alt+V', click: () => toggleVoice() },
    { type: 'separator' },
    { label: `今天花了 ${money(stats.today.costUsd)} · ${stats.today.count} 次`, enabled: false },
    { label: briefLabel, click: () => openBriefing(unreadBrief?.id) },
    { label: `任务收件箱 · ${unread} 条未读`, click: () => openSettings() },
    { label: '设置…', accelerator: 'Command+,', click: () => openSettings() },
    { label: '关于知了', click: () => app.showAboutPanel() },
    { type: 'separator' },
    { label: '退出知了', accelerator: 'Command+Q', click: () => app.quit() }
  ])
}

export function createTray(): Tray {
  if (tray) return tray
  const img = trayIcon()
  tray = new Tray(img)
  tray.setToolTip('知了 · 划词问 AI')
  tray.setContextMenu(buildMenu())
  if (refreshTimer) clearInterval(refreshTimer)
  refreshTimer = setInterval(() => {
    try {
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
