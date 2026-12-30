import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterAll, describe, expect, it, vi } from 'vitest'
import { app, BrowserWindow, dialog } from 'electron'
import { registerCodeIpc } from '../src/main/code/ipc'
import { listCodeProjectsView } from '../src/main/code/projects'

const testData = fs.mkdtempSync(path.join(os.tmpdir(), 'zhiliao-code-pick-dialog-'))
process.env['ZHILIAO_TEST_USER_DATA'] = testData

const project = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'zhiliao-code-pick-')))

afterAll(() => {
  fs.rmSync(testData, { recursive: true, force: true })
  fs.rmSync(project, { recursive: true, force: true })
})

describe('code directory picker', () => {
  it('opens the native picker on top of the code window and records the chosen project', async () => {
    const handlers = new Map<string, (event: unknown, ...args: unknown[]) => unknown>()
    registerCodeIpc((channel, listener) => {
      handlers.set(channel, listener as (event: unknown, ...args: unknown[]) => unknown)
    })
    const pickRoot = handlers.get('code:pickRoot')
    expect(pickRoot).toBeDefined()

    const calls: string[] = []
    const fakeWindow = {
      isDestroyed: () => false,
      setAlwaysOnTop: (value: boolean) => calls.push(`alwaysOnTop:${value}`),
      show: () => calls.push('show'),
      focus: () => calls.push('focus'),
      moveTop: () => calls.push('moveTop')
    }
    const fromWebContents = vi
      .spyOn(BrowserWindow, 'fromWebContents')
      .mockReturnValue(fakeWindow as unknown as BrowserWindow)
    const showOpenDialog = vi
      .spyOn(dialog, 'showOpenDialog')
      .mockResolvedValue({ canceled: false, filePaths: [project] } as never)
    const focusApp = vi.spyOn(app, 'focus')

    try {
      const result = await pickRoot!({ sender: {} })
      expect(result).toEqual({ root: project })
      // 代码窗口的临时置顶必须取消；macOS 上还要先激活应用，
      // 且不能把选择框作为非激活面板的 sheet，否则会可见但无法操作。
      expect(calls).toContain('alwaysOnTop:false')
      expect(calls).toContain('focus')
      if (process.platform === 'darwin') {
        expect(focusApp).toHaveBeenCalledWith({ steal: true })
        expect(showOpenDialog).toHaveBeenCalledWith(
          expect.objectContaining({ properties: ['openDirectory', 'createDirectory'] })
        )
      } else {
        expect(showOpenDialog).toHaveBeenCalledWith(
          fakeWindow,
          expect.objectContaining({ properties: ['openDirectory', 'createDirectory'] })
        )
      }
      expect(listCodeProjectsView().projects.some((item) => item.root === project)).toBe(true)
    } finally {
      focusApp.mockRestore()
      fromWebContents.mockRestore()
      showOpenDialog.mockRestore()
    }
  })
})
