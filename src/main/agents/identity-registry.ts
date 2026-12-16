import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import type { IdentityConfig } from '../../shared/config'
import {
  MAIN_AGENT_ID,
  type AgentEnvironment,
  type AgentEnvironmentUpdate,
  type AgentIdentity,
  type AgentUpdate,
  type CloneAgentInput,
  type CreateAgentInput,
  type PermissionProfile,
  type ResolvedAgentEnvironment
} from '../../shared/agents'
import { DEFAULT_IDENTITY } from '../config/defaults'
import { getConfig, saveConfig } from '../config'
import { dataPath, getSettings, readDataJson, writeDataJson } from '../store'
import { memoryManager } from '../memory/manager'
import {
  DEFAULT_PERMISSION_PROFILE_ID,
  getPermissionProfile,
  isValidPermissionProfile
} from './permission-profiles'

const FILE = 'agents.json'
const ID_RE = /^[a-z][a-z0-9_-]{1,47}$/

interface AgentsFile {
  version: number
  agents: AgentIdentity[]
  /** 默认对等身份是否已经播种过；用户删除后不再重新生成 */
  seededDefaults?: boolean
}

let cache: AgentIdentity[] | null = null
let cachePath = ''
let defaultsSeeded = false

const DEFAULT_AGENT_SEEDS: Array<{
  id: string
  name: string
  description: string
  avatar: string
  color: string
  instructions: string
}> = [
  {
    id: 'xiaomei',
    name: '小美',
    description: '读文档、查资料、整理要点的搭档',
    avatar: 'xiaoqing',
    color: '#4bb6d9',
    instructions: '你擅长快速阅读文档和网页，提炼要点并给出处。'
  },
  {
    id: 'xiaogong',
    name: '小工',
    description: '写代码、跑测试、修 bug 的搭档',
    avatar: 'xiaohu',
    color: '#e08a3c',
    instructions: '你擅长阅读代码、修复测试和运行命令；改动前先说明计划。'
  },
  {
    id: 'xiaomi',
    name: '小蜜',
    description: '整理待办、日程和日常事务的搭档',
    avatar: 'xiaomi',
    color: '#f0c23c',
    instructions: '你擅长把零散事务拆成清单，记录时间地点并跟进。'
  }
]

function clone<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T
}

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return Boolean(v) && typeof v === 'object' && !Array.isArray(v)
}

function mergePlain(base: unknown, patch: unknown): unknown {
  if (!isPlainObject(base) || !isPlainObject(patch)) return patch
  const out: Record<string, unknown> = { ...base }
  for (const [k, v] of Object.entries(patch)) {
    if (k === '__proto__' || k === 'constructor' || k === 'prototype') continue
    out[k] = isPlainObject(v) && isPlainObject(base[k]) ? mergePlain(base[k], v) : v
  }
  return out
}

function expandHome(p: string): string {
  const raw = (p ?? '').trim()
  if (!raw) return os.homedir()
  if (raw === '~') return os.homedir()
  if (raw.startsWith('~/')) return path.join(os.homedir(), raw.slice(2))
  return raw
}

function defaultWorkspace(id: string): string {
  return path.join(os.homedir(), 'ZhiliaoAgents', id)
}

function defaultEnvironment(id: string): AgentEnvironment {
  return {
    workspaceRoot: defaultWorkspace(id),
    tools: { enabled: '*' },
    permissionProfileId: DEFAULT_PERMISSION_PROFILE_ID
  }
}

function defaultIdentityFor(name: string): IdentityConfig {
  const config = getConfig()
  const base = clone(DEFAULT_IDENTITY)
  base.name = name
  base.userName = config.identity.userName || base.userName
  base.platform = config.identity.platform || base.platform
  return base
}

function mainSeed(): AgentIdentity {
  const config = getConfig()
  const settings = getSettings()
  const now = Date.now()
  const workspace =
    settings.project.enabled && settings.project.root.trim()
      ? expandHome(settings.project.root)
      : os.homedir()
  return {
    id: MAIN_AGENT_ID,
    kind: 'main',
    name: config.identity.name.trim() || '知了',
    description: '默认的主智能体；继承知了的人设、历史与记忆，不可删除。',
    avatar: 'zhiliao',
    color: '#f5c451',
    identity: clone(config.identity),
    environment: {
      workspaceRoot: workspace,
      tools: { enabled: '*' },
      permissionProfileId: DEFAULT_PERMISSION_PROFILE_ID
    },
    callable: true,
    shareWork: true,
    createdAt: now,
    updatedAt: now
  }
}

/** 主身份的人设始终以 config.json 的 identity 为准，避免旧数据与设置页分叉 */
function withLiveMain(agent: AgentIdentity): AgentIdentity {
  if (agent.id !== MAIN_AGENT_ID) return agent
  const config = getConfig()
  return { ...agent, name: config.identity.name.trim() || agent.name, identity: clone(config.identity) }
}

function filePath(): string {
  return dataPath(FILE)
}

function persist(): void {
  if (!cache) return
  writeDataJson(FILE, {
    version: 1,
    agents: cache,
    seededDefaults: defaultsSeeded
  } satisfies AgentsFile)
}

function normalizeLoaded(raw: unknown): AgentIdentity[] {
  const list = Array.isArray(raw)
    ? raw
    : isPlainObject(raw) && Array.isArray(raw['agents'])
      ? raw['agents']
      : []
  const out: AgentIdentity[] = []
  for (const item of list) {
    if (!isPlainObject(item)) continue
    if (typeof item['id'] !== 'string' || typeof item['name'] !== 'string') continue
    const id = item['id']
    const envRaw = isPlainObject(item['environment']) ? item['environment'] : {}
    const identityRaw = isPlainObject(item['identity']) ? item['identity'] : {}
    const kind = item['kind'] === 'main' || id === MAIN_AGENT_ID ? 'main' : 'agent'
    const env: AgentEnvironment = {
      workspaceRoot:
        typeof envRaw['workspaceRoot'] === 'string' && envRaw['workspaceRoot'].trim()
          ? envRaw['workspaceRoot']
          : defaultWorkspace(id),
      tools: isPlainObject(envRaw['tools'])
        ? (envRaw['tools'] as AgentEnvironment['tools'])
        : { enabled: '*' },
      permissionProfileId:
        typeof envRaw['permissionProfileId'] === 'string' &&
        isValidPermissionProfile(envRaw['permissionProfileId'])
          ? envRaw['permissionProfileId']
          : DEFAULT_PERMISSION_PROFILE_ID,
      ...(isPlainObject(envRaw['model'])
        ? { model: envRaw['model'] as unknown as AgentEnvironment['model'] }
        : {}),
      ...(isPlainObject(envRaw['voice']) ? { voice: envRaw['voice'] as AgentEnvironment['voice'] } : {})
    }
    const identity = { ...defaultIdentityFor(item['name']), ...(identityRaw as Partial<IdentityConfig>) }
    out.push({
      id,
      kind,
      name: item['name'].slice(0, 80),
      description: typeof item['description'] === 'string' ? item['description'].slice(0, 300) : '',
      avatar: typeof item['avatar'] === 'string' ? item['avatar'] : kind === 'main' ? 'zhiliao' : 'xiaoyi',
      color: typeof item['color'] === 'string' ? item['color'] : '#8ab4f8',
      identity,
      environment: env,
      callable: item['callable'] !== false,
      shareWork: item['shareWork'] !== false,
      createdAt: typeof item['createdAt'] === 'number' ? item['createdAt'] : Date.now(),
      updatedAt: typeof item['updatedAt'] === 'number' ? item['updatedAt'] : Date.now()
    })
  }
  return out
}

function ensureLoaded(): AgentIdentity[] {
  const target = filePath()
  if (cache && cachePath === target) return cache
  cachePath = target
  let list: AgentIdentity[] = []
  try {
    const raw = readDataJson<unknown>(FILE, null)
    defaultsSeeded = isPlainObject(raw) && raw['seededDefaults'] === true
    list = normalizeLoaded(raw)
  } catch {
    defaultsSeeded = false
    list = []
  }
  const existingMain = list.find((a) => a.id === MAIN_AGENT_ID)
  if (!existingMain) {
    list = [mainSeed(), ...list.filter((a) => a.id !== MAIN_AGENT_ID)]
  }
  // 主身份不可被删；清理非法重复 id
  const seen = new Set<string>()
  cache = list.filter((a) => {
    if (seen.has(a.id)) return false
    seen.add(a.id)
    return true
  })
  persist()
  return cache
}

/** 测试用：丢弃内存缓存，从磁盘重新读取 */
export function resetAgentRegistry(): void {
  cache = null
  cachePath = ''
  defaultsSeeded = false
}

/**
 * 首次进入多智能体模式时生成一组可直接使用的对等身份。
 * 每个身份有独立工作区与默认环境；不会自动显示在任何桌面。
 * 只播种一次：用户删除默认身份后不会再生成。
 */
export function seedDefaultAgents(): number {
  const list = ensureLoaded()
  if (defaultsSeeded) return 0
  defaultsSeeded = true
  const ids = new Set(list.map((a) => a.id))
  const names = new Set(list.map((a) => a.name))
  const now = Date.now()
  let added = 0
  for (const seed of DEFAULT_AGENT_SEEDS) {
    if (ids.has(seed.id) || names.has(seed.name)) continue
    const identity = defaultIdentityFor(seed.name)
    identity.extraInstructions = seed.instructions
    list.push({
      id: seed.id,
      kind: 'agent',
      name: seed.name,
      description: seed.description,
      avatar: seed.avatar,
      color: seed.color,
      identity,
      environment: defaultEnvironment(seed.id),
      callable: true,
      shareWork: true,
      createdAt: now,
      updatedAt: now
    })
    ids.add(seed.id)
    names.add(seed.name)
    added += 1
  }
  persist()
  return added
}

export function getMainAgent(): AgentIdentity {
  const list = ensureLoaded()
  return withLiveMain(list.find((a) => a.id === MAIN_AGENT_ID)!)
}

export function listAgents(): AgentIdentity[] {
  return ensureLoaded().map(withLiveMain)
}

export function getAgent(id: string | undefined | null): AgentIdentity | null {
  if (!id) return null
  const found = ensureLoaded().find((a) => a.id === id)
  return found ? withLiveMain(found) : null
}

/** 旧任务 / 旧配置里的未知身份回退主身份 */
export function getAgentOrMain(id: string | undefined | null): AgentIdentity {
  return getAgent(id) ?? getMainAgent()
}

export function getAgentIdentityConfig(id?: string | null): IdentityConfig {
  return getAgentOrMain(id).identity
}

function validateAgentInput(input: CreateAgentInput): string | null {
  if (!input || typeof input !== 'object') return '参数不合法'
  const name = typeof input.name === 'string' ? input.name.trim() : ''
  if (!name) return '名字不能为空'
  if (name.length > 40) return '名字最多 40 字'
  if (input.id !== undefined && !ID_RE.test(input.id)) {
    return '身份 id 只能用小写字母、数字、下划线和连字符，且以字母开头'
  }
  if (input.cloneFromId && getAgent(input.cloneFromId) === null) return '要复制的身份不存在'
  if (input.environment?.permissionProfileId && !isValidPermissionProfile(input.environment.permissionProfileId)) {
    return '权限档案不存在'
  }
  return null
}

function applyEnvironment(
  base: AgentEnvironment,
  update: AgentEnvironmentUpdate | undefined,
  legacy: Partial<AgentEnvironment> | undefined
): AgentEnvironment {
  const patch: AgentEnvironmentUpdate = { ...(legacy ?? {}), ...(update ?? {}) }
  const next: AgentEnvironment = clone(base)
  if (typeof patch.workspaceRoot === 'string') next.workspaceRoot = expandHome(patch.workspaceRoot)
  if (isPlainObject(patch.tools)) next.tools = { ...next.tools, ...patch.tools }
  if (typeof patch.permissionProfileId === 'string' && isValidPermissionProfile(patch.permissionProfileId)) {
    next.permissionProfileId = patch.permissionProfileId
  }
  if (patch.model === null) delete next.model
  else if (isPlainObject(patch.model)) {
    const model = patch.model as { providerId?: unknown; model?: unknown }
    if (typeof model.model === 'string' && model.model.trim()) {
      next.model = {
        ...(typeof model.providerId === 'string' && model.providerId.trim()
          ? { providerId: model.providerId.trim() }
          : {}),
        model: model.model.trim()
      }
    }
  }
  if (patch.voice === null) delete next.voice
  else if (isPlainObject(patch.voice)) next.voice = { ...next.voice, ...patch.voice }
  return next
}

function defaultCreatedIdentity(name: string, input: CreateAgentInput): IdentityConfig {
  const seed = input.cloneFromId ? getAgentOrMain(input.cloneFromId) : null
  const base = input.cloneFromId && input.cloneIdentity !== false
    ? clone(seed!.identity)
    : defaultIdentityFor(name)
  const merged = seed && input.cloneIdentity !== false
    ? (mergePlain(base, input.identity ?? {}) as IdentityConfig)
    : { ...base, ...(input.identity ?? {}) }
  merged.name = name
  return merged
}

export function createAgent(input: CreateAgentInput): { ok: boolean; agent?: AgentIdentity; error?: string } {
  const bad = validateAgentInput(input)
  if (bad) return { ok: false, error: bad }
  const list = ensureLoaded()
  const name = input.name.trim()
  let id = input.id?.trim() || `agent_${crypto.randomBytes(4).toString('hex')}`
  if (id === MAIN_AGENT_ID) return { ok: false, error: '主身份 id 不能复用' }
  if (list.some((a) => a.id === id)) return { ok: false, error: '身份 id 已存在' }
  const seed = input.cloneFromId ? getAgentOrMain(input.cloneFromId) : null
  const useCloneEnv = seed && input.cloneEnvironment !== false
  const envBase = useCloneEnv ? clone(seed!.environment) : defaultEnvironment(id)
  const environment = applyEnvironment(envBase, input.environment, undefined)
  const identity = defaultCreatedIdentity(name, input)
  const now = Date.now()
  const agent: AgentIdentity = {
    id,
    kind: 'agent',
    name,
    description: (input.description ?? '').slice(0, 300),
    avatar: (input.avatar ?? (seed?.avatar || 'xiaoyi')).slice(0, 40),
    color: (input.color ?? (seed?.color || '#8ab4f8')).slice(0, 20),
    identity,
    environment,
    callable: input.callable !== false,
    shareWork: input.shareWork !== false,
    createdAt: now,
    updatedAt: now
  }
  list.push(agent)
  persist()
  return { ok: true, agent }
}

export function cloneAgent(fromId: string, input: Omit<CloneAgentInput, 'cloneFromId' | 'fromId'>): {
  ok: boolean
  agent?: AgentIdentity
  error?: string
} {
  return createAgent({
    ...input,
    cloneFromId: fromId,
    cloneIdentity: input.cloneIdentity !== false,
    cloneEnvironment: input.cloneEnvironment !== false
  })
}

export function updateAgent(id: string, patch: AgentUpdate): { ok: boolean; agent?: AgentIdentity; error?: string } {
  const list = ensureLoaded()
  const idx = list.findIndex((a) => a.id === id)
  if (idx < 0) return { ok: false, error: '身份不存在' }
  const current = list[idx]
  if (id === MAIN_AGENT_ID && patch.identity) {
    // 主身份的人设保存在 config.json 的 identity，避免与全局设置分叉
    const identityPatch = { ...patch.identity }
    if (patch.name && identityPatch.name === undefined) identityPatch.name = patch.name
    const merged = mergePlain(getConfig().identity, identityPatch) as IdentityConfig
    const saved = saveConfig({ identity: merged })
    if (!saved.ok) return { ok: false, error: saved.error ?? '保存身份提示词失败' }
  }
  if (patch.environment?.permissionProfileId && !isValidPermissionProfile(patch.environment.permissionProfileId)) {
    return { ok: false, error: '权限档案不存在' }
  }
  const next: AgentIdentity = { ...current }
  if (typeof patch.name === 'string' && patch.name.trim()) {
    next.name = patch.name.trim().slice(0, 80)
  }
  if (typeof patch.description === 'string') next.description = patch.description.slice(0, 300)
  if (typeof patch.avatar === 'string') next.avatar = patch.avatar.slice(0, 40)
  if (typeof patch.color === 'string') next.color = patch.color.slice(0, 20)
  if (typeof patch.callable === 'boolean') next.callable = patch.callable
  if (typeof patch.shareWork === 'boolean') next.shareWork = patch.shareWork
  if (patch.identity) {
    if (id !== MAIN_AGENT_ID) {
      next.identity = mergePlain(current.identity, patch.identity) as IdentityConfig
      next.identity.name = next.name
    } else {
      next.identity = clone(getConfig().identity)
    }
  }
  if (patch.environment) next.environment = applyEnvironment(current.environment, patch.environment, undefined)
  if (patch.name && id !== MAIN_AGENT_ID) next.identity = { ...next.identity, name: next.name }
  next.updatedAt = Date.now()
  list[idx] = next
  persist()
  return { ok: true, agent: withLiveMain(next) }
}

function removeSessionFile(agentId: string): void {
  if (agentId === MAIN_AGENT_ID) return
  try {
    fs.rmSync(dataPath(`sessions.${agentId}.json`), { force: true })
  } catch {
    /* ignore */
  }
}

function removeTaskFiles(agentId: string): void {
  try {
    const dir = dataPath('tasks')
    if (!fs.existsSync(dir)) return
    for (const name of fs.readdirSync(dir)) {
      if (!name.endsWith('.json')) continue
      const file = path.join(dir, name)
      try {
        const data = JSON.parse(fs.readFileSync(file, 'utf8')) as { agentId?: string }
        if ((data.agentId ?? MAIN_AGENT_ID) === agentId) fs.rmSync(file, { force: true })
      } catch {
        /* ignore */
      }
    }
  } catch {
    /* ignore */
  }
}

export function deleteAgent(id: string): { ok: boolean; error?: string } {
  const list = ensureLoaded()
  const agent = list.find((a) => a.id === id)
  if (!agent) return { ok: false, error: '身份不存在' }
  if (agent.kind === 'main' || id === MAIN_AGENT_ID) return { ok: false, error: '主身份不可删除' }
  cache = list.filter((a) => a.id !== id)
  persist()
  // 删除身份会清理它的 context，但不删除它环境里的工作区文件
  removeSessionFile(id)
  removeTaskFiles(id)
  try {
    memoryManager.deleteByAgent(id)
  } catch {
    /* ignore */
  }
  return { ok: true }
}

export function resolveAgentEnvironment(agentId?: string | null): ResolvedAgentEnvironment {
  const agent = getAgentOrMain(agentId)
  const env = agent.environment
  const profile: PermissionProfile = getPermissionProfile(env.permissionProfileId)
  return {
    agentId: agent.id,
    agentName: agent.name,
    agentKind: agent.kind,
    workspaceRoot: expandHome(env.workspaceRoot || defaultWorkspace(agent.id)),
    tools: env.tools ?? { enabled: '*' },
    permissionProfile: profile,
    model: env.model,
    voice: env.voice,
    allowOutsideWorkspace: profile.allowOutsideWorkspace === true
  }
}

export function agentDisplayName(agentId?: string | null): string {
  return getAgentOrMain(agentId).name
}

export function isValidAgentId(id: string): boolean {
  return ID_RE.test(id)
}
