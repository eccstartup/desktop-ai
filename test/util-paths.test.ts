import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { app } from 'electron'
import { isAppUrl, preloadPath, rendererUrl } from '../src/main/util'

describe('main process asset paths', () => {
  afterEach(() => vi.restoreAllMocks())

  it('从 app root 解析 renderer / preload，而不是从 chunk 所在目录', () => {
    const root = path.join('/tmp', '知了.app', 'Contents', 'Resources', 'app.asar')
    vi.spyOn(app, 'getAppPath').mockReturnValue(root)

    expect(preloadPath()).toBe(path.join(root, 'out', 'preload', 'index.js'))

    const html = path.join(root, 'out', 'renderer', 'index.html')
    expect(rendererUrl('pet')).toBe(`${pathToFileURL(html).href}#pet`)
    expect(isAppUrl(pathToFileURL(html).href)).toBe(true)
  })

  it('不把 app 目录之外的 file URL 当成本应用页面', () => {
    const root = path.join('/tmp', '知了.app', 'Contents', 'Resources', 'app.asar')
    vi.spyOn(app, 'getAppPath').mockReturnValue(root)
    expect(isAppUrl('file:///tmp/out/renderer/index.html')).toBe(false)
    expect(isAppUrl('https://example.com/#/chat')).toBe(false)
  })
})
