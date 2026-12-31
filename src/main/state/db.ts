import { app } from 'electron'
import fs from 'node:fs'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { MAIN_AGENT_ID } from '../../shared/agents'
import type { ChatSession } from '../../shared/types'
import type { MemoryKind, MemoryRecord, MemoryScope } from '../../../vendor/zhiliao-core/src/types'
import { tokenize } from '../../../vendor/zhiliao-core/src/memory'

/**
 * 智能体环境状态库。
 *
 * 只允许一个 SQLite 文件（state.sqlite）。身份隔离靠所有运行时访问都绑定
 * Principal，而不是靠调用方传 agentId；用户可见的管理入口可以读取全部身份。
 */

const SCHEMA_VERSION = 3

let database: DatabaseSync | null = null
let transactionDepth = 0

export function stateDir(): string {
  return app.getPath('userData')
}

export function stateDbPath(): string {
  const override = process.env['ZHILIAO_STATE_DB']
  return override && override.trim() ? override : path.join(stateDir(), 'state.sqlite')
}

const SCHEMA = `
CREATE TABLE IF NOT EXISTS state_meta (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS memories (
  id TEXT PRIMARY KEY,
  agent_id TEXT NOT NULL,
  kind TEXT NOT NULL,
  scope TEXT NOT NULL DEFAULT 'global',
  scope_key TEXT,
  content TEXT NOT NULL,
  tags TEXT NOT NULL DEFAULT '[]',
  importance REAL NOT NULL DEFAULT 0.5,
  confidence REAL NOT NULL DEFAULT 0.8,
  source TEXT NOT NULL DEFAULT 'agent',
  source_task_id TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  last_used_at INTEGER,
  use_count INTEGER NOT NULL DEFAULT 0,
  expires_at INTEGER,
  pinned INTEGER NOT NULL DEFAULT 0,
  version INTEGER NOT NULL DEFAULT 1
);
CREATE INDEX IF NOT EXISTS idx_memories_owner_kind ON memories(agent_id, kind);
CREATE INDEX IF NOT EXISTS idx_memories_updated ON memories(updated_at);

CREATE TABLE IF NOT EXISTS memory_versions (
  memory_id TEXT NOT NULL,
  version INTEGER NOT NULL,
  snapshot TEXT NOT NULL,
  changed_by TEXT,
  task_id TEXT,
  reason TEXT,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (memory_id, version),
  FOREIGN KEY (memory_id) REFERENCES memories(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS memory_shares (
  id TEXT PRIMARY KEY,
  memory_id TEXT NOT NULL,
  owner_agent_id TEXT NOT NULL,
  grantee_agent_id TEXT NOT NULL,
  access TEXT NOT NULL DEFAULT 'read',
  note TEXT,
  created_by TEXT,
  created_at INTEGER NOT NULL,
  expires_at INTEGER,
  revoked_at INTEGER,
  revoked_by TEXT,
  FOREIGN KEY (memory_id) REFERENCES memories(id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS idx_shares_grantee ON memory_shares(grantee_agent_id, revoked_at);
CREATE INDEX IF NOT EXISTS idx_shares_memory ON memory_shares(memory_id, revoked_at);

CREATE TABLE IF NOT EXISTS memory_candidates (
  id TEXT PRIMARY KEY,
  agent_id TEXT NOT NULL,
  kind TEXT NOT NULL,
  scope TEXT NOT NULL DEFAULT 'global',
  scope_key TEXT,
  content TEXT NOT NULL,
  tags TEXT NOT NULL DEFAULT '[]',
  importance REAL NOT NULL DEFAULT 0.5,
  confidence REAL NOT NULL DEFAULT 0.8,
  source TEXT NOT NULL DEFAULT 'agent',
  source_task_id TEXT,
  parent_task_id TEXT,
  created_at INTEGER NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending',
  decided_at INTEGER,
  decided_by TEXT,
  accepted_record_id TEXT,
  decision_note TEXT,
  action TEXT NOT NULL DEFAULT 'add',
  target_memory_id TEXT
);
CREATE INDEX IF NOT EXISTS idx_candidates_owner ON memory_candidates(agent_id, status);

CREATE TABLE IF NOT EXISTS sessions (
  agent_id TEXT NOT NULL,
  id TEXT NOT NULL,
  data TEXT NOT NULL,
  title TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (agent_id, id)
);
CREATE INDEX IF NOT EXISTS idx_sessions_owner_updated ON sessions(agent_id, updated_at);

CREATE TABLE IF NOT EXISTS pending_task_replies (
  agent_id TEXT NOT NULL,
  session_id TEXT NOT NULL,
  user_turn_id TEXT NOT NULL,
  task_id TEXT NOT NULL,
  answer TEXT NOT NULL,
  PRIMARY KEY (agent_id, task_id),
  FOREIGN KEY (agent_id, session_id) REFERENCES sessions(agent_id, id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS state_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  at INTEGER NOT NULL,
  agent_id TEXT NOT NULL,
  task_id TEXT,
  action TEXT NOT NULL,
  target TEXT,
  detail TEXT NOT NULL DEFAULT '{}'
);
CREATE INDEX IF NOT EXISTS idx_state_events_owner ON state_events(agent_id, at);
CREATE INDEX IF NOT EXISTS idx_state_events_task ON state_events(task_id, at);

CREATE VIRTUAL TABLE IF NOT EXISTS memory_fts USING fts5(
  memory_id UNINDEXED,
  agent_id UNINDEXED,
  kind UNINDEXED,
  tokens,
  tokenize = 'unicode61'
);
`

function configure(conn: DatabaseSync): void {
  conn.exec('PRAGMA journal_mode = WAL')
  conn.exec('PRAGMA synchronous = NORMAL')
  conn.exec('PRAGMA busy_timeout = 5000')
  conn.exec('PRAGMA foreign_keys = ON')
}

export function ensureStateSchema(conn: DatabaseSync): void {
  conn.exec(SCHEMA)
  // 旧版本已经创建过 memory_candidates 时补列；CREATE TABLE IF NOT EXISTS 不会改已有表。
  const candidateColumns = conn.prepare('PRAGMA table_info(memory_candidates)').all() as unknown as Array<{
    name: string
  }>
  if (!candidateColumns.some((column) => column.name === 'action')) {
    conn.exec("ALTER TABLE memory_candidates ADD COLUMN action TEXT NOT NULL DEFAULT 'add'")
  }
  if (!candidateColumns.some((column) => column.name === 'target_memory_id')) {
    conn.exec('ALTER TABLE memory_candidates ADD COLUMN target_memory_id TEXT')
  }
  metaSet(conn, 'schema_version', String(SCHEMA_VERSION))
}

export function stateDb(): DatabaseSync {
  if (database) return database
  const target = stateDbPath()
  fs.mkdirSync(path.dirname(target), { recursive: true })
  const conn = new DatabaseSync(target, { timeout: 5000 })
  configure(conn)
  ensureStateSchema(conn)
  const previous = database
  database = conn
  try {
    runLegacyMigrations(conn, stateDir())
  } catch (error) {
    database = previous
    try {
      conn.close()
    } catch {
      /* ignore */
    }
    throw error
  }
  return conn
}

/** 仅供测试或退出清理；正常流程保持单连接。 */
export function closeStateDb(): void {
  if (!database) return
  try {
    database.exec('PRAGMA wal_checkpoint(TRUNCATE)')
  } catch {
    /* ignore */
  }
  database.close()
  database = null
  transactionDepth = 0
}

export function metaGet(conn: DatabaseSync, key: string): string | null {
  const row = conn.prepare('SELECT value FROM state_meta WHERE key = ?').get(key) as
    | { value?: string }
    | undefined
  return row?.value ?? null
}

export function metaSet(conn: DatabaseSync, key: string, value: string): void {
  conn
    .prepare(
      'INSERT INTO state_meta(key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value'
    )
    .run(key, value)
}

export function withStateTransaction<T>(fn: () => T): T {
  const conn = stateDb()
  if (transactionDepth > 0) {
    const savepoint = `sp_${transactionDepth}`
    transactionDepth++
    conn.exec(`SAVEPOINT ${savepoint}`)
    try {
      const value = fn()
      conn.exec(`RELEASE ${savepoint}`)
      return value
    } catch (error) {
      conn.exec(`ROLLBACK TO ${savepoint}`)
      conn.exec(`RELEASE ${savepoint}`)
      throw error
    } finally {
      transactionDepth--
    }
  }
  transactionDepth++
  conn.exec('BEGIN IMMEDIATE')
  try {
    const value = fn()
    conn.exec('COMMIT')
    return value
  } catch (error) {
    conn.exec('ROLLBACK')
    throw error
  } finally {
    transactionDepth--
  }
}

function withTransactionOn<T>(conn: DatabaseSync, fn: () => T): T {
  conn.exec('BEGIN IMMEDIATE')
  try {
    const value = fn()
    conn.exec('COMMIT')
    return value
  } catch (error) {
    conn.exec('ROLLBACK')
    throw error
  }
}

function ftsTokens(record: Pick<MemoryRecord, 'content' | 'tags'>): string {
  return tokenize(`${record.content} ${record.tags.join(' ')}`).join(' ')
}

export function indexMemoryFts(
  conn: DatabaseSync,
  record: Pick<MemoryRecord, 'id' | 'agentId' | 'kind' | 'content' | 'tags'>,
  agentId: string
): void {
  conn.prepare('DELETE FROM memory_fts WHERE memory_id = ?').run(record.id)
  conn
    .prepare('INSERT INTO memory_fts(memory_id, agent_id, kind, tokens) VALUES (?, ?, ?, ?)')
    .run(record.id, agentId, record.kind, ftsTokens(record))
}

export function removeMemoryFts(conn: DatabaseSync, memoryId: string): void {
  conn.prepare('DELETE FROM memory_fts WHERE memory_id = ?').run(memoryId)
}

export interface StateEventInput {
  agentId: string
  taskId?: string
  action: string
  target?: string
  detail?: unknown
}

export function logStateEvent(input: StateEventInput, conn: DatabaseSync = stateDb()): void {
  try {
    conn
      .prepare(
        'INSERT INTO state_events(at, agent_id, task_id, action, target, detail) VALUES (?, ?, ?, ?, ?, ?)'
      )
      .run(
        Date.now(),
        input.agentId,
        input.taskId ?? null,
        input.action,
        input.target ?? null,
        JSON.stringify(input.detail ?? {})
      )
  } catch {
    /* 审计日志失败不影响主流程 */
  }
}

export interface StateEventRecord {
  id: number
  at: number
  agentId: string
  taskId?: string
  action: string
  target?: string
  detail: unknown
}

/** 供导出/离线分析使用；按时间正序返回最近的轨迹，正文不在事件里。 */
export function listStateEvents(opts: { agentId?: string; limit?: number } = {}): StateEventRecord[] {
  const limit = Math.min(50_000, Math.max(1, Math.floor(opts.limit ?? 5000)))
  const where = opts.agentId ? 'WHERE agent_id = ?' : ''
  const params = opts.agentId ? [opts.agentId, limit] : [limit]
  const rows = stateDb()
    .prepare(
      `SELECT id, at, agent_id, task_id, action, target, detail FROM state_events
       ${where} ORDER BY at DESC LIMIT ?`
    )
    .all(...params) as unknown as Array<{
    id: number
    at: number
    agent_id: string
    task_id: string | null
    action: string
    target: string | null
    detail: string
  }>
  return rows.reverse().map((row) => {
    let detail: unknown = {}
    try {
      detail = JSON.parse(row.detail)
    } catch {
      /* ignore */
    }
    return {
      id: Number(row.id),
      at: Number(row.at),
      agentId: row.agent_id,
      ...(row.task_id ? { taskId: row.task_id } : {}),
      action: row.action,
      ...(row.target ? { target: row.target } : {}),
      detail
    }
  })
}

/* ------------------------------------------------------------------ */
/* 旧数据迁移：只做一次；失败时保留原文件。                            */
/* ------------------------------------------------------------------ */

function moveFile(source: string, target: string): void {
  fs.mkdirSync(path.dirname(target), { recursive: true })
  try {
    fs.renameSync(source, target)
  } catch {
    try {
      fs.copyFileSync(source, target)
      fs.unlinkSync(source)
    } catch {
      /* 保留原文件，下次启动再试 */
    }
  }
}

function parseJsonl(file: string): unknown[] {
  try {
    return fs
      .readFileSync(file, 'utf8')
      .split('\n')
      .filter(Boolean)
      .flatMap((line) => {
        try {
          return [JSON.parse(line) as unknown]
        } catch {
          return []
        }
      })
  } catch {
    return []
  }
}

function asString(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value : undefined
}

function asNumber(value: unknown, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback
}

function normalizeLegacyMemory(raw: unknown, fileKind: MemoryKind, defaultAgentId: string): MemoryRecord | null {
  if (!raw || typeof raw !== 'object') return null
  const value = raw as Record<string, unknown>
  const id = asString(value['id'])
  const content = asString(value['content'])
  if (!id || !content) return null
  const now = Date.now()
  const kind: MemoryKind = value['kind'] === 'episodic' || value['kind'] === 'profile' ? value['kind'] : fileKind
  const scope: MemoryScope =
    value['scope'] === 'app' || value['scope'] === 'project' || value['scope'] === 'global'
      ? value['scope']
      : 'global'
  const source =
    value['source'] === 'user' || value['source'] === 'imported' || value['source'] === 'agent'
      ? value['source']
      : 'agent'
  return {
    id,
    agentId: asString(value['agentId']) ?? defaultAgentId,
    kind,
    scope,
    scopeKey: asString(value['scopeKey']),
    content: content.slice(0, 1000),
    tags: Array.isArray(value['tags']) ? value['tags'].map(String).slice(0, 12) : [],
    importance: Math.min(1, Math.max(0, asNumber(value['importance'], 0.5))),
    confidence: Math.min(1, Math.max(0, asNumber(value['confidence'], 0.8))),
    source,
    sourceTaskId: asString(value['sourceTaskId']),
    createdAt: asNumber(value['createdAt'], now),
    updatedAt: asNumber(value['updatedAt'], now),
    lastUsedAt: typeof value['lastUsedAt'] === 'number' ? value['lastUsedAt'] : undefined,
    useCount: Math.max(0, Math.floor(asNumber(value['useCount'], 0))),
    expiresAt: typeof value['expiresAt'] === 'number' ? value['expiresAt'] : undefined,
    pinned: value['pinned'] === true,
    version: Math.max(1, Math.floor(asNumber(value['version'], 1)))
  }
}

const INSERT_MEMORY = `
INSERT OR IGNORE INTO memories(
  id, agent_id, kind, scope, scope_key, content, tags, importance, confidence, source,
  source_task_id, created_at, updated_at, last_used_at, use_count, expires_at, pinned, version
) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
`

export function migrateLegacyMemory(conn: DatabaseSync, dir: string): void {
  if (metaGet(conn, 'legacy.memory.v1')) return
  const memoryDir = path.join(dir, 'memory')
  const sources: Array<{ file: string; kind: MemoryKind }> = [
    { file: 'semantic.jsonl', kind: 'profile' },
    { file: 'episodes.jsonl', kind: 'episodic' }
  ]
  const existing = sources
    .map((item) => ({ ...item, path: path.join(memoryDir, item.file) }))
    .filter((item) => fs.existsSync(item.path))
  if (!existing.length) return

  const insert = conn.prepare(INSERT_MEMORY)
  withTransactionOn(conn, () => {
    for (const source of existing) {
      for (const raw of parseJsonl(source.path)) {
        const record = normalizeLegacyMemory(raw, source.kind, MAIN_AGENT_ID)
        if (!record) continue
        const result = insert.run(
          record.id,
          record.agentId ?? MAIN_AGENT_ID,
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
          record.lastUsedAt ?? null,
          record.useCount,
          record.expiresAt ?? null,
          record.pinned ? 1 : 0,
          record.version ?? 1
        )
        if (Number(result.changes) > 0) {
          indexMemoryFts(conn, record, record.agentId ?? MAIN_AGENT_ID)
        }
      }
    }
  })

  for (const source of existing) moveFile(source.path, path.join(memoryDir, 'legacy', source.file))
  metaSet(conn, 'legacy.memory.v1', '1')
}

const SESSION_FILE = /^sessions\.([A-Za-z0-9][A-Za-z0-9_-]*)\.json$/

function normalizeSession(raw: unknown, fallbackAgentId: string): ChatSession | null {
  if (!raw || typeof raw !== 'object') return null
  const value = raw as Partial<ChatSession>
  if (typeof value.id !== 'string' || !value.id) return null
  const turns = Array.isArray(value.turns) ? value.turns : []
  const agentId = typeof value.agentId === 'string' && value.agentId.trim() ? value.agentId.trim() : fallbackAgentId
  const createdAt = typeof value.createdAt === 'number' ? value.createdAt : Date.now()
  const updatedAt = typeof value.updatedAt === 'number' ? value.updatedAt : createdAt
  return {
    ...value,
    id: value.id,
    agentId,
    title: typeof value.title === 'string' && value.title ? value.title : '新对话',
    createdAt,
    updatedAt,
    turns
  }
}

export function migrateLegacySessions(conn: DatabaseSync, dir: string): void {
  if (metaGet(conn, 'legacy.sessions.v1')) return
  let files: string[] = []
  try {
    files = fs
      .readdirSync(dir)
      .filter((name) => name === 'sessions.json' || SESSION_FILE.test(name))
  } catch {
    return
  }
  if (!files.length) return

  const insert = conn.prepare(
    'INSERT OR IGNORE INTO sessions(agent_id, id, data, title, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)'
  )
  withTransactionOn(conn, () => {
    for (const name of files) {
      const match = SESSION_FILE.exec(name)
      const fallback = match?.[1] ?? MAIN_AGENT_ID
      let parsed: unknown
      try {
        parsed = JSON.parse(fs.readFileSync(path.join(dir, name), 'utf8'))
      } catch {
        continue
      }
      if (!Array.isArray(parsed)) continue
      for (const raw of parsed) {
        const session = normalizeSession(raw, fallback)
        if (!session) continue
        insert.run(
          session.agentId ?? MAIN_AGENT_ID,
          session.id,
          JSON.stringify(session),
          session.title,
          session.createdAt,
          session.updatedAt
        )
      }
    }
  })

  for (const name of files) moveFile(path.join(dir, name), path.join(dir, 'legacy', 'sessions', name))
  metaSet(conn, 'legacy.sessions.v1', '1')
}

export function runLegacyMigrations(conn: DatabaseSync, dir: string): void {
  migrateLegacyMemory(conn, dir)
  migrateLegacySessions(conn, dir)
}
