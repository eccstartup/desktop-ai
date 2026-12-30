import { describe, expect, it } from 'vitest'
import { ToolRegistry } from '../vendor/zhiliao-core/src/registry'
import { installDesktopTools } from '../src/main/agent/desktop-pack'
import { KERNEL_TOOL_NAMES, registerKernelTools } from '../src/main/agent/tools/kernel-tools'

describe('kernel self-update tools', () => {
  it('registers bounded kernel tools with expected risk levels', () => {
    const registry = new ToolRegistry()
    registerKernelTools(registry)
    for (const name of KERNEL_TOOL_NAMES) expect(registry.has(name)).toBe(true)
    expect(registry.getSpec('kernel_status')?.risk).toBe('safe')
    expect(registry.getSpec('kernel_read')?.risk).toBe('safe')
    expect(registry.getSpec('kernel_write')?.risk).toBe('write')
    expect(registry.getSpec('kernel_build')?.risk).toBe('exec')
    expect(registry.getSpec('kernel_activate')?.risk).toBe('exec')
    expect(registry.getSpec('kernel_rollback')?.risk).toBe('exec')
    expect(registry.getSpec('kernel_restart')?.risk).toBe('exec')
    expect(registry.getSpec('kernel_build')?.timeoutMs).toBeGreaterThanOrEqual(300_000)
    expect(registry.getSpec('kernel_build')?.description).toContain('离线工具链')
  })

  it('exposes kernel tools to desktop chat / code only, not IM or automation sources', () => {
    const chat = new ToolRegistry()
    installDesktopTools(chat, {}, 'chat')
    const code = new ToolRegistry()
    installDesktopTools(code, {}, 'code')
    const im = new ToolRegistry()
    installDesktopTools(im, {}, 'im')
    const automation = new ToolRegistry()
    installDesktopTools(automation, {}, 'automation')
    for (const name of KERNEL_TOOL_NAMES) {
      expect(chat.has(name)).toBe(true)
      expect(code.has(name)).toBe(true)
      expect(im.has(name)).toBe(false)
      expect(automation.has(name)).toBe(false)
    }
  })
})
