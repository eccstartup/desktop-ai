import { describe, expect, it } from 'vitest'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import {
  AgentToolTimeline,
  ToolStepRow,
  formatElapsed,
  toolStepPreview
} from '../src/renderer/src/components/AgentToolTimeline'

const tools = [
  {
    callId: 'call-1',
    name: 'shell',
    title: '运行命令',
    risk: 'exec',
    args: { command: 'npm test' },
    ok: true,
    output: 'all tests passed',
    pending: false
  },
  {
    callId: 'call-2',
    name: 'fs_write',
    title: '写入文件',
    risk: 'write',
    args: { path: 'report.md' },
    ok: false,
    error: '路径在工作区外',
    pending: false
  }
]

describe('AgentToolTimeline', () => {
  it('collapses the whole process into one header line by default', () => {
    const html = renderToStaticMarkup(
      createElement(AgentToolTimeline, {
        tools,
        startedAt: 1_000,
        elapsedMs: 152_000
      })
    )
    expect(html).toContain('思考过程')
    expect(html).toContain('2 步')
    expect(html).toContain('2 分 32 秒')
    expect(html).not.toContain('tool-step-row')
    expect(html).not.toContain('npm test')
  })

  it('shows only one-line step summaries after the first expansion', () => {
    const html = renderToStaticMarkup(
      createElement(AgentToolTimeline, { tools, defaultOpen: true, elapsedMs: 152_000 })
    )
    expect(html).toContain('tool-step-row')
    expect(html).toContain('运行命令')
    expect(html).toContain('npm test')
    expect(html).toContain('写入文件')
    expect(html).toContain('report.md')
    // 单步细节要再点一下才出现，展开外层列表时不把所有输出铺出来。
    expect(html).not.toContain('调用参数')
    expect(html).not.toContain('all tests passed')
    expect(html).not.toContain('路径在工作区外')
    // 底部状态行兼作收起入口。
    expect(html).toContain('tool-timeline-foot')
    expect(html).toContain('已完成 · 2 步')
  })

  it('shows arguments, output or error only for an opened step', () => {
    const ok = renderToStaticMarkup(
      createElement(ToolStepRow, { step: tools[0], defaultOpen: true })
    )
    expect(ok).toContain('调用参数')
    expect(ok).toContain('npm test')
    expect(ok).toContain('输出')
    expect(ok).toContain('all tests passed')

    const failed = renderToStaticMarkup(
      createElement(ToolStepRow, { step: tools[1], defaultOpen: true })
    )
    expect(failed).toContain('错误')
    expect(failed).toContain('路径在工作区外')
  })

  it('marks a running process in the header and bottom status', () => {
    const html = renderToStaticMarkup(
      createElement(AgentToolTimeline, {
        tools: [{ ...tools[0], pending: true, ok: undefined, output: undefined }],
        pending: true,
        defaultOpen: true,
        startedAt: Date.now() - 12_000
      })
    )
    expect(html).toContain('正在执行')
    expect(html).toContain('收起')
  })

  it('builds a single-line preview and formats elapsed time', () => {
    expect(toolStepPreview({ name: 'shell', args: { command: 'echo 1\n echo 2' } })).toBe(
      'echo 1 echo 2'
    )
    expect(toolStepPreview({ name: 'fs_write', args: { path: 'out/a.md', content: 'x' } })).toBe(
      'out/a.md'
    )
    expect(toolStepPreview({ name: 'finish', output: '第一行\n第二行' })).toBe('第一行')
    expect(formatElapsed(12_000)).toBe('12 秒')
    expect(formatElapsed(152_000)).toBe('2 分 32 秒')
    expect(formatElapsed(3_720_000)).toBe('1 小时 2 分')
  })
})
