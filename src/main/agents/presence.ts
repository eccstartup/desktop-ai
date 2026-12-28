import {
  MAIN_AGENT_ID,
  isAgentUsageMode,
  type AgentUsageMode,
  type DesktopPresence,
  type HideAgentResult,
  type ModeSwitchResult,
  type PanelState,
  type PetPosition,
  type PresenceSettings,
  type SingleDesktopLayout,
  type SyncedPresence
} from '../../shared/agents'
import { readDataJson, writeDataJson } from '../store'

const FILE = 'presence.json'

export function defaultDesktopPresence(): DesktopPresence {
  return {
    visibleAgentIds: [MAIN_AGENT_ID],
    currentAgentId: MAIN_AGENT_ID,
    petPositions: {},
    panels: {},
    recentAgentIds: [MAIN_AGENT_ID]
  }
}

export function defaultPresenceSettings(): PresenceSettings {
  return {
    mode: 'single',
    single: { visible: true, desktops: {} },
    desktops: {},
    synced: defaultSyncedPresence(),
    favoriteAgentIds: []
  }
}

export function defaultSyncedPresence(): SyncedPresence {
  return {
    initialized: false,
    visibleAgentIds: [MAIN_AGENT_ID],
    currentAgentId: MAIN_AGENT_ID,
    recentAgentIds: [MAIN_AGENT_ID],
    petPositions: {},
    panels: {}
  }
}

function clone<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T
}

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return Boolean(v) && typeof v === 'object' && !Array.isArray(v)
}

function normalizePetPositions(raw: unknown): Record<string, PetPosition> {
  const out: Record<string, PetPosition> = {}
  if (!isPlainObject(raw)) return out
  for (const [id, pos] of Object.entries(raw)) {
    if (isPlainObject(pos) && typeof pos['x'] === 'number' && typeof pos['y'] === 'number') {
      out[id] = {
        x: pos['x'],
        y: pos['y'],
        ...(typeof pos['displayId'] === 'string' ? { displayId: pos['displayId'] } : {})
      }
    }
  }
  return out
}

/** 只接受有限正数宽高，避免损坏的 presence.json 把面板撑出屏幕 */
function panelSizeFields(p: Record<string, unknown>): Pick<PanelState, 'width' | 'height'> {
  const size: Pick<PanelState, 'width' | 'height'> = {}
  if (typeof p['width'] === 'number' && Number.isFinite(p['width']) && p['width'] > 0) {
    size.width = Math.round(p['width'])
  }
  if (typeof p['height'] === 'number' && Number.isFinite(p['height']) && p['height'] > 0) {
    size.height = Math.round(p['height'])
  }
  return size
}

function normalizePanels(raw: unknown): Record<string, PanelState> {
  const out: Record<string, PanelState> = {}
  if (!isPlainObject(raw)) return out
  for (const [id, p] of Object.entries(raw)) {
    if (isPlainObject(p) && typeof p['x'] === 'number' && typeof p['y'] === 'number') {
      out[id] = {
        open: p['open'] === true,
        x: p['x'],
        y: p['y'],
        ...(typeof p['displayId'] === 'string' ? { displayId: p['displayId'] } : {}),
        ...panelSizeFields(p)
      }
    }
  }
  return out
}

function normalizeDesktop(raw: unknown): DesktopPresence | null {
  if (!isPlainObject(raw)) return null
  const visibleRaw = Array.isArray(raw['visibleAgentIds']) ? raw['visibleAgentIds'] : []
  const visible = [...new Set(visibleRaw.filter((x): x is string => typeof x === 'string' && x.length > 0))]
  let current = typeof raw['currentAgentId'] === 'string' ? raw['currentAgentId'] : null
  const recent = Array.isArray(raw['recentAgentIds'])
    ? raw['recentAgentIds'].filter((x): x is string => typeof x === 'string')
    : []
  if (current && !visible.includes(current)) current = null
  if (!current && visible.length) {
    current = recent.find((id) => visible.includes(id)) ?? visible[0]
  }
  const petPositions = normalizePetPositions(raw['petPositions'])
  const panels = normalizePanels(raw['panels'])
  return { visibleAgentIds: visible, currentAgentId: current, petPositions, panels, recentAgentIds: recent }
}

function normalizeSynced(raw: unknown): SyncedPresence {
  const base = defaultSyncedPresence()
  if (!isPlainObject(raw)) return base
  const visible = Array.isArray(raw['visibleAgentIds'])
    ? [...new Set(raw['visibleAgentIds'].filter((x): x is string => typeof x === 'string' && x.length > 0))]
    : base.visibleAgentIds
  const recent = Array.isArray(raw['recentAgentIds'])
    ? raw['recentAgentIds'].filter((x): x is string => typeof x === 'string' && x.length > 0)
    : []
  const visibleSet = new Set(visible)
  let current = typeof raw['currentAgentId'] === 'string' ? raw['currentAgentId'] : null
  if (current && !visibleSet.has(current)) current = null
  if (!current && visible.length) current = recent.find((id) => visibleSet.has(id)) ?? visible[0]
  let petPositions = normalizePetPositions(raw['petPositions'])
  let panels = normalizePanels(raw['panels'])
  // 兼容上一版按桌面保存的位置 / 浮层：迁移为所有桌面共享的一份布局。
  if (!Object.keys(petPositions).length && !Object.keys(panels).length && isPlainObject(raw['desktops'])) {
    const legacyPositions: Record<string, PetPosition> = {}
    const legacyPanels: Record<string, PanelState> = {}
    for (const layoutRaw of Object.values(raw['desktops'])) {
      if (!isPlainObject(layoutRaw)) continue
      for (const [id, pos] of Object.entries(normalizePetPositions(layoutRaw['petPositions']))) {
        if (!legacyPositions[id]) legacyPositions[id] = pos
      }
      for (const [id, panel] of Object.entries(normalizePanels(layoutRaw['panels']))) {
        if (!legacyPanels[id]) legacyPanels[id] = panel
      }
    }
    petPositions = legacyPositions
    panels = legacyPanels
  }
  return {
    initialized: raw['initialized'] === true,
    visibleAgentIds: visible,
    currentAgentId: current,
    recentAgentIds: recent,
    petPositions,
    panels
  }
}

function normalizePresence(raw: unknown): PresenceSettings {
  const base = defaultPresenceSettings()
  if (!isPlainObject(raw)) return base
  const mode: AgentUsageMode =
    raw['mode'] === 'multi' ? 'multi' : raw['mode'] === 'multi-sync' ? 'multi-sync' : 'single'
  const singleRaw = isPlainObject(raw['single']) ? raw['single'] : {}
  const desktops: Record<string, SingleDesktopLayout> = {}
  if (isPlainObject(singleRaw['desktops'])) {
    for (const [key, layoutRaw] of Object.entries(singleRaw['desktops'] as Record<string, unknown>)) {
      if (!isPlainObject(layoutRaw)) continue
      const layout: SingleDesktopLayout = {}
      const pos = layoutRaw['petPosition']
      if (isPlainObject(pos) && typeof pos['x'] === 'number' && typeof pos['y'] === 'number') {
        layout.petPosition = {
          x: pos['x'],
          y: pos['y'],
          ...(typeof pos['displayId'] === 'string' ? { displayId: pos['displayId'] } : {})
        }
      }
      const panel = layoutRaw['panel']
      if (isPlainObject(panel) && typeof panel['x'] === 'number' && typeof panel['y'] === 'number') {
        layout.panel = {
          open: panel['open'] === true,
          x: panel['x'],
          y: panel['y'],
          ...(typeof panel['displayId'] === 'string' ? { displayId: panel['displayId'] } : {}),
          ...panelSizeFields(panel)
        }
      }
      desktops[key] = layout
    }
  }
  const mergedDesktops: Record<string, DesktopPresence> = {}
  if (isPlainObject(raw['desktops'])) {
    for (const [key, desktopRaw] of Object.entries(raw['desktops'] as Record<string, unknown>)) {
      const d = normalizeDesktop(desktopRaw)
      if (d) mergedDesktops[key] = d
    }
  }
  const synced = normalizeSynced(raw['synced'])
  if (mode === 'multi-sync') synced.initialized = true
  return {
    mode,
    single: { visible: singleRaw['visible'] !== false, desktops },
    desktops: mergedDesktops,
    synced,
    favoriteAgentIds: Array.isArray(raw['favoriteAgentIds'])
      ? [...new Set(raw['favoriteAgentIds'].filter((x): x is string => typeof x === 'string'))]
      : []
  }
}

export interface PresenceManagerOptions {
  /** 已存在的桌面键；新桌面在 multi 模式默认显示知了 */
  knownDesktops?: string[]
  persist?: (settings: PresenceSettings) => void
}

export class PresenceManager {
  private state: PresenceSettings
  private knownDesktops = new Set<string>()
  private lastFocusedDesktopKey: string | null = null
  private persist: (settings: PresenceSettings) => void

  constructor(initial: PresenceSettings = defaultPresenceSettings(), opts: PresenceManagerOptions = {}) {
    this.state = normalizePresence(initial)
    this.persist = opts.persist ?? (() => undefined)
    for (const key of Object.keys(this.state.desktops)) this.knownDesktops.add(key)
    for (const key of Object.keys(this.state.single.desktops)) this.knownDesktops.add(key)
    for (const key of opts.knownDesktops ?? []) if (key) this.knownDesktops.add(key)
  }

  snapshot(): PresenceSettings {
    return clone(this.state)
  }

  get mode(): AgentUsageMode {
    return this.state.mode
  }

  private save(): void {
    this.persist(this.snapshot())
  }

  registerDesktop(desktopKey: string): void {
    if (!desktopKey) return
    this.knownDesktops.add(desktopKey)
  }

  knownDesktopKeys(): string[] {
    return [...this.knownDesktops]
  }

  /** 当前桌面没有记录时：multi 默认显示知了；single / multi-sync 使用全局状态 */
  effectiveDesktop(desktopKey: string): DesktopPresence {
    if (this.state.mode === 'single') {
      const layout = this.state.single.desktops[desktopKey] ?? {}
      return {
        visibleAgentIds: this.state.single.visible ? [MAIN_AGENT_ID] : [],
        currentAgentId: this.state.single.visible ? MAIN_AGENT_ID : null,
        petPositions: layout.petPosition ? { [MAIN_AGENT_ID]: clone(layout.petPosition) } : {},
        panels: layout.panel ? { [MAIN_AGENT_ID]: clone(layout.panel) } : {},
        recentAgentIds: [MAIN_AGENT_ID]
      }
    }
    if (this.state.mode === 'multi-sync') {
      const synced = this.state.synced
      return {
        visibleAgentIds: clone(synced.visibleAgentIds),
        currentAgentId: synced.currentAgentId,
        petPositions: clone(synced.petPositions),
        panels: clone(synced.panels),
        recentAgentIds: clone(synced.recentAgentIds)
      }
    }
    const stored = this.state.desktops[desktopKey]
    if (stored) return clone(stored)
    return defaultDesktopPresence()
  }

  desktopState(desktopKey: string): DesktopPresence {
    return this.effectiveDesktop(desktopKey)
  }

  private ensureDesktop(desktopKey: string): DesktopPresence {
    if (this.state.mode === 'single') {
      // 单智能体模式只有知了；调用方一般走 show / hide 的全局分支
      const layout = (this.state.single.desktops[desktopKey] ??= {})
      if (!layout.panel) layout.panel = { open: false, x: 0, y: 0 }
      return this.effectiveDesktop(desktopKey)
    }
    if (this.state.mode === 'multi-sync') {
      this.knownDesktops.add(desktopKey)
      return {
        visibleAgentIds: this.state.synced.visibleAgentIds,
        currentAgentId: this.state.synced.currentAgentId,
        petPositions: this.state.synced.petPositions,
        panels: this.state.synced.panels,
        recentAgentIds: this.state.synced.recentAgentIds
      }
    }
    if (!this.state.desktops[desktopKey]) {
      this.state.desktops[desktopKey] = defaultDesktopPresence()
    }
    if (!this.state.desktops[desktopKey].recentAgentIds) {
      this.state.desktops[desktopKey].recentAgentIds = [...this.state.desktops[desktopKey].visibleAgentIds]
    }
    this.knownDesktops.add(desktopKey)
    return this.state.desktops[desktopKey]
  }

  activeAgentIds(): string[] {
    if (this.state.mode === 'single') {
      return this.state.single.visible ? [MAIN_AGENT_ID] : []
    }
    if (this.state.mode === 'multi-sync') {
      return [...this.state.synced.visibleAgentIds]
    }
    if (!this.knownDesktops.size) {
      // 还没有任何真实桌面信息时，多智能体模式按「新桌面默认知了」处理
      return [MAIN_AGENT_ID]
    }
    const active = new Set<string>()
    for (const key of this.knownDesktops) {
      for (const id of this.effectiveDesktop(key).visibleAgentIds) active.add(id)
    }
    return [...active]
  }

  isAgentActive(agentId: string): boolean {
    return this.activeAgentIds().includes(agentId)
  }

  isVisibleOn(agentId: string, desktopKey: string): boolean {
    return this.effectiveDesktop(desktopKey).visibleAgentIds.includes(agentId)
  }

  currentAgent(desktopKey: string): string | null {
    return this.effectiveDesktop(desktopKey).currentAgentId
  }

  currentDesktopKeysFor(agentId: string): string[] {
    if (this.state.mode === 'single') {
      if (!this.state.single.visible) return []
      return [...this.knownDesktops]
    }
    if (this.state.mode === 'multi-sync') {
      if (this.state.synced.currentAgentId !== agentId || !this.isAgentActive(agentId)) return []
      return [...this.knownDesktops]
    }
    const out: string[] = []
    for (const key of this.knownDesktops) {
      const d = this.effectiveDesktop(key)
      if (d.currentAgentId === agentId && d.visibleAgentIds.includes(agentId)) out.push(key)
    }
    return out
  }

  /** 多个桌面同时是当前宠物时，用最近聚焦的那个作为 UI 桌面；否则第一个 */
  preferredDesktopFor(agentId: string): string | null {
    const current = this.currentDesktopKeysFor(agentId)
    if (!current.length) return null
    if (this.lastFocusedDesktopKey && current.includes(this.lastFocusedDesktopKey)) {
      return this.lastFocusedDesktopKey
    }
    return current[0]
  }

  markDesktopFocused(desktopKey: string): void {
    this.lastFocusedDesktopKey = desktopKey
  }

  lastFocusedDesktop(): string | null {
    return this.lastFocusedDesktopKey
  }

  setCurrent(agentId: string, desktopKey: string): boolean {
    this.markDesktopFocused(desktopKey)
    if (this.state.mode === 'single') {
      if (agentId !== MAIN_AGENT_ID || !this.state.single.visible) return false
      return true
    }
    if (this.state.mode === 'multi-sync') {
      if (!this.state.synced.visibleAgentIds.includes(agentId)) return false
      this.state.synced.currentAgentId = agentId
      const recent = this.state.synced.recentAgentIds.filter((id) => id !== agentId)
      this.state.synced.recentAgentIds = [agentId, ...recent]
      this.save()
      return true
    }
    const d = this.ensureDesktop(desktopKey)
    if (!d.visibleAgentIds.includes(agentId)) return false
    d.currentAgentId = agentId
    const recent = (d.recentAgentIds ?? []).filter((id) => id !== agentId)
    d.recentAgentIds = [agentId, ...recent]
    this.save()
    return true
  }

  /** 显示 / 隐藏一个身份在当前桌面；single 模式实际是全局开关 */
  showAgent(agentId: string, desktopKey: string): { changed: boolean } {
    if (this.state.mode === 'single') {
      if (agentId !== MAIN_AGENT_ID) return { changed: false }
      const changed = !this.state.single.visible
      this.state.single.visible = true
      this.save()
      return { changed }
    }
    if (this.state.mode === 'multi-sync') {
      if (this.state.synced.visibleAgentIds.includes(agentId)) return { changed: false }
      this.state.synced.visibleAgentIds = [...this.state.synced.visibleAgentIds, agentId]
      if (!this.state.synced.currentAgentId) this.state.synced.currentAgentId = agentId
      this.state.synced.recentAgentIds = this.state.synced.recentAgentIds.filter((id) => id !== agentId)
      if (this.state.synced.currentAgentId === agentId) {
        this.state.synced.recentAgentIds = [agentId, ...this.state.synced.recentAgentIds]
      }
      this.save()
      return { changed: true }
    }
    const d = this.ensureDesktop(desktopKey)
    if (d.visibleAgentIds.includes(agentId)) return { changed: false }
    d.visibleAgentIds = [...d.visibleAgentIds, agentId]
    if (!d.currentAgentId) d.currentAgentId = agentId
    d.recentAgentIds = (d.recentAgentIds ?? []).filter((id) => id !== agentId)
    if (d.currentAgentId === agentId) d.recentAgentIds = [agentId, ...d.recentAgentIds]
    this.save()
    return { changed: true }
  }

  hideAgent(agentId: string, desktopKey: string): HideAgentResult {
    if (this.state.mode === 'single') {
      if (agentId !== MAIN_AGENT_ID) {
        return { agentId, desktopKey, changed: false, nowInactive: true, scope: 'all' }
      }
      const changed = this.state.single.visible
      this.state.single.visible = false
      for (const layout of Object.values(this.state.single.desktops)) {
        if (layout.panel) layout.panel.open = false
      }
      this.save()
      return { agentId, desktopKey, changed, nowInactive: true, scope: 'all' }
    }
    if (this.state.mode === 'multi-sync') {
      if (!this.state.synced.visibleAgentIds.includes(agentId)) {
        return { agentId, desktopKey, changed: false, nowInactive: true, scope: 'all' }
      }
      this.state.synced.visibleAgentIds = this.state.synced.visibleAgentIds.filter((id) => id !== agentId)
      this.state.synced.recentAgentIds = this.state.synced.recentAgentIds.filter((id) => id !== agentId)
      if (this.state.synced.currentAgentId === agentId) {
        this.state.synced.currentAgentId =
          this.state.synced.recentAgentIds.find((id) =>
            this.state.synced.visibleAgentIds.includes(id)
          ) ??
          this.state.synced.visibleAgentIds[0] ??
          null
      }
      if (this.state.synced.panels[agentId]) this.state.synced.panels[agentId].open = false
      this.save()
      return { agentId, desktopKey, changed: true, nowInactive: true, scope: 'all' }
    }
    const d = this.ensureDesktop(desktopKey)
    if (!d.visibleAgentIds.includes(agentId)) {
      return {
        agentId,
        desktopKey,
        changed: false,
        nowInactive: !this.isAgentActive(agentId),
        scope: this.isAgentActive(agentId) ? 'desktop' : 'all'
      }
    }
    d.visibleAgentIds = d.visibleAgentIds.filter((id) => id !== agentId)
    d.recentAgentIds = (d.recentAgentIds ?? []).filter((id) => id !== agentId)
    if (d.panels[agentId]) d.panels[agentId].open = false
    if (d.currentAgentId === agentId) {
      const fallback = (d.recentAgentIds ?? []).find((id) => d.visibleAgentIds.includes(id)) ?? d.visibleAgentIds[0] ?? null
      d.currentAgentId = fallback
    }
    this.save()
    const nowInactive = !this.isAgentActive(agentId)
    return { agentId, desktopKey, changed: true, nowInactive, scope: nowInactive ? 'all' : 'desktop' }
  }

  /** 多智能体模式的「在所有桌面隐藏」；它会停止该身份的全部工作 */
  hideAgentEverywhere(agentId: string): HideAgentResult {
    if (this.state.mode === 'single') {
      const r = this.hideAgent(agentId, this.lastFocusedDesktopKey ?? '')
      return { ...r, scope: 'all' }
    }
    if (this.state.mode === 'multi-sync') {
      return this.hideAgent(agentId, this.lastFocusedDesktopKey ?? '')
    }
    if (!this.knownDesktops.size && !Object.keys(this.state.desktops).length) {
      // 没有任何桌面记录时，至少把当前视角记为已隐藏，避免「缺省知了」把它重新填回
      this.knownDesktops.add('__known__')
    }
    let changed = false
    for (const key of [...this.knownDesktops]) {
      const d = this.ensureDesktop(key)
      if (!d.visibleAgentIds.includes(agentId)) continue
      d.visibleAgentIds = d.visibleAgentIds.filter((id) => id !== agentId)
      d.recentAgentIds = (d.recentAgentIds ?? []).filter((id) => id !== agentId)
      if (d.currentAgentId === agentId) {
        d.currentAgentId =
          (d.recentAgentIds ?? []).find((id) => d.visibleAgentIds.includes(id)) ?? d.visibleAgentIds[0] ?? null
      }
      if (d.panels[agentId]) d.panels[agentId].open = false
      changed = true
    }
    if (changed) this.save()
    return { agentId, changed, nowInactive: !this.isAgentActive(agentId), scope: 'all' }
  }

  hideAllOnDesktop(desktopKey: string): string[] {
    const ids = this.effectiveDesktop(desktopKey).visibleAgentIds.slice()
    for (const id of ids) this.hideAgent(id, desktopKey)
    return ids
  }

  /**
   * 首次进入所有桌面一致模式时，用当前模式正在显示的身份初始化：
   * - 从按桌面模式进入：取各桌面可见身份的并集，保证原本在某个桌面用到的身份切换后不会消失；
   * - 从单智能体进入：沿用知了的全局显示状态；
   * - 位置 / 浮层取最近聚焦桌面的一份，之后由所有桌面共享；同一组窗口固定在所有桌面。
   */
  private initializeSyncedLayout(): void {
    if (this.state.mode === 'multi-sync' || this.state.synced.initialized) return
    const keys = [...this.knownDesktops]
    const visible: string[] = []
    const visibleSet = new Set<string>()
    const addVisible = (id: string | null | undefined): void => {
      if (!id || visibleSet.has(id)) return
      visibleSet.add(id)
      visible.push(id)
    }
    const states: Array<{ key: string; state: DesktopPresence }> = []
    if (this.state.mode === 'multi') {
      for (const key of keys) {
        const state = this.effectiveDesktop(key)
        states.push({ key, state })
        for (const id of state.visibleAgentIds) addVisible(id)
      }
      if (!states.length) {
        const state = this.effectiveDesktop('')
        states.push({ key: '', state })
        for (const id of state.visibleAgentIds) addVisible(id)
      }
    } else if (this.state.single.visible) {
      addVisible(MAIN_AGENT_ID)
    }

    let current: string | null = null
    if (this.lastFocusedDesktopKey) {
      const focused = this.effectiveDesktop(this.lastFocusedDesktopKey).currentAgentId
      if (focused && visibleSet.has(focused)) current = focused
    }
    if (!current) {
      current =
        states.find(({ state }) => state.currentAgentId && visibleSet.has(state.currentAgentId))?.state
          .currentAgentId ?? null
    }
    if (!current) current = visible[0] ?? null

    const recent: string[] = []
    const addRecent = (id: string | null | undefined): void => {
      if (!id || !visibleSet.has(id) || recent.includes(id)) return
      recent.push(id)
    }
    addRecent(current)
    for (const { state } of states) {
      if (state.currentAgentId) addRecent(state.currentAgentId)
      for (const id of state.recentAgentIds ?? []) addRecent(id)
    }
    for (const id of visible) addRecent(id)

    const layoutKey = this.lastFocusedDesktopKey ?? keys[0] ?? ''
    const petPositions: Record<string, PetPosition> = {}
    const panels: Record<string, PanelState> = {}
    if (this.state.mode === 'single') {
      const layout = this.state.single.desktops[layoutKey]
      if (this.state.single.visible && layout?.petPosition) {
        petPositions[MAIN_AGENT_ID] = clone(layout.petPosition)
      }
      if (this.state.single.visible && layout?.panel) panels[MAIN_AGENT_ID] = clone(layout.panel)
    } else {
      const state = this.effectiveDesktop(layoutKey)
      for (const [id, pos] of Object.entries(state.petPositions)) {
        if (visibleSet.has(id)) petPositions[id] = clone(pos)
      }
      for (const [id, panel] of Object.entries(state.panels)) {
        if (visibleSet.has(id)) panels[id] = clone(panel)
      }
    }

    this.state.synced = {
      initialized: true,
      visibleAgentIds: visible,
      currentAgentId: current,
      recentAgentIds: recent,
      petPositions,
      panels
    }
  }

  setMode(mode: AgentUsageMode): ModeSwitchResult {
    if (!isAgentUsageMode(mode)) {
      return {
        previousMode: this.state.mode,
        mode: this.state.mode,
        previousActiveAgentIds: this.activeAgentIds(),
        activeAgentIds: this.activeAgentIds(),
        stoppedAgentIds: []
      }
    }
    const previousMode = this.state.mode
    const previousActive = this.activeAgentIds()
    if (previousMode === mode) {
      return {
        previousMode,
        mode,
        previousActiveAgentIds: previousActive,
        activeAgentIds: previousActive,
        stoppedAgentIds: []
      }
    }
    if (mode === 'multi-sync') this.initializeSyncedLayout()
    this.state.mode = mode
    const active = this.activeAgentIds()
    const stoppedAgentIds = previousActive.filter((id) => !active.includes(id))
    this.save()
    return {
      previousMode,
      mode,
      previousActiveAgentIds: previousActive,
      activeAgentIds: active,
      stoppedAgentIds
    }
  }

  setSingleVisible(visible: boolean): HideAgentResult {
    const before = this.state.mode === 'single' ? this.state.single.visible : null
    this.state.mode = 'single'
    this.state.single.visible = visible
    if (!visible) {
      for (const layout of Object.values(this.state.single.desktops)) {
        if (layout.panel) layout.panel.open = false
      }
    }
    this.save()
    return {
      agentId: MAIN_AGENT_ID,
      changed: before !== visible,
      nowInactive: !visible,
      scope: visible ? 'desktop' : 'all'
    }
  }

  setPetPosition(agentId: string, desktopKey: string, pos: PetPosition): void {
    if (this.state.mode === 'single') {
      if (agentId !== MAIN_AGENT_ID) return
      const layout = (this.state.single.desktops[desktopKey] ??= {})
      layout.petPosition = clone(pos)
      this.save()
      return
    }
    const d = this.ensureDesktop(desktopKey)
    d.petPositions[agentId] = clone(pos)
    this.save()
  }

  petPosition(agentId: string, desktopKey: string): PetPosition | undefined {
    return this.effectiveDesktop(desktopKey).petPositions[agentId]
  }

  panelState(agentId: string, desktopKey: string): PanelState | undefined {
    return this.effectiveDesktop(desktopKey).panels[agentId]
  }

  openPanel(
    agentId: string,
    desktopKey: string,
    bounds?: { x: number; y: number; displayId?: string; width?: number; height?: number }
  ): PanelState | null {
    if (!this.isVisibleOn(agentId, desktopKey)) return null
    const current = this.panelState(agentId, desktopKey)
    const next: PanelState = {
      open: true,
      x: bounds?.x ?? current?.x ?? 0,
      y: bounds?.y ?? current?.y ?? 0,
      ...(bounds?.displayId ?? current?.displayId ? { displayId: bounds?.displayId ?? current?.displayId } : {}),
      ...(bounds?.width !== undefined
        ? { width: bounds.width }
        : current?.width !== undefined
          ? { width: current.width }
          : {}),
      ...(bounds?.height !== undefined
        ? { height: bounds.height }
        : current?.height !== undefined
          ? { height: current.height }
          : {})
    }
    if (this.state.mode === 'single') {
      if (agentId !== MAIN_AGENT_ID) return null
      const layout = (this.state.single.desktops[desktopKey] ??= {})
      layout.panel = next
    } else {
      this.ensureDesktop(desktopKey).panels[agentId] = next
    }
    this.save()
    return clone(next)
  }

  closePanel(agentId: string, desktopKey: string): void {
    if (this.state.mode === 'single') {
      if (agentId !== MAIN_AGENT_ID) return
      const panel = this.state.single.desktops[desktopKey]?.panel
      if (panel) {
        panel.open = false
        this.save()
      }
      return
    }
    const d = this.ensureDesktop(desktopKey)
    if (d.panels[agentId]) {
      d.panels[agentId].open = false
      this.save()
    }
  }

  /**
   * 应用启动时调用：不恢复上次退出时开着的对话窗。
   * 只把 open 清掉，保留位置与尺寸，下次手动打开仍在原地。
   */
  closeAllPanels(): void {
    let changed = false
    if (this.state.mode === 'single') {
      for (const layout of Object.values(this.state.single.desktops)) {
        if (layout.panel?.open) {
          layout.panel.open = false
          changed = true
        }
      }
    } else if (this.state.mode === 'multi-sync') {
      for (const panel of Object.values(this.state.synced.panels)) {
        if (panel.open) {
          panel.open = false
          changed = true
        }
      }
    } else {
      for (const desktop of Object.values(this.state.desktops)) {
        for (const panel of Object.values(desktop.panels)) {
          if (panel.open) {
            panel.open = false
            changed = true
          }
        }
      }
    }
    if (changed) this.save()
  }

  movePanel(agentId: string, desktopKey: string, x: number, y: number, displayId?: string): void {
    if (this.state.mode === 'single') {
      if (agentId !== MAIN_AGENT_ID) return
      const layout = (this.state.single.desktops[desktopKey] ??= {})
      layout.panel = {
        ...layout.panel,
        open: layout.panel?.open ?? true,
        x,
        y,
        ...(displayId ? { displayId } : {})
      }
    } else {
      const d = this.ensureDesktop(desktopKey)
      const cur = d.panels[agentId]
      d.panels[agentId] = {
        ...cur,
        open: cur?.open ?? true,
        x,
        y,
        ...(displayId ? { displayId } : {})
      }
    }
    this.save()
  }

  /** 记住用户拖拽调整后的完整面板大小；关闭 / 切换模式都不丢 */
  setPanelSize(agentId: string, desktopKey: string, width: number, height: number): void {
    const size = panelSizeFields({ width, height })
    if (size.width === undefined || size.height === undefined) return
    if (this.state.mode === 'single') {
      if (agentId !== MAIN_AGENT_ID) return
      const layout = (this.state.single.desktops[desktopKey] ??= {})
      if (!layout.panel) return
      layout.panel = { ...layout.panel, ...size }
    } else {
      const d = this.ensureDesktop(desktopKey)
      const cur = d.panels[agentId]
      if (!cur) return
      d.panels[agentId] = { ...cur, ...size }
    }
    this.save()
  }

  setFavorite(agentId: string, favorite: boolean): void {
    const next = new Set(this.state.favoriteAgentIds)
    if (favorite) next.add(agentId)
    else next.delete(agentId)
    this.state.favoriteAgentIds = [...next]
    this.save()
  }

  forgetAgent(agentId: string): boolean {
    let had = false
    for (const d of Object.values(this.state.desktops)) {
      if (d.visibleAgentIds.includes(agentId)) had = true
      d.visibleAgentIds = d.visibleAgentIds.filter((id) => id !== agentId)
      delete d.petPositions[agentId]
      delete d.panels[agentId]
      d.recentAgentIds = (d.recentAgentIds ?? []).filter((id) => id !== agentId)
      if (d.currentAgentId === agentId) d.currentAgentId = d.visibleAgentIds[0] ?? null
    }
    if (this.state.synced.visibleAgentIds.includes(agentId)) had = true
    this.state.synced.visibleAgentIds = this.state.synced.visibleAgentIds.filter((id) => id !== agentId)
    this.state.synced.recentAgentIds = this.state.synced.recentAgentIds.filter((id) => id !== agentId)
    if (this.state.synced.currentAgentId === agentId) {
      this.state.synced.currentAgentId =
        this.state.synced.recentAgentIds.find((id) =>
          this.state.synced.visibleAgentIds.includes(id)
        ) ??
        this.state.synced.visibleAgentIds[0] ??
        null
    }
    delete this.state.synced.petPositions[agentId]
    delete this.state.synced.panels[agentId]
    if (this.state.mode === 'single' && agentId === MAIN_AGENT_ID) {
      had = this.state.single.visible
      this.state.single.visible = false
    }
    this.state.favoriteAgentIds = this.state.favoriteAgentIds.filter((id) => id !== agentId)
    this.save()
    return had
  }
}

function loadPresence(): PresenceSettings {
  try {
    return normalizePresence(readDataJson<unknown>(FILE, null))
  } catch {
    return defaultPresenceSettings()
  }
}

export const presenceManager = new PresenceManager(loadPresence(), {
  persist: (settings) => writeDataJson(FILE, settings)
})
