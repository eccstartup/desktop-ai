import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import type {
  AgentTask,
  TaskBrief,
  TaskReviewFinding,
  TaskReviewResult
} from '../../shared/agent'
import type { ModelMessage } from './model'
import { formatBriefForPrompt, shortHash } from './work-brief'
import { readTaskEvents } from './tasklog'
import { documentService } from '../documents'
import { expandPath } from './task-policy'

function targetOf(tool: string, args: Record<string, unknown>, workspaceRoot?: string): string | undefined {
  const raw =
    tool === 'shell'
      ? args['command']
      : tool === 'fs_move'
        ? `${args['from'] ?? ''} → ${args['to'] ?? ''}`
        : tool === 'document_edit'
          ? (args['output'] ?? args['path'])
          : (args['path'] ?? args['url'] ?? args['query'] ?? args['from'])
  if (typeof raw !== 'string' || !raw.trim()) return undefined
  if (tool === 'fs_read' || tool === 'fs_list' || tool === 'fs_write' || tool === 'fs_append' || tool === 'fs_delete' || tool === 'document_read' || tool === 'document_edit' || tool === 'document_create') {
    return expandPath(raw, workspaceRoot)
  }
  return raw.slice(0, 1000)
}

/**
 * 只从宿主任务日志构造读取/执行清单；不把执行者的模型思路交给复核者。
 * 每条记录都能回到 tool_intent / tool_result 事件。
 */
export function buildEvidenceManifest(
  taskId: string,
  workspaceRoot?: string,
  limit = 120
): TaskReviewResult['evidenceManifest'] {
  const events = readTaskEvents(taskId)
  const intents = new Map<string, { tool: string; args: Record<string, unknown>; risk?: string }>()
  const out: TaskReviewResult['evidenceManifest'] = []
  for (const event of events) {
    if (event.type === 'tool_intent' && typeof event['callId'] === 'string') {
      intents.set(event['callId'], {
        tool: String(event['tool'] ?? ''),
        args:
          event['args'] && typeof event['args'] === 'object'
            ? (event['args'] as Record<string, unknown>)
            : {},
        ...(typeof event['risk'] === 'string' ? { risk: event['risk'] } : {})
      })
    } else if (event.type === 'tool_result' && typeof event['callId'] === 'string') {
      const intent = intents.get(event['callId'])
      if (!intent) continue
      const target = targetOf(intent.tool, intent.args, workspaceRoot)
      out.push({
        tool: intent.tool,
        ...(target ? { target } : {}),
        ok: event['ok'] === true,
        ...(event['error'] ? { detail: String(event['error']).slice(0, 300) } : {})
      })
    }
  }
  return out.slice(-limit)
}

async function deliverableText(file: string): Promise<{ path: string; text?: string; note?: string }> {
  const ext = path.extname(file).toLowerCase()
  if (['.docx', '.xlsx', '.pptx', '.pdf'].includes(ext)) {
    const read = await documentService.read(file, { includeImages: false, maxChars: 8000, maxBlocks: 400 })
    if (!read.ok) return { path: file, note: read.error ?? '文稿结构读取失败' }
    const shape = read.document
      ? `${read.document.unit} 数 ${read.document.count}`
      : ''
    return {
      path: file,
      text: `[结构回读：${read.document?.format ?? ext}；${shape}]\n${(read.text ?? read.markdown ?? '').slice(0, 9000)}`
    }
  }
  try {
    const stat = fs.statSync(file)
    if (!stat.isFile()) return { path: file, note: '交付物不是普通文件' }
    if (stat.size > 2 * 1024 * 1024) return { path: file, note: `文件超过 2MB（${stat.size} 字节），只核对路径和大小` }
    const buf = fs.readFileSync(file)
    if (buf.subarray(0, 4096).includes(0)) return { path: file, note: '二进制文件，未放入只读复核上下文' }
    return { path: file, text: buf.toString('utf8').slice(0, 12_000) }
  } catch (err) {
    return { path: file, note: err instanceof Error ? err.message : String(err) }
  }
}

export async function buildReviewPacket(input: {
  task: AgentTask
  brief: TaskBrief
  summary: string
  workspaceRoot?: string
  priorReview?: TaskReviewResult
  rebuttal?: string
}): Promise<{
  messages: ModelMessage[]
  manifest: TaskReviewResult['evidenceManifest']
  digest: string
}> {
  const manifest = buildEvidenceManifest(input.task.id, input.workspaceRoot)
  const paths = new Set<string>()
  for (const d of input.brief.deliverables) {
    if (d.path && d.required) paths.add(expandPath(d.path, input.workspaceRoot))
  }
  for (const artifact of input.task.artifacts ?? []) {
    if (artifact) paths.add(expandPath(artifact, input.workspaceRoot))
  }
  const deliverables: Array<{ path: string; text?: string; note?: string }> = []
  for (const file of [...paths].slice(0, 12)) {
    deliverables.push(await deliverableText(file))
  }
  const digest = shortHash(JSON.stringify({ brief: input.brief, manifest, deliverables }))
  const system = [
    '# 独立只读复核（第二读者）',
    '你是独立复核者，不是执行者。你没有工具，不能改文件、运行命令、批准权限或替用户做最终决定。',
    '只根据下面提供的任务契约、交付物内容和宿主实际记录的读取/执行清单找反证、遗漏、冲突、错引、漏测试、无证据结论和范围扩大。',
    '不要接受执行者“已经完成”的说法作为证据；没有证据的结论要指出缺什么证据。不要对没有提供的材料做事实断言。',
    '严重问题用 blocking，提醒用 advisory。没有发现问题就返回空 findings，不要为了显得认真而编造问题。',
    '只输出一个 JSON 对象，不要 Markdown：{"findings":[{"severity":"blocking"|"advisory","claim":"问题","evidence":"你依据的材料或缺失项"}]}'
  ].join('\n')
  const parts: string[] = [
    formatBriefForPrompt(input.brief),
    `# 执行者声明的结论\n${input.summary.slice(0, 4000)}`,
    `# 宿主记录的读取/执行清单（${manifest.length} 条）\n${
      manifest.length
        ? manifest.map((m) => `- ${m.tool}${m.target ? ` ${m.target}` : ''} · ${m.ok ? '成功' : '失败'}${m.detail ? ` · ${m.detail}` : ''}`).join('\n')
        : '（没有记录到工具读取或执行）'
    }`,
    `# 交付物实际内容（${deliverables.length} 个）\n${
      deliverables.length
        ? deliverables
            .map((d) => `## ${d.path}\n${d.note ? `（${d.note}）` : (d.text ?? '（空文件或无可读文本）')}`)
            .join('\n\n')
        : '（没有指定可检查的交付物路径）'
    }`
  ]
  if (input.priorReview && input.rebuttal) {
    parts.push(
      `# 上一次复核发现（${input.priorReview.findings.length} 条）\n${input.priorReview.findings
        .map((f) => `- [${f.severity}] ${f.claim}${f.evidence ? `（依据：${f.evidence}）` : ''}`)
        .join('\n')}`
    )
    parts.push(`# 执行者一次答辩（用于核对，不足以自动推翻证据）\n${input.rebuttal.slice(0, 4000)}`)
  }
  return {
    messages: [
      { role: 'system', content: system },
      { role: 'user', content: parts.join('\n\n') }
    ],
    manifest,
    digest
  }
}

export function parseReviewOutput(raw: string): TaskReviewFinding[] {
  const cleaned = raw
    .replace(/```(?:json)?/gi, '')
    .replace(/```/g, '')
    .trim()
  const start = cleaned.indexOf('{')
  const end = cleaned.lastIndexOf('}')
  if (start < 0 || end <= start) throw new Error('复核没有返回 JSON 对象')
  const parsed = JSON.parse(cleaned.slice(start, end + 1)) as { findings?: unknown }
  if (!Array.isArray(parsed.findings)) throw new Error('复核 JSON 缺少 findings 数组')
  const findings: TaskReviewFinding[] = []
  for (const rawItem of parsed.findings.slice(0, 12)) {
    if (!rawItem || typeof rawItem !== 'object') continue
    const item = rawItem as Record<string, unknown>
    const claim = typeof item['claim'] === 'string' ? item['claim'].trim().slice(0, 1000) : ''
    if (!claim) continue
    findings.push({
      severity: item['severity'] === 'blocking' ? 'blocking' : 'advisory',
      claim,
      ...(typeof item['evidence'] === 'string' && item['evidence'].trim()
        ? { evidence: item['evidence'].trim().slice(0, 1000) }
        : {})
    })
  }
  return findings
}

export function reviewDigest(value: unknown): string {
  return crypto.createHash('sha256').update(JSON.stringify(value)).digest('hex').slice(0, 16)
}
