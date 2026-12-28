import crypto from 'node:crypto'
import type {
  MemoryKind,
  MemoryRecord,
  MemoryScope,
  MemorySearchOpts
} from '../../../vendor/zhiliao-core/src/types'
import type { MemoryCandidate, MemoryShare, MemoryVersion } from '../../shared/agent'
import { MAIN_AGENT_ID } from '../../shared/agents'
import {
  indexMemoryFts,
  listStateEvents,
  logStateEvent,
  removeMemoryFts,
  stateDb,
  withStateTransaction
} from '../state/db'
import { Bm25Index, sensitiveHit, tokenize } from '../../../vendor/zhiliao-core/src/memory'

export { Bm25Index, sensitiveHit, tokenize }

export interface MemoryPrincipal {
  agentId: string
  sessionId?: string
  taskId?: string
  parentTaskId?: string
  kind?: 'agent' | 'user' | 'admin'
  source?: string
  /** 子智能体：写入先进入候选，确认后才成为长期记忆。 */
  stagedWrites?: boolean
}

export interface MemoryWriteInput {
  kind: MemoryKind
  content: string
  tags?: string[]
  scope?: MemoryScope
  scopeKey?: string
  importance?: number
  confidence?: number
  source?: MemoryRecord['source']
  sourceTaskId?: string
  expiresAt?: number
  pinned?: boolean
}

export interface LegacyMemoryWriteInput extends MemoryWriteInput {
  agentId?: string
}

export interface MemoryWriteResult {
  ok: boolean
  record?: MemoryRecord
  merged?: boolean
  candidate?: MemoryCandidate
  candidateId?: string
  error?: string
}

export interface MemoryReadResult {
  ok: boolean
  record?: MemoryRecord
  shared?: boolean
  error?: string
}

export interface MemoryIdentity {
  agentId: string
  id: string
  version?: number
}

export function memoryRef(agentId: string, id: string, version: number): string {
  return `mem://${encodeURIComponent(agentId)}/${id}@${version}`
}

export function parseMemoryRef(ref: string): MemoryIdentity | null {
  const match = /^mem:\/\/([^/]+)\/([^@]+?)(?:@(\d+))?$/.exec(ref.trim())
  if (!match) return null
  try {
    return {
      agentId: decodeURIComponent(match[1]),
      id: match[2],
      ...(match[3] ? { version: Number(match[3]) } : {})
    }
  } catch {
    return null
  }
}

interface MemoryRow {
  id: string
  agent_id: string
  kind: string
  scope: string
  scope_key: string | null
  content: string
  tags: string
  importance: number
  confidence: number
  source: string
  source_task_id: string | null
  created_at: number
  updated_at: number
  last_used_at: number | null
  use_count: number
  expires_at: number | null
  pinned: number
  version: number
}

interface SharedRow extends MemoryRow {
  share_id: string
  share_owner: string
  share_access: string
}

interface CandidateRow {
  id: string
  agent_id: string
  kind: string
  scope: string
  scope_key: string | null
  content: string
  tags: string
  importance: number
  confidence: number
  source: string
  source_task_id: string | null
  parent_task_id: string | null
  created_at: number
  status: string
  decided_at: number | null
  decided_by: string | null
  accepted_record_id: string | null
  decision_note: string | null
  action: string
  target_memory_id: string | null
}

interface ShareRow {
  id: string
  memory_id: string
  owner_agent_id: string
  grantee_agent_id: string
  access: string
  note: string | null
  created_at: number
  created_by: string | null
  expires_at: number | null
  revoked_at: number | null
  revoked_by: string | null
  memory_content?: string
  memory_kind?: string
  memory_version?: number
}

const MAX_CONTENT = 1000

function tagsOf(value: string): string[] {
  try {
    const parsed = JSON.parse(value) as unknown
    return Array.isArray(parsed) ? parsed.map(String).slice(0, 12) : []
  } catch {
    return []
  }
}

function rowToRecord(row: MemoryRow): MemoryRecord {
  const version = Number(row.version) || 1
  return {
    id: row.id,
    agentId: row.agent_id,
    kind: row.kind === 'episodic' ? 'episodic' : 'profile',
    scope: row.scope === 'app' || row.scope === 'project' ? row.scope : 'global',
    scopeKey: row.scope_key ?? undefined,
    content: row.content,
    tags: tagsOf(row.tags),
    importance: Number(row.importance),
    confidence: Number(row.confidence),
    source: row.source === 'user' || row.source === 'imported' ? row.source : 'agent',
    sourceTaskId: row.source_task_id ?? undefined,
    createdAt: Number(row.created_at),
    updatedAt: Number(row.updated_at),
    lastUsedAt: row.last_used_at == null ? undefined : Number(row.last_used_at),
    useCount: Number(row.use_count),
    expiresAt: row.expires_at == null ? undefined : Number(row.expires_at),
    pinned: Number(row.pinned) === 1,
    version,
    ref: memoryRef(row.agent_id, row.id, version)
  }
}

function rowToCandidate(row: CandidateRow): MemoryCandidate {
  return {
    id: row.id,
    agentId: row.agent_id,
    kind: row.kind === 'episodic' ? 'episodic' : 'profile',
    scope: row.scope === 'app' || row.scope === 'project' ? row.scope : 'global',
    scopeKey: row.scope_key ?? undefined,
    content: row.content,
    tags: tagsOf(row.tags),
    importance: Number(row.importance),
    confidence: Number(row.confidence),
    source: row.source,
    sourceTaskId: row.source_task_id ?? undefined,
    parentTaskId: row.parent_task_id ?? undefined,
    createdAt: Number(row.created_at),
    status: row.status === 'accepted' || row.status === 'dismissed' ? row.status : 'pending',
    decidedAt: row.decided_at == null ? undefined : Number(row.decided_at),
    decidedBy: row.decided_by ?? undefined,
    acceptedRecordId: row.accepted_record_id ?? undefined,
    decisionNote: row.decision_note ?? undefined,
    action: row.action === 'merge' || row.action === 'forget' ? row.action : 'add',
    targetMemoryId: row.target_memory_id ?? undefined
  }
}

function rowToShare(row: ShareRow, now = Date.now()): MemoryShare {
  const active = row.revoked_at == null && (row.expires_at == null || Number(row.expires_at) > now)
  return {
    id: row.id,
    memoryId: row.memory_id,
    ownerAgentId: row.owner_agent_id,
    granteeAgentId: row.grantee_agent_id,
    access: 'read',
    note: row.note ?? undefined,
    createdAt: Number(row.created_at),
    createdBy: row.created_by ?? undefined,
    expiresAt: row.expires_at == null ? undefined : Number(row.expires_at),
    revokedAt: row.revoked_at == null ? undefined : Number(row.revoked_at),
    revokedBy: row.revoked_by ?? undefined,
    memoryContent: row.memory_content,
    memoryKind: row.memory_kind === 'episodic' ? 'episodic' : row.memory_kind ? 'profile' : undefined,
    memoryVersion: row.memory_version == null ? undefined : Number(row.memory_version),
    active
  }
}

function jaccard(a: Set<string>, b: Set<string>): number {
  if (!a.size || !b.size) return 0
  let inter = 0
  for (const x of a) if (b.has(x)) inter++
  return inter / (a.size + b.size - inter)
}

function isAdmin(principal: MemoryPrincipal): boolean {
  return principal.kind === 'user' || principal.kind === 'admin'
}

function validKind(value: unknown): MemoryKind {
  return value === 'episodic' ? 'episodic' : 'profile'
}

function validScope(value: unknown): MemoryScope {
  return value === 'app' || value === 'project' ? value : 'global'
}

export class MemoryManager {
  constructor(private readonly defaultAgentId = MAIN_AGENT_ID) {}

  principal(
    agentId?: string,
    extras: Partial<MemoryPrincipal> = {}
  ): MemoryPrincipal {
    return {
      agentId: (agentId ?? this.defaultAgentId).trim() || this.defaultAgentId,
      kind: 'agent',
      ...extras
    }
  }

  private rowsForAgent(agentId: string): MemoryRow[] {
    return stateDb()
      .prepare('SELECT * FROM memories WHERE agent_id = ?')
      .all(agentId) as unknown as MemoryRow[]
  }

  private rowById(id: string): MemoryRow | undefined {
    return stateDb().prepare('SELECT * FROM memories WHERE id = ?').get(id) as unknown as
      | MemoryRow
      | undefined
  }

  private sharedRowsFor(granteeAgentId: string): SharedRow[] {
    const now = Date.now()
    return stateDb()
      .prepare(
        `SELECT m.*, s.id AS share_id, s.owner_agent_id AS share_owner, s.access AS share_access
         FROM memory_shares s
         JOIN memories m ON m.id = s.memory_id AND m.agent_id = s.owner_agent_id
         WHERE s.grantee_agent_id = ?
           AND s.revoked_at IS NULL
           AND (s.expires_at IS NULL OR s.expires_at > ?)
         ORDER BY s.created_at ASC`
      )
      .all(granteeAgentId, now) as unknown as SharedRow[]
  }

  private activeShare(memoryId: string, granteeAgentId: string): ShareRow | undefined {
    return stateDb()
      .prepare(
        `SELECT * FROM memory_shares
         WHERE memory_id = ? AND grantee_agent_id = ? AND revoked_at IS NULL
           AND (expires_at IS NULL OR expires_at > ?)
         ORDER BY created_at DESC LIMIT 1`
      )
      .get(memoryId, granteeAgentId, Date.now()) as unknown as ShareRow | undefined
  }

  private ftsHits(query: string): Map<string, number> {
    const tokens = [...new Set(tokenize(query))].filter(Boolean).slice(0, 32)
    const hits = new Map<string, number>()
    if (!tokens.length) return hits
    const match = tokens.map((token) => `"${token.replace(/"/g, '""')}"`).join(' OR ')
    try {
      const rows = stateDb()
        .prepare(
          'SELECT memory_id, bm25(memory_fts) AS rank FROM memory_fts WHERE memory_fts MATCH ?'
        )
        .all(match) as unknown as Array<{ memory_id: string; rank: number }>
      for (const row of rows) hits.set(row.memory_id, Math.max(0, -Number(row.rank)))
    } catch {
      /* 查询语法异常时退化为空命中，不让一次检索影响任务 */
    }
    return hits
  }

  private scoreRows(
    rows: MemoryRow[],
    hits: Map<string, number>,
    query: string,
    opts: MemorySearchOpts,
    shared: Map<string, { owner: string; via: string }>
  ): MemoryRecord[] {
    const requested = opts.kinds?.filter(
      (k): k is MemoryKind => k === 'profile' || k === 'episodic'
    )
    const kinds = requested?.length ? requested : (['profile', 'episodic'] as MemoryKind[])
    const topK = Math.min(50, Math.max(1, Math.floor(opts.topK ?? 8) || 8))
    const now = Date.now()
    const maxHit = Math.max(1e-9, ...[...hits.values()])
    const qTokens = new Set(tokenize(query))
    const candidates: Array<{ record: MemoryRecord; score: number }> = []
    for (const row of rows) {
      const record = rowToRecord(row)
      if (!kinds.includes(record.kind)) continue
      if (!opts.includeExpired && record.expiresAt && record.expiresAt < now) continue
      if ((opts.minConfidence ?? 0.4) > record.confidence) continue
      if (opts.scope) {
        const scopeOk =
          record.scope === 'global' ||
          (record.scope === opts.scope.scope &&
            (!record.scopeKey || !opts.scope.scopeKey || record.scopeKey === opts.scope.scopeKey))
        if (!scopeOk) continue
      }
      const hit = hits.get(record.id) ?? 0
      // 只返回真正命中查询词的记录；置顶记忆即使没命中也可作为固定上下文出现。
      if (hit <= 0 && !record.pinned) continue
      const bm25 = hit / maxHit
      const recTokens = new Set(tokenize(`${record.content} ${record.tags.join(' ')}`))
      const tagScore = jaccard(qTokens, recTokens)
      const ageDays = Math.max(0, (now - record.updatedAt) / 86_400_000)
      const recency = 1 / (1 + ageDays / 30)
      const score =
        bm25 * 0.55 + tagScore * 0.15 + record.importance * 0.1 + recency * 0.1 + (record.pinned ? 0.1 : 0)
      if (score > 0.05 || record.pinned) {
        const info = shared.get(record.id)
        if (info) {
          record.sharedFrom = info.owner
          record.sharedVia = info.via
          record.sharedAccess = 'read'
        }
        candidates.push({ record, score })
      }
    }
    candidates.sort((a, b) => b.score - a.score)
    return candidates.slice(0, topK).map((item) => item.record)
  }

  private touch(records: MemoryRecord[]): void {
    if (!records.length) return
    withStateTransaction(() => {
      const update = stateDb().prepare(
        'UPDATE memories SET use_count = use_count + 1, last_used_at = ? WHERE id = ? AND agent_id = ?'
      )
      const now = Date.now()
      for (const record of records) {
        if (record.sharedFrom) continue
        update.run(now, record.id, record.agentId ?? this.defaultAgentId)
      }
    })
  }

  /* ----------------------------- 查询 ----------------------------- */

  /** 管理/旧调用入口：未指定 agentId 时返回全部身份的记录（用户设置页使用）。 */
  list(): MemoryRecord[] {
    const rows = stateDb().prepare('SELECT * FROM memories ORDER BY updated_at DESC').all() as unknown as MemoryRow[]
    return rows.map(rowToRecord)
  }

  listFor(principal: MemoryPrincipal): MemoryRecord[] {
    return this.rowsForAgent(principal.agentId)
      .map(rowToRecord)
      .sort((a, b) => b.updatedAt - a.updatedAt)
  }

  listByAgent(agentId: string): MemoryRecord[] {
    return this.listFor(this.principal(agentId))
  }

  get(id: string): MemoryRecord | null {
    const row = this.rowById(id)
    return row ? rowToRecord(row) : null
  }

  search(query: string, opts: MemorySearchOpts = {}): MemoryRecord[] {
    if (opts.agentId) return this.searchFor(this.principal(opts.agentId), query, opts)
    return this.searchAllAgents(query, opts)
  }

  private searchAllAgents(query: string, opts: MemorySearchOpts): MemoryRecord[] {
    const rows = stateDb().prepare('SELECT * FROM memories').all() as unknown as MemoryRow[]
    const hits = this.ftsHits(query)
    const records = this.scoreRows(rows, hits, query, opts, new Map())
    if (opts.touch) {
      withStateTransaction(() => {
        const update = stateDb().prepare(
          'UPDATE memories SET use_count = use_count + 1, last_used_at = ? WHERE id = ? AND agent_id = ?'
        )
        const now = Date.now()
        for (const record of records) update.run(now, record.id, record.agentId ?? this.defaultAgentId)
      })
    }
    return records
  }

  /** 运行时唯一检索入口：只看自己身份的记录 + 明确共享给自己且仍有效的活链接。 */
  searchFor(principal: MemoryPrincipal, query: string, opts: MemorySearchOpts = {}): MemoryRecord[] {
    const own = this.rowsForAgent(principal.agentId)
    const shared = new Map<string, { owner: string; via: string }>()
    const sharedRows = this.sharedRowsFor(principal.agentId)
    for (const row of sharedRows) {
      if (row.agent_id === principal.agentId) continue
      if (shared.has(row.id)) continue
      shared.set(row.id, { owner: row.share_owner, via: row.share_id })
    }
    const hits = this.ftsHits(query)
    // 自己的记录与共享记录都只有真正命中（或置顶）才出现。
    const rows = [...own, ...(sharedRows as unknown as MemoryRow[])]
    const seenRows = new Set<string>()
    const visibleRows = rows.filter((row) => {
      if (seenRows.has(row.id)) return false
      seenRows.add(row.id)
      return true
    })
    const final = this.scoreRows(visibleRows, hits, query, opts, shared)
    if (opts.touch) this.touch(final)
    logStateEvent({
      agentId: principal.agentId,
      taskId: principal.taskId,
      action: 'memory.search',
      target: principal.agentId,
      detail: {
        queryLength: query.length,
        results: final.length,
        shared: final.filter((r) => r.sharedFrom).length,
        sessionId: principal.sessionId
      }
    })
    return final
  }

  /** 固定核心记忆：置顶且未过期的少量记录，用于多轮之间保持稳定前缀。 */
  coreFor(principal: MemoryPrincipal, limit = 6): MemoryRecord[] {
    const now = Date.now()
    const rows = stateDb()
      .prepare(
        `SELECT * FROM memories
         WHERE agent_id = ? AND pinned = 1 AND (expires_at IS NULL OR expires_at > ?)
         ORDER BY id ASC LIMIT ?`
      )
      .all(principal.agentId, now, Math.max(0, Math.floor(limit))) as unknown as MemoryRow[]
    return rows.map(rowToRecord)
  }

  /** 记录一次上下文渲染的规模，供后续评估/调参；不记录正文。 */
  recordContext(
    principal: MemoryPrincipal,
    stats: { core: number; retrieved: number; shared: number; chars: number; estimatedTokens: number }
  ): void {
    logStateEvent({
      agentId: principal.agentId,
      taskId: principal.taskId,
      action: 'memory.context',
      target: principal.sessionId ?? principal.agentId,
      detail: { ...stats, sessionId: principal.sessionId }
    })
  }

  readFor(
    principal: MemoryPrincipal,
    input: { ref?: string; id?: string; version?: number }
  ): MemoryReadResult {
    const parsed = input.ref ? parseMemoryRef(input.ref) : null
    if (input.ref && !parsed) return { ok: false, error: '记忆引用格式不正确' }
    const id = input.id ?? parsed?.id
    if (!id) return { ok: false, error: '需要 id 或 ref' }
    const row = this.rowById(id)
    if (!row) return { ok: false, error: '记忆不存在或已删除' }
    const admin = isAdmin(principal)
    let shared: ShareRow | undefined
    if (row.agent_id !== principal.agentId && !admin) {
      shared = this.activeShare(row.id, principal.agentId)
      if (!shared) return { ok: false, error: '没有权限读取这条记忆（未共享、已撤销或已过期）' }
    }
    const requested = shared
      ? undefined
      : (input.version ?? (parsed?.version ?? undefined))
    let record: MemoryRecord
    if (requested && requested !== Number(row.version)) {
      const versionRow = stateDb()
        .prepare('SELECT snapshot FROM memory_versions WHERE memory_id = ? AND version = ?')
        .get(id, requested) as unknown as { snapshot?: string } | undefined
      if (!versionRow?.snapshot) return { ok: false, error: `版本 v${requested} 不存在或已删除` }
      try {
        record = JSON.parse(versionRow.snapshot) as MemoryRecord
        record.version = requested
        record.ref = memoryRef(row.agent_id, id, requested)
      } catch {
        return { ok: false, error: '历史版本数据损坏' }
      }
    } else {
      record = rowToRecord(row)
    }
    if (shared) {
      record.sharedFrom = row.agent_id
      record.sharedVia = shared.id
      record.sharedAccess = 'read'
    }
    logStateEvent({
      agentId: principal.agentId,
      taskId: principal.taskId,
      action: 'memory.read',
      target: record.ref ?? id,
      detail: {
        owner: row.agent_id,
        version: record.version,
        shared: Boolean(shared),
        sessionId: principal.sessionId
      }
    })
    return { ok: true, record, ...(shared ? { shared: true } : {}) }
  }

  /* ----------------------------- 写入 ----------------------------- */

  private prepareInput(input: MemoryWriteInput): {
    ok: boolean
    error?: string
    value?: {
      kind: MemoryKind
      scope: MemoryScope
      scopeKey?: string
      content: string
      tags: string[]
      importance: number
      confidence: number
      source: MemoryRecord['source']
      sourceTaskId?: string
      expiresAt?: number
      pinned?: boolean
    }
  } {
    const content = String(input.content ?? '').trim().slice(0, MAX_CONTENT)
    if (!content) return { ok: false, error: '记忆内容为空' }
    const hit = sensitiveHit(content)
    if (hit) return { ok: false, error: `这条包含敏感信息（${hit}），不能写入长期记忆` }
    const tags = (input.tags ?? []).map((t) => String(t).trim()).filter(Boolean).slice(0, 12)
    const scope = validScope(input.scope)
    const scopeKey = input.scopeKey?.trim() || undefined
    return {
      ok: true,
      value: {
        kind: validKind(input.kind),
        scope,
        ...(scopeKey ? { scopeKey } : {}),
        content,
        tags,
        importance: Math.min(1, Math.max(0, input.importance ?? 0.5)),
        confidence: Math.min(1, Math.max(0, input.confidence ?? 0.8)),
        source: input.source ?? 'agent',
        ...(input.sourceTaskId ? { sourceTaskId: input.sourceTaskId } : {}),
        ...(input.expiresAt ? { expiresAt: input.expiresAt } : {}),
        ...(input.pinned ? { pinned: true } : {})
      }
    }
  }

  /** 旧入口：保留给独立内核/现有测试/设置页的显式身份写入。 */
  write(input: LegacyMemoryWriteInput): MemoryWriteResult {
    const principal = this.principal(input.agentId)
    return this.writeFor(principal, input)
  }

  writeFor(principal: MemoryPrincipal, input: MemoryWriteInput): MemoryWriteResult {
    const prepared = this.prepareInput(input)
    if (!prepared.ok || !prepared.value) return { ok: false, error: prepared.error }
    const value = prepared.value

    if (principal.stagedWrites) return this.stageCandidate(principal, value)

    try {
      return withStateTransaction(() => {
        const existing = this.rowsForAgent(principal.agentId).filter(
          (row) =>
            row.kind === value.kind &&
            row.scope === value.scope &&
            (row.scope_key ?? '') === (value.scopeKey ?? '')
        )
        const newSet = new Set(tokenize(`${value.content} ${value.tags.join(' ')}`))
        const match = existing.find((row) => {
          const oldSet = new Set(tokenize(`${row.content} ${tagsOf(row.tags).join(' ')}`))
          return jaccard(newSet, oldSet) >= 0.85
        })
        if (match) {
          this.archiveVersion(match, principal, 'merge')
          const mergedTags = [...new Set([...tagsOf(match.tags), ...value.tags])].slice(0, 12)
          const nextVersion = Number(match.version) + 1
          const now = Date.now()
          stateDb()
            .prepare(
              `UPDATE memories
               SET content = ?, tags = ?, importance = ?, confidence = ?, updated_at = ?,
                   use_count = use_count + 1, version = ?
               WHERE id = ?`
            )
            .run(
              value.content,
              JSON.stringify(mergedTags),
              Math.max(Number(match.importance), value.importance),
              Math.max(Number(match.confidence), value.confidence),
              now,
              nextVersion,
              match.id
            )
          const nextRow = this.rowById(match.id)!
          indexMemoryFts(stateDb(), rowToRecord(nextRow), principal.agentId)
          logStateEvent(
            {
              agentId: principal.agentId,
              taskId: principal.taskId,
              action: 'memory.merge',
              target: memoryRef(principal.agentId, match.id, nextVersion),
              detail: { previousVersion: match.version, source: value.source }
            },
            stateDb()
          )
          return { ok: true, record: rowToRecord(nextRow), merged: true }
        }

        const now = Date.now()
        const id = `m_${crypto.randomBytes(4).toString('hex')}`
        const record: MemoryRecord = {
          id,
          agentId: principal.agentId,
          kind: value.kind,
          scope: value.scope,
          scopeKey: value.scopeKey,
          content: value.content,
          tags: value.tags,
          importance: value.importance,
          confidence: value.confidence,
          source: value.source,
          sourceTaskId: value.sourceTaskId ?? principal.taskId,
          createdAt: now,
          updatedAt: now,
          useCount: 0,
          expiresAt: value.expiresAt,
          pinned: value.pinned,
          version: 1
        }
        stateDb()
          .prepare(
            `INSERT INTO memories(
               id, agent_id, kind, scope, scope_key, content, tags, importance, confidence, source,
               source_task_id, created_at, updated_at, last_used_at, use_count, expires_at, pinned, version
             ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
          )
          .run(
            record.id,
            principal.agentId,
            record.kind,
            record.scope,
            record.scopeKey ?? null,
            record.content,
            JSON.stringify(record.tags),
            record.importance,
            record.confidence,
            record.source,
            record.sourceTaskId ?? null,
            record.createdAt,
            record.updatedAt,
            null,
            0,
            record.expiresAt ?? null,
            record.pinned ? 1 : 0,
            1
          )
        indexMemoryFts(stateDb(), record, principal.agentId)
        logStateEvent(
          {
            agentId: principal.agentId,
            taskId: principal.taskId,
            action: 'memory.write',
            target: memoryRef(principal.agentId, record.id, 1),
            detail: { kind: record.kind, source: record.source, sessionId: principal.sessionId }
          },
          stateDb()
        )
        return { ok: true, record: rowToRecord(this.rowById(record.id)!) }
      })
    } catch (error) {
      return { ok: false, error: error instanceof Error ? error.message : String(error) }
    }
  }

  private archiveVersion(row: MemoryRow, principal: MemoryPrincipal, reason: string): void {
    const snapshot = rowToRecord(row)
    stateDb()
      .prepare(
        `INSERT OR REPLACE INTO memory_versions(memory_id, version, snapshot, changed_by, task_id, reason, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        row.id,
        Number(row.version),
        JSON.stringify(snapshot),
        principal.agentId,
        principal.taskId ?? null,
        reason,
        Date.now()
      )
  }

  private stageCandidate(
    principal: MemoryPrincipal,
    value: {
      kind: MemoryKind
      scope: MemoryScope
      scopeKey?: string
      content: string
      tags: string[]
      importance: number
      confidence: number
      source: MemoryRecord['source']
      sourceTaskId?: string
      expiresAt?: number
      pinned?: boolean
    }
  ): MemoryWriteResult {
    try {
      return withStateTransaction(() => {
        const existing = stateDb()
          .prepare(
            `SELECT * FROM memory_candidates
             WHERE agent_id = ? AND status = 'pending' AND content = ?
               AND COALESCE(source_task_id, '') = COALESCE(?, '')
             ORDER BY created_at DESC LIMIT 1`
          )
          .get(principal.agentId, value.content, value.sourceTaskId ?? principal.taskId ?? null) as unknown as
          | CandidateRow
          | undefined
        if (existing) {
          return { ok: true, candidate: rowToCandidate(existing), candidateId: existing.id }
        }
        const id = `mc_${crypto.randomBytes(4).toString('hex')}`
        stateDb()
          .prepare(
            `INSERT INTO memory_candidates(
               id, agent_id, kind, scope, scope_key, content, tags, importance, confidence, source,
               source_task_id, parent_task_id, created_at, status, action, target_memory_id
             ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', 'add', NULL)`
          )
          .run(
            id,
            principal.agentId,
            value.kind,
            value.scope,
            value.scopeKey ?? null,
            value.content,
            JSON.stringify(value.tags),
            value.importance,
            value.confidence,
            value.source,
            value.sourceTaskId ?? principal.taskId ?? null,
            principal.parentTaskId ?? principal.taskId ?? null,
            Date.now()
          )
        // 每个身份只保留最近 300 条待确认候选，避免子智能体长期运行把候选表撑爆。
        stateDb()
          .prepare(
            `DELETE FROM memory_candidates
             WHERE agent_id = ? AND status = 'pending' AND id NOT IN (
               SELECT id FROM memory_candidates WHERE agent_id = ? AND status = 'pending'
               ORDER BY created_at DESC LIMIT 300
             )`
          )
          .run(principal.agentId, principal.agentId)
        logStateEvent(
          {
            agentId: principal.agentId,
            taskId: principal.taskId,
            action: 'memory.candidate',
            target: id,
            detail: { kind: value.kind, source: value.source, parentTaskId: principal.parentTaskId }
          },
          stateDb()
        )
        const row = stateDb().prepare('SELECT * FROM memory_candidates WHERE id = ?').get(id) as unknown as CandidateRow
        return { ok: true, candidate: rowToCandidate(row), candidateId: id }
      })
    } catch (error) {
      return { ok: false, error: error instanceof Error ? error.message : String(error) }
    }
  }

  update(id: string, patch: Partial<MemoryRecord>): MemoryRecord | null {
    const row = this.rowById(id)
    if (!row) return null
    const current = rowToRecord(row)
    const nextContent =
      typeof patch.content === 'string' ? patch.content.trim().slice(0, MAX_CONTENT) : current.content
    if (!nextContent) return null
    if (patch.content !== undefined) {
      const hit = sensitiveHit(nextContent)
      if (hit) return null
    }
    const nextTags = Array.isArray(patch.tags)
      ? patch.tags.map((tag) => String(tag).trim()).filter(Boolean).slice(0, 12)
      : current.tags
    const nextVersion = (current.version ?? 1) + 1
    const next: MemoryRecord = {
      ...current,
      content: nextContent,
      tags: [...new Set(nextTags)],
      scope: patch.scope ?? current.scope,
      scopeKey: patch.scopeKey ?? current.scopeKey,
      importance: patch.importance ?? current.importance,
      confidence: patch.confidence ?? current.confidence,
      source: patch.source ?? current.source,
      sourceTaskId: patch.sourceTaskId ?? current.sourceTaskId,
      expiresAt: patch.expiresAt ?? current.expiresAt,
      pinned: patch.pinned ?? current.pinned,
      version: nextVersion,
      updatedAt: Date.now()
    }
    return withStateTransaction(() => {
      this.archiveVersion(row, { agentId: row.agent_id, kind: 'admin' }, 'update')
      stateDb()
        .prepare(
          `UPDATE memories
           SET content = ?, tags = ?, scope = ?, scope_key = ?, importance = ?, confidence = ?,
               source = ?, source_task_id = ?, expires_at = ?, pinned = ?, updated_at = ?, version = ?
           WHERE id = ?`
        )
        .run(
          next.content,
          JSON.stringify(next.tags),
          next.scope,
          next.scopeKey ?? null,
          next.importance,
          next.confidence,
          next.source,
          next.sourceTaskId ?? null,
          next.expiresAt ?? null,
          next.pinned ? 1 : 0,
          next.updatedAt,
          nextVersion,
          id
        )
      indexMemoryFts(stateDb(), next, row.agent_id)
      logStateEvent({
        agentId: row.agent_id,
        action: 'memory.update',
        target: memoryRef(row.agent_id, id, next.version ?? 1),
        detail: { fromVersion: current.version }
      })
      return rowToRecord(this.rowById(id)!)
    })
  }

  /* ----------------------------- 删除 ----------------------------- */

  delete(id: string): boolean {
    const row = this.rowById(id)
    if (!row) return false
    return withStateTransaction(() => {
      removeMemoryFts(stateDb(), id)
      const result = stateDb().prepare('DELETE FROM memories WHERE id = ?').run(id)
      logStateEvent({
        agentId: row.agent_id,
        action: 'memory.delete',
        target: id,
        detail: { version: row.version }
      })
      return Number(result.changes) > 0
    })
  }

  /** 运行时删除入口：只能删自己身份名下的记录。 */
  deleteFor(principal: MemoryPrincipal, id: string): boolean {
    const row = this.rowById(id)
    if (!row) return false
    if (!isAdmin(principal) && row.agent_id !== principal.agentId) return false
    return this.delete(id)
  }

  forget(opts: { id?: string; query?: string; agentId?: string }): { removed: number } {
    if (opts.agentId) return this.forgetFor(this.principal(opts.agentId), { id: opts.id, query: opts.query })
    if (opts.id) return { removed: this.delete(opts.id) ? 1 : 0 }
    if (!opts.query) return { removed: 0 }
    const hits = this.search(opts.query, {
      topK: 20,
      minConfidence: 0,
      includeExpired: true
    })
    let removed = 0
    for (const record of hits) if (this.delete(record.id)) removed++
    return { removed }
  }

  forgetFor(principal: MemoryPrincipal, opts: { id?: string; query?: string }): { removed: number } {
    if (opts.id) {
      const row = this.rowById(opts.id)
      if (!row) return { removed: 0 }
      if (!isAdmin(principal) && row.agent_id !== principal.agentId) return { removed: 0 }
      return { removed: this.delete(row.id) ? 1 : 0 }
    }
    if (!opts.query) return { removed: 0 }
    const hits = this.searchFor(principal, opts.query, {
      topK: 20,
      minConfidence: 0,
      includeExpired: true
    }).filter((record) => record.agentId === principal.agentId || isAdmin(principal))
    let removed = 0
    for (const record of hits) if (this.delete(record.id)) removed++
    return { removed }
  }

  clear(): void {
    withStateTransaction(() => {
      stateDb().exec('DELETE FROM memory_fts')
      stateDb().exec('DELETE FROM memories')
      stateDb().exec('DELETE FROM memory_candidates')
    })
  }

  deleteByAgent(agentId: string): number {
    if (!agentId) return 0
    return withStateTransaction(() => {
      stateDb().prepare('DELETE FROM memory_fts WHERE agent_id = ?').run(agentId)
      const result = stateDb().prepare('DELETE FROM memories WHERE agent_id = ?').run(agentId)
      stateDb().prepare('DELETE FROM memory_candidates WHERE agent_id = ?').run(agentId)
      stateDb().prepare('DELETE FROM memory_shares WHERE owner_agent_id = ?').run(agentId)
      stateDb().prepare('DELETE FROM memory_shares WHERE grantee_agent_id = ?').run(agentId)
      logStateEvent({
        agentId,
        action: 'memory.deleteByAgent',
        target: agentId,
        detail: { removed: Number(result.changes) }
      })
      return Number(result.changes)
    })
  }

  /* ----------------------------- 共享活链接 ----------------------------- */

  shareFor(
    principal: MemoryPrincipal,
    input: { memoryId?: string; ref?: string; granteeAgentId: string; note?: string; expiresAt?: number }
  ): { ok: boolean; share?: MemoryShare; error?: string } {
    const parsed = input.ref ? parseMemoryRef(input.ref) : null
    const memoryId = input.memoryId ?? parsed?.id
    const grantee = input.granteeAgentId?.trim()
    if (!memoryId) return { ok: false, error: '需要记忆 id 或 ref' }
    if (!grantee) return { ok: false, error: '需要指定接收共享的智能体' }
    if (grantee === principal.agentId && !isAdmin(principal)) return { ok: false, error: '不能共享给自己' }
    const row = this.rowById(memoryId)
    if (!row) return { ok: false, error: '记忆不存在或已删除' }
    if (!isAdmin(principal) && row.agent_id !== principal.agentId) {
      return { ok: false, error: '只能共享自己名下的记忆' }
    }
    if (input.expiresAt !== undefined && input.expiresAt <= Date.now()) {
      return { ok: false, error: '共享过期时间必须晚于现在' }
    }
    const now = Date.now()
    return withStateTransaction(() => {
      const existing = stateDb()
        .prepare(
          `SELECT * FROM memory_shares
           WHERE memory_id = ? AND grantee_agent_id = ? AND revoked_at IS NULL
           ORDER BY created_at DESC LIMIT 1`
        )
        .get(memoryId, grantee) as unknown as ShareRow | undefined
      if (existing) {
        stateDb()
          .prepare('UPDATE memory_shares SET expires_at = ?, note = ? WHERE id = ?')
          .run(input.expiresAt ?? null, input.note ?? null, existing.id)
        logStateEvent({
          agentId: row.agent_id,
          taskId: principal.taskId,
          action: 'memory.share',
          target: existing.id,
          detail: { memoryId, granteeAgentId: grantee, renewed: true }
        })
        const refreshed = stateDb().prepare('SELECT * FROM memory_shares WHERE id = ?').get(existing.id) as unknown as ShareRow
        return { ok: true, share: rowToShare(refreshed, now) }
      }
      const id = `sh_${crypto.randomBytes(4).toString('hex')}`
      stateDb()
        .prepare(
          `INSERT INTO memory_shares(
             id, memory_id, owner_agent_id, grantee_agent_id, access, note, created_by, created_at, expires_at
           ) VALUES (?, ?, ?, ?, 'read', ?, ?, ?, ?)`
        )
        .run(
          id,
          memoryId,
          row.agent_id,
          grantee,
          input.note ?? null,
          principal.agentId,
          now,
          input.expiresAt ?? null
        )
      logStateEvent({
        agentId: row.agent_id,
        taskId: principal.taskId,
        action: 'memory.share',
        target: id,
        detail: { memoryId, granteeAgentId: grantee, expiresAt: input.expiresAt }
      })
      const created = stateDb().prepare('SELECT * FROM memory_shares WHERE id = ?').get(id) as unknown as ShareRow
      return { ok: true, share: rowToShare(created, now) }
    })
  }

  listShares(
    opts: { ownerAgentId?: string; granteeAgentId?: string; includeRevoked?: boolean } = {}
  ): MemoryShare[] {
    const where: string[] = []
    const params: Array<string | number> = []
    if (opts.ownerAgentId) {
      where.push('s.owner_agent_id = ?')
      params.push(opts.ownerAgentId)
    }
    if (opts.granteeAgentId) {
      where.push('s.grantee_agent_id = ?')
      params.push(opts.granteeAgentId)
    }
    if (!opts.includeRevoked) where.push('s.revoked_at IS NULL')
    const sql = `
      SELECT s.*, m.content AS memory_content, m.kind AS memory_kind, m.version AS memory_version
      FROM memory_shares s
      LEFT JOIN memories m ON m.id = s.memory_id
      ${where.length ? `WHERE ${where.join(' AND ')}` : ''}
      ORDER BY s.created_at DESC LIMIT 500
    `
    const rows = stateDb().prepare(sql).all(...params) as unknown as ShareRow[]
    return rows.map((row) => rowToShare(row))
  }

  revokeShareFor(
    principal: MemoryPrincipal,
    input: { shareId?: string; memoryId?: string; granteeAgentId?: string }
  ): { ok: boolean; error?: string } {
    const row = input.shareId
      ? (stateDb().prepare('SELECT * FROM memory_shares WHERE id = ?').get(input.shareId) as unknown as
          | ShareRow
          | undefined)
      : input.memoryId && input.granteeAgentId
        ? (stateDb()
            .prepare(
              `SELECT * FROM memory_shares
               WHERE memory_id = ? AND grantee_agent_id = ? AND revoked_at IS NULL
               ORDER BY created_at DESC LIMIT 1`
            )
            .get(input.memoryId, input.granteeAgentId) as unknown as ShareRow | undefined)
        : undefined
    if (!row) return { ok: false, error: '共享链接不存在或已撤销' }
    if (!isAdmin(principal) && row.owner_agent_id !== principal.agentId) {
      return { ok: false, error: '只有记忆所有者可以撤销共享' }
    }
    if (row.revoked_at != null) return { ok: true }
    stateDb()
      .prepare('UPDATE memory_shares SET revoked_at = ?, revoked_by = ? WHERE id = ?')
      .run(Date.now(), principal.agentId, row.id)
    logStateEvent({
      agentId: row.owner_agent_id,
      taskId: principal.taskId,
      action: 'memory.unshare',
      target: row.id,
      detail: { memoryId: row.memory_id, granteeAgentId: row.grantee_agent_id }
    })
    return { ok: true }
  }

  /* ----------------------------- 候选 ----------------------------- */

  listCandidates(
    opts: { agentId?: string; status?: 'pending' | 'accepted' | 'dismissed' | 'all' } = {}
  ): MemoryCandidate[] {
    const where: string[] = []
    const params: string[] = []
    if (opts.agentId) {
      where.push('agent_id = ?')
      params.push(opts.agentId)
    }
    if (opts.status && opts.status !== 'all') {
      where.push('status = ?')
      params.push(opts.status)
    }
    const rows = stateDb()
      .prepare(
        `SELECT * FROM memory_candidates ${where.length ? `WHERE ${where.join(' AND ')}` : ''}
         ORDER BY created_at DESC LIMIT 500`
      )
      .all(...params) as unknown as CandidateRow[]
    return rows.map(rowToCandidate)
  }

  acceptCandidate(id: string, actor = 'user'): { ok: boolean; record?: MemoryRecord; error?: string } {
    const row = stateDb().prepare('SELECT * FROM memory_candidates WHERE id = ?').get(id) as unknown as
      | CandidateRow
      | undefined
    if (!row) return { ok: false, error: '候选不存在' }
    if (row.status !== 'pending') return { ok: false, error: '候选已处理' }
    return withStateTransaction(() => {
      const candidate = rowToCandidate(row)
      if (candidate.action === 'forget') {
        if (!candidate.targetMemoryId) return { ok: false, error: '失效候选缺少目标记忆' }
        const target = this.rowById(candidate.targetMemoryId)
        if (!target || target.agent_id !== candidate.agentId) return { ok: false, error: '目标记忆不存在或已删除' }
        this.delete(target.id)
        stateDb()
          .prepare(
            `UPDATE memory_candidates
             SET status = 'accepted', decided_at = ?, decided_by = ?, accepted_record_id = ?
             WHERE id = ?`
          )
          .run(Date.now(), actor, target.id, id)
        logStateEvent({
          agentId: candidate.agentId,
          taskId: candidate.sourceTaskId,
          action: 'memory.candidate.accepted',
          target: target.id,
          detail: { candidateId: id, actor, action: 'forget' }
        })
        return { ok: true }
      }
      if (candidate.action === 'merge') {
        if (!candidate.targetMemoryId) return { ok: false, error: '合并候选缺少目标记忆' }
        const target = this.rowById(candidate.targetMemoryId)
        if (!target || target.agent_id !== candidate.agentId) return { ok: false, error: '目标记忆不存在或已删除' }
        const updated = this.update(target.id, {
          content: candidate.content,
          tags: candidate.tags,
          importance: candidate.importance,
          confidence: candidate.confidence
        })
        if (!updated) return { ok: false, error: '合并记忆失败' }
        stateDb()
          .prepare(
            `UPDATE memory_candidates
             SET status = 'accepted', decided_at = ?, decided_by = ?, accepted_record_id = ?
             WHERE id = ?`
          )
          .run(Date.now(), actor, target.id, id)
        logStateEvent({
          agentId: candidate.agentId,
          taskId: candidate.sourceTaskId,
          action: 'memory.candidate.accepted',
          target: updated.ref ?? target.id,
          detail: { candidateId: id, actor, action: 'merge' }
        })
        return { ok: true, record: updated }
      }
      const result = this.writeFor(this.principal(candidate.agentId), {
        kind: candidate.kind,
        content: candidate.content,
        tags: candidate.tags,
        scope: candidate.scope,
        scopeKey: candidate.scopeKey,
        importance: candidate.importance,
        confidence: candidate.confidence,
        source: 'agent',
        sourceTaskId: candidate.sourceTaskId
      })
      if (!result.ok) return { ok: false, error: result.error }
      stateDb()
        .prepare(
          `UPDATE memory_candidates
           SET status = 'accepted', decided_at = ?, decided_by = ?, accepted_record_id = ?
           WHERE id = ?`
        )
        .run(Date.now(), actor, result.record?.id ?? null, id)
      logStateEvent({
        agentId: candidate.agentId,
        taskId: candidate.sourceTaskId,
        action: 'memory.candidate.accepted',
        target: result.record?.ref ?? id,
        detail: { candidateId: id, actor }
      })
      return { ok: true, record: result.record }
    })
  }

  dismissCandidate(id: string, actor = 'user', note?: string): { ok: boolean; error?: string } {
    const row = stateDb().prepare('SELECT * FROM memory_candidates WHERE id = ?').get(id) as unknown as
      | CandidateRow
      | undefined
    if (!row) return { ok: false, error: '候选不存在' }
    if (row.status !== 'pending') return { ok: false, error: '候选已处理' }
    stateDb()
      .prepare(
        `UPDATE memory_candidates
         SET status = 'dismissed', decided_at = ?, decided_by = ?, decision_note = ?
         WHERE id = ?`
      )
      .run(Date.now(), actor, note ?? null, id)
    logStateEvent({
      agentId: row.agent_id,
      taskId: row.source_task_id ?? undefined,
      action: 'memory.candidate.dismissed',
      target: id,
      detail: { actor }
    })
    return { ok: true }
  }

  /**
   * 记忆整理：只生成合并/失效候选，不修改长期记忆。
   * - 过期记录 → forget 候选
   * - 同身份/同 kind/同 scope 的近重复记录 → merge 候选（保留更重要的那条）
   * 候选需要人工或主智能体在设置页/确认后才会应用。
   */
  proposeConsolidation(agentId?: string): { ok: boolean; created: number; error?: string } {
    try {
      const now = Date.now()
      const agentIds = agentId
        ? [agentId]
        : (stateDb().prepare('SELECT DISTINCT agent_id FROM memories').all() as unknown as Array<{
            agent_id: string
          }>).map((row) => row.agent_id)
      let created = 0
      return withStateTransaction(() => {
        for (const owner of agentIds) {
          const rows = this.rowsForAgent(owner)
          const pending = stateDb()
            .prepare(
              `SELECT action, target_memory_id FROM memory_candidates
               WHERE agent_id = ? AND status = 'pending' AND action IN ('merge', 'forget')`
            )
            .all(owner) as unknown as Array<{ action: string; target_memory_id: string | null }>
          const pendingKeys = new Set(pending.map((row) => `${row.action}:${row.target_memory_id ?? ''}`))
          const insert = stateDb().prepare(
            `INSERT INTO memory_candidates(
               id, agent_id, kind, scope, scope_key, content, tags, importance, confidence, source,
               source_task_id, parent_task_id, created_at, status, action, target_memory_id
             ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'consolidation', NULL, NULL, ?, 'pending', ?, ?)`
          )
          const addCandidate = (
            action: 'merge' | 'forget',
            target: MemoryRow,
            content: string,
            tags: string[],
            importance: number,
            confidence: number
          ): void => {
            if (pendingKeys.has(`${action}:${target.id}`)) return
            pendingKeys.add(`${action}:${target.id}`)
            const id = `mc_${crypto.randomBytes(4).toString('hex')}`
            insert.run(
              id,
              owner,
              target.kind,
              target.scope,
              target.scope_key,
              content.slice(0, MAX_CONTENT),
              JSON.stringify(tags),
              importance,
              confidence,
              now,
              action,
              target.id
            )
            created++
          }

          // 1) 过期记录：建议失效
          for (const row of rows) {
            if (row.expires_at != null && Number(row.expires_at) < now) {
              addCandidate('forget', row, row.content, tagsOf(row.tags), Number(row.importance), Number(row.confidence))
            }
          }

          // 2) 近重复记录：建议合并到更重要/使用更多的那条
          const buckets = new Map<string, MemoryRow[]>()
          for (const row of rows) {
            const key = `${row.kind}\u0000${row.scope}\u0000${row.scope_key ?? ''}`
            const list = buckets.get(key) ?? []
            list.push(row)
            buckets.set(key, list)
          }
          for (const list of buckets.values()) {
            if (list.length < 2) continue
            for (let i = 0; i < list.length; i++) {
              for (let j = i + 1; j < list.length; j++) {
                const a = list[i]
                const b = list[j]
                const aSet = new Set(tokenize(`${a.content} ${tagsOf(a.tags).join(' ')}`))
                const bSet = new Set(tokenize(`${b.content} ${tagsOf(b.tags).join(' ')}`))
                const similarity = jaccard(aSet, bSet)
                if (similarity < 0.7) continue
                const target =
                  Number(a.importance) > Number(b.importance)
                    ? a
                    : Number(b.importance) > Number(a.importance)
                      ? b
                      : Number(a.use_count) >= Number(b.use_count)
                        ? a
                        : b
                const longer = a.content.length >= b.content.length ? a.content : b.content
                const tags = [...new Set([...tagsOf(a.tags), ...tagsOf(b.tags)])].slice(0, 12)
                addCandidate(
                  'merge',
                  target,
                  longer,
                  tags,
                  Math.max(Number(a.importance), Number(b.importance)),
                  Math.max(Number(a.confidence), Number(b.confidence))
                )
              }
            }
          }
        }
        if (created > 0) {
          logStateEvent(
            {
              agentId: agentId ?? 'all',
              action: 'memory.consolidate.proposed',
              target: agentId ?? 'all',
              detail: { created }
            },
            stateDb()
          )
        }
        return { ok: true, created }
      })
    } catch (error) {
      return { ok: false, created: 0, error: error instanceof Error ? error.message : String(error) }
    }
  }

  /* ----------------------------- 版本 ----------------------------- */

  listVersions(principal: MemoryPrincipal, memoryId: string): { ok: boolean; versions?: MemoryVersion[]; error?: string } {
    const row = this.rowById(memoryId)
    if (!row) return { ok: false, error: '记忆不存在或已删除' }
    if (!isAdmin(principal) && row.agent_id !== principal.agentId) {
      return { ok: false, error: '只能查看自己记忆的历史版本' }
    }
    const current = rowToRecord(row)
    const versions: MemoryVersion[] = [
      {
        memoryId,
        version: current.version ?? 1,
        current: true,
        createdAt: current.updatedAt,
        content: current.content,
        tags: current.tags
      }
    ]
    const old = stateDb()
      .prepare(
        'SELECT version, snapshot, changed_by, task_id, reason, created_at FROM memory_versions WHERE memory_id = ? ORDER BY version DESC'
      )
      .all(memoryId) as unknown as Array<{
      version: number
      snapshot: string
      changed_by: string | null
      task_id: string | null
      reason: string | null
      created_at: number
    }>
    for (const row of old) {
      try {
        const snapshot = JSON.parse(row.snapshot) as MemoryRecord
        versions.push({
          memoryId,
          version: Number(row.version),
          current: false,
          ...(row.changed_by ? { changedBy: row.changed_by } : {}),
          ...(row.task_id ? { taskId: row.task_id } : {}),
          ...(row.reason ? { reason: row.reason } : {}),
          createdAt: Number(row.created_at),
          content: snapshot.content,
          tags: snapshot.tags ?? []
        })
      } catch {
        /* 忽略损坏的历史行 */
      }
    }
    return { ok: true, versions }
  }

  restoreVersion(
    principal: MemoryPrincipal,
    memoryId: string,
    version: number
  ): { ok: boolean; record?: MemoryRecord; error?: string } {
    const row = this.rowById(memoryId)
    if (!row) return { ok: false, error: '记忆不存在或已删除' }
    if (!isAdmin(principal) && row.agent_id !== principal.agentId) {
      return { ok: false, error: '只能恢复自己的记忆' }
    }
    const current = rowToRecord(row)
    if (Number(row.version) === version) return { ok: true, record: current }
    const versionRow = stateDb()
      .prepare('SELECT snapshot FROM memory_versions WHERE memory_id = ? AND version = ?')
      .get(memoryId, version) as unknown as { snapshot?: string } | undefined
    if (!versionRow?.snapshot) return { ok: false, error: '目标版本不存在或已删除' }
    let target: MemoryRecord
    try {
      target = JSON.parse(versionRow.snapshot) as MemoryRecord
    } catch {
      return { ok: false, error: '历史版本数据损坏' }
    }
    return withStateTransaction(() => {
      this.archiveVersion(row, principal, 'restore')
      const nextVersion = Number(row.version) + 1
      stateDb()
        .prepare(
          `UPDATE memories
           SET content = ?, tags = ?, scope = ?, scope_key = ?, importance = ?, confidence = ?,
               source = ?, source_task_id = ?, expires_at = ?, pinned = ?, updated_at = ?, version = ?
           WHERE id = ?`
        )
        .run(
          target.content,
          JSON.stringify(target.tags ?? []),
          target.scope ?? current.scope,
          target.scopeKey ?? null,
          target.importance ?? current.importance,
          target.confidence ?? current.confidence,
          target.source ?? current.source,
          target.sourceTaskId ?? null,
          target.expiresAt ?? null,
          target.pinned ? 1 : 0,
          Date.now(),
          nextVersion,
          memoryId
        )
      const nextRow = this.rowById(memoryId)!
      indexMemoryFts(stateDb(), rowToRecord(nextRow), row.agent_id)
      logStateEvent({
        agentId: row.agent_id,
        taskId: principal.taskId,
        action: 'memory.restore',
        target: memoryRef(row.agent_id, memoryId, nextVersion),
        detail: { fromVersion: version, previousVersion: row.version }
      })
      return { ok: true, record: rowToRecord(nextRow) }
    })
  }

  /* ----------------------------- 导出 / 导入 ----------------------------- */

  exportData(agentId?: string): {
    version: 1
    exportedAt: number
    memories: MemoryRecord[]
    events: ReturnType<typeof listStateEvents>
  } {
    const rows = agentId ? this.rowsForAgent(agentId) : (stateDb().prepare('SELECT * FROM memories').all() as unknown as MemoryRow[])
    return {
      version: 1,
      exportedAt: Date.now(),
      memories: rows.map(rowToRecord),
      events: listStateEvents({ ...(agentId ? { agentId } : {}), limit: 5000 })
    }
  }

  importData(
    input: unknown,
    targetAgentId?: string
  ): { ok: boolean; imported: number; merged: number; skipped: number; error?: string } {
    const payload = input && typeof input === 'object' && !Array.isArray(input)
      ? (input as { memories?: unknown }).memories
      : input
    if (!Array.isArray(payload)) return { ok: false, imported: 0, merged: 0, skipped: 0, error: '导入内容不是记忆数组' }
    let imported = 0
    let merged = 0
    let skipped = 0
    for (const raw of payload) {
      if (!raw || typeof raw !== 'object') {
        skipped++
        continue
      }
      const value = raw as Partial<MemoryRecord>
      if (typeof value.content !== 'string' || !value.content.trim()) {
        skipped++
        continue
      }
      const result = this.writeFor(this.principal(targetAgentId ?? value.agentId), {
        kind: value.kind === 'episodic' ? 'episodic' : 'profile',
        content: value.content,
        tags: Array.isArray(value.tags) ? value.tags.map(String) : [],
        scope: value.scope,
        scopeKey: value.scopeKey,
        importance: value.importance,
        confidence: value.confidence,
        source: 'imported',
        sourceTaskId: value.sourceTaskId,
        expiresAt: value.expiresAt,
        pinned: value.pinned
      })
      if (!result.ok) skipped++
      else if (result.merged) merged++
      else imported++
    }
    return { ok: true, imported, merged, skipped }
  }

  formatForPrompt(records: MemoryRecord[]): string {
    return records
      .map((r) => {
        const d = new Date(r.updatedAt)
        const date = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`
        const src = r.source === 'user' ? '用户' : r.source === 'agent' ? 'agent 观察' : '导入'
        const shared = r.sharedFrom ? `，共享自 ${r.sharedFrom}` : ''
        const ref = r.ref ?? memoryRef(r.agentId ?? this.defaultAgentId, r.id, r.version ?? 1)
        return `- [${ref}] ${r.content.slice(0, 120)}（来源：${src}，${date}${r.pinned ? '，置顶' : ''}${shared}）`
      })
      .join('\n')
  }
}

export const memoryManager = new MemoryManager()
