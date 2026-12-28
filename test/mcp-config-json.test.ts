import { describe, expect, it } from 'vitest'
import { collectSecretRefs, parseMcpConfigJson } from '../src/shared/mcp-config'

describe('parseMcpConfigJson', () => {
  it('accepts the standard mcpServers wrapper and a bare server map', () => {
    const wrapped = parseMcpConfigJson(
      JSON.stringify({
        mcpServers: { fs: { command: 'npx', args: ['-y', '@modelcontextprotocol/server-filesystem', '/tmp'] } }
      })
    )
    expect(wrapped.ok).toBe(true)
    if (wrapped.ok) {
      expect(wrapped.servers.fs.type).toBe('stdio')
      expect(wrapped.servers.fs.args).toHaveLength(3)
    }

    const bare = parseMcpConfigJson(JSON.stringify({ remote: { url: 'https://example.com/mcp' } }))
    expect(bare.ok).toBe(true)
    if (bare.ok) expect(bare.servers.remote.type).toBe('http')
  })

  it('explains malformed JSON and single-server snippets in plain language', () => {
    const broken = parseMcpConfigJson('{ mcpServers: ')
    expect(broken.ok).toBe(false)
    if (!broken.ok) expect(broken.error).toContain('JSON 格式不正确')

    const single = parseMcpConfigJson(JSON.stringify({ command: 'npx', args: ['-y', 'server'] }))
    expect(single.ok).toBe(false)
    if (!single.ok) expect(single.error).toContain('单个服务器')

    const empty = parseMcpConfigJson('   ')
    expect(empty.ok).toBe(false)
  })

  it('reports per-server problems instead of saving a broken config', () => {
    const missing = parseMcpConfigJson(JSON.stringify({ mcpServers: { bare: { args: ['x'] } } }))
    expect(missing.ok).toBe(false)
    if (!missing.ok) expect(missing.error).toContain('「bare」缺少 command')

    const both = parseMcpConfigJson(
      JSON.stringify({ mcpServers: { mixed: { command: 'npx', url: 'https://example.com/mcp' } } })
    )
    expect(both.ok).toBe(false)
    if (!both.ok) expect(both.error).toContain('只保留一种连接方式')

    const badArgs = parseMcpConfigJson(
      JSON.stringify({ mcpServers: { a: { command: 'npx', args: 'not-array' } } })
    )
    expect(badArgs.ok).toBe(false)
    if (!badArgs.ok) expect(badArgs.error).toContain('args 需要是字符串数组')

    const badUrl = parseMcpConfigJson(JSON.stringify({ mcpServers: { a: { url: 'ftp://x' } } }))
    expect(badUrl.ok).toBe(false)

    const badTimeout = parseMcpConfigJson(
      JSON.stringify({ mcpServers: { a: { command: 'npx', timeoutMs: -1 } } })
    )
    expect(badTimeout.ok).toBe(false)

    const badExposure = parseMcpConfigJson(
      JSON.stringify({ mcpServers: { a: { command: 'npx', exposure: 'sometimes' } } })
    )
    expect(badExposure.ok).toBe(false)
  })

  it('keeps plugin-only fields like cwd and unknown extras when valid', () => {
    const parsed = parseMcpConfigJson(
      JSON.stringify({
        mcpServers: {
          plugin: {
            command: 'node',
            cwd: '/tmp/plugin',
            timeoutMs: 30_000,
            enabled: false,
            tools: { allow: ['read_file'], deny: [] },
            customField: { anything: true }
          }
        }
      })
    )
    expect(parsed.ok).toBe(true)
    if (parsed.ok) {
      expect(parsed.servers.plugin.cwd).toBe('/tmp/plugin')
      expect(parsed.servers.plugin.timeoutMs).toBe(30_000)
      expect(parsed.servers.plugin.tools?.allow).toEqual(['read_file'])
      expect((parsed.servers.plugin as unknown as Record<string, unknown>)['customField']).toEqual({
        anything: true
      })
    }
  })

  it('collects ${secret:...} references from env, headers and args', () => {
    expect(
      collectSecretRefs({
        command: 'npx',
        args: ['--token', '${secret:github_token}'],
        env: { A: '${secret:alpha}', B: 'plain' },
        headers: { Authorization: 'Bearer ${secret:beta}' }
      })
    ).toEqual(['alpha', 'beta', 'github_token'])
    expect(collectSecretRefs(undefined)).toEqual([])
  })
})
