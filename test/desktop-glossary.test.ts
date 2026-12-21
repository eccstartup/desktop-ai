import { describe, expect, it } from 'vitest'
import {
  DESKTOP_TERMS,
  desktopGlossaryPrompt,
  lookupDesktopTerm,
  searchDesktopTerms
} from '../src/shared/desktop-glossary'

describe('desktop terminology', () => {
  it('maps colloquial menu bar phrases to the canonical macOS parts', () => {
    expect(searchDesktopTerms('右上角状态栏')[0]?.id).toBe('menu-bar-extras')
    expect(searchDesktopTerms('最上面那条')[0]?.id).toBe('menu-bar')
    expect(searchDesktopTerms('下面那一排')[0]?.id).toBe('dock')
    expect(searchDesktopTerms('红黄绿')[0]?.id).toBe('traffic-lights')
    expect(searchDesktopTerms('任务栏')[0]?.id).toBe('dock')
    expect(searchDesktopTerms('调度中心')[0]?.id).toBe('mission-control')
  })

  it('keeps the ambiguity of “状态栏” visible', () => {
    const ids = searchDesktopTerms('状态栏', 8).map((t) => t.id)
    expect(ids).toContain('menu-bar-extras')
    expect(ids).toContain('app-status-bar')
  })

  it('formats a glossary lookup for tools', () => {
    const result = lookupDesktopTerm('Dock')
    expect(result.terms.length).toBeGreaterThan(0)
    expect(result.terms[0].id).toBe('dock')
    expect(result.text).toContain('程序坞')
    expect(result.text).toContain('容易混淆')
  })

  it('injects core mappings and task-relevant terms into the agent prompt', () => {
    const prompt = desktopGlossaryPrompt('帮我点右上角状态栏里的 WiFi')
    expect(prompt).toContain('菜单栏状态区')
    expect(prompt).toContain('状态栏')
    expect(prompt).toContain('不一定是同一个东西')
    expect(prompt).toContain('# 这次任务可能涉及的桌面术语')
  })

  it('has no duplicate ids and every term explains how to disambiguate', () => {
    const ids = DESKTOP_TERMS.map((t) => t.id)
    expect(new Set(ids).size).toBe(ids.length)
    for (const term of DESKTOP_TERMS) {
      expect(term.aliases.length).toBeGreaterThan(0)
      expect(term.confusions.length).toBeGreaterThan(0)
      expect(term.how.length).toBeGreaterThan(0)
    }
  })
})
