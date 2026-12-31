/**
 * 桌面宿主的自我模型装配。
 *
 * 内核定义自我模型与连续性；桌面只提供真实观察来源：
 * 身份、同伴与形态、能力目录、权限与任务计划、工作区与工具链、
 * 当前承诺 / 意图 / 运行中任务。宿主不再为每个智能体手写能力介绍。
 */

import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { app } from 'electron'
import type {
  CapabilityDescriptor,
  TaskCapabilityPlan
} from '../../../vendor/zhiliao-core/src/capability/types'
import {
  applySelfActivity,
  buildSelfModel,
  diffSelfModels,
  renderSelfContext,
  SelfStateStore,
  classifyHandError,
  type SelfBoundary,
  type SelfCapabilityActivityEvent,
  type SelfEnvironment,
  type SelfIdentityMirror,
  type SelfModel,
  type SelfModelChange,
  type SelfPeerInput,
  type SelfStateDocument
} from '../../../vendor/zhiliao-core/src/self/index'
import { environment as probeEnvironment } from '../../../vendor/zhiliao-core/src/pack'
import { buildRuntimeCapabilityCatalog } from '../capability/inventory'
import { codeWorkspace } from '../code/service'
import { isRepoOrWorktreeTrusted } from '../code/trust'
import { getAgentOrMain, listAgents } from '../agents/identity-registry'
import { listActivePeerAgents } from '../agents/peer'
import { dataPath, getSettings } from '../store'
import type { LiveTask } from '../agent/runtime-types'

const stores = new Map<string, SelfStateStore>()

export const DESKTOP_SELF_VALUES = ['诚实', '先证据后结论', '尊重用户对权限和退出的决定']

/** 每个身份有独立的连续自我目录，避免两个身份共用一份状态。 */
export function desktopSelfStore(agentId: string): SelfStateStore {
  const cacheKey = `${dataPath('self', agentId)}`
  const cached = stores.get(cacheKey)
  if (cached) return cached
  const store = new SelfStateStore(dataPath('self', agentId))
  stores.set(cacheKey, store)
  return store
}

export function ensureDesktopSelfState(agentId: string): SelfStateDocument | undefined {
  const store = desktopSelfStore(agentId)
  const agent = getAgentOrMain(agentId)
  const initialized = store.initialize({
    id: agentId,
    name: agent.name,
    purpose:
      agent.description ||
      agent.identity.extraInstructions ||
      '帮助用户完成目标，并在真实环境中持续成长',
    values: DESKTOP_SELF_VALUES,
    preferences: [],
    role: agent.kind === 'main' ? '主智能体' : '协作智能体',
    source: 'desktop-host'
  })
  return initialized.ok ? initialized.state : undefined
}

/**
 * 自我上下文里的原因说明保持事实，但不与旧版桌面模式提示的固定措辞重复。
 * 旧提示要求旧版快速模式不出现“CUA 已关闭”的说明段落；这里只改述原因。
 */
function selfReason(reason: string | undefined): string | undefined {
  if (!reason) return reason
  return reason.replace(/CUA 桌面操作已关闭/g, '桌面操作（CUA）在当前任务中已关闭')
}

function escapeXml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;')
}

/**
 * 由真实身份配置渲染带标签的形象图（SVG data URL）。
 * 它是身份镜像感知通道：只用于认识自己与同伴，不参与桌面点击。
 */
function renderIdentityMirror(
  agent: ReturnType<typeof getAgentOrMain>,
  peers: PeerFormView[]
): SelfIdentityMirror {
  const width = 520
  const height = 200
  const circles: string[] = []
  const selfColor = /^#[0-9a-fA-F]{3,8}$/.test(agent.color) ? agent.color : '#4bb6d9'
  circles.push(`<circle cx="70" cy="78" r="40" fill="${selfColor}"/>`)
  circles.push(
    `<text x="70" y="88" text-anchor="middle" font-size="30" fill="#fff" font-family="sans-serif">${escapeXml(
      agent.name.slice(0, 1)
    )}</text>`
  )
  circles.push(
    `<text x="70" y="150" text-anchor="middle" font-size="18" fill="#222" font-family="sans-serif">${escapeXml(
      `${agent.name}（自己）`
    )}</text>`
  )
  circles.push(
    `<text x="70" y="172" text-anchor="middle" font-size="12" fill="#555" font-family="sans-serif">形态：${escapeXml(
      agent.avatar
    )}</text>`
  )
  peers.slice(0, 4).forEach((peer, index) => {
    const x = 180 + index * 84
    const color = /^#[0-9a-fA-F]{3,8}$/.test(peer.color) ? peer.color : '#8a8a8a'
    circles.push(`<circle cx="${x}" cy="78" r="28" fill="${color}" opacity="${peer.active ? '1' : '0.45'}"/>`)
    circles.push(
      `<text x="${x}" y="85" text-anchor="middle" font-size="20" fill="#fff" font-family="sans-serif">${escapeXml(
        peer.name.slice(0, 1)
      )}</text>`
    )
    circles.push(
      `<text x="${x}" y="132" text-anchor="middle" font-size="13" fill="#222" font-family="sans-serif">${escapeXml(
        peer.name
      )}</text>`
    )
    circles.push(
      `<text x="${x}" y="150" text-anchor="middle" font-size="11" fill="#555" font-family="sans-serif">${escapeXml(
        `${peer.avatar}${peer.active ? '' : ' · 当前隐藏'}`
      )}</text>`
    )
  })
  const svg = [
    `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">`,
    `<rect width="${width}" height="${height}" fill="#f6f4ef"/>`,
    `<text x="20" y="28" font-size="14" fill="#333" font-family="sans-serif">${escapeXml(
      `知了身份镜像 · ${agent.name}`
    )}</text>`,
    ...circles,
    '</svg>'
  ].join('')
  const peerLabels = peers.slice(0, 8).map((peer) => ({
    id: peer.id,
    name: peer.name,
    form: peer.avatar,
    label: `${peer.name}（形态 ${peer.avatar}${peer.active ? '' : '，当前隐藏'}）`
  }))
  return {
    purpose: 'identity-perception',
    clickable: false,
    coordinates: 'none',
    label: `身份镜像：${agent.name}（形态 ${agent.avatar}）${
      peerLabels.length ? `；同伴：${peerLabels.map((p) => p.name).join('、')}` : '；此刻没有同伴'
    }`,
    dataUrl: `data:image/svg+xml;base64,${Buffer.from(svg, 'utf8').toString('base64')}`,
    mimeType: 'image/svg+xml',
    peers: peerLabels,
    note: '由真实身份配置渲染，用于认识自己与同伴。它不提供可点击坐标；桌面截图仍是操作界面的依据，不要把自己的窗口或镜像当成操作目标。'
  }
}

interface PeerFormView {
  id: string
  name: string
  avatar: string
  color: string
  active: boolean
  role?: string
}

function readGit(workspaceRoot: string): { branch?: string; dirty?: boolean; changedFiles?: string[]; vcs: 'git' | 'none' | 'unknown' } {
  if (!fs.existsSync(path.join(workspaceRoot, '.git'))) return { vcs: 'unknown' }
  const git = (args: string[]): string | undefined => {
    try {
      return execFileSync('git', ['-C', workspaceRoot, ...args], {
        encoding: 'utf8',
        timeout: 2000,
        stdio: ['ignore', 'pipe', 'ignore']
      }).trim()
    } catch {
      return undefined
    }
  }
  const branch = git(['branch', '--show-current']) || undefined
  const status = git(['status', '--porcelain'])
  const changedFiles = status
    ? status
        .split('\n')
        .map((line) => line.trim())
        .filter(Boolean)
        .map((line) => line.replace(/^[A-Z?]{1,2}\s+/, ''))
    : undefined
  return {
    vcs: 'git',
    ...(branch ? { branch } : {}),
    ...(changedFiles ? { dirty: changedFiles.length > 0, changedFiles } : {})
  }
}

function buildEnvironment(state: LiveTask): SelfEnvironment {
  // 代码工作台任务绑定的是真实项目目录，不是身份默认工作区。
  const codeRoot = state.task.codeWorkspace?.root ?? state.opts.codeWorkspace?.root
  const root = codeRoot || state.env.workspaceRoot || ''
  const readiness = codeRoot ? codeWorkspace.readinessFor(root) : undefined
  let readable: boolean | undefined
  let writable: boolean | undefined
  if (root) {
    try {
      fs.accessSync(root, fs.constants.R_OK)
      readable = true
    } catch {
      readable = false
    }
    try {
      fs.accessSync(root, fs.constants.W_OK)
      writable = true
    } catch {
      writable = false
    }
  }
  const git = root && readable ? readGit(root) : { vcs: 'unknown' as const }
  const probe = probeEnvironment()
  const toolchains: Record<string, boolean> = {}
  for (const name of probe.available) toolchains[name] = true
  return {
    platform: probe.platform,
    arch: probe.arch,
    runtime: `node ${probe.node}`,
    hostType: 'desktop',
    hostVersion: app.getVersion(),
    ...(root
      ? {
          workspace: {
            root,
            ...(readable !== undefined ? { readable } : {}),
            ...(writable !== undefined ? { writable } : {}),
            ...(codeRoot ? { trusted: isRepoOrWorktreeTrusted(root) } : {}),
            ...git,
            ...(readiness
              ? {
                  readiness: {
                    state: readiness.state,
                    allowsEditing: readiness.allowsEditing,
                    ...(readiness.reason ? { reason: readiness.reason } : {}),
                    checkedAt: readiness.checkedAt
                  }
                }
              : {}),
            provenance: { source: 'observed', note: '由宿主工作区与 Git 实时读取' }
          }
        }
      : {}),
    toolchains,
    network: { available: undefined, note: '由当前任务实际授予的网络工具与代理决定' },
    display: { available: true, kind: 'electron-desktop' },
    credentials: {},
    provenance: { source: 'observed', note: '桌面宿主的真实环境探测' }
  }
}

function scopedDescriptors(
  descriptors: CapabilityDescriptor[],
  plan: TaskCapabilityPlan
): CapabilityDescriptor[] {
  const planTools = new Set(plan.tools)
  const planSkills = new Set(plan.skills)
  const planContexts = new Set(plan.context.map((c) => c.source))
  const planTriggers = new Set(plan.triggers)
  const planSessions = new Set(plan.sessions)
  const excluded = new Map(plan.excluded.map((e) => [e.id, e]))
  return descriptors.map((descriptor) => {
    let authorized = false
    if (descriptor.diagnostic) authorized = false
    else if (descriptor.kind === 'tool') authorized = Boolean(descriptor.tool && planTools.has(descriptor.tool.name))
    else if (descriptor.kind === 'skill') authorized = descriptor.provides.some((name) => planSkills.has(name))
    else if (descriptor.kind === 'context') authorized = planContexts.has(descriptor.id)
    else if (descriptor.kind === 'trigger') authorized = descriptor.provides.some((name) => planTriggers.has(name))
    else if (descriptor.kind === 'session') authorized = descriptor.provides.some((name) => planSessions.has(name))
    else authorized = descriptor.enabled
    const reason = selfReason(excluded.get(descriptor.id)?.reason)
    return {
      ...descriptor,
      enabled: descriptor.enabled && authorized,
      ...(descriptor.healthReason ? { healthReason: selfReason(descriptor.healthReason) } : {}),
      ...(reason && !authorized
        ? { disabledReason: reason, healthReason: descriptor.healthReason ? selfReason(descriptor.healthReason) : reason }
        : {})
    }
  })
}

function buildBoundaries(state: LiveTask, plan: TaskCapabilityPlan): SelfBoundary[] {
  const now = state.startedAt
  const provenance = { source: 'host-declared' as const, observedAt: now }
  const boundaries: SelfBoundary[] = []
  if (state.opts.readOnly) {
    boundaries.push({
      id: 'boundary:read-only-task',
      kind: 'read-only',
      description: '当前任务是只读任务，写入、执行和界面操作类工具不可用',
      provenance
    })
  }
  const profile = state.env.permissionProfile
  if (profile.allowRisks?.length) {
    boundaries.push({
      id: 'boundary:risk-allowlist',
      kind: 'forbidden',
      description: `当前权限档案只允许这些风险等级：${profile.allowRisks.join('、')}`,
      provenance
    })
  }
  if (profile.confirmRisks?.length) {
    boundaries.push({
      id: 'boundary:risk-confirm',
      kind: 'needs-confirmation',
      description: `这些风险等级需要逐次确认：${profile.confirmRisks.join('、')}`,
      provenance
    })
  }
  boundaries.push({
    id: 'boundary:capability-plan-is-authority',
    kind: 'allowed',
    description: '当前任务只能使用宿主能力计划授予的工具、技能与上下文；自我模型不授予权限',
    provenance
  })
  for (const item of plan.excluded.slice(0, 24)) {
    let kind: SelfBoundary['kind'] = 'missing-dependency'
    if (item.code === 'identity_scope' || item.code === 'feature_disabled' || item.code === 'new_capability') {
      kind = 'missing-permission'
    } else if (
      item.code.includes('risk') ||
      item.code.includes('allowlist') ||
      item.code.includes('confirm') ||
      item.code.includes('read_only')
    ) {
      kind = 'forbidden'
    }
    boundaries.push({
      id: `boundary:excluded:${item.id}`,
      kind,
      ...(item.name ? { capability: item.name } : {}),
      description: `${item.name ?? item.id}：${selfReason(item.reason) ?? item.reason}`,
      provenance: { source: 'observed', observedAt: now }
    })
  }
  return boundaries
}

function buildPeers(state: LiveTask): { peers: SelfPeerInput[]; forms: PeerFormView[] } {
  const active = new Set(listActivePeerAgents().map((peer) => peer.id))
  const forms: PeerFormView[] = listAgents()
    .filter((agent) => agent.id !== state.task.agentId)
    .map((agent) => ({
      id: agent.id,
      name: agent.name,
      avatar: agent.avatar,
      color: agent.color,
      active: active.has(agent.id),
      ...(agent.description ? { role: agent.description } : {})
    }))
  const peers: SelfPeerInput[] = forms.map((peer) => ({
    id: peer.id,
    name: peer.name,
    role: peer.role,
    form: peer.avatar,
    status: peer.active ? '可见' : '当前隐藏',
    relation: 'peer'
  }))
  if (state.task.parentTaskId || state.opts.subagentId) {
    peers.push({
      id: state.opts.subagentId ?? state.task.parentTaskId ?? 'subagent',
      name: state.opts.subagentId ? `子智能体 ${state.opts.subagentId}` : '父任务智能体',
      relation: 'subagent',
      temporary: true,
      stableDuringTask: true,
      form: 'subagent',
      status: '任务期间在场'
    })
  }
  return { peers, forms }
}

export interface DesktopSelfObservation {
  model: SelfModel
  store?: SelfStateStore
  state?: SelfStateDocument
  changes: SelfModelChange[]
  issues: string[]
}

/**
 * 从当前真实任务状态构建（并持久化）桌面自我模型。
 * 只用读观察；任何来源失败都降级为 issues，不中断任务。
 */
export function observeDesktopSelf(state: LiveTask): DesktopSelfObservation {
  const issues: string[] = []
  const agentId = state.task.agentId
  let store: SelfStateStore | undefined
  let document: SelfStateDocument | undefined
  try {
    store = desktopSelfStore(agentId)
    document = ensureDesktopSelfState(agentId)
    if (!document) issues.push('连续自我状态初始化失败')
  } catch (err) {
    issues.push(`连续自我状态不可用：${err instanceof Error ? err.message : String(err)}`)
  }
  const agent = getAgentOrMain(agentId)
  const settings = getSettings()
  let descriptors: CapabilityDescriptor[] = []
  // 内核把显式空目录视为“所有能力均已移除”，所以只有成功读到目录时才传 catalog；
  // 目录来源失败时省略它，让内核沿用上一份自我模型里的能力，而不是误清空。
  let catalogObserved = false
  try {
    const { catalog } = buildRuntimeCapabilityCatalog({
      registry: state.registry,
      workspaceRoot: state.env.workspaceRoot,
      settings,
      agentId,
      ...(state.mcpToolSnapshot
        ? { availableMcpTools: state.mcpToolSnapshot.map((item) => ({ spec: item.spec, server: item.server, original: item.original })) }
        : {}),
      ...(state.agentsMdTargets.length ? { targetPaths: state.agentsMdTargets } : {})
    })
    descriptors = scopedDescriptors(catalog.list(), state.capabilityPlan)
    catalogObserved = true
    if (catalog.issues.length) {
      for (const issue of catalog.issues) issues.push(`能力目录 ${issue.providerId}：${issue.message}`)
    }
  } catch (err) {
    issues.push(`能力目录不可用：${err instanceof Error ? err.message : String(err)}`)
  }
  const previous = document?.selfModelHistory.at(-1)?.model
  const { peers, forms } = buildPeers(state)
  const mirror = renderIdentityMirror(agent, forms)
  const plan = state.capabilityPlan
  const commitments = (document?.commitments ?? [])
    .filter((c) => c.status === 'open' || c.status === 'paused')
    .map((c) => ({ id: c.id, title: c.title, status: c.status, priority: c.priority }))
  const evolutionGoals = (document?.evolutions ?? [])
    .filter((e) => ['proposed', 'accepted', 'executing', 'verifying'].includes(e.status))
    .map((e) => ({ id: e.id, title: e.title, status: e.status, goal: e.expectedEffect }))
  const pendingApprovals = [...state.pendingConfirms.keys()].slice(0, 8).map((id) => ({
    id,
    title: state.pendingConfirms.get(id)?.request.tool ?? '等待确认',
    kind: 'confirm'
  }))
  const pendingQuestions = [...state.pendingAsks.keys()].slice(0, 8).map((id) => ({
    id,
    title: state.pendingAsks.get(id)?.request.question ?? '等待回答',
    kind: 'ask'
  }))
  const model = buildSelfModel({
    host: { kind: 'desktop', version: app.getVersion(), name: '知了', surface: state.opts.source ?? 'chat' },
    identity: {
      id: document?.identity.id ?? agentId,
      name: document?.identity.name ?? agent.name,
      purpose: document?.identity.purpose ?? agent.description,
      values: document?.identity.values ?? DESKTOP_SELF_VALUES,
      preferences: document?.identity.preferences ?? [],
      ...(document?.identity.role ? { role: document.identity.role } : {}),
      coreVersion: app.getVersion()
    },
    ...(catalogObserved ? { catalog: descriptors } : {}),
    environment: buildEnvironment(state),
    boundaries: buildBoundaries(state, plan),
    state: {
      commitments,
      evolutionGoals,
      runningTasks: [{ id: state.task.id, title: state.task.goal.slice(0, 80), status: 'running', agentId }],
      pendingApprovals,
      pendingQuestions,
      budget: { modelCallsRemaining: undefined, note: '模型调用预算由宿主任务循环决定' }
    },
    peers,
    form: { kind: 'avatar', label: agent.name, avatar: agent.avatar, color: agent.color },
    identityMirror: mirror,
    health: {
      currentVersion: app.getVersion(),
      degradedCapabilities: []
    },
    unknowns: ['外部服务与网络的实时状态尚未观察'],
    issues,
    ...(previous ? { previous } : {})
  })
  const changes = previous ? diffSelfModels(previous, model) : []
  if (store && document) {
    try {
      if (!previous || changes.length) {
        store.recordSelfModel(
          model,
          changes.length ? changes.slice(0, 6).map((c) => c.description).join('；') : '首次感知'
        )
      }
    } catch (err) {
      issues.push(`自我模型历史写入失败：${err instanceof Error ? err.message : String(err)}`)
    }
  }
  return { model, store, ...(document ? { state: document } : {}), changes, issues }
}

/** 把一次真实工具调用结果并入自我模型并持久化。 */
export function recordDesktopSelfActivity(agentId: string, event: SelfCapabilityActivityEvent): void {
  try {
    const store = desktopSelfStore(agentId)
    const read = store.read()
    if (!read.ok) return
    const previous = read.state.selfModelHistory.at(-1)?.model
    if (!previous) return
    // 已经验证成功过的工具，重复成功调用不需要每次重写完整历史；
    // 失败（尤其是权限 / 结果未知）与首次验证必须记录。版本变化后旧验证不适用，
    // 因此这里的“已验证”判断必须和内核一样先比较版本。
    if (event.ok) {
      const target = previous.capabilities.find((cap) => activityMatches(cap, event))
      if (target?.state.verified) return
    }
    const next = applySelfActivity(previous, event)
    store.recordSelfModel(next, event.ok ? `调用成功：${event.name ?? event.capabilityId ?? ''}` : `调用失败：${event.message ?? event.name ?? ''}`)
  } catch {
    // 自我模型记录失败不影响任务执行与证据持久化。
  }
}

/** 与内核 matchesActivity 一致：版本化工具的调用证据只适用于同一版本。 */
function activityMatches(
  capability: SelfModel['capabilities'][number],
  event: SelfCapabilityActivityEvent
): boolean {
  if (event.version !== undefined && event.version !== capability.version) return false
  if (event.capabilityId) return event.capabilityId === capability.id
  return (
    event.name !== undefined &&
    event.name === capability.name &&
    (!event.kind || event.kind === capability.kind)
  )
}

/** 任务结束后记录可以继续的位置。 */
export function recordDesktopTaskEnd(
  agentId: string,
  input: { taskId: string; summary: string; status: string }
): void {
  try {
    const store = desktopSelfStore(agentId)
    const read = store.read()
    if (!read.ok) return
    store.recordResume({
      at: Date.now(),
      taskId: input.taskId,
      note: `${input.status}：${input.summary}`.slice(0, 400),
      nextStep: input.status === 'done' ? undefined : '先核对任务现场与未知副作用，再继续'
    })
  } catch {
    /* ignore */
  }
}

/**
 * 把一次工具调用结果并入内存中的自我模型与持久历史。
 * 结构化错误码优先用工具返回的 errorCode / meta.errorCode，否则按文本保守分类。
 */
export function noteDesktopToolResult(
  state: LiveTask,
  input: { name: string; ok: boolean; error?: string; meta?: Record<string, unknown> }
): void {
  const metaCode = typeof input.meta?.errorCode === 'string' ? input.meta.errorCode : undefined
  const failure = input.ok
    ? undefined
    : classifyHandError(metaCode || input.error || '工具执行失败')
  const capability = state.selfModel?.capabilities.find(
    (item) => item.kind === 'tool' && item.name === input.name
  )
  const event: SelfCapabilityActivityEvent = {
    name: input.name,
    kind: 'tool',
    ...(capability?.version !== undefined ? { version: capability.version } : {}),
    ok: input.ok,
    at: Date.now(),
    taskId: state.task.id,
    ...(failure ? { code: metaCode ?? failure.code, message: input.error ?? failure.message } : {})
  }
  if (state.selfModel) state.selfModel = applySelfActivity(state.selfModel, event)
  recordDesktopSelfActivity(state.task.agentId, event)
}

/** 能力计划变化 / 权限收回后重新感知，写入新的自我模型与历史。 */
export function refreshDesktopSelf(state: LiveTask): void {
  try {
    state.selfModel = observeDesktopSelf(state).model
  } catch {
    // 自我模型刷新失败不改变能力计划的授权结果。
  }
}

/** 同步渲染注入系统提示的自我上下文。 */
export function renderDesktopSelfContext(state: LiveTask, maxChars = 5000): string {
  if (!state.selfModel) return ''
  return renderSelfContext(state.selfModel, { maxChars, now: Date.now() })
}

/**
 * 记录一次自主反思的结果摘要（仅追加记录，不改写既有自我模型 / 能力认识）。
 * 模型提出的“更新自我认识”在验证前只是待核对的认识，因此保存在
 * extensions.desktopReflections 里，不直接覆盖能力事实。
 */
export function recordDesktopSelfReflection(
  agentId: string,
  input: {
    summary: string
    corrections?: Array<{ target: string; correction: string }>
    trigger?: string
    at?: number
  }
): void {
  try {
    const store = desktopSelfStore(agentId)
    const read = store.read()
    if (!read.ok) return
    const entry = {
      at: input.at ?? Date.now(),
      summary: input.summary.slice(0, 600),
      ...(input.trigger ? { trigger: input.trigger } : {}),
      corrections: (input.corrections ?? []).slice(0, 8),
      source: 'reflection-scheduler'
    }
    store.mutate((draft) => {
      const current = Array.isArray(draft.extensions['desktopReflections'])
        ? (draft.extensions['desktopReflections'] as unknown[])
        : []
      draft.extensions['desktopReflections'] = [...current, entry].slice(-20)
    }, 'reflection:record')
  } catch {
    // 反思记录不是任务状态本体；写入失败不影响下一次反思。
  }
}
