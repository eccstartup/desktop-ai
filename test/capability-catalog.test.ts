import { describe, expect, it } from 'vitest'
import { listCapabilitySuggestions } from '../src/main/capabilities'
import { CAPABILITY_SUGGESTIONS } from '../src/shared/capabilities'

describe('capability suggestions', () => {
  it('honours the limit and never returns duplicate suggestions', () => {
    const list = listCapabilitySuggestions(3, new Date(2026, 11, 21, 10, 0))
    expect(list).toHaveLength(3)
    expect(new Set(list.map((s) => s.id)).size).toBe(list.length)
    for (const s of list) {
      expect(s.label.trim()).toBeTruthy()
      expect(s.prompt.trim()).toBeTruthy()
    }
  })

  it('has a concrete, non-empty prompt for every built-in suggestion', () => {
    for (const s of CAPABILITY_SUGGESTIONS) {
      expect(s.id).toBeTruthy()
      expect(s.label).toBeTruthy()
      expect(s.prompt.length).toBeGreaterThan(8)
    }
  })
})
