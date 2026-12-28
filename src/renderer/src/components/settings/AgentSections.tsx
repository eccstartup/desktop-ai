import { useCallback, useEffect, useMemo, useState } from 'react'
import {
  agentUsageModeLabel,
  isMultiAgentMode,
  type AgentEnvironmentUpdate,
  type AgentIdentity,
  type AgentToolSelection,
  type AgentUpdate,
  type AgentUsageMode,
  type PeerThread,
  type PeerTrust,
  type PresenceSettings
} from '../../../../shared/agents'
import type { Settings } from '../../../../shared/types'
import { PetAvatar, avatarLabel } from '../Avatar'
import { RecordsDrawer } from './RecordsDrawer'
import { DrawerPager, DrawerSearch } from './controls'
import { IdentityPromptSettings } from './ModelSections'
import { fallbackDesktopUnit, usePlatformInfo } from '../../hooks/usePlatform'

const ACTIVE_THREAD_STATUSES = ['queued', 'running', 'pending-confirm', 'waiting-user']

function threadIsActive(thread: PeerThread): boolean {
  return ACTIVE_THREAD_STATUSES.includes(thread.status)
}

interface FormState {
  name: string
  description: string
  callable: boolean
  shareWork: boolean
  workspaceRoot: string
  permissionProfileId: string
  toolsEnabled: string
  mcpServers: string
  skills: string
  modelProvider: string
  model: string
  voiceEngine: '' | 'say' | 'deepseek'
  voiceName: string
  dsVoice: 'stella' | 'tide'
  extraInstructions: string
  agentPrompt: string
}

function listText(value: string[] | null | undefined): string {
  return Array.isArray(value) ? value.join(', ') : ''
}

function parseList(value: string): string[] | null {
  const list = value
    .split(/[,，\n]/)
    .map((x) => x.trim())
    .filter(Boolean)
  return list.length ? list : null
}

function formFromAgent(agent: AgentIdentity): FormState {
  const env = agent.environment
  return {
    name: agent.name,
    description: agent.description,
    callable: agent.callable,
    shareWork: agent.shareWork,
    workspaceRoot: env.workspaceRoot,
    permissionProfileId: env.permissionProfileId,
    toolsEnabled:
      env.tools.enabled === '*' || !env.tools.enabled ? '*' : env.tools.enabled.join(', '),
    mcpServers: listText(env.tools.mcpServers),
    skills: listText(env.tools.skills),
    modelProvider: env.model?.providerId ?? '',
    model: env.model?.model ?? '',
    voiceEngine: env.voice?.engine ?? '',
    voiceName: env.voice?.name ?? '',
    dsVoice: env.voice?.dsVoice ?? 'stella',
    extraInstructions: agent.identity.extraInstructions ?? '',
    agentPrompt: agent.identity.agentPrompt ?? ''
  }
}

const field = (
  label: string,
  value: string,
  onChange: (value: string) => void,
  placeholder = '',
  multiline = false
) => (
  <label className="agent-field">
    <span>{label}</span>
    {multiline ? (
      <textarea
        className="input"
        value={value}
        placeholder={placeholder}
        onChange={(e) => onChange(e.target.value)}
      />
    ) : (
      <input
        className="input"
        value={value}
        placeholder={placeholder}
        onChange={(e) => onChange(e.target.value)}
      />
    )}
  </label>
)

/** 使用方式与身份：模式切换、身份列表与新建/复制；身份提示词收在高级块。 */
export function AgentUsageSettings({
  onNote,
  settings,
  onPatch
}: {
  onNote: (text: string) => void
  settings: Settings
  onPatch: (patch: Partial<Settings>) => Promise<void>
}) {
  const [agents, setAgents] = useState<AgentIdentity[]>([])
  const [presence, setPresence] = useState<PresenceSettings | null>(null)
  const [editingId, setEditingId] = useState<string | null>(null)
  const [form, setForm] = useState<FormState | null>(null)
  const [newName, setNewName] = useState('')
  const [cloneFrom, setCloneFrom] = useState('')
  const [busy, setBusy] = useState(false)
  const platform = usePlatformInfo()
  const desktopUnit = platform?.desktopUnit ?? fallbackDesktopUnit()
  const DESKTOP = desktopUnit === 'space' ? '桌面' : '显示器'
  const modeLabel = (target: AgentUsageMode): string => agentUsageModeLabel(target, desktopUnit)

  const refresh = useCallback(async () => {
    const [list, p] = await Promise.all([window.zhiliao.agentsList(), window.zhiliao.presenceGet()])
    setAgents(list)
    setPresence(p)
    return { list, p }
  }, [])

  useEffect(() => {
    void refresh()
    return window.zhiliao.onEvent((evt) => {
      if (evt.type === 'agents:changed' && evt.agents) setAgents(evt.agents)
      if (evt.type === 'presence:changed' && evt.presence) setPresence(evt.presence)
      if (evt.type === 'agents:changed' || evt.type === 'presence:changed') void refresh()
    })
  }, [refresh])

  const mainId = useMemo(() => agents.find((a) => a.kind === 'main')?.id ?? 'zhiliao', [agents])
  const mode: AgentUsageMode = presence?.mode ?? 'single'
  const multiAgentMode = isMultiAgentMode(mode)
  const syncedMode = mode === 'multi-sync'

  const ensureMulti = async (): Promise<boolean> => {
    if (multiAgentMode) return true
    const preview = await window.zhiliao.presencePreviewMode('multi')
    const stopped = preview.result?.stoppedAgentIds ?? []
    const stoppedText = stopped.length
      ? `\n\n这些身份在新模式下会停止当前工作：${stopped.map((id) => agents.find((a) => a.id === id)?.name ?? id).join('、')}\n已停止的工作不会自动恢复。`
      : ''
    if (
      !window.confirm(
        `单智能体模式只有知了。新建 / 调出其他身份需要切换到多智能体模式，切换后各模式的显示布局都会保留。${stoppedText}\n继续？`
      )
    ) {
      return false
    }
    const res = await window.zhiliao.presenceSetMode('multi')
    if (!res.ok) {
      onNote(res.error ?? '切换失败')
      return false
    }
    await refresh()
    return true
  }

  const switchMode = async (next: AgentUsageMode): Promise<void> => {
    if (next === mode) return
    const preview = await window.zhiliao.presencePreviewMode(next)
    const stopped = preview.result?.stoppedAgentIds ?? []
    if (stopped.length) {
      const names = stopped.map((id) => agents.find((a) => a.id === id)?.name ?? id).join('、')
      if (
        !window.confirm(
          `切换到${modeLabel(next)}模式后，这些身份在新模式下不可见 / 不可用，它们当前的工作会停止：\n${names}\n\n身份定义、context、环境和各模式的显示布局都会保留，已停止的工作不会自动恢复。继续？`
        )
      ) {
        return
      }
    }
    setBusy(true)
    try {
      const res = await window.zhiliao.presenceSetMode(next)
      if (!res.ok) onNote(res.error ?? '切换失败')
      else {
        await refresh()
        onNote(`已切换到${modeLabel(next)}模式，恢复了该模式上次的布局`)
      }
    } finally {
      setBusy(false)
    }
  }

  const startEdit = (agent: AgentIdentity): void => {
    setEditingId(agent.id)
    setForm(formFromAgent(agent))
  }

  const saveEdit = async (): Promise<void> => {
    if (!editingId || !form) return
    setBusy(true)
    try {
      const tools: AgentToolSelection = {
        enabled:
          form.toolsEnabled.trim() === '*' || !form.toolsEnabled.trim()
            ? '*'
            : form.toolsEnabled
                .split(/[,，\n]/)
                .map((x) => x.trim())
                .filter(Boolean),
        mcpServers: parseList(form.mcpServers),
        skills: parseList(form.skills)
      }
      const environment: AgentEnvironmentUpdate = {
        workspaceRoot: form.workspaceRoot,
        permissionProfileId: form.permissionProfileId,
        tools,
        model: form.model.trim()
          ? { providerId: form.modelProvider.trim() || undefined, model: form.model.trim() }
          : null
      }
      if (form.voiceEngine === 'say') {
        environment.voice = { engine: 'say', name: form.voiceName.trim() || undefined }
      } else if (form.voiceEngine === 'deepseek') {
        environment.voice = { engine: 'deepseek', dsVoice: form.dsVoice }
      } else {
        environment.voice = null
      }
      const patch: AgentUpdate = {
        name: form.name,
        description: form.description,
        callable: form.callable,
        shareWork: form.shareWork,
        identity: {
          extraInstructions: form.extraInstructions,
          agentPrompt: form.agentPrompt
        },
        environment
      }
      const res = await window.zhiliao.agentUpdate(editingId, patch)
      if (!res.ok) {
        onNote(res.error ?? '保存失败')
        return
      }
      setEditingId(null)
      setForm(null)
      await refresh()
      onNote('身份与环境已保存')
    } finally {
      setBusy(false)
    }
  }

  const create = async (): Promise<void> => {
    const name = newName.trim()
    if (!name) {
      onNote('先给新身份起个名字')
      return
    }
    if (!(await ensureMulti())) return
    setBusy(true)
    try {
      const res = await window.zhiliao.agentCreate({
        name,
        description: '',
        cloneFromId: cloneFrom || undefined,
        ...(cloneFrom ? { cloneIdentity: true, cloneEnvironment: true } : {})
      })
      if (!res.ok) onNote(res.error ?? '创建失败')
      else {
        setNewName('')
        setCloneFrom('')
        await refresh()
        onNote(`已创建身份「${name}」`)
      }
    } finally {
      setBusy(false)
    }
  }

  const clone = async (agent: AgentIdentity): Promise<void> => {
    if (!(await ensureMulti())) return
    const res = await window.zhiliao.agentClone(agent.id, { name: `${agent.name} 副本` })
    if (!res.ok) onNote(res.error ?? '复制失败')
    else {
      await refresh()
      onNote(`已复制「${agent.name}」的人设与环境（不复制 context）`)
    }
  }

  const remove = async (agent: AgentIdentity): Promise<void> => {
    if (agent.kind === 'main') {
      onNote('主身份不可删除')
      return
    }
    if (
      !window.confirm(
        `删除身份「${agent.name}」？会清理它的会话、记忆和任务记录，但不会删除它的工作区文件。`
      )
    ) {
      return
    }
    const res = await window.zhiliao.agentDelete(agent.id)
    if (!res.ok) onNote(res.error ?? '删除失败')
    else {
      await refresh()
      onNote('身份已删除')
    }
  }

  const hide = async (agent: AgentIdentity, everywhere: boolean): Promise<void> => {
    const global = everywhere || mode === 'single' || syncedMode
    const res = global
      ? await window.zhiliao.presenceHideEverywhere(agent.id)
      : await window.zhiliao.presenceHide(agent.id)
    if (!res.ok) onNote(res.error ?? '隐藏失败')
    else {
      await refresh()
      onNote(global ? `已在所有${DESKTOP}隐藏「${agent.name}」` : `已在当前${DESKTOP}隐藏「${agent.name}」`)
    }
  }

  const show = async (agent: AgentIdentity): Promise<void> => {
    if (mode === 'single' && agent.id !== mainId) {
      if (!(await ensureMulti())) return
    }
    const res = await window.zhiliao.presenceShow(agent.id)
    if (!res.ok) onNote(res.error ?? '显示失败')
    else {
      await refresh()
      onNote(`${syncedMode ? `已在所有${DESKTOP}显示` : `已在当前${DESKTOP}显示`}「${agent.name}」`)
    }
  }

  return (
    <>
      <section className="sec">
        <h2>新建身份</h2>
        <p className="row-desc">起个名字就能创建。人设、模型和工具可以之后再调整。</p>
        <form className="agent-create-form" onSubmit={(event) => {
          event.preventDefault()
          if (!busy) void create()
        }}>
          <div className="agent-create">
            <input
              className="input"
              aria-label="身份名称"
              placeholder="例如：写作助手"
              value={newName}
              onChange={(e) => setNewName(e.target.value)}
            />
            <button type="submit" className="btn btn--primary btn--sm" disabled={busy || !newName.trim()}>
              新建身份
            </button>
          </div>
          <details className="set-advanced">
            <summary>{cloneFrom ? '已选择要复制的身份' : '从已有身份复制（可选）'}</summary>
            <label className="agent-field">
              <span>选择人设和环境</span>
              <select className="select" value={cloneFrom} onChange={(e) => setCloneFrom(e.target.value)}>
                <option value="">使用默认环境</option>
                {agents.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
              </select>
            </label>
            <p className="row-desc">复制人设与环境。新身份拥有自己的会话、记忆和任务。</p>
          </details>
        </form>
      </section>

      <section className="sec">
        <h2>智能体使用方式</h2>
        <p className="row-desc">
          {desktopUnit === 'space'
            ? `单智能体模式只有知了，显示 / 隐藏同步到所有${DESKTOP}；多智能体模式可以让多个完整身份按${DESKTOP}分别调出 / 隐藏，也可以选「所有${DESKTOP}一致」让每个${DESKTOP}显示同一组身份。每个身份都有独立的 context 与环境；隐藏会停止相关工作。`
            : '单智能体模式只有知了，显示 / 隐藏全局同步；多智能体模式可以让多个完整身份按显示器分别调出 / 隐藏，也可以选「全局一致」共享同一组身份和显示状态。每个身份都有独立的 context 与环境；隐藏会停止相关工作。'}
        </p>
        <div className="agent-modes">
          <button
            className={`agent-mode ${mode === 'single' ? 'agent-mode--on' : ''}`}
            disabled={busy}
            onClick={() => void switchMode('single')}
          >
            <strong>单智能体（默认）</strong>
            <span>只用知了；它的显示 / 隐藏在所有{DESKTOP}同步</span>
          </button>
          <button
            className={`agent-mode ${mode === 'multi' ? 'agent-mode--on' : ''}`}
            disabled={busy}
            onClick={() => void switchMode('multi')}
          >
            <strong>多智能体（按{DESKTOP}分别调出）</strong>
            <span>所有身份可按{DESKTOP}分别调出；每个{DESKTOP}可以同时多只宠物</span>
          </button>
          <button
            className={`agent-mode ${mode === 'multi-sync' ? 'agent-mode--on' : ''}`}
            disabled={busy}
            onClick={() => void switchMode('multi-sync')}
          >
            <strong>{desktopUnit === 'space' ? `多智能体（所有${DESKTOP}一致）` : '多智能体（全局一致）'}</strong>
            <span>
              {desktopUnit === 'space'
                ? `每个${DESKTOP}显示同一组身份；显示 / 隐藏和当前宠物同步到所有${DESKTOP}`
                : '所有显示器共享同一组身份和显示状态；宠物拖到哪块屏就显示在哪块屏'}
            </span>
          </button>
        </div>
        <p className="row-desc">
          切换模式会恢复该模式上次保存的布局；只有在新模式下不可见 / 不可用的身份会停止当前工作，已停止的工作不会自动恢复。
          {desktopUnit === 'space' ? `「所有${DESKTOP}一致」首次进入时会沿用当前各${DESKTOP}正在显示的身份并集。` : '「全局一致」首次进入时会沿用当前各显示器正在显示的身份并集。'}
          {desktopUnit === 'display' ? ' 宠物只在当前虚拟桌面可见，切换虚拟桌面不会跟随。' : ''}
        </p>
        <label className="agent-checks">
          <input
            type="checkbox"
            checked={settings.collaboration.autoShareSummary}
            onChange={(e) =>
              void onPatch({
                collaboration: {
                  ...settings.collaboration,
                  autoShareSummary: e.target.checked
                }
              })
            }
          />
          任务成功后自动把摘要共享给当前活动的智能体会话（只共享摘要，不共享私有 context / 环境）
        </label>
      </section>

      <section className="sec">
        <h2>身份 · {agents.length}</h2>
        {agents.map((agent) => (
          <div className="agent-card" key={agent.id}>
            <div className="agent-card-head">
              <div className="agent-avatar" title={`${agent.name} · ${avatarLabel(agent.avatar)}`}>
                <PetAvatar avatar={agent.avatar} size={40} animate={false} />
              </div>
              <div className="row-main">
                <div className="row-label">
                  {agent.name}
                  <span className="pill pill--ok">{agent.kind === 'main' ? '主身份' : '对等身份'}</span>
                  {agent.callable ? (
                    <span className="pill">可被呼叫</span>
                  ) : (
                    <span className="pill pill--warn">不可呼叫</span>
                  )}
                  {agent.shareWork ? (
                    <span className="pill">可读工作内容</span>
                  ) : (
                    <span className="pill pill--warn">不可读工作内容</span>
                  )}
                </div>
                <div className="row-desc">
                  {agent.description || '（没有描述）'} · 工作区：{agent.environment.workspaceRoot} ·
                  权限档案：{agent.environment.permissionProfileId}
                  {agent.environment.model?.model
                    ? ` · 模型覆盖：${agent.environment.model.providerId ?? ''}${agent.environment.model.providerId ? '/' : ''}${agent.environment.model.model}`
                    : ' · 模型跟随全局'}
                </div>
              </div>
              <div className="agent-actions">
                <button className="btn btn--sm" disabled={busy} onClick={() => startEdit(agent)}>
                  编辑
                </button>
                <button className="btn btn--sm" disabled={busy} onClick={() => void clone(agent)}>
                  复制
                </button>
                {agent.kind !== 'main' && (
                  <button
                    className="btn btn--danger btn--sm"
                    disabled={busy}
                    onClick={() => void remove(agent)}
                  >
                    删除
                  </button>
                )}
              </div>
            </div>
            <div className="agent-actions agent-actions--bottom">
              {syncedMode ? (
                <>
                  <button
                    className="btn btn--ghost btn--sm"
                    disabled={busy}
                    onClick={() => void show(agent)}
                  >
                    在所有{DESKTOP}显示
                  </button>
                  <button
                    className="btn btn--ghost btn--sm"
                    disabled={busy}
                    onClick={() => void hide(agent, true)}
                  >
                    在所有{DESKTOP}隐藏
                  </button>
                </>
              ) : (
                <>
                  <button
                    className="btn btn--ghost btn--sm"
                    disabled={busy}
                    onClick={() => void show(agent)}
                  >
                    在当前{DESKTOP}显示
                  </button>
                  <button
                    className="btn btn--ghost btn--sm"
                    disabled={busy}
                    onClick={() => void hide(agent, false)}
                  >
                    在当前{DESKTOP}隐藏
                  </button>
                  {mode === 'multi' && (
                    <button
                      className="btn btn--ghost btn--sm"
                      disabled={busy}
                      onClick={() => void hide(agent, true)}
                    >
                      在所有{DESKTOP}隐藏
                    </button>
                  )}
                </>
              )}
            </div>
            {editingId === agent.id && form && (
              <div className="agent-form">
                <div className="agent-form-grid">
                  {field('名字', form.name, (v) => setForm({ ...form, name: v }))}
                  {field('描述', form.description, (v) => setForm({ ...form, description: v }))}
                </div>
                <details className="set-advanced">
                  <summary>工作区、工具、模型和权限</summary>
                  <div className="agent-form-grid">
                    {field('工作区 / 项目根目录', form.workspaceRoot, (v) =>
                      setForm({ ...form, workspaceRoot: v })
                    )}
                    <label className="agent-field">
                      <span>权限档案</span>
                      <select
                        className="select"
                        value={form.permissionProfileId}
                        onChange={(e) => setForm({ ...form, permissionProfileId: e.target.value })}
                      >
                        <option value="default">默认（遵守全局确认与硬安全规则）</option>
                        <option value="readonly">只读</option>
                        <option value="strict">严格确认（界面 / 写入 / 执行 / 联网逐次确认）</option>
                      </select>
                    </label>
                    {field('启用的工具（* 为全部，或逗号分隔）', form.toolsEnabled, (v) =>
                      setForm({ ...form, toolsEnabled: v })
                    )}
                    {field('MCP servers（留空为全部）', form.mcpServers, (v) =>
                      setForm({ ...form, mcpServers: v })
                    )}
                    {field('Skills（留空为全部）', form.skills, (v) => setForm({ ...form, skills: v }))}
                    {field(
                      '模型供应商（留空跟随全局）',
                      form.modelProvider,
                      (v) => setForm({ ...form, modelProvider: v }),
                      'deepseek'
                    )}
                    {field(
                      '模型（留空跟随全局）',
                      form.model,
                      (v) => setForm({ ...form, model: v }),
                      'deepseek-flash'
                    )}
                    <label className="agent-field">
                      <span>声音（留空跟随全局）</span>
                      <select
                        className="select"
                        value={form.voiceEngine}
                        onChange={(e) =>
                          setForm({ ...form, voiceEngine: e.target.value as FormState['voiceEngine'] })
                        }
                      >
                        <option value="">跟随全局</option>
                        <option value="say">
                        {desktopUnit === 'space' ? 'macOS 系统语音' : 'Windows 系统语音'}
                      </option>
                        <option value="deepseek">DeepSeek 语音</option>
                      </select>
                    </label>
                    {form.voiceEngine === 'say' &&
                      field('系统语音名', form.voiceName, (v) => setForm({ ...form, voiceName: v }), 'Tingting')}
                    {form.voiceEngine === 'deepseek' && (
                      <label className="agent-field">
                        <span>DeepSeek 音色</span>
                        <select
                          className="select"
                          value={form.dsVoice}
                          onChange={(e) =>
                            setForm({ ...form, dsVoice: e.target.value as 'stella' | 'tide' })
                          }
                        >
                          <option value="stella">Stella（女声）</option>
                          <option value="tide">Tide（男声）</option>
                        </select>
                      </label>
                    )}
                  </div>
                  <div className="agent-form-grid">
                    {field('额外人设 / 指令', form.extraInstructions, (v) =>
                      setForm({ ...form, extraInstructions: v }), '', true
                    )}
                    {field('Agent 身份提示词（留空用默认）', form.agentPrompt, (v) =>
                      setForm({ ...form, agentPrompt: v }), '', true
                    )}
                  </div>
                  <div className="agent-checks">
                    <label>
                      <input
                        type="checkbox"
                        checked={form.callable}
                        onChange={(e) => setForm({ ...form, callable: e.target.checked })}
                      />
                      可被其他活跃智能体呼叫 / 发消息
                    </label>
                    <label>
                      <input
                        type="checkbox"
                        checked={form.shareWork}
                        onChange={(e) => setForm({ ...form, shareWork: e.target.checked })}
                      />
                      允许其他活跃智能体读取工作内容（状态 / 摘要 / 产物）
                    </label>
                  </div>
                </details>
                <div className="agent-actions">
                  <button
                    className="btn btn--primary btn--sm"
                    disabled={busy}
                    onClick={() => void saveEdit()}
                  >
                    保存
                  </button>
                  <button
                    className="btn btn--ghost btn--sm"
                    disabled={busy}
                    onClick={() => {
                      setEditingId(null)
                      setForm(null)
                    }}
                  >
                    取消
                  </button>
                </div>
              </div>
            )}
          </div>
        ))}
      </section>

      <IdentityPromptSettings onNote={onNote} />
    </>
  )
}

const THREAD_PAGE_SIZE = 20
const TRUST_PAGE_SIZE = 20

/** 智能体会话与信任：页面只放摘要与入口，会话 / 信任列表在抽屉里按需加载。 */
export function AgentCollabSettings({
  onNote,
  settings,
  onPatch
}: {
  onNote: (text: string) => void
  settings: Settings
  onPatch: (patch: Partial<Settings>) => Promise<void>
}) {
  const [agents, setAgents] = useState<AgentIdentity[]>([])
  const [threads, setThreads] = useState<PeerThread[]>([])
  const [trusts, setTrusts] = useState<PeerTrust[]>([])
  const [drawer, setDrawer] = useState<'threads' | 'trusts' | null>(null)
  const [drawerTab, setDrawerTab] = useState<'threads' | 'trusts'>('threads')
  const [threadQuery, setThreadQuery] = useState('')
  const [threadScope, setThreadScope] = useState<'all' | 'active' | 'finished'>('all')
  const [cleanupDays, setCleanupDays] = useState(30)
  const [threadPage, setThreadPage] = useState(0)
  const [trustPage, setTrustPage] = useState(0)
  const platform = usePlatformInfo()
  const DESKTOP = (platform?.desktopUnit ?? fallbackDesktopUnit()) === 'space' ? '桌面' : '显示器'

  const refresh = useCallback(async () => {
    const [list, peerThreads, peerTrusts] = await Promise.all([
      window.zhiliao.agentsList(),
      window.zhiliao.peerThreads(),
      window.zhiliao.peerTrusts()
    ])
    setAgents(list)
    setThreads(peerThreads)
    setTrusts(peerTrusts)
  }, [])

  useEffect(() => {
    void refresh()
    return window.zhiliao.onEvent((evt) => {
      if (evt.type === 'agents:changed' || evt.type === 'peer:thread') void refresh()
    })
  }, [refresh])

  const nameOf = (id: string): string => {
    if (id === 'user') return '用户'
    if (id === 'system') return '系统'
    return agents.find((a) => a.id === id)?.name ?? id
  }

  const matchingThreads = useMemo(() => {
    const query = threadQuery.trim().toLowerCase()
    return threads.filter((thread) => {
      const active = threadIsActive(thread)
      if (threadScope === 'active' && !active) return false
      if (threadScope === 'finished' && active) return false
      if (!query) return true
      const haystack = [
        nameOf(thread.callerAgentId),
        nameOf(thread.targetAgentId),
        ...thread.participantAgentIds.map((id) => nameOf(id)),
        thread.title,
        thread.conversationId,
        String(thread.sessionIndex),
        thread.callerAgentId,
        thread.targetAgentId,
        thread.kind,
        thread.status,
        thread.delivery,
        thread.originDesktopKey,
        thread.uiDesktopKey ?? '',
        ...thread.messages.map((m) => `${nameOf(m.from)} ${m.text}`)
      ]
        .join('\n')
        .toLowerCase()
      return haystack.includes(query)
    })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [threads, threadQuery, threadScope, agents])

  useEffect(() => {
    setThreadPage(0)
  }, [threadQuery, threadScope])

  const threadPageCount = Math.max(1, Math.ceil(matchingThreads.length / THREAD_PAGE_SIZE))
  const visibleThreads = matchingThreads.slice(
    threadPage * THREAD_PAGE_SIZE,
    (threadPage + 1) * THREAD_PAGE_SIZE
  )
  const trustPageCount = Math.max(1, Math.ceil(trusts.length / TRUST_PAGE_SIZE))
  const visibleTrusts = trusts.slice(trustPage * TRUST_PAGE_SIZE, (trustPage + 1) * TRUST_PAGE_SIZE)
  const activeThreadCount = threads.filter(threadIsActive).length

  const pruneThreads = async (): Promise<void> => {
    const days = Math.floor(Number(cleanupDays))
    if (!Number.isFinite(days) || days <= 0) {
      onNote('请输入大于 0 的天数')
      return
    }
    if (!window.confirm(`清理已结束且超过 ${days} 天的协作记录？不会删除已完成的工作或产物。`)) return
    const res = await window.zhiliao.peerPruneFinished(days)
    await refresh()
    onNote(res.removed ? `已清理 ${res.removed} 条协作记录` : '没有需要清理的协作记录')
  }

  const stopThread = async (thread: PeerThread): Promise<void> => {
    const res = await window.zhiliao.peerThreadStop(thread.id)
    if (!res.ok) onNote(res.error ?? '停止线程失败')
    else {
      await refresh()
      onNote(`已停止线程，停止任务 ${res.stoppedTaskIds?.length ?? 0} 个`)
    }
  }

  const removeThread = async (thread: PeerThread): Promise<void> => {
    if (!window.confirm('删除这条协作记录？不会删除已完成的工作或产物。')) return
    const res = await window.zhiliao.peerThreadDelete(thread.id)
    if (!res.ok) onNote(res.error ?? '删除失败')
    else {
      await refresh()
      onNote('智能体会话记录已删除')
    }
  }

  const revokeTrust = async (trust: PeerTrust): Promise<void> => {
    const res = await window.zhiliao.peerTrustRevoke(trust.callerAgentId, trust.targetAgentId)
    if (!res.ok) onNote('撤销信任失败')
    else {
      await refresh()
      onNote(`已撤销「${nameOf(trust.callerAgentId)}」对「${nameOf(trust.targetAgentId)}」的委托信任`)
    }
  }

  const openDrawer = (tab: 'threads' | 'trusts'): void => {
    setDrawerTab(tab)
    setDrawer(tab)
  }

  return (
    <>
      <section className="sec">
        <h2>智能体会话与信任</h2>
        <p className="row-desc">
          每个智能体对话可以有多个互相隔离的 session；每条会话都有自己的窗口和共享消息时间线。可以在这里打开指定
          session；工作内容只返回状态、摘要、产物与任务共享项，不包含私有 context 或环境。
        </p>
        <div className="row">
          <div className="row-main">
            <div className="row-label">
              智能体会话 · {threads.length}
              <span className="pill">进行中 {activeThreadCount}</span>
            </div>
            <div className="row-desc">搜索、筛选、打开独立窗口、停止或删除会话；默认展开在抽屉里。</div>
          </div>
          <button className="btn btn--ghost btn--sm" onClick={() => openDrawer('threads')}>
            查看会话记录
          </button>
        </div>
        <div className="row">
          <div className="row-main">
            <div className="row-label">委托信任 · {trusts.length}</div>
            <div className="row-desc">
              任务委托首次需要用户确认；批准后记住这条信任，之后同一方向不再逐次确认。可随时撤销。
            </div>
          </div>
          <button className="btn btn--ghost btn--sm" onClick={() => openDrawer('trusts')}>
            查看委托信任
          </button>
        </div>
        <div className="agent-field">
          <span>已结束协作记录自动保留天数（0 = 不自动清理）</span>
          <input
            className="input"
            type="number"
            min={0}
            value={settings.collaboration.finishedRetentionDays}
            onChange={(e) => {
              const days = Math.max(0, Math.floor(Number(e.target.value) || 0))
              void onPatch({
                collaboration: { ...settings.collaboration, finishedRetentionDays: days }
              })
            }}
          />
        </div>
        <p className="row-desc">
          只清理已结束（完成 / 失败 / 停止）的记录；进行中的线程不会被自动清理，原始工作 / 产物也不会被删除。
        </p>
      </section>

      <RecordsDrawer
        open={drawer !== null}
        title="智能体会话与信任"
        subtitle={`智能体会话 ${threads.length} 个 · 委托信任 ${trusts.length} 条`}
        onClose={() => setDrawer(null)}
        tabs={
          <>
            <button
              className={`records-tab ${drawerTab === 'threads' ? 'records-tab--on' : ''}`}
              onClick={() => setDrawerTab('threads')}
            >
              智能体会话
            </button>
            <button
              className={`records-tab ${drawerTab === 'trusts' ? 'records-tab--on' : ''}`}
              onClick={() => setDrawerTab('trusts')}
            >
              委托信任
            </button>
          </>
        }
      >
        {drawerTab === 'threads' ? (
          <>
            <div className="records-toolbar">
              <DrawerSearch
                value={threadQuery}
                onChange={setThreadQuery}
                placeholder={`搜索身份、群名、消息内容、${DESKTOP}或状态`}
              />
              <select
                className="select"
                value={threadScope}
                onChange={(e) => setThreadScope(e.target.value as 'all' | 'active' | 'finished')}
              >
                <option value="all">全部会话</option>
                <option value="active">进行中</option>
                <option value="finished">已结束</option>
              </select>
            </div>
            <div className="records-toolbar">
              <input
                className="input input--mini"
                type="number"
                min={1}
                value={cleanupDays}
                onChange={(e) => setCleanupDays(Number(e.target.value))}
                aria-label="清理天数"
                style={{ width: 90 }}
              />
              <button className="btn btn--ghost btn--sm" onClick={() => void pruneThreads()}>
                清理超过该天数的已结束线程
              </button>
            </div>
            {threads.length === 0 && <div className="records-empty">还没有智能体会话。</div>}
            {threads.length > 0 && matchingThreads.length === 0 && (
              <div className="records-empty">没有匹配的智能体会话。</div>
            )}
            <DrawerPager
              page={threadPage}
              pageCount={threadPageCount}
              total={matchingThreads.length}
              onPage={setThreadPage}
            />
            {visibleThreads.map((thread) => {
              const active = threadIsActive(thread)
              return (
                <div className="agent-card" key={thread.id}>
                  <div className="agent-card-head">
                    <div className="row-main">
                      <div className="row-label">
                        {thread.title}
                        <span className="pill">
                          {thread.conversationKind === 'group' ? '群聊' : '双人'} · session{' '}
                          {thread.sessionIndex}
                        </span>
                        <span
                          className={`pill ${active ? 'pill--warn' : thread.status === 'done' ? 'pill--ok' : ''}`}
                        >
                          {thread.status}
                        </span>
                        <span className="pill">{thread.delivery === 'queue' ? '排队' : '插进来'}</span>
                      </div>
                      <div className="row-desc">
                        参与者：{thread.participantAgentIds.map((id) => nameOf(id)).join('、')} · 来源{DESKTOP}：
                        {thread.originDesktopKey}
                        {thread.uiDesktopKey ? ` · UI ${DESKTOP}：${thread.uiDesktopKey}` : ''} ·{' '}
                        {thread.messages.length} 条消息
                      </div>
                    </div>
                    <div className="agent-actions">
                      <button
                        className="btn btn--ghost btn--sm"
                        onClick={() => void window.zhiliao.peerThreadOpen(thread.id)}
                      >
                        在消息中心打开
                      </button>
                      {active && (
                        <button
                          className="btn btn--danger btn--sm"
                          onClick={() => void stopThread(thread)}
                        >
                          停止
                        </button>
                      )}
                      {!active && (
                        <button
                          className="btn btn--ghost btn--sm"
                          onClick={() => void removeThread(thread)}
                        >
                          删除
                        </button>
                      )}
                    </div>
                  </div>
                  <details className="thread-messages">
                    <summary>查看消息</summary>
                    {thread.messages.map((m) => (
                      <div className="thread-message" key={m.id}>
                        <strong>{nameOf(m.from)}</strong>
                        <span>{new Date(m.ts).toLocaleString('zh-CN')}</span>
                        <p>{m.text}</p>
                      </div>
                    ))}
                  </details>
                </div>
              )
            })}
          </>
        ) : (
          <>
            {trusts.length === 0 && <div className="records-empty">还没有委托信任。</div>}
            <DrawerPager
              page={trustPage}
              pageCount={trustPageCount}
              total={trusts.length}
              onPage={setTrustPage}
            />
            {visibleTrusts.map((trust) => (
              <div className="row" key={`${trust.callerAgentId}|${trust.targetAgentId}`}>
                <div className="row-main">
                  <div className="row-label">
                    {nameOf(trust.callerAgentId)} → {nameOf(trust.targetAgentId)}
                  </div>
                  <div className="row-desc">
                    建立于 {new Date(trust.createdAt).toLocaleString('zh-CN')}
                  </div>
                </div>
                <button
                  className="btn btn--ghost btn--sm"
                  onClick={() => void revokeTrust(trust)}
                >
                  撤销
                </button>
              </div>
            ))}
          </>
        )}
      </RecordsDrawer>
    </>
  )
}
