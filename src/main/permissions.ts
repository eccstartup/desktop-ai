import { shell, systemPreferences } from 'electron'
import type { Permissions } from '../shared/types'
import { accessibilityTrusted } from './selection'

export type PermPane = 'accessibility' | 'screen' | 'microphone'

export function getPermissions(): Permissions {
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
  try {
    return await systemPreferences.askForMediaAccess('microphone')
  } catch {
    return false
  }
}
