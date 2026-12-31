import { afterEach, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs'
import crypto from 'node:crypto'
import { checkForUpdates, compareVersions, downloadUpdate, parseVersion } from '../src/main/updater'

function release(version: string, extra: Record<string, unknown> = {}) {
  return {
    tag_name: `v${version}`,
    name: `知了 ${version}`,
    body: `更新说明 ${version}`,
    html_url: `https://github.com/eccstartup/desktop-ai/releases/tag/v${version}`,
    published_at: '2026-12-18T00:00:00Z',
    assets: [
      {
        name: `zhiliao-${version}-arm64.dmg`,
        size: 1234,
        browser_download_url: `https://github.com/eccstartup/desktop-ai/releases/download/v${version}/zhiliao-${version}-arm64.dmg`
      }
    ],
    ...extra
  }
}

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('update version comparison', () => {
  it('parses release and prerelease versions', () => {
    expect(parseVersion('v0.11.3')).toMatchObject({ major: 0, minor: 11, patch: 3, prerelease: '' })
    expect(parseVersion('0.12.0-beta.1')?.prerelease).toBe('beta.1')
    expect(parseVersion('not-a-version')).toBeNull()
  })

  it('compares versions numerically and treats release as newer than prerelease', () => {
    expect(compareVersions('0.11.3', '0.11.2')).toBeGreaterThan(0)
    expect(compareVersions('0.11.2', '0.11.2')).toBe(0)
    expect(compareVersions('0.9.0', '0.11.0')).toBeLessThan(0)
    expect(compareVersions('0.12.0', '0.12.0-beta.2')).toBeGreaterThan(0)
  })
})

describe('update check', () => {
  it.each([
    release('0.20.0-nightly.1'),
    release('0.20.0', { prerelease: true }),
    release('0.20.0', { draft: true })
  ])('keeps previews and drafts out of the default update channel', async (data) => {
    vi.stubGlobal('fetch', vi.fn(async () => Response.json(data)))
    const result = await checkForUpdates()
    expect(result.ok).toBe(false)
    expect(result.asset).toBeUndefined()
  })


  it('reports a newer GitHub release and picks the dmg asset', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response(JSON.stringify(release('0.11.4')), { status: 200 }))
    )
    const result = await checkForUpdates()
    expect(result.ok).toBe(true)
    expect(result.currentVersion).toBe('0.11.3')
    expect(result.latestVersion).toBe('0.11.4')
    expect(result.hasUpdate).toBe(true)
    expect(result.asset?.name).toBe('zhiliao-0.11.4-arm64.dmg')
    expect(result.releaseUrl).toContain('v0.11.4')
    expect(result.notes).toBe('更新说明 0.11.4')
  })

  it('reports no update when the latest tag matches the current version', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response(JSON.stringify(release('0.11.3')), { status: 200 }))
    )
    const result = await checkForUpdates()
    expect(result.ok).toBe(true)
    expect(result.hasUpdate).toBe(false)
  })

  it('turns network and HTTP failures into a readable error', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => Promise.reject(new Error('offline'))))
    const offline = await checkForUpdates()
    expect(offline.ok).toBe(false)
    expect(offline.error).toContain('offline')

    vi.stubGlobal('fetch', vi.fn(async () => new Response('nope', { status: 500 })))
    const http = await checkForUpdates()
    expect(http.ok).toBe(false)
    expect(http.error).toContain('500')
  })
})

describe('update download', () => {
  it('streams the dmg, verifies the digest and reports progress', async () => {
    const content = Buffer.from('fake dmg payload')
    const digest = crypto.createHash('sha256').update(content).digest('hex')
    const releaseInfo = release('9.9.9')
    releaseInfo.assets[0] = {
      ...releaseInfo.assets[0],
      size: content.length,
      digest: `sha256:${digest}`
    } as (typeof releaseInfo.assets)[0]
    const fetchMock = vi.fn(async (input: string | URL) => {
      if (String(input).includes('/releases/latest')) {
        return new Response(JSON.stringify(releaseInfo), { status: 200 })
      }
      return new Response(content, { status: 200 })
    })
    vi.stubGlobal('fetch', fetchMock)
    const progress: Array<{ phase: string; percent?: number }> = []
    const result = await downloadUpdate((p) => progress.push(p))
    expect(result.ok).toBe(true)
    expect(result.path && fs.readFileSync(result.path).equals(content)).toBe(true)
    expect(progress.some((p) => p.phase === 'download')).toBe(true)
    expect(progress[progress.length - 1]?.phase).toBe('done')
    if (result.path) fs.rmSync(result.path, { force: true })
  })
})
