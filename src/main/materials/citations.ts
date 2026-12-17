import type { MaterialCitation, MaterialSource } from '../../shared/agent'

export interface CitationSeed {
  materialId: string
  snapshotId: string
  title: string
  source: MaterialSource
  chunkId?: string
  heading?: string
  headingPath?: string[]
  charStart?: number
  charEnd?: number
  excerpt: string
  snapshotCreatedAt?: number
  checkedAt?: number
}

function keyOf(input: {
  materialId: string
  snapshotId: string
  chunkId?: string
}): string {
  return `${input.materialId}|${input.snapshotId}|${input.chunkId ?? ''}`
}

/**
 * 任务内引用登记表：M1、M2……稳定分配，不随上下文压缩或任务恢复丢失。
 * 引用只来自工具实际返回过的资料片段，不能由模型凭空生成快照/位置。
 */
export class MaterialCitationRegistry {
  private citations = new Map<string, MaterialCitation>()
  private byKey = new Map<string, string>()
  private next = 1

  restore(list: MaterialCitation[] | undefined): void {
    if (!Array.isArray(list)) return
    for (const c of list) {
      if (!c || typeof c.ref !== 'string' || !/^M\d+$/.test(c.ref)) continue
      const key = keyOf(c)
      if (this.citations.has(c.ref) || this.byKey.has(key)) continue
      this.citations.set(c.ref, { ...c })
      this.byKey.set(key, c.ref)
      this.next = Math.max(this.next, Number(c.ref.slice(1)) + 1)
    }
  }

  list(): MaterialCitation[] {
    return [...this.citations.values()].sort(
      (a, b) => Number(a.ref.slice(1)) - Number(b.ref.slice(1))
    )
  }

  register(seed: CitationSeed): MaterialCitation {
    const key = keyOf(seed)
    const existing = this.byKey.get(key)
    if (existing) {
      const hit = this.citations.get(existing)
      if (hit) return hit
    }
    const ref = `M${this.next++}`
    const citation: MaterialCitation = {
      ref,
      materialId: seed.materialId,
      snapshotId: seed.snapshotId,
      title: seed.title,
      source: seed.source,
      ...(seed.chunkId ? { chunkId: seed.chunkId } : {}),
      ...(seed.heading ? { heading: seed.heading } : {}),
      ...(seed.headingPath?.length ? { headingPath: seed.headingPath } : {}),
      ...(seed.charStart !== undefined ? { charStart: seed.charStart } : {}),
      ...(seed.charEnd !== undefined ? { charEnd: seed.charEnd } : {}),
      excerpt: seed.excerpt.slice(0, 4000),
      checkedAt: seed.checkedAt ?? Date.now(),
      ...(seed.snapshotCreatedAt ? { snapshotCreatedAt: seed.snapshotCreatedAt } : {})
    }
    this.citations.set(ref, citation)
    this.byKey.set(key, ref)
    return citation
  }

  resolve(ref: string | undefined): MaterialCitation | undefined {
    if (!ref) return undefined
    return this.citations.get(ref.trim())
  }

  /** 从回答文本里提取 [资料 M1] / [M1] 引用标识，按出现顺序去重。 */
  refsIn(text: string): string[] {
    const refs: string[] = []
    const seen = new Set<string>()
    const patterns = [/\[资料\s*[:：]?\s*(M\d+)\]/g, /\[(M\d+)\]/g]
    for (const pattern of patterns) {
      for (const m of text.matchAll(pattern)) {
        const ref = m[1]
        if (!ref || seen.has(ref)) continue
        seen.add(ref)
        refs.push(ref)
      }
    }
    return refs
  }

  referencedIn(text: string): MaterialCitation[] {
    return this.refsIn(text)
      .map((ref) => this.citations.get(ref))
      .filter((c): c is MaterialCitation => Boolean(c))
  }

  invalidRefsIn(text: string): string[] {
    return this.refsIn(text).filter((ref) => !this.citations.has(ref))
  }
}
