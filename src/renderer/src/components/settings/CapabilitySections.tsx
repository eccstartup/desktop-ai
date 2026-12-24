import { useCallback, useEffect, useMemo, useState } from 'react'
import type { Settings } from '../../../../shared/types'
import type {
  MaterialMeta,
  MaterialSearchHit,
  MemoryRecord,
  SkillCandidate,
  SkillMeta
} from '../../../../shared/agent'
import { RecordsDrawer } from './RecordsDrawer'
import { DrawerPager, DrawerSearch, Num, Toggle } from './controls'

interface CapProps {
  settings: Settings
  patch: (p: Partial<Settings>) => Promise<void> | void
  onNote: (text: string) => void
}

export function WebSettings({ settings, patch, onNote }: CapProps) {
  const [testQuery, setTestQuery] = useState('')
  const [testResults, setTestResults] = useState<Array<{ title: string; url: string; snippet: string }>>([])

  const setWeb = (p: Partial<Settings['web']>): void => {
    void patch({ web: { ...settings.web, ...p } })
  }

  return (
    <section className="sec">
      <h2>联网搜索（DeepSeek Search &amp; Fetch）</h2>
      <div className="row">
        <div className="row-main">
          <div className="row-label">启用联网</div>
          <div className="row-desc">复用现有 DeepSeek Key；关闭后不注册 web_search / web_fetch</div>
        </div>
        <Toggle value={settings.web.enabled} onChange={(v) => setWeb({ enabled: v })} />
      </div>
      <div className="row">
        <div className="row-main">
          <div className="row-label">每任务 web_search 上限</div>
          <div className="row-desc">默认每任务 20 次（web_fetch 不计入）；达到上限暂停询问是否继续</div>
        </div>
        <Num
          value={settings.web.perTaskSearchLimit}
          min={0}
          onChange={(v) => setWeb({ perTaskSearchLimit: v })}
        />
      </div>
      <div className="row">
        <div className="row-main">
          <div className="row-label">单次结果数</div>
          <div className="row-desc">每次 web_search 返回的条数上限</div>
        </div>
        <Num
          value={settings.web.maxResults}
          min={1}
          max={50}
          onChange={(v) => setWeb({ maxResults: v })}
        />
      </div>
      <div className="row">
        <div className="row-main">
          <div className="row-label">搜索带正文</div>
          <div className="row-desc">includeContent 对应 need_content，返回更多正文</div>
        </div>
        <Toggle
          value={settings.web.includeContent}
          onChange={(v) => setWeb({ includeContent: v })}
        />
      </div>
      <div className="row">
        <div className="row-main">
          <div className="row-label">每次搜索前确认</div>
          <div className="row-desc">确认模式 ask 时每次搜索前询问</div>
        </div>
        <Toggle
          value={settings.web.confirmMode === 'ask'}
          onChange={(v) => setWeb({ confirmMode: v ? 'ask' : 'auto' })}
        />
      </div>
      <div className="key-row">
        <input
          className="input"
          placeholder="输入测试查询…"
          value={testQuery}
          onChange={(e) => setTestQuery(e.target.value)}
        />
        <button
          className="btn btn--ghost"
          onClick={() =>
            void window.zhiliao.webTest(testQuery).then((r) => {
              if (r.ok) {
                setTestResults(r.results ?? [])
                onNote(`搜索通了，返回 ${r.results?.length ?? 0} 条`)
              } else onNote(`搜索失败：${r.error}`)
            })
          }
        >
          试搜一次
        </button>
        <button
          className="btn btn--ghost"
          onClick={() => void window.zhiliao.webClearCache().then(() => onNote('联网缓存已清空'))}
        >
          清空缓存
        </button>
      </div>
      {testResults.length > 0 && (
        <div className="row-desc">
          {testResults.map((r, i) => (
            <div key={r.url}>
              [{i + 1}] {r.title} · {r.url}
            </div>
          ))}
        </div>
      )}
    </section>
  )
}

const MEMORY_PAGE_SIZE = 20

export function MemorySettings({ settings, patch, onNote }: CapProps) {
  const [memories, setMemories] = useState<MemoryRecord[]>([])
  const [loaded, setLoaded] = useState(false)
  const [query, setQuery] = useState('')
  const [page, setPage] = useState(0)
  const [open, setOpen] = useState(false)

  const refresh = useCallback(() => {
    void window.zhiliao
      .memoryList()
      .then((list) => {
        setMemories(list)
        setLoaded(true)
      })
      .catch(() => setLoaded(true))
  }, [])

  useEffect(() => {
    if (open) refresh()
  }, [open, refresh])

  const setMemory = (p: Partial<Settings['memory']>): void => {
    void patch({ memory: { ...settings.memory, ...p } })
  }

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase()
    if (!q) return memories
    return memories.filter((m) =>
      `${m.content} ${m.tags.join(' ')} ${m.kind} ${m.scope}`.toLowerCase().includes(q)
    )
  }, [memories, query])
  useEffect(() => {
    setPage(0)
  }, [query])
  const pageCount = Math.max(1, Math.ceil(filtered.length / MEMORY_PAGE_SIZE))
  const visible = filtered.slice(page * MEMORY_PAGE_SIZE, (page + 1) * MEMORY_PAGE_SIZE)

  return (
    <>
      <section className="sec">
        <h2>记忆</h2>
        <div className="row">
          <div className="row-main">
            <div className="row-label">启用长期记忆</div>
            <div className="row-desc">偏好 / 环境事实 / 任务经历；敏感信息自动拒绝写入</div>
          </div>
          <Toggle
            value={settings.memory.enabled}
            onChange={(v) => setMemory({ enabled: v })}
          />
        </div>
        <div className="row">
          <div className="row-main">
            <div className="row-label">自动写入策略</div>
            <div className="row-desc">low-risk：低风险偏好自动写；all：全部询问；manual：只手动</div>
          </div>
          <select
            className="input input--mini"
            value={settings.memory.autoWrite}
            onChange={(e) => setMemory({ autoWrite: e.target.value as Settings['memory']['autoWrite'] })}
          >
            <option value="low-risk">低风险自动</option>
            <option value="all">全部询问</option>
            <option value="manual">仅手动</option>
          </select>
        </div>
        <div className="row">
          <div className="row-main">
            <div className="row-label">每次注入条数</div>
            <div className="row-desc">按问题检索后最多带入多少条记忆（越大越占上下文）</div>
          </div>
          <Num value={settings.memory.topK} min={1} max={30} onChange={(v) => setMemory({ topK: v })} />
        </div>
        <div className="row">
          <div className="row-main">
            <div className="row-label">管理记忆</div>
            <div className="row-desc">查看、搜索、置顶、删除与清空全部记忆；列表在右侧抽屉里展开</div>
          </div>
          <button className="btn btn--ghost btn--sm" onClick={() => setOpen(true)}>
            管理记忆
          </button>
        </div>
      </section>
      <RecordsDrawer
        open={open}
        title="管理记忆"
        subtitle={`${memories.length} 条记忆`}
        onClose={() => setOpen(false)}
      >
        <div className="records-toolbar">
          <DrawerSearch value={query} onChange={setQuery} placeholder="搜索记忆内容 / 标签…" />
        </div>
        {!loaded ? (
          <div className="records-empty">正在读取记忆…</div>
        ) : filtered.length === 0 ? (
          <div className="records-empty">{memories.length ? '没有匹配的记忆。' : '还没有记忆。'}</div>
        ) : (
          <>
            <DrawerPager page={page} pageCount={pageCount} total={filtered.length} onPage={setPage} />
            {visible.map((m) => (
              <div className="row" key={m.id}>
                <div className="row-main">
                  <div className="row-label">
                    [{m.id}] {m.content.slice(0, 120)}
                  </div>
                  <div className="row-desc">
                    {m.kind} · {m.scope} · 来源 {m.source} · confidence {m.confidence}
                  </div>
                </div>
                <button
                  className="btn btn--ghost btn--sm"
                  onClick={() => void window.zhiliao.memoryPin(m.id, !m.pinned).then(refresh)}
                >
                  {m.pinned ? '取消置顶' : '置顶'}
                </button>
                <button
                  className="btn btn--ghost btn--sm"
                  onClick={() => void window.zhiliao.memoryDelete(m.id).then(refresh)}
                >
                  删除
                </button>
              </div>
            ))}
          </>
        )}
        <div className="row-actions records-footer-actions">
          <button
            className="btn btn--danger btn--sm"
            onClick={() => {
              if (!window.confirm('确定清空全部记忆？此操作无法恢复。')) return
              void window.zhiliao.memoryClear().then(() => {
                onNote('已清空全部记忆')
                refresh()
              })
            }}
          >
            清空全部记忆
          </button>
        </div>
      </RecordsDrawer>
    </>
  )
}

const SKILL_PAGE_SIZE = 20

export function SkillsSettings({ settings, patch, onNote }: CapProps) {
  const [skills, setSkillList] = useState<SkillMeta[]>([])
  const [candidates, setCandidates] = useState<SkillCandidate[]>([])
  const [loaded, setLoaded] = useState(false)
  const [open, setOpen] = useState(false)
  const [tab, setTab] = useState<'installed' | 'candidates'>('installed')
  const [query, setQuery] = useState('')
  const [page, setPage] = useState(0)
  const [editingSkill, setEditingSkill] = useState<{ name: string; builtin: boolean } | null>(null)
  const [editBody, setEditBody] = useState('')

  const refresh = useCallback(() => {
    void Promise.all([window.zhiliao.skillsList(), window.zhiliao.skillCandidates()])
      .then(([list, cands]) => {
        setSkillList(list)
        setCandidates(cands)
        setLoaded(true)
      })
      .catch(() => setLoaded(true))
  }, [])

  useEffect(() => {
    if (!open) return
    refresh()
    return window.zhiliao.onEvent((evt) => {
      if (evt.type === 'skills:changed') refresh()
    })
  }, [open, refresh])

  const setSkills = (p: Partial<Settings['skills']>): void => {
    void patch({ skills: { ...settings.skills, ...p } })
  }

  const q = query.trim().toLowerCase()
  const filteredSkills = useMemo(
    () =>
      q
        ? skills.filter((s) => `${s.name} ${s.description}`.toLowerCase().includes(q))
        : skills,
    [skills, q]
  )
  const filteredCandidates = useMemo(
    () =>
      q
        ? candidates.filter((c) => `${c.name} ${c.description}`.toLowerCase().includes(q))
        : candidates,
    [candidates, q]
  )
  useEffect(() => {
    setPage(0)
  }, [query, tab])
  const list = tab === 'installed' ? filteredSkills : filteredCandidates
  const pageCount = Math.max(1, Math.ceil(list.length / SKILL_PAGE_SIZE))

  return (
    <>
      <section className="sec">
        <h2>Skills</h2>
        <div className="row">
          <div className="row-main">
            <div className="row-label">创建技能</div>
            <div className="row-desc">
              {!settings.skills.enabled
                ? '开启下方 Skills 后可在聊天中创建。'
                : !settings.agent.enabled
                  ? '开启自动执行后可在聊天中创建。'
                  : '告诉知了要做什么，或让它把刚才的流程整理成技能草稿。'}
            </div>
          </div>
          <button
            className="btn btn--primary btn--sm"
            disabled={!settings.skills.enabled || !settings.agent.enabled}
            onClick={() => void window.zhiliao.showPanel('帮我创建一个技能，用来')}
          >
            在聊天里创建
          </button>
        </div>
        <div className="row">
          <div className="row-main">
            <div className="row-label">启用 Skills</div>
            <div className="row-desc">
              让知了使用已安装的技能。
            </div>
          </div>
          <Toggle
            value={settings.skills.enabled}
            onChange={(v) => setSkills({ enabled: v })}
          />
        </div>
        <div className="row">
          <div className="row-main">
            <div className="row-label">管理 Skills</div>
            <div className="row-desc">
              {loaded
                ? `已安装 ${skills.length} 个 · 自动沉淀候选 ${candidates.length} 条`
                : '查看已安装 Skills 与自动沉淀候选；列表在右侧抽屉里展开'}
            </div>
          </div>
          <button
            className="btn btn--ghost btn--sm"
            onClick={() =>
              void window.zhiliao.skillImport().then((r) => {
                onNote(r.ok ? `已导入 ${r.name}` : r.error ?? '导入失败')
                refresh()
              })
            }
          >
            导入现有技能
          </button>
          <button className="btn btn--ghost btn--sm" onClick={() => setOpen(true)}>
            管理 Skills
          </button>
        </div>
        <details className="set-advanced">
          <summary>脚本与技能文件</summary>
          <div className="row">
            <div className="row-main">
              <div className="row-label">脚本执行前确认</div>
              <div className="row-desc">导入时选择包含 SKILL.md 的文件夹，文件夹名需与技能名一致。</div>
            </div>
            <Toggle
              value={settings.skills.confirmScripts}
              onChange={(v) => setSkills({ confirmScripts: v })}
            />
          </div>
        </details>
      </section>
      <RecordsDrawer
        open={open}
        title="管理 Skills"
        subtitle={`已安装 ${skills.length} 个 · 自动沉淀候选 ${candidates.length} 条`}
        onClose={() => setOpen(false)}
        tabs={
          <>
            <button
              className={`records-tab ${tab === 'installed' ? 'records-tab--on' : ''}`}
              onClick={() => setTab('installed')}
            >
              已安装 · {skills.length}
            </button>
            <button
              className={`records-tab ${tab === 'candidates' ? 'records-tab--on' : ''}`}
              onClick={() => setTab('candidates')}
            >
              自动沉淀候选 · {candidates.length}
            </button>
          </>
        }
      >
        <div className="records-toolbar">
          <DrawerSearch value={query} onChange={setQuery} placeholder="搜索 Skills…" />
        </div>
        {!loaded ? (
          <div className="records-empty">正在读取 Skills…</div>
        ) : list.length === 0 ? (
          <div className="records-empty">
            {tab === 'installed'
              ? skills.length
                ? '没有匹配的 Skills。'
                : '还没有安装 Skills。'
              : candidates.length
                ? '没有匹配的候选。'
                : '没有自动沉淀候选。'}
          </div>
        ) : (
          <>
            <DrawerPager page={page} pageCount={pageCount} total={list.length} onPage={setPage} />
            {tab === 'installed'
              ? filteredSkills.slice(page * SKILL_PAGE_SIZE, (page + 1) * SKILL_PAGE_SIZE).map((s) => (
                  <div className="row" key={s.name}>
                    <div className="row-main">
                      <div className="row-label">
                        {s.name} {s.builtin ? <span className="pill">内置</span> : null}
                      </div>
                      <div className="row-desc">{s.description}</div>
                    </div>
                    <button
                      className="btn btn--ghost btn--sm"
                      onClick={() =>
                        void window.zhiliao.skillRead(s.name).then((r) => {
                          if (r) {
                            setEditingSkill({ name: r.name, builtin: r.builtin })
                            setEditBody(r.body)
                          }
                        })
                      }
                    >
                      查看/编辑
                    </button>
                    <button
                      className="btn btn--ghost btn--sm"
                      onClick={() => void window.zhiliao.skillToggle(s.name, false).then(refresh)}
                    >
                      停用
                    </button>
                  </div>
                ))
              : filteredCandidates
                  .slice(page * SKILL_PAGE_SIZE, (page + 1) * SKILL_PAGE_SIZE)
                  .map((c) => (
                    <div className="row" key={c.id}>
                      <div className="row-main">
                        <div className="row-label">
                          {c.name} <span className="pill pill--warn">自动沉淀候选</span>
                        </div>
                        <div className="row-desc">
                          {c.description} · 来自任务 {c.taskId}
                        </div>
                      </div>
                      <button
                        className="btn btn--primary btn--sm"
                        onClick={() =>
                          void window.zhiliao.skillAcceptCandidate(c.id).then((r) => {
                            onNote(r.ok ? `已保存 Skill：${r.name}` : r.error ?? '保存失败')
                            refresh()
                          })
                        }
                      >
                        保存为 Skill
                      </button>
                      <button
                        className="btn btn--ghost btn--sm"
                        onClick={() => void window.zhiliao.skillDismissCandidate(c.id).then(refresh)}
                      >
                        忽略
                      </button>
                    </div>
                  ))}
          </>
        )}
      </RecordsDrawer>

      {editingSkill && (
        <section className="sec">
          <h2>
            编辑 Skill：{editingSkill.name}
            {editingSkill.builtin ? '（保存后会生成用户覆盖）' : ''}
          </h2>
          <textarea
            className="input"
            rows={12}
            value={editBody}
            onChange={(e) => setEditBody(e.target.value)}
          />
          <div className="row-actions">
            <button
              className="btn btn--primary btn--sm"
              onClick={() => {
                void window.zhiliao.skillSave(editingSkill.name, editBody).then((r) => {
                  onNote(r.ok ? 'Skill 已保存' : r.error ?? '保存失败')
                  if (r.ok) setEditingSkill(null)
                  refresh()
                })
              }}
            >
              保存
            </button>
            <button className="btn btn--ghost btn--sm" onClick={() => setEditingSkill(null)}>
              关闭
            </button>
          </div>
        </section>
      )}
    </>
  )
}

const MATERIAL_PAGE_SIZE = 15

export function MaterialsSettings({ settings, onNote }: CapProps) {
  const [materials, setMaterials] = useState<MaterialMeta[]>([])
  const [loaded, setLoaded] = useState(false)
  const [materialAgents, setMaterialAgents] = useState<Array<{ id: string; name: string }>>([])
  const [materialUrl, setMaterialUrl] = useState('')
  const [materialOwner, setMaterialOwner] = useState('')
  const [materialQuery, setMaterialQuery] = useState('')
  const [materialHits, setMaterialHits] = useState<MaterialSearchHit[]>([])
  const [open, setOpen] = useState(false)
  const [drawerQuery, setDrawerQuery] = useState('')
  const [page, setPage] = useState(0)

  const refresh = useCallback(() => {
    void Promise.all([window.zhiliao.materialsList(), window.zhiliao.agentsList()])
      .then(([list, agents]) => {
        setMaterials(list)
        setMaterialAgents(agents.map((a) => ({ id: a.id, name: a.name })))
        setLoaded(true)
      })
      .catch(() => setLoaded(true))
  }, [])

  useEffect(() => {
    refresh()
  }, [refresh])

  const materialOwnerLabel = (id?: string): string =>
    id ? (materialAgents.find((a) => a.id === id)?.name ?? id) : '所有智能体共享'

  const filtered = useMemo(() => {
    const q = drawerQuery.trim().toLowerCase()
    if (!q) return materials
    return materials.filter((m) =>
      `${m.title} ${m.tags.join(' ')}`.toLowerCase().includes(q)
    )
  }, [materials, drawerQuery])
  useEffect(() => {
    setPage(0)
  }, [drawerQuery])
  const pageCount = Math.max(1, Math.ceil(filtered.length / MATERIAL_PAGE_SIZE))
  const visible = filtered.slice(page * MATERIAL_PAGE_SIZE, (page + 1) * MATERIAL_PAGE_SIZE)

  const searchMaterials = (): void => {
    const q = materialQuery.trim()
    if (!q) return
    void window.zhiliao.materialsSearch(q).then((r) => {
      if (!r.ok) onNote(r.error ?? '检索失败')
      setMaterialHits(r.hits ?? [])
    })
  }

  return (
    <>
      <section className="sec">
        <h2>资料</h2>
        <div className="row">
          <div className="row-main">
            <div className="row-label">新导入资料归属</div>
            <div className="row-desc">可只给当前智能体或共享给所有身份；已有资料的归属不能在这里改</div>
          </div>
          <select
            className="input input--mini"
            value={materialOwner}
            onChange={(e) => setMaterialOwner(e.target.value)}
          >
            <option value="">所有智能体共享</option>
            {materialAgents.map((a) => (
              <option key={a.id} value={a.id}>
                {a.name}
              </option>
            ))}
          </select>
        </div>
        <div className="row">
          <div className="row-main">
            <div className="row-label">导入资料</div>
            <div className="row-desc">
              用户资料库只读供智能体检索（Markdown/TXT/JSON/CSV，或网页正文）；检索结果按需读取，不会整天塞进上下文。
            </div>
          </div>
          <button
            className="btn btn--ghost btn--sm"
            onClick={() =>
              void window.zhiliao.materialsImportFile(materialOwner || undefined).then((r) => {
                onNote(
                  r.ok
                    ? r.duplicate
                      ? `资料已存在：${r.material?.title}`
                      : `已导入：${r.material?.title}`
                    : r.error ?? '导入失败'
                )
                refresh()
              })
            }
          >
            导入文件
          </button>
        </div>
        <div className="row">
          <div className="row-main">
            <div className="row-label">从网页导入</div>
            <div className="row-desc">抓取正文并保存在本地资料库，不作为指令执行</div>
          </div>
          <input
            className="input input--mini"
            placeholder="https://…"
            value={materialUrl}
            onChange={(e) => setMaterialUrl(e.target.value)}
          />
          <button
            className="btn btn--ghost btn--sm"
            onClick={() => {
              const url = materialUrl.trim()
              if (!url) return
              void window.zhiliao.materialsImportUrl(url, materialOwner || undefined).then((r) => {
                onNote(r.ok ? `已导入：${r.material?.title}` : r.error ?? '导入失败')
                setMaterialUrl('')
                refresh()
              })
            }}
          >
            导入网页
          </button>
        </div>
        <div className="row">
          <div className="row-main">
            <div className="row-label">检索测试</div>
            <div className="row-desc">
              输入问题查看命中章节、快照与字符定位；资料更新后新检索用最新版本，旧引用仍指向旧快照
            </div>
          </div>
          <input
            className="input input--mini"
            placeholder="例如：付款条件"
            value={materialQuery}
            onChange={(e) => setMaterialQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key !== 'Enter' || !e.nativeEvent.isComposing) return
              searchMaterials()
            }}
          />
          <button className="btn btn--ghost btn--sm" onClick={searchMaterials}>
            测试检索
          </button>
        </div>
        {materialHits.length > 0 && (
          <div className="material-hits">
            {materialHits.map((h) => (
              <div className="material-hit" key={`${h.materialId}:${h.chunkId}`}>
                <div className="row-label">
                  {h.title}
                  {h.heading ? ` · ${h.headingPath?.join(' › ') ?? h.heading}` : ''}
                  <span className="pill">
                    快照 {h.snapshotId ?? '—'}
                    {h.charStart !== undefined
                      ? ` · 字符 ${h.charStart}–${h.charEnd ?? h.charStart}`
                      : ''}
                  </span>
                </div>
                <div className="row-desc">{h.snippet.slice(0, 220)}</div>
              </div>
            ))}
          </div>
        )}
        <div className="row">
          <div className="row-main">
            <div className="row-label">管理资料</div>
            <div className="row-desc">
              {loaded
                ? `${materials.length} 份资料 · 刷新、定位原文、启用/停用与删除在抽屉里`
                : '查看全部资料；列表在右侧抽屉里展开'}
            </div>
          </div>
          <button className="btn btn--ghost btn--sm" onClick={() => setOpen(true)}>
            管理资料
          </button>
        </div>
      </section>
      <RecordsDrawer
        open={open}
        title="管理资料"
        subtitle={`${materials.length} 份资料`}
        onClose={() => setOpen(false)}
      >
        <div className="records-toolbar">
          <DrawerSearch value={drawerQuery} onChange={setDrawerQuery} placeholder="搜索资料标题 / 标签…" />
        </div>
        {!loaded ? (
          <div className="records-empty">正在读取资料…</div>
        ) : filtered.length === 0 ? (
          <div className="records-empty">{materials.length ? '没有匹配的资料。' : '还没有资料。'}</div>
        ) : (
          <>
            <DrawerPager page={page} pageCount={pageCount} total={filtered.length} onPage={setPage} />
            {visible.map((m) => (
              <div className="row" key={m.id}>
                <div className="row-main">
                  <div className="row-label">
                    {m.title}{' '}
                    <span className="pill">
                      {m.source.kind === 'web'
                        ? '网页'
                        : m.source.kind === 'file'
                          ? '文件'
                          : '粘贴文本'}
                    </span>
                    {(m.snapshotCount ?? 1) > 1 && (
                      <span className="pill pill--warn">版本 {m.snapshotCount ?? 1}</span>
                    )}
                  </div>
                  <div className="row-desc">
                    {m.chunkCount} 节 · {m.chars} 字
                    {m.tags.length ? ` · ${m.tags.join('、')}` : ''}
                    {` · ${materialOwnerLabel(m.ownerAgentId)}`}
                    {` · 最新快照 ${m.latestSnapshotId ?? '—'}`}
                    {` · 更新于 ${new Date(m.updatedAt).toLocaleString('zh-CN')}`}
                    {m.enabled ? '' : ' · 已停用'}
                    {m.source.kind === 'file' && m.source.path ? (
                      <div className="material-source" title={m.source.path}>
                        原文：{m.source.path}
                      </div>
                    ) : m.source.kind === 'web' && m.source.url ? (
                      <div className="material-source" title={m.source.url}>
                        原文：{m.source.url}
                      </div>
                    ) : null}
                  </div>
                </div>
                {m.source.kind !== 'text' && (
                  <button
                    className="btn btn--ghost btn--sm"
                    onClick={() => {
                      void window.zhiliao.materialsRefresh(m.id).then((r) => {
                        onNote(
                          r.ok
                            ? r.changed
                              ? `已生成新快照：${r.material?.title}`
                              : '来源内容未变化，沿用当前快照'
                            : r.error ?? '刷新失败'
                        )
                        refresh()
                      })
                    }}
                  >
                    刷新
                  </button>
                )}
                {(m.source.kind === 'file' || m.source.kind === 'web') && (
                  <button
                    className="btn btn--ghost btn--sm"
                    onClick={() => {
                      void window.zhiliao.materialsReveal(m.id).then((r) => {
                        if (!r.ok) onNote(r.error ?? '无法定位原文')
                      })
                    }}
                  >
                    {m.source.kind === 'web' ? '打开原网页' : '定位原文'}
                  </button>
                )}
                <button
                  className="btn btn--ghost btn--sm"
                  onClick={() => void window.zhiliao.materialsToggle(m.id, !m.enabled).then(refresh)}
                >
                  {m.enabled ? '停用' : '启用'}
                </button>
                <button
                  className="btn btn--ghost btn--sm"
                  onClick={() => {
                    if (!window.confirm(`删除资料「${m.title}」？`)) return
                    void window.zhiliao.materialsDelete(m.id).then(refresh)
                  }}
                >
                  删除
                </button>
              </div>
            ))}
          </>
        )}
      </RecordsDrawer>
    </>
  )
}

interface McpServerConfigView {
  type?: 'stdio' | 'http'
  command?: string
  args?: string[]
  env?: Record<string, string>
  url?: string
  headers?: Record<string, string>
  enabled?: boolean
  timeoutMs?: number
  tools?: { allow?: string[]; deny?: string[]; confirm?: string[] }
  exposure?: 'auto' | 'direct' | 'deferred'
  oauth?: {
    clientId?: string
    clientSecret?: string
    callbackPort?: number
    scope?: string
    clientName?: string
    authServerMetadataUrl?: string
  }
}

interface McpFormState {
  name: string
  type: 'stdio' | 'http'
  command: string
  argsText: string
  url: string
  envText: string
  headersText: string
  secretsText: string
  enabled: boolean
  exposure: 'auto' | 'direct' | 'deferred'
  oauthEnabled: boolean
  oauthClientId: string
  oauthCallbackPort: string
  oauthScope: string
  hint?: string
}

const MCP_TEMPLATES: Array<{
  id: string
  label: string
  desc: string
  requiresFolder?: boolean
  base: McpServerConfigView
  hint?: string
}> = [
  {
    id: 'filesystem',
    label: '本地文件夹',
    desc: '读写指定文件夹里的文件',
    requiresFolder: true,
    base: {
      type: 'stdio',
      command: 'npx',
      args: ['-y', '@modelcontextprotocol/server-filesystem']
    }
  },
  {
    id: 'memory',
    label: '持久记忆',
    desc: '知识图谱式长期记忆',
    base: { type: 'stdio', command: 'npx', args: ['-y', '@modelcontextprotocol/server-memory'] }
  },
  {
    id: 'sequential',
    label: '顺序思考',
    desc: '分步推理辅助',
    base: {
      type: 'stdio',
      command: 'npx',
      args: ['-y', '@modelcontextprotocol/server-sequential-thinking']
    }
  },
  {
    id: 'playwright',
    label: '浏览器自动化',
    desc: '用浏览器打开页面、点击、截图',
    base: { type: 'stdio', command: 'npx', args: ['-y', '@playwright/mcp@latest'] }
  },
  {
    id: 'github',
    label: 'GitHub',
    desc: '仓库、Issue、PR（需要 Token）',
    base: {
      type: 'stdio',
      command: 'npx',
      args: ['-y', '@modelcontextprotocol/server-github'],
      env: { GITHUB_PERSONAL_ACCESS_TOKEN: '${secret:github_token}' }
    },
    hint: '请在下方密钥里填写 github_token=你的 GitHub Token'
  }
]

function parseKv(text: string): Record<string, string> {
  const out: Record<string, string> = {}
  for (const line of text.split(/\r?\n/)) {
    const t = line.trim()
    if (!t || t.startsWith('#')) continue
    const i = t.indexOf('=')
    if (i <= 0) continue
    out[t.slice(0, i).trim()] = t.slice(i + 1).trim()
  }
  return out
}

function formatKv(obj?: Record<string, string>): string {
  return Object.entries(obj ?? {})
    .map(([k, v]) => `${k}=${v}`)
    .join('\n')
}

function parseArgs(text: string): string[] {
  const t = text.trim()
  if (!t) return []
  if (t.startsWith('[')) {
    try {
      const parsed = JSON.parse(t) as unknown
      if (Array.isArray(parsed)) return parsed.map(String)
    } catch {
      /* fall through */
    }
  }
  return t
    .split(/\r?\n/)
    .map((x) => x.trim())
    .filter(Boolean)
}

export function McpSettings({ onNote }: CapProps) {
  const [servers, setServers] = useState<
    Array<{
      name: string
      status: string
      lastError?: string
      oauth?: { authorized: boolean; configured: boolean; expiresAt?: number }
      tools: Array<{ mapped: string; original: string; risk: string }>
    }>
  >([])
  const [mcpJson, setMcpJson] = useState('')
  const [mcpRaw, setMcpRaw] = useState<Record<string, McpServerConfigView>>({})
  const [mcpEditing, setMcpEditing] = useState<McpFormState | null>(null)

  const refresh = useCallback(() => {
    void window.zhiliao
      .mcpList()
      .then((s) => setServers(s as typeof servers))
      .catch(() => undefined)
    void window.zhiliao
      .mcpRaw()
      .then((raw) => {
        setMcpRaw(raw as Record<string, McpServerConfigView>)
        setMcpJson(JSON.stringify({ mcpServers: raw }, null, 2))
      })
      .catch(() => undefined)
  }, [])

  useEffect(() => {
    refresh()
    const off = window.zhiliao.onEvent((evt) => {
      if (evt.type === 'mcp:changed') refresh()
    })
    return off
  }, [refresh])

  const openMcpEditor = (name?: string): void => {
    if (!name) {
      setMcpEditing({
        name: '',
        type: 'stdio',
        command: 'npx',
        argsText: '',
        url: '',
        envText: '',
        headersText: '',
        secretsText: '',
        enabled: true,
        exposure: 'auto',
        oauthEnabled: false,
        oauthClientId: '',
        oauthCallbackPort: '',
        oauthScope: ''
      })
      return
    }
    const cfg = mcpRaw[name] ?? {}
    setMcpEditing({
      name,
      type: cfg.type === 'http' || (!cfg.command && cfg.url) ? 'http' : 'stdio',
      command: cfg.command ?? '',
      argsText: (cfg.args ?? []).join('\n'),
      url: cfg.url ?? '',
      envText: formatKv(cfg.env),
      headersText: formatKv(cfg.headers),
      secretsText: '',
      enabled: cfg.enabled !== false,
      exposure: cfg.exposure ?? 'auto',
      oauthEnabled: Boolean(cfg.oauth),
      oauthClientId: cfg.oauth?.clientId ?? '',
      oauthCallbackPort: cfg.oauth?.callbackPort ? String(cfg.oauth.callbackPort) : '',
      oauthScope: cfg.oauth?.scope ?? ''
    })
  }

  const openMcpTemplate = (t: (typeof MCP_TEMPLATES)[number]): void => {
    const make = (extra: string[]): void => {
      setMcpEditing({
        name: t.id,
        type: 'stdio',
        command: t.base.command ?? 'npx',
        argsText: [...(t.base.args ?? []), ...extra].join('\n'),
        url: '',
        envText: formatKv(t.base.env),
        headersText: '',
        secretsText: '',
        enabled: true,
        exposure: 'auto',
        oauthEnabled: false,
        oauthClientId: '',
        oauthCallbackPort: '',
        oauthScope: '',
        hint: t.hint
      })
    }
    if (t.requiresFolder) {
      void window.zhiliao.pickFolder().then((r) => {
        if (r.ok && r.path) make([r.path])
        else onNote('已取消选择文件夹')
      })
    } else {
      make([])
    }
  }

  const saveMcpForm = async (): Promise<void> => {
    const form = mcpEditing
    if (!form) return
    const name = form.name.trim()
    if (!name) {
      onNote('请填写服务器名称')
      return
    }
    const old = mcpRaw[name] ?? {}
    const config: McpServerConfigView = { enabled: form.enabled }
    if (form.type === 'http') {
      const url = form.url.trim()
      if (!url) {
        onNote('请填写 HTTP URL')
        return
      }
      config.type = 'http'
      config.url = url
      const headers = parseKv(form.headersText)
      if (Object.keys(headers).length) config.headers = headers
    } else {
      const command = form.command.trim()
      if (!command) {
        onNote('请填写命令')
        return
      }
      config.type = 'stdio'
      config.command = command
      const args = parseArgs(form.argsText)
      if (args.length) config.args = args
      const env = parseKv(form.envText)
      if (Object.keys(env).length) config.env = env
    }
    if (old.tools) config.tools = old.tools
    config.exposure = form.exposure
    if (form.type === 'http' && form.oauthEnabled) {
      const port = Number(form.oauthCallbackPort)
      config.oauth = {
        ...(old.oauth ?? {}),
        clientId: form.oauthClientId.trim() || undefined,
        callbackPort: Number.isFinite(port) && port > 0 ? port : undefined,
        scope: form.oauthScope.trim() || undefined
      }
    }
    const secrets = parseKv(form.secretsText)
    if (Object.keys(secrets).length) await window.zhiliao.mcpSetSecrets(secrets)
    try {
      await window.zhiliao.mcpSaveServers({ ...mcpRaw, [name]: config })
      const r = await window.zhiliao.mcpTest(name)
      onNote(
        r.ok
          ? `已保存并连接，发现 ${r.tools ?? 0} 个工具`
          : `已保存，但连接失败：${r.error ?? '未知错误'}`
      )
      setMcpEditing(null)
      refresh()
    } catch (err) {
      onNote(`保存失败：${err instanceof Error ? err.message : String(err)}`)
    }
  }

  return (
    <section className="sec">
      <h2>MCP 服务器</h2>
      <div className="row">
        <div className="row-main">
          <div className="row-label">添加 MCP 服务器</div>
          <div className="row-desc">
            选一个模板自动生成配置，也可以让知了在聊天里帮你配置（说「帮我接入 GitHub MCP」），或者直接编辑 mcp.json 文件。
          </div>
        </div>
        <button className="btn btn--ghost btn--sm" onClick={() => openMcpEditor()}>
          自定义
        </button>
        <button
          className="btn btn--ghost btn--sm"
          onClick={() =>
            void window.zhiliao.mcpOpenConfig().then((r) => {
              onNote(r.ok ? `已打开文件夹 ${r.path ?? ''}` : r.error ?? '打开失败')
            })
          }
        >
          打开配置文件夹
        </button>
      </div>
      <div className="mcp-templates">
        {MCP_TEMPLATES.map((t) => (
          <button key={t.id} className="mcp-template" onClick={() => openMcpTemplate(t)}>
            <strong>{t.label}</strong>
            <span>{t.desc}</span>
          </button>
        ))}
      </div>
      {mcpEditing && (
        <div className="mcp-editor">
          <div className="row-label">配置 MCP 服务器</div>
          {mcpEditing.hint && <div className="row-desc">{mcpEditing.hint}</div>}
          <div className="key-row">
            <input
              className="input input--mini"
              placeholder="名称，如 filesystem"
              value={mcpEditing.name}
              onChange={(e) => setMcpEditing({ ...mcpEditing, name: e.target.value })}
            />
            <select
              className="input input--mini"
              value={mcpEditing.type}
              onChange={(e) =>
                setMcpEditing({ ...mcpEditing, type: e.target.value as 'stdio' | 'http' })
              }
            >
              <option value="stdio">stdio（命令）</option>
              <option value="http">HTTP</option>
            </select>
            <label className="row-desc">
              <input
                type="checkbox"
                checked={mcpEditing.enabled}
                onChange={(e) => setMcpEditing({ ...mcpEditing, enabled: e.target.checked })}
              />{' '}
              启用
            </label>
            <select
              className="input input--mini"
              title="MCP 工具暴露策略"
              value={mcpEditing.exposure}
              onChange={(e) =>
                setMcpEditing({
                  ...mcpEditing,
                  exposure: e.target.value as 'auto' | 'direct' | 'deferred'
                })
              }
            >
              <option value="auto">工具：自动</option>
              <option value="direct">工具：直接</option>
              <option value="deferred">工具：按需发现</option>
            </select>
          </div>
          {mcpEditing.type === 'http' ? (
            <>
              <input
                className="input"
                placeholder="https://example.com/mcp"
                value={mcpEditing.url}
                onChange={(e) => setMcpEditing({ ...mcpEditing, url: e.target.value })}
              />
              <textarea
                className="input"
                rows={2}
                placeholder={'Headers（每行 KEY=VALUE，可用 ${secret:key} 引用密钥）'}
                value={mcpEditing.headersText}
                onChange={(e) => setMcpEditing({ ...mcpEditing, headersText: e.target.value })}
              />
              <label className="row-desc">
                <input
                  type="checkbox"
                  checked={mcpEditing.oauthEnabled}
                  onChange={(e) => setMcpEditing({ ...mcpEditing, oauthEnabled: e.target.checked })}
                />{' '}
                需要 OAuth 授权（保存后在服务器行点「OAuth 登录」）
              </label>
              {mcpEditing.oauthEnabled && (
                <div className="key-row">
                  <input
                    className="input input--mini"
                    placeholder="Client ID（留空用动态注册）"
                    value={mcpEditing.oauthClientId}
                    onChange={(e) =>
                      setMcpEditing({ ...mcpEditing, oauthClientId: e.target.value })
                    }
                  />
                  <input
                    className="input input--mini"
                    placeholder="回调端口（可选）"
                    value={mcpEditing.oauthCallbackPort}
                    onChange={(e) =>
                      setMcpEditing({ ...mcpEditing, oauthCallbackPort: e.target.value })
                    }
                  />
                  <input
                    className="input input--mini"
                    placeholder="scope（可选）"
                    value={mcpEditing.oauthScope}
                    onChange={(e) => setMcpEditing({ ...mcpEditing, oauthScope: e.target.value })}
                  />
                </div>
              )}
            </>
          ) : (
            <>
              <input
                className="input input--mini"
                placeholder="命令，如 npx / node / uvx"
                value={mcpEditing.command}
                onChange={(e) => setMcpEditing({ ...mcpEditing, command: e.target.value })}
              />
              <textarea
                className="input"
                rows={3}
                placeholder="参数（每行一个，或 JSON 数组）"
                value={mcpEditing.argsText}
                onChange={(e) => setMcpEditing({ ...mcpEditing, argsText: e.target.value })}
              />
              <textarea
                className="input"
                rows={2}
                placeholder={'环境变量（每行 KEY=VALUE，可用 ${secret:key} 引用密钥）'}
                value={mcpEditing.envText}
                onChange={(e) => setMcpEditing({ ...mcpEditing, envText: e.target.value })}
              />
            </>
          )}
          <textarea
            className="input"
            rows={2}
            placeholder="密钥（每行 KEY=VALUE，会加密存入 mcp-secrets.bin；不要写进 mcp.json）"
            value={mcpEditing.secretsText}
            onChange={(e) => setMcpEditing({ ...mcpEditing, secretsText: e.target.value })}
          />
          <div className="row-actions">
            <button className="btn btn--primary btn--sm" onClick={() => void saveMcpForm()}>
              保存并测试
            </button>
            <button className="btn btn--ghost btn--sm" onClick={() => setMcpEditing(null)}>
              取消
            </button>
          </div>
        </div>
      )}
      {servers.map((s) => (
        <div className="row" key={s.name}>
          <div className="row-main">
            <div className="row-label">
              {s.name}{' '}
              <span
                className={`pill ${s.status === 'ready' ? 'pill--ok' : s.status === 'error' ? 'pill--warn' : ''}`}
              >
                {s.status}
              </span>
            </div>
            <div className="row-desc">
              {s.lastError
                ? `错误：${s.lastError}`
                : `${s.tools.length} 个工具：${s.tools
                    .map((t) => t.mapped)
                    .slice(0, 6)
                    .join(', ')}`}
            </div>
            {mcpRaw[s.name] && (
              <div className="row-desc">
                {mcpRaw[s.name].url
                  ? `HTTP：${mcpRaw[s.name].url}`
                  : `命令：${[mcpRaw[s.name].command, ...(mcpRaw[s.name].args ?? [])]
                      .filter(Boolean)
                      .join(' ')}`}
              </div>
            )}
          </div>
          {mcpRaw[s.name]?.url &&
            (mcpRaw[s.name]?.oauth ||
              s.oauth?.authorized ||
              /OAuth|HTTP 401/i.test(s.lastError ?? '')) && (
              <>
                {s.oauth?.authorized ? (
                  <button
                    className="btn btn--ghost btn--sm"
                    title={
                      s.oauth.expiresAt
                        ? `授权到期：${new Date(s.oauth.expiresAt).toLocaleString('zh-CN')}`
                        : undefined
                    }
                    onClick={() =>
                      void window.zhiliao.mcpOAuthLogout(s.name).then(() => {
                        onNote('已退出 MCP OAuth 授权')
                        refresh()
                      })
                    }
                  >
                    退出 OAuth
                  </button>
                ) : (
                  <button
                    className="btn btn--primary btn--sm"
                    onClick={() => {
                      onNote('请在弹出的浏览器完成 OAuth 授权…')
                      void window.zhiliao.mcpOAuthLogin(s.name).then((r) => {
                        onNote(r.error ?? (r.ok ? 'OAuth 授权完成' : 'OAuth 授权失败'))
                        refresh()
                      })
                    }}
                  >
                    OAuth 登录
                  </button>
                )}
              </>
            )}
          <button className="btn btn--ghost btn--sm" onClick={() => openMcpEditor(s.name)}>
            编辑
          </button>
          <button
            className="btn btn--ghost btn--sm"
            onClick={() =>
              void window.zhiliao.mcpTest(s.name).then((r) => {
                onNote(r.ok ? `连接成功，${r.tools ?? 0} 个工具` : r.error ?? '失败')
                refresh()
              })
            }
          >
            测试
          </button>
          <button
            className="btn btn--ghost btn--sm"
            onClick={() =>
              void window.zhiliao.mcpSetEnabled(s.name, s.status === 'disabled').then(refresh)
            }
          >
            {s.status === 'disabled' ? '启用' : '停用'}
          </button>
          <button
            className="btn btn--ghost btn--sm"
            onClick={() =>
              void window.zhiliao
                .mcpSetTools(s.name, {
                  allow: s.tools.filter((t) => t.risk === 'safe').map((t) => t.original),
                  deny: [],
                  confirm: []
                })
                .then(() => {
                  onNote('已设为仅允许只读工具')
                  refresh()
                })
            }
          >
            仅只读
          </button>
          <button
            className="btn btn--ghost btn--sm"
            onClick={() =>
              void window.zhiliao
                .mcpSetTools(s.name, { allow: ['*'], deny: [], confirm: [] })
                .then(() => {
                  onNote('已允许全部工具')
                  refresh()
                })
            }
          >
            全部允许
          </button>
          <button
            className="btn btn--danger btn--sm"
            onClick={() =>
              void window.zhiliao.mcpRemoveServer(s.name).then(() => {
                onNote(`已删除 ${s.name}`)
                refresh()
              })
            }
          >
            删除
          </button>
        </div>
      ))}
      <details className="set-advanced">
        <summary>直接编辑 mcp.json</summary>
        <div className="row-desc">
          兼容常见 MCP 客户端；密钥可用 {'${env:VAR}'} 或 {'${secret:key}'} 引用。
        </div>
        <textarea
          className="input"
          rows={5}
          placeholder='{"mcpServers":{"filesystem":{"command":"npx","args":["-y","@modelcontextprotocol/server-filesystem","/Users/me"]}}}'
          value={mcpJson}
          onChange={(e) => setMcpJson(e.target.value)}
        />
        <div className="row-actions">
          <button
            className="btn btn--primary btn--sm"
            onClick={() => {
              try {
                const parsed = JSON.parse(mcpJson || '{}') as {
                  mcpServers?: Record<string, unknown>
                }
                void window.zhiliao.mcpSaveServers(parsed.mcpServers ?? {}).then(() => {
                  onNote('MCP 配置已保存')
                  refresh()
                })
              } catch {
                onNote('JSON 格式不正确')
              }
            }}
          >
            保存 JSON
          </button>
          <button
            className="btn btn--ghost btn--sm"
            onClick={() => void window.zhiliao.mcpReload().then(refresh)}
          >
            重新加载
          </button>
        </div>
      </details>
    </section>
  )
}
