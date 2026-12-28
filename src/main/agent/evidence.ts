import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { dataPath } from '../store'
import type { EvidenceSummary } from '../../shared/agent'

export interface EvidenceInput {
  taskId: string
  app?: string
  title?: string
  desktopKey?: string
  token?: string
  treeText: string
  nodes?: unknown[]
  map?: unknown
  dataUrl?: string
  round?: number
}

export interface EvidenceRecord {
  id: string
  taskId: string
  createdAt: number
  app?: string
  title?: string
  desktopKey?: string
  token?: string
  treeText: string
  nodes?: unknown[]
  map?: unknown
  round?: number
  hasImage: boolean
  imageMime?: string
  imageFile?: string
}

export interface EvidenceRead {
  ok: boolean
  record?: EvidenceRecord
  image?: string
  error?: string
}

const IMAGE_RE = /^data:(image\/(?:png|jpeg|jpg|webp));base64,([A-Za-z0-9+/=]+)$/i
const SAFE_SEGMENT = /^[A-Za-z0-9_.-]+$/
const MAX_TEXT_CHARS = 4_000_000
const MAX_IMAGE_BYTES = 20 * 1024 * 1024

function safeSegment(value: string): string {
  return SAFE_SEGMENT.test(value) ? value : value.replace(/[^A-Za-z0-9_.-]/g, '_')
}

function extensionForMime(mime: string): string {
  if (mime === 'image/jpeg' || mime === 'image/jpg') return 'jpg'
  if (mime === 'image/webp') return 'webp'
  return 'png'
}

function parseImage(dataUrl?: string): { mime: string; bytes: Buffer; ext: string } | null {
  if (!dataUrl) return null
  const m = IMAGE_RE.exec(dataUrl)
  if (!m) return null
  const mime = m[1].toLowerCase() === 'image/jpg' ? 'image/jpeg' : m[1].toLowerCase()
  const bytes = Buffer.from(m[2], 'base64')
  if (!bytes.length || bytes.length > MAX_IMAGE_BYTES) return null
  return { mime, bytes, ext: extensionForMime(mime) }
}

export class EvidenceStore {
  private root(): string {
    return dataPath('evidence')
  }

  private artifactRoot(): string {
    return dataPath('artifacts')
  }

  private taskDir(taskId: string): string {
    return path.join(this.root(), safeSegment(taskId))
  }

  private artifactDir(taskId: string): string {
    return path.join(this.artifactRoot(), safeSegment(taskId))
  }

  private ensureDir(dir: string): void {
    try {
      fs.mkdirSync(dir, { recursive: true, mode: 0o700 })
    } catch {
      /* callers treat write failures as non-fatal */
    }
  }

  recordObservation(input: EvidenceInput): EvidenceRecord {
    const id = `ev_${Date.now().toString(36)}_${crypto.randomBytes(4).toString('hex')}`
    const dir = this.taskDir(input.taskId)
    this.ensureDir(dir)
    const image = parseImage(input.dataUrl)
    const record: EvidenceRecord = {
      id,
      taskId: input.taskId,
      createdAt: Date.now(),
      app: input.app,
      title: input.title,
      desktopKey: input.desktopKey,
      token: input.token,
      treeText: (input.treeText ?? '').slice(0, MAX_TEXT_CHARS),
      nodes: input.nodes,
      map: input.map,
      round: input.round,
      hasImage: Boolean(image),
      imageFile: image ? `${id}.${image.ext}` : undefined,
      imageMime: image?.mime
    }
    try {
      if (image) {
        fs.writeFileSync(path.join(dir, `${id}.${image.ext}`), image.bytes, { mode: 0o600 })
      }
      fs.writeFileSync(path.join(dir, `${id}.json`), JSON.stringify(record), {
        encoding: 'utf8',
        mode: 0o600
      })
    } catch {
      /* evidence is best effort; never break observation for disk errors */
    }
    return record
  }

  readObservation(taskId: string, evidenceId: string): EvidenceRead {
    if (!SAFE_SEGMENT.test(evidenceId)) return { ok: false, error: '证据 id 不合法' }
    const dir = this.taskDir(taskId)
    const file = path.join(dir, `${safeSegment(evidenceId)}.json`)
    try {
      const record = JSON.parse(fs.readFileSync(file, 'utf8')) as EvidenceRecord
      if (!record || record.taskId !== taskId) return { ok: false, error: '证据不存在' }
      let image: string | undefined
      if (record.hasImage && record.imageFile && record.imageMime) {
        const bytes = fs.readFileSync(path.join(dir, record.imageFile))
        image = `data:${record.imageMime};base64,${bytes.toString('base64')}`
      }
      return { ok: true, record, image }
    } catch {
      return { ok: false, error: '证据不存在或已清理' }
    }
  }

  /** 列出一个任务保存过的观察证据（不读取图片内容），供视觉历史浏览器选择。 */
  listObservations(taskId: string, limit = 200): EvidenceSummary[] {
    const dir = this.taskDir(taskId)
    try {
      const items: EvidenceSummary[] = []
      for (const file of fs.readdirSync(dir)) {
        if (!file.endsWith('.json')) continue
        try {
          const record = JSON.parse(fs.readFileSync(path.join(dir, file), 'utf8')) as EvidenceRecord
          if (!record?.id || record.taskId !== taskId) continue
          items.push({
            id: record.id,
            taskId: record.taskId,
            createdAt: record.createdAt,
            ...(record.app ? { app: record.app } : {}),
            ...(record.title ? { title: record.title } : {}),
            ...(record.round !== undefined ? { round: record.round } : {}),
            hasImage: Boolean(record.hasImage),
            treePreview: (record.treeText ?? '').replace(/\s+/g, ' ').slice(0, 180)
          })
        } catch {
          /* ignore broken evidence */
        }
      }
      return items
        .sort(
          (a, b) =>
            b.createdAt - a.createdAt ||
            (b.round ?? 0) - (a.round ?? 0) ||
            b.id.localeCompare(a.id)
        )
        .slice(0, Math.max(1, limit))
    } catch {
      return []
    }
  }

  /** 把超长工具输出保存为任务 artifact，返回给模型的安全摘要。 */
  spillOutput(taskId: string, callId: string, toolName: string, text: string, maxChars: number): {
    content: string
    artifactId: string
  } {
    const artifactId = `art_${crypto
      .createHash('sha1')
      .update(`${taskId}:${callId}:${toolName}`)
      .digest('hex')
      .slice(0, 14)}`
    const dir = this.artifactDir(taskId)
    this.ensureDir(dir)
    try {
      fs.writeFileSync(path.join(dir, `${artifactId}.txt`), text.slice(0, MAX_TEXT_CHARS), {
        encoding: 'utf8',
        mode: 0o600
      })
    } catch {
      return { content: `${text.slice(0, maxChars)}\n…（结果过长，且完整输出落盘失败）`, artifactId }
    }
    const head = Math.max(200, Math.floor(maxChars * 0.6))
    const tail = Math.max(200, Math.floor(maxChars * 0.4))
    const removed = Math.max(0, text.length - head - tail)
    return {
      artifactId,
      content: [
        text.slice(0, head),
        `\n…（中间省略约 ${removed} 字，完整输出已保存为 artifact ${artifactId}，可用 read_artifact 继续读取）\n`,
        text.slice(-tail)
      ].join('')
    }
  }

  readArtifact(
    taskId: string,
    artifactId: string,
    offset = 0,
    maxChars = 8000
  ): { ok: boolean; content: string; error?: string; nextOffset?: number; totalChars?: number } {
    if (!SAFE_SEGMENT.test(artifactId)) return { ok: false, content: '', error: 'artifact id 不合法' }
    const file = path.join(this.artifactDir(taskId), `${artifactId}.txt`)
    try {
      const text = fs.readFileSync(file, 'utf8')
      const start = Math.max(0, Math.min(Number.isFinite(offset) ? Math.floor(offset) : 0, text.length))
      const size = Math.max(1, Math.min(20_000, Number.isFinite(maxChars) ? Math.floor(maxChars) : 8000))
      const end = Math.min(text.length, start + size)
      return {
        ok: true,
        content: text.slice(start, end),
        nextOffset: end < text.length ? end : undefined,
        totalChars: text.length
      }
    } catch {
      return { ok: false, content: '', error: 'artifact 不存在或已清理' }
    }
  }

  /**
   * 保留期清理：默认只清理超过 7 天的任务证据，避免截图无限累积。
   * 非正数的保留期表示永久保存，不执行清理。
   * 任务本身、运行轨迹和用户文件不受影响。
   */
  prune(maxAgeMs = 7 * 24 * 60 * 60 * 1000): void {
    if (!Number.isFinite(maxAgeMs) || maxAgeMs <= 0) return
    const cutoff = Date.now() - maxAgeMs
    for (const dir of [this.root(), this.artifactRoot()]) {
      try {
        for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
          if (!entry.isDirectory()) continue
          const taskDir = path.join(dir, entry.name)
          const files = fs.readdirSync(taskDir)
          let newest = 0
          for (const f of files) {
            try {
              newest = Math.max(newest, fs.statSync(path.join(taskDir, f)).mtimeMs)
            } catch {
              /* ignore */
            }
          }
          if (newest && newest < cutoff) fs.rmSync(taskDir, { recursive: true, force: true })
        }
      } catch {
        /* best effort */
      }
    }
  }

  /** 用户主动清空所有任务的视觉证据与工具输出 artifact。 */
  clearAll(): void {
    for (const dir of [this.root(), this.artifactRoot()]) {
      try {
        if (fs.existsSync(dir)) fs.rmSync(dir, { recursive: true, force: true })
      } catch {
        /* best effort */
      }
    }
  }
}

export const evidenceStore = new EvidenceStore()
