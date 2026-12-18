import process from 'node:process'
import type { PlatformCapabilities, PlatformId, PlatformInfo } from '../../shared/platform'
import { MAC_SHORTCUTS, WINDOWS_SHORTCUTS } from '../../shared/platform'
import { resolveHelperPath } from './win/helper'

export const IS_MAC = process.platform === 'darwin'
export const IS_WINDOWS = process.platform === 'win32'

function platformId(): PlatformId {
  if (IS_MAC) return 'macos'
  if (IS_WINDOWS) return 'windows'
  return 'other'
}

const MAC_CAPABILITIES: PlatformCapabilities = {
  desktopAutomation: true,
  selectionViaUI: true,
  systemOcr: true,
  speech: true,
  nativeCalendar: true,
  nativeMail: true,
  requiresAccessibilityPermission: true,
  requiresScreenPermission: true,
  requiresPermissionRestart: true,
  virtualDesktops: true
}

// Windows 的能力随 helper 接入逐步打开；未接入前宁可如实返回 false。
function windowsCapabilities(): PlatformCapabilities {
  const helper = Boolean(resolveHelperPath())
  return {
    desktopAutomation: helper,
    selectionViaUI: helper,
    systemOcr: true,
    speech: true,
    nativeCalendar: false,
    nativeMail: false,
    requiresAccessibilityPermission: false,
    requiresScreenPermission: false,
    requiresPermissionRestart: false,
    virtualDesktops: false
  }
}

const OTHER_CAPABILITIES: PlatformCapabilities = {
  desktopAutomation: false,
  selectionViaUI: false,
  systemOcr: false,
  speech: false,
  nativeCalendar: false,
  nativeMail: false,
  requiresAccessibilityPermission: false,
  requiresScreenPermission: false,
  requiresPermissionRestart: false,
  virtualDesktops: false
}

export function getPlatformInfo(): PlatformInfo {
  return {
    platform: platformId(),
    productName: IS_WINDOWS ? 'Zhiliao' : '知了',
    desktopUnit: IS_MAC ? 'space' : 'display',
    modifierSymbol: IS_MAC ? '⌘' : 'Ctrl',
    shortcuts: IS_MAC ? MAC_SHORTCUTS : WINDOWS_SHORTCUTS,
    capabilities: IS_MAC ? MAC_CAPABILITIES : IS_WINDOWS ? windowsCapabilities() : OTHER_CAPABILITIES
  }
}

export const PLATFORM_INFO: PlatformInfo = getPlatformInfo()
