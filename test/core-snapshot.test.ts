import fs from 'node:fs'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

function read(relative: string): string {
  return fs.readFileSync(fileURLToPath(new URL(relative, import.meta.url)), 'utf8')
}

function exists(relative: string): boolean {
  return fs.existsSync(fileURLToPath(new URL(relative, import.meta.url)))
}

describe('zhiliao-core 源码快照', () => {
  it('快照记录、README 版本与随快照同步的内核文档保持一致', () => {
    const marker = JSON.parse(read('../vendor/zhiliao-core.snapshot.json'))
    expect(marker.repository).toBe('https://github.com/eccstartup/zhiliao-core.git')
    expect(marker.commit).toMatch(/^[0-9a-f]{40}$/)
    expect(read('../README.md')).toContain(`（独立仓库版本 \`${marker.commit.slice(0, 7)}\``)
    expect(exists('../vendor/zhiliao-core/docs/ARCHITECTURE.md')).toBe(true)
    expect(read('../vendor/zhiliao-core/README.md')).toContain('docs/ARCHITECTURE.md')
  })
})
