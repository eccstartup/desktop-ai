import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import { listCodeProjectsView, setCurrentCodeProject } from '../src/main/code/projects'
import { showCodeWindow } from '../src/main/windows'

const testData = fs.mkdtempSync(path.join(os.tmpdir(), 'zhiliao-code-recents-'))
process.env['ZHILIAO_TEST_USER_DATA'] = testData

function makeProject(name: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `zhiliao-${name}-`))
  return fs.realpathSync(dir)
}

const first = makeProject('code-first')
const second = makeProject('code-second')

afterAll(() => {
  fs.rmSync(testData, { recursive: true, force: true })
  fs.rmSync(first, { recursive: true, force: true })
  fs.rmSync(second, { recursive: true, force: true })
})

describe('code window project history', () => {
  it('registers every project opened through the window, not only picker opens', () => {
    // 对话 / 任务里直接打开代码窗口（不经过项目选择框）也必须进入最近项目。
    expect(showCodeWindow({ root: first }, false)).toBe(true)
    expect(showCodeWindow({ root: second }, false)).toBe(true)

    const view = listCodeProjectsView()
    expect(view.projects.map((item) => item.root)).toEqual(
      expect.arrayContaining([first, second])
    )
    expect(view.currentRoot).toBe(second)
    expect(view.projects.find((item) => item.root === second)?.isCurrent).toBe(true)
    expect(view.projects.find((item) => item.root === second)?.exists).toBe(true)
  })

  it('keeps the previous history entries when switching back through the project manager', () => {
    setCurrentCodeProject(first)
    const view = listCodeProjectsView()
    expect(view.currentRoot).toBe(first)
    expect(view.projects.find((item) => item.root === first)?.isCurrent).toBe(true)
    // 两个项目都还在列表里，可以来回切换。
    expect(view.projects.some((item) => item.root === second)).toBe(true)
  })
})
