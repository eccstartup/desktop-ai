import { describe, expect, it } from 'vitest'
import { consumePendingSettingsTarget, openSettings } from '../src/main/windows'

describe('settings deep link target', () => {
  it('keeps the target until the settings renderer takes it', () => {
    openSettings({
      group: 'proactive',
      section: 'proactive/digest',
      highlight: 'digest-time'
    })
    expect(consumePendingSettingsTarget()).toEqual({
      group: 'proactive',
      section: 'proactive/digest',
      highlight: 'digest-time'
    })
    expect(consumePendingSettingsTarget()).toBeNull()
  })

  it('replaces a pending target when the window is already open', () => {
    openSettings({ group: 'models', section: 'models/keys', highlight: 'api-key' })
    openSettings({ group: 'proactive', section: 'proactive/digest' })
    expect(consumePendingSettingsTarget()).toEqual({
      group: 'proactive',
      section: 'proactive/digest'
    })
    expect(consumePendingSettingsTarget()).toBeNull()
  })
})
