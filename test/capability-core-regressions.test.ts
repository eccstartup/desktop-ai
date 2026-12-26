import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { readAgentsInstructions } from '../vendor/zhiliao-core/src/capability/agents-md'
import {
  previewContextBundleExport,
  readContextBundle,
  rewriteContextBundleLinks,
  scanContextBundleSecrets,
  writeContextBundle
} from '../vendor/zhiliao-core/src/capability/context-bundle'

const dirs: string[] = []

function tmp(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'zhiliao-core-reg-'))
  dirs.push(dir)
  return dir
}

afterEach(() => {
  for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true })
})

describe('capability core regressions', () => {
  it('AGENTS.md 的 32KB 上限按 UTF-8 字节判断', () => {
    const dir = tmp()
    fs.writeFileSync(path.join(dir, 'AGENTS.md'), '中'.repeat(12_000))
    const result = readAgentsInstructions(dir)
    expect(result.documents).toHaveLength(1)
    const doc = result.documents[0]!
    expect(doc.bytes).toBe(36_000)
    expect(doc.truncated).toBe(true)
    expect(Buffer.byteLength(doc.content, 'utf8')).toBeLessThanOrEqual(32 * 1024)
  })

  it('超过 4MB 的文本不静默跳过敏感扫描', () => {
    const huge = 'x'.repeat(4 * 1024 * 1024) + ' sk-1234567890abcdefghijklmnop'
    const findings = scanContextBundleSecrets([{ path: 'huge.txt', data: huge }])
    expect(findings.some((item) => item.rule === 'unscanned-large-file')).toBe(true)
    expect(findings.some((item) => item.path === 'huge.txt')).toBe(true)

    const preview = previewContextBundleExport({
      artifacts: [{ path: 'huge.txt', data: huge }]
    })
    expect(preview.ok).toBe(true)
    expect(preview.sensitive.some((item) => item.rule === 'unscanned-large-file')).toBe(true)
  })

  it('代码围栏只按同字符、足够长且无尾随内容的关闭行结束', () => {
    const text = [
      '````md',
      '```',
      '[inside](/work/a.md)',
      '```',
      '````',
      '[outside](/work/a.md)'
    ].join('\n')
    const result = rewriteContextBundleLinks(text, {
      from: 'doc.md',
      links: [{ path: '/work/a.md', bundlePath: 'artifacts/a.md' }],
      exists: () => true
    })
    expect(result.rewritten).toBe(1)
    expect(result.text).toContain('[inside](/work/a.md)')
    expect(result.text).toContain('[outside](artifacts/a.md)')
  })

  it('读取时的 maxFiles 与写入时 totals.files 采用同一口径', () => {
    const dir = tmp()
    const target = path.join(dir, 'bundle')
    const written = writeContextBundle(target, { instructions: '# 约定\n' })
    expect(written.ok).toBe(true)
    // 只有 1 个内容文件 + context.json；manifest 不算内容文件。
    expect(written.manifest?.totals.files).toBe(1)
    const read = readContextBundle(target, { maxFiles: 1 })
    expect(read.ok).toBe(true)
  })

  it('写目录在 mkdir / mkdtemp 失败时返回 { ok:false, error } 而不是抛异常', () => {
    const dir = tmp()
    const blocker = path.join(dir, 'not-a-dir')
    fs.writeFileSync(blocker, 'x')
    const result = writeContextBundle(path.join(blocker, 'bundle'), { instructions: '# hi\n' })
    expect(result.ok).toBe(false)
    expect(result.error).toBeTruthy()
  })
})
