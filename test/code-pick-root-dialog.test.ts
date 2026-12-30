import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterAll, describe, expect, it, vi } from 'vitest'
import { BrowserWindow, dialog } from 'electron'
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
      focus: () => calls.push('focus')
    }
    const fromWebContents = vi
      .spyOn(BrowserWindow, 'fromWebContents')
      .mockReturnValue(fakeWindow as unknown as BrowserWindow)
    const showOpenDialog = vi
      .spyOn(dialog, 'showOpenDialog')
      .mockResolvedValue({ canceled: false, filePaths: [project] } as never)

    try {
      const result = await pickRoot!({ sender: {} })
      expect(result).toEqual({ root: project })
      // 选择框挂在代码窗口上，且代码窗口临时置顶被取消，避免盖住原生对话框。
      expect(showOpenDialog).toHaveBeenCalledWith(
        fakeWindow,
        expect.objectContaining({ properties: ['openDirectory', 'createDirectory'] })
      )
      expect(calls).toEqual(['alwaysOnTop:false', 'focus'])
      expect(listCodeProjectsView().projects.some((item) => item.root === project)).toBe(true)
    } finally {
      fromWebContents.mockRestore()
      showOpenDialog.mockRestore()
    }
  })
})
