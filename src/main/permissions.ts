import { shell, systemPreferences } from 'electron'
import type { Permissions } from '../shared/types'
import { accessibilityTrusted } from './selection'
import { IS_MAC, IS_WINDOWS } from './platform'

export type PermPane = 'accessibility' | 'screen' | 'microphone'

export function getPermissions(): Permissions {
  if (!IS_MAC) {
    let microphone = 'granted'
    try {
      microphone = systemPreferences.getMediaAccessStatus('microphone')
    } catch {
      /* Windows 上拿不到状态时以实际录音为准 */
    }
    return {
      accessibility: true,
      screen: 'granted',
      microphone
    }
  }
  return {
    accessibility: accessibilityTrusted(false),
    screen: systemPreferences.getMediaAccessStatus('screen'),
    microphone: systemPreferences.getMediaAccessStatus('microphone')
  }
}

const PANES: Record<PermPane, string> = {
  accessibility:
    'x-apple.systempreferences:com.apple.settings.PrivacySecurity.extension?Privacy_Accessibility',
  screen:
    'x-apple.systempreferences:com.apple.settings.PrivacySecurity.extension?Privacy_ScreenCapture',
  microphone:
    'x-apple.systempreferences:com.apple.settings.PrivacySecurity.extension?Privacy_Microphone'
}

export async function openPermissionPane(pane: PermPane): Promise<void> {
  if (IS_WINDOWS) {
    if (pane === 'microphone') {
      try {
        await shell.openExternal('ms-settings:privacy-microphone')
      } catch {
        /* ignore */
      }
    }
    return
  }
  if (!IS_MAC) return
  try {
    await shell.openExternal(PANES[pane])
  } catch {
    try {
      await shell.openExternal('x-apple.systempreferences:com.apple.settings.PrivacySecurity.extension')
    } catch {
      /* ignore */
    }
  }
}

export async function requestMicrophone(): Promise<boolean> {
  if (!IS_MAC) {
    try {
      return systemPreferences.getMediaAccessStatus('microphone') !== 'denied'
    } catch {
      return true
    }
  }
  try {
    return await systemPreferences.askForMediaAccess('microphone')
  } catch {
    return false
  }
}
