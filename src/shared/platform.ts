export type PlatformId = 'macos' | 'windows' | 'other'

/** 多智能体里「一个桌面」在平台上的单位：macOS 是 Space，Windows 是显示器 */
export type DesktopUnit = 'space' | 'display'

export interface PlatformShortcuts {
  ask: string
  vision: string
  voice: string
  panel: string
  screen: string
  stop: string
  menu: string
}

export interface PlatformCapabilities {
  /** 界面树 + 输入合成是否可用 */
  desktopAutomation: boolean
  /** 「选中即问」能否直接读选区（而不是退回剪贴板） */
  selectionViaUI: boolean
  systemOcr: boolean
  /** 系统朗读是否可用 */
  speech: boolean
  nativeCalendar: boolean
  nativeMail: boolean
  requiresAccessibilityPermission: boolean
  requiresScreenPermission: boolean
  /** 改完系统权限是否需要重启应用 */
  requiresPermissionRestart: boolean
  /** 是否能感知 / 绑定系统虚拟桌面（macOS Spaces） */
  virtualDesktops: boolean
}

export interface PlatformInfo {
  platform: PlatformId
  productName: string
  desktopUnit: DesktopUnit
  /** 快捷键提示里用的修饰键符号：macOS 是 ⌘，Windows 是 Ctrl */
  modifierSymbol: string
  shortcuts: PlatformShortcuts
  capabilities: PlatformCapabilities
}

export const MAC_SHORTCUTS: PlatformShortcuts = {
  ask: 'Alt+Space',
  vision: 'Alt+Shift+Space',
  voice: 'Alt+V',
  panel: 'Alt+Z',
  screen: 'Alt+A',
  stop: 'Alt+Shift+Escape',
  menu: 'Alt+Shift+M'
}

/**
 * Windows 上 Alt+Space 会被窗口系统菜单占用，Alt+Shift 又和输入法切换冲突，
 * 所以划词 / 框选 / 停止 / 菜单换成 Ctrl+Alt 组合；其余保持现有习惯。
 */
export const WINDOWS_SHORTCUTS: PlatformShortcuts = {
  ask: 'Ctrl+Alt+Space',
  vision: 'Ctrl+Alt+Shift+Space',
  voice: 'Alt+V',
  panel: 'Alt+Z',
  screen: 'Alt+A',
  stop: 'Ctrl+Alt+Shift+Escape',
  menu: 'Ctrl+Alt+Shift+M'
}
