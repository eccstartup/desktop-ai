import { afterEach, describe, expect, it } from 'vitest'
import { nativeTheme } from 'electron'
import { getSettings, setSettings } from '../src/main/store'
import { applyTheme } from '../src/main/windows'

describe('theme setting', () => {
  afterEach(() => {
    setSettings({ theme: 'dark' })
    nativeTheme.themeSource = 'system'
  })

  it('defaults to dark so existing installations keep their look', () => {
    expect(getSettings().theme).toBe('dark')
  })

  it('maps the setting to nativeTheme (including follow-system)', () => {
    setSettings({ theme: 'light' })
    applyTheme()
    expect(nativeTheme.themeSource).toBe('light')

    setSettings({ theme: 'system' })
    applyTheme()
    expect(nativeTheme.themeSource).toBe('system')

    setSettings({ theme: 'dark' })
    applyTheme()
    expect(nativeTheme.themeSource).toBe('dark')
  })

  it('ignores unknown values when merging settings', () => {
    const next = setSettings({ theme: 'neon' as never })
    // 非法类型 / 不认识的枚举值不会覆盖原本合法的主题
    expect(['light', 'dark', 'system']).toContain(next.theme)
  })
})
