import { EventEmitter } from 'node:events'
import { Menu } from 'electron'
import { describe, expect, it, vi } from 'vitest'
import { installEditingContextMenu, installEditingShortcuts } from '../src/main/editing'

interface FakeWebContents extends EventEmitter {
  copy: ReturnType<typeof vi.fn>
  cut: ReturnType<typeof vi.fn>
  paste: ReturnType<typeof vi.fn>
}

function fakeWebContents(platform: NodeJS.Platform = 'darwin'): FakeWebContents {
  const wc = new EventEmitter() as FakeWebContents
  wc.copy = vi.fn()
  wc.cut = vi.fn()
  wc.paste = vi.fn()
  installEditingShortcuts(wc as unknown as Electron.WebContents, platform)
  return wc
}

function press(wc: FakeWebContents, input: Record<string, unknown>): boolean {
  const event = {
    defaultPrevented: false,
    preventDefault(): void {
      this.defaultPrevented = true
    }
  }
  wc.emit('before-input-event', event, {
    type: 'keyDown',
    key: 'c',
    code: 'KeyC',
    meta: false,
    control: false,
    alt: false,
    shift: false,
    ...input
  })
  return event.defaultPrevented
}

describe('非激活面板的 macOS 编辑快捷键', () => {
  it('⌘C / ⌘V / ⌘X 直接作用在当前页面，并阻止未处理的按键继续下发', () => {
    const wc = fakeWebContents()
    expect(press(wc, { key: 'c', meta: true })).toBe(true)
    expect(wc.copy).toHaveBeenCalledTimes(1)
    expect(press(wc, { key: 'v', meta: true })).toBe(true)
    expect(wc.paste).toHaveBeenCalledTimes(1)
    expect(press(wc, { key: 'x', meta: true })).toBe(true)
    expect(wc.cut).toHaveBeenCalledTimes(1)
  })

  it('不改写带 Shift / Option / Control 的组合、抬起事件和其他平台', () => {
    const wc = fakeWebContents()
    expect(press(wc, { key: 'c', meta: true, shift: true })).toBe(false)
    expect(press(wc, { key: 'c', meta: true, alt: true })).toBe(false)
    expect(press(wc, { key: 'c', meta: true, control: true })).toBe(false)
    expect(press(wc, { key: 'c', meta: true, type: 'keyUp' })).toBe(false)
    expect(press(wc, { key: 'c', control: true })).toBe(false)
    expect(wc.copy).not.toHaveBeenCalled()
    expect(wc.paste).not.toHaveBeenCalled()
    expect(wc.cut).not.toHaveBeenCalled()

    const win = fakeWebContents('win32')
    expect(press(win, { key: 'c', meta: true })).toBe(false)
    expect(win.copy).not.toHaveBeenCalled()
  })
})

describe('面板里的文本右键菜单', () => {
  const params = (patch: Record<string, unknown> = {}): Record<string, unknown> => ({
    isEditable: false,
    selectionText: '选中的回复',
    linkURL: '',
    editFlags: { canCut: true, canCopy: true, canPaste: true, canSelectAll: true },
    ...patch
  })

  it('选中部分回复时提供「复制」「全选」', () => {
    const wc = new EventEmitter()
    installEditingContextMenu(wc as unknown as Electron.WebContents, 'darwin')
    const build = vi
      .spyOn(Menu, 'buildFromTemplate')
      .mockReturnValue({ popup: () => undefined } as never)
    wc.emit('context-menu', { defaultPrevented: false }, params())
    expect(build).toHaveBeenCalledTimes(1)
    const template = build.mock.calls[0][0] as Array<{ label?: string; role?: string }>
    expect(template.map((item) => item.label ?? item.role)).toEqual(['复制', '全选'])
    build.mockRestore()
  })

  it('没有选区、不可编辑、没有链接时不弹菜单', () => {
    const wc = new EventEmitter()
    installEditingContextMenu(wc as unknown as Electron.WebContents, 'darwin')
    const build = vi
      .spyOn(Menu, 'buildFromTemplate')
      .mockReturnValue({ popup: () => undefined } as never)
    wc.emit('context-menu', { defaultPrevented: false }, params({ selectionText: '' }))
    expect(build).not.toHaveBeenCalled()
    build.mockRestore()
  })
})
