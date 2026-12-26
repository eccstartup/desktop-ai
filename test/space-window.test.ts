import { afterEach, describe, expect, it } from 'vitest'
import type { BrowserWindow } from 'electron'
import {
  bindWindowToDesktopSpace,
  disableWindowAnimations,
  isSpaceWindowBindingAvailable,
  setSpaceWindowAddonForTests
} from '../src/main/agents/space-window'
import { applyWindowSpacePolicy } from '../src/main/windows'

function fakeWindow(): BrowserWindow {
  return {
    isDestroyed: () => false,
    getNativeWindowHandle: () => Buffer.alloc(8)
  } as unknown as BrowserWindow
}

describe('per-Space window binding', () => {
  afterEach(() => setSpaceWindowAddonForTests(null))
  const itMac = process.platform === 'darwin' ? it : it.skip

  it('moves a window to the Space id only for space:<id> desktop keys', () => {
    const moved: number[] = []
    setSpaceWindowAddonForTests({
      available: () => true,
      bindToSpace: (_handle, spaceId) => {
        moved.push(spaceId)
        return true
      },
      bindToAllSpaces: () => {
        throw new Error('绑定单个 Space 时不应把窗口加回所有 Space')
      }
    })
    expect(isSpaceWindowBindingAvailable()).toBe(true)
    const win = fakeWindow()
    expect(bindWindowToDesktopSpace(win, 'space:2970')).toBe(true)
    expect(moved).toEqual([2970])
    expect(bindWindowToDesktopSpace(win, 'display:1')).toBe(false)
    expect(bindWindowToDesktopSpace(win, 'single')).toBe(false)
    expect(bindWindowToDesktopSpace(win, '')).toBe(false)
    expect(moved).toHaveLength(1)
  })

  itMac('falls back to pinning all Spaces when the addon is missing or throws', () => {
    const pinned: boolean[] = []
    const win = {
      isDestroyed: () => false,
      getNativeWindowHandle: () => Buffer.alloc(8),
      setVisibleOnAllWorkspaces: (visible: boolean) => pinned.push(visible)
    } as unknown as BrowserWindow

    setSpaceWindowAddonForTests({
      available: () => true,
      bindToSpace: () => {
        throw new Error('native failure')
      },
      bindToAllSpaces: () => {
        throw new Error('native failure')
      }
    })
    applyWindowSpacePolicy(win, 'space:1')
    expect(pinned).toEqual([true])
    expect(bindWindowToDesktopSpace(win, 'space:1')).toBe(false)

    pinned.length = 0
    setSpaceWindowAddonForTests(null)
    applyWindowSpacePolicy(win, 'space:1')
    expect(pinned).toEqual([true])
  })

  itMac('binds space keys instead of pinning, and still pins display fallback keys', () => {
    const pinned: boolean[] = []
    const bound: number[] = []
    setSpaceWindowAddonForTests({
      available: () => true,
      bindToSpace: (_handle, spaceId) => {
        bound.push(spaceId)
        return true
      },
      bindToAllSpaces: () => {
        throw new Error('绑定单个 Space 时不应把窗口加回所有 Space')
      }
    })
    const win = {
      isDestroyed: () => false,
      getNativeWindowHandle: () => Buffer.alloc(8),
      setVisibleOnAllWorkspaces: (visible: boolean) => pinned.push(visible)
    } as unknown as BrowserWindow
    applyWindowSpacePolicy(win, 'space:3')
    expect(bound).toEqual([3])
    expect(pinned).toEqual([])
    applyWindowSpacePolicy(win, 'display:1')
    expect(bound).toEqual([3])
    expect(pinned).toEqual([true])
  })

  itMac('re-adds all Spaces after showing a window pinned to every desktop', () => {
    const pinned: boolean[] = []
    const joined: number[] = []
    setSpaceWindowAddonForTests({
      available: () => true,
      bindToSpace: () => {
        throw new Error('全局窗口不应被收窄到单个 Space')
      },
      bindToAllSpaces: () => {
        joined.push(1)
        return true
      }
    })
    const win = {
      isDestroyed: () => false,
      getNativeWindowHandle: () => Buffer.alloc(8),
      setVisibleOnAllWorkspaces: (visible: boolean) => pinned.push(visible)
    } as unknown as BrowserWindow
    // 「所有桌面一致」/单智能体模式的窗口 key 是 single：即使窗口刚从 hide() 回来，
    // 也要在 setVisibleOnAllWorkspaces 之后补回所有 Space 的显式成员关系。
    applyWindowSpacePolicy(win, 'single')
    expect(pinned).toEqual([true])
    expect(joined).toEqual([1])
  })

  it('turns off AppKit hide animations so the window is gone before screenshots and clicks', () => {
    if (process.platform !== 'darwin') return
    const handle = Buffer.alloc(8)
    const seen: Buffer[] = []
    setSpaceWindowAddonForTests({
      available: () => true,
      disableAnimations: (value) => {
        seen.push(value)
        return true
      },
      bindToSpace: () => true,
      bindToAllSpaces: () => true
    })
    const win = {
      isDestroyed: () => false,
      getNativeWindowHandle: () => handle
    } as unknown as BrowserWindow

    expect(disableWindowAnimations(win)).toBe(true)
    expect(seen).toEqual([handle])

    // 没有原生动画开关时返回 false，由调用方回退；不要假装已经关掉。
    setSpaceWindowAddonForTests({
      available: () => true,
      bindToSpace: () => true,
      bindToAllSpaces: () => true
    })
    expect(disableWindowAnimations(win)).toBe(false)
  })
})
