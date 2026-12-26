import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type {
  ContextBundleExportPreviewView,
  ContextBundleExportSelection,
  ContextBundleImportPreviewResponse,
  ContextBundleImportRecord,
  ContextBundleImportResult
} from '../../../../shared/capability'
import type { MaterialMeta, SkillMeta } from '../../../../shared/agent'

interface Props {
  onNote: (text: string) => void
}

function fmtBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes}B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)}KB`
  return `${(bytes / 1024 / 1024).toFixed(1)}MB`
}

function fmtTime(ts?: number): string {
  if (!ts) return '-'
  try {
    return new Date(ts).toLocaleString()
  } catch {
    return String(ts)
  }
}

/**
 * 可携带上下文包（Context Bundle v1）的设置入口：只导出用户明确勾选的知识、
 * Skills、指令与成果；导入前先展示清单与冲突，确认后才写入本地新快照。
 */
export function ContextBundleSection({ onNote }: Props) {
  const [materials, setMaterials] = useState<MaterialMeta[]>([])
  const [skills, setSkills] = useState<SkillMeta[]>([])
  const [agents, setAgents] = useState<Array<{ id: string; name: string }>>([])
  const [imports, setImports] = useState<ContextBundleImportRecord[]>([])
  const [materialIds, setMaterialIds] = useState<string[]>([])
  const [skillNames, setSkillNames] = useState<string[]>([])
  const [artifactPaths, setArtifactPaths] = useState<string[]>([])
  const [instructionSource, setInstructionSource] =
    useState<NonNullable<ContextBundleExportSelection['instructionsSource']>>('none')
  const [workspaceRoot, setWorkspaceRoot] = useState('')
  const [preview, setPreview] = useState<ContextBundleExportPreviewView | null>(null)
  const [allowSensitive, setAllowSensitive] = useState(false)
  const [importPreview, setImportPreview] = useState<ContextBundleImportPreviewResponse | null>(null)
  const [importOwner, setImportOwner] = useState('')
  const [replaceConflicts, setReplaceConflicts] = useState(false)
  const [expandedImport, setExpandedImport] = useState<string | null>(null)
  const [reexport, setReexport] = useState<{
    id: string
    preview: ContextBundleExportPreviewView
  } | null>(null)
  const [reexportAllowSensitive, setReexportAllowSensitive] = useState(false)
  const [busy, setBusy] = useState(false)
  const previewRequestRef = useRef(0)

  const refresh = useCallback(() => {
    void Promise.all([
      window.zhiliao.materialsList(),
      window.zhiliao.skillsList(),
      window.zhiliao.agentsList(),
      window.zhiliao.contextBundleImports()
    ])
      .then(([list, skillList, identities, records]) => {
        setMaterials(list)
        setSkills(skillList)
        setAgents(identities.map((item) => ({ id: item.id, name: item.name })))
        setImports(records)
      })
      .catch(() => undefined)
  }, [])

  useEffect(() => {
    refresh()
    return window.zhiliao.onEvent((evt) => {
      if (evt.type === 'capability:changed' || evt.type === 'skills:changed') refresh()
    })
  }, [refresh])

  const exportableSkills = useMemo(() => skills.filter((skill) => Boolean(skill.dir)), [skills])

  const selection = useMemo<ContextBundleExportSelection>(
    () => ({
      materialIds,
      skillNames,
      artifactPaths,
      instructionsSource: instructionSource,
      ...(workspaceRoot.trim() ? { workspaceRoot: workspaceRoot.trim() } : {})
    }),
    [materialIds, skillNames, artifactPaths, instructionSource, workspaceRoot]
  )

  /** 任何选择变化都作废在途的预览请求，避免旧响应覆盖新状态。 */
  const resetPreview = (): void => {
    previewRequestRef.current += 1
    setPreview(null)
    setAllowSensitive(false)
  }

  const toggle = (list: string[], value: string, set: (next: string[]) => void): void => {
    set(list.includes(value) ? list.filter((item) => item !== value) : [...list, value])
    resetPreview()
  }

  const pickArtifacts = async (): Promise<void> => {
    const picked = await window.zhiliao.contextBundlePickArtifacts()
    if (picked.canceled || !picked.ok) return
    setArtifactPaths((current) => [...new Set([...current, ...picked.files])])
    resetPreview()
  }

  const makePreview = async (): Promise<void> => {
    if (busy) return
    const request = ++previewRequestRef.current
    setBusy(true)
    try {
      const res = await window.zhiliao.contextBundlePreviewExport(selection)
      if (request !== previewRequestRef.current) return
      setPreview(res)
      setAllowSensitive(false)
      if (!res.ok) onNote(res.error ?? '没有可导出的内容')
    } finally {
      setBusy(false)
    }
  }

  const doExport = async (): Promise<void> => {
    if (busy) return
    if (preview?.sensitive.length && !allowSensitive) {
      onNote('请先核对敏感信息并勾选确认后再导出')
      return
    }
    const request = previewRequestRef.current
    setBusy(true)
    try {
      const res = await window.zhiliao.contextBundleExport(selection, { allowSensitive })
      if (res.canceled) return
      if (request !== previewRequestRef.current) return
      setPreview(res)
      if (!res.ok) {
        onNote(res.error ?? '导出失败')
        return
      }
      onNote(`已导出上下文包：${res.path ?? ''}`)
    } finally {
      setBusy(false)
    }
  }

  const startImport = async (kind: 'directory' | 'archive'): Promise<void> => {
    if (busy) return
    setBusy(true)
    try {
      const res = await window.zhiliao.contextBundlePreviewImport(kind)
      if (res.canceled) return
      setImportPreview(res)
      setImportOwner('')
      setReplaceConflicts(false)
      setReexport(null)
      if (!res.ok) onNote(res.error ?? '无法读取这个上下文包')
    } finally {
      setBusy(false)
    }
  }

  const cancelImport = (): void => {
    if (importPreview?.token) void window.zhiliao.contextBundleCancelImport(importPreview.token)
    setImportPreview(null)
  }

  const doImport = async (): Promise<void> => {
    if (busy || !importPreview?.token) return
    setBusy(true)
    try {
      const res: ContextBundleImportResult = await window.zhiliao.contextBundleImport({
        token: importPreview.token,
        ...(importOwner ? { ownerAgentId: importOwner } : {}),
        ...(replaceConflicts ? { conflictPolicy: 'replace' as const } : {})
      })
      if (!res.ok) {
        onNote(res.error ?? '导入失败')
        return
      }
      const parts = [
        `知识 ${res.knowledge.length} 条`,
        `Skills ${res.skills.filter((item) => item.ok).length} 个（默认停用）`,
        `成果 ${res.artifacts.length} 个`
      ]
      if (res.instructions?.ok) parts.push('指令已导入')
      onNote(`已导入上下文包：${parts.join('，')}${res.warnings.length ? `；${res.warnings.length} 条提示` : ''}`)
      setImportPreview(null)
      refresh()
    } finally {
      setBusy(false)
    }
  }

  const forgetImport = async (record: ContextBundleImportRecord): Promise<void> => {
    if (!window.confirm(`移除导入记录「${record.id}」？已写入资料库的快照不会自动删除。`)) return
    const res = await window.zhiliao.contextBundleForgetImport(record.id)
    if (!res.ok) onNote(res.error ?? '移除失败')
    if (expandedImport === record.id) setExpandedImport(null)
    if (reexport?.id === record.id) setReexport(null)
    refresh()
  }

  const toggleInstruction = async (
    record: ContextBundleImportRecord,
    enabled: boolean
  ): Promise<void> => {
    const res = await window.zhiliao.contextBundleSetInstructionEnabled(record.id, enabled)
    if (!res.ok) onNote(res.error ?? '无法切换这条指令')
    refresh()
  }

  const previewReexport = async (record: ContextBundleImportRecord): Promise<void> => {
    if (busy) return
    setBusy(true)
    try {
      const res = await window.zhiliao.contextBundlePreviewReexport(record.id)
      setReexport({ id: record.id, preview: res })
      setReexportAllowSensitive(false)
      if (!res.ok) onNote(res.error ?? '无法重新导出这个上下文包')
    } finally {
      setBusy(false)
    }
  }

  const doReexport = async (): Promise<void> => {
    if (busy || !reexport) return
    if (reexport.preview.sensitive.length && !reexportAllowSensitive) {
      onNote('请先核对敏感信息并勾选确认后再重新导出')
      return
    }
    setBusy(true)
    try {
      const res = await window.zhiliao.contextBundleReexport(reexport.id, {
        allowSensitive: reexportAllowSensitive
      })
      if (res.canceled) return
      if (!res.ok) {
        onNote(res.error ?? '重新导出失败')
        return
      }
      onNote(`已重新导出上下文包：${res.path ?? ''}`)
      setReexport(null)
    } finally {
      setBusy(false)
    }
  }

  return (
    <section className="sec">
      <h2>可携带上下文包</h2>
      <div className="row">
        <div className="row-main">
          <div className="row-label">导出知识、指令与成果</div>
          <div className="row-desc">
            Context Bundle v1 是知了的临时包约定：只导出你明确选择的资料快照、Agent Skills、成果和
            AGENTS.md；不包含对话历史、Memory、内部截图 / AX 证据、任务日志、OAuth token 或本机凭据。
            导出前会显示文件清单与敏感信息扫描结果，目标目录非空时默认不覆盖。
          </div>
        </div>
      </div>

      <div className="row">
        <div className="row-main">
          <div className="row-label">选择资料快照（{materialIds.length}）</div>
          <div className="row-desc" style={{ maxHeight: 180, overflowY: 'auto' }}>
            {materials.length === 0
              ? '还没有资料。'
              : materials.map((material) => (
                  <label key={material.id} style={{ display: 'block' }}>
                    <input
                      type="checkbox"
                      checked={materialIds.includes(material.id)}
                      onChange={() => toggle(materialIds, material.id, setMaterialIds)}
                    />{' '}
                    {material.title} · {fmtTime(material.updatedAt)} · {material.chars} 字 · 快照{' '}
                    {material.latestSnapshotId?.slice(0, 18) ?? '-'}
                  </label>
                ))}
          </div>
        </div>
      </div>

      <div className="row">
        <div className="row-main">
          <div className="row-label">选择 Skills（{skillNames.length}）</div>
          <div className="row-desc" style={{ maxHeight: 140, overflowY: 'auto' }}>
            {exportableSkills.length === 0
              ? '没有可导出的目录 Skill。'
              : exportableSkills.map((skill) => (
                  <label key={skill.name} style={{ display: 'block' }}>
                    <input
                      type="checkbox"
                      checked={skillNames.includes(skill.name)}
                      onChange={() => toggle(skillNames, skill.name, setSkillNames)}
                    />{' '}
                    {skill.name} {skill.builtin ? '（内置）' : ''}
                  </label>
                ))}
          </div>
        </div>
      </div>

      <div className="row">
        <div className="row-main">
          <div className="row-label">项目指令</div>
          <div className="row-desc">
            把项目指令另存为包内 AGENTS.md；导入端不会静默覆盖已有设置里的项目指令。
            <div>
              <select
                value={instructionSource}
                onChange={(event) => {
                  setInstructionSource(event.target.value as typeof instructionSource)
                  resetPreview()
                }}
              >
                <option value="none">不导出指令</option>
                <option value="project">设置里的项目指令（settings.project.instructions）</option>
                <option value="agents-md">工作区根目录的 AGENTS.md</option>
              </select>
            </div>
            <div>
              工作区根目录（可选，默认用设置里的项目根目录）：
              <input
                value={workspaceRoot}
                onChange={(event) => {
                  setWorkspaceRoot(event.target.value)
                  resetPreview()
                }}
                placeholder="留空使用项目设置"
                style={{ minWidth: 320 }}
              />
            </div>
          </div>
        </div>
      </div>

      <div className="row">
        <div className="row-main">
          <div className="row-label">用户成果（{artifactPaths.length}）</div>
          <div className="row-desc">
            {artifactPaths.length ? artifactPaths.join('、') : '未选择成果文件；不会自动包含内部证据。'}
          </div>
        </div>
        <button className="btn btn--ghost btn--sm" onClick={() => void pickArtifacts()}>
          选择文件…
        </button>
        {artifactPaths.length > 0 && (
          <button
            className="btn btn--ghost btn--sm"
            onClick={() => {
              setArtifactPaths([])
              resetPreview()
            }}
          >
            清空
          </button>
        )}
      </div>

      <div className="row">
        <div className="row-main">
          <div className="row-label">预览与导出</div>
          <div className="row-desc">先构建一次预览（在系统临时目录），确认后再选择目标目录写入。</div>
        </div>
        <button className="btn btn--ghost btn--sm" disabled={busy} onClick={() => void makePreview()}>
          生成预览
        </button>
        <button className="btn btn--ghost btn--sm" disabled={busy || !preview?.ok} onClick={() => void doExport()}>
          导出到目录…
        </button>
      </div>

      {preview && (
        <div className="row">
          <div className="row-main">
            <div className="row-label">
              导出预览：{preview.ok ? '可以导出' : '不能导出'} · {preview.totals.files} 个文件 ·{' '}
              {fmtBytes(preview.totals.bytes)}
            </div>
            {preview.error && <div className="row-desc">错误：{preview.error}</div>}
            {preview.files.length > 0 && (
              <div className="row-desc" style={{ maxHeight: 160, overflowY: 'auto' }}>
                {preview.files.slice(0, 100).map((file) => (
                  <div key={file.path}>
                    {file.path} · {fmtBytes(file.bytes)}
                  </div>
                ))}
                {preview.files.length > 100 ? <div>… 还有 {preview.files.length - 100} 个文件</div> : null}
              </div>
            )}
            {preview.manifest?.instructions && (
              <div className="row-desc">AGENTS.md · {preview.manifest.instructions.bytes} 字节</div>
            )}
            {preview.manifest?.knowledge.map((item) => (
              <div className="row-desc" key={item.id}>
                知识：{item.title} · {item.chars} 字 · sha256 {item.contentHash.slice(0, 12)}…
              </div>
            ))}
            {preview.manifest?.skills.map((item) => (
              <div className="row-desc" key={item.name}>
                Skill：{item.name} · {item.files.length} 个文件
              </div>
            ))}
            {preview.manifest?.artifacts.map((item) => (
              <div className="row-desc" key={item.path}>
                成果：{item.path} · {fmtBytes(item.bytes)}
              </div>
            ))}
            {preview.skipped.length > 0 && (
              <div className="row-desc">跳过：{preview.skipped.join('；')}</div>
            )}
            {preview.issues.filter((item) => item.severity === 'warning').length > 0 && (
              <div className="row-desc">
                提示：{preview.issues
                  .filter((item) => item.severity === 'warning')
                  .map((item) => `${item.path}: ${item.message}`)
                  .join('；')}
              </div>
            )}
            {preview.unresolvedLinks.length > 0 && (
              <div className="row-desc">
                未改写链接（保留原样）：{preview.unresolvedLinks.map((item) => `${item.from} → ${item.target}`).join('；')}
              </div>
            )}
            {preview.sensitive.length > 0 && (
              <div className="row-desc">
                <div>检测到 {preview.sensitive.length} 处疑似敏感信息：</div>
                {preview.sensitive.map((item, index) => (
                  <div key={`${item.path}:${item.rule}:${index}`}>
                    {item.path} · {item.rule} · {item.preview}
                  </div>
                ))}
                <label>
                  <input
                    type="checkbox"
                    checked={allowSensitive}
                    onChange={(event) => setAllowSensitive(event.target.checked)}
                  />{' '}
                  我已核对以上内容，仍然允许继续导出
                </label>
              </div>
            )}
          </div>
        </div>
      )}

      <div className="row">
        <div className="row-main">
          <div className="row-label">从其他工具导入上下文包</div>
          <div className="row-desc">
            选择目录或 zip：先进入隔离临时目录并校验清单 / 哈希，展示组件、冲突与未支持项；确认后才写入。
            知识会生成新的本地资料快照，Skills 走原安装生命周期并默认停用；冲突不覆盖。
          </div>
        </div>
        <button className="btn btn--ghost btn--sm" disabled={busy} onClick={() => void startImport('directory')}>
          导入目录…
        </button>
        <button className="btn btn--ghost btn--sm" disabled={busy} onClick={() => void startImport('archive')}>
          导入 zip…
        </button>
      </div>

      {importPreview && (
        <div className="row">
          <div className="row-main">
            <div className="row-label">
              {importPreview.ok && importPreview.preview?.ok ? '导入预览' : '无法导入'}
              {importPreview.preview?.manifest
                ? ` · ${fmtTime(importPreview.preview.manifest.createdAt)}`
                : ''}
              {importPreview.preview
                ? ` · ${importPreview.preview.totals.files} 个文件 · ${fmtBytes(importPreview.preview.totals.bytes)}`
                : ''}
            </div>
            {(!importPreview.ok || !importPreview.preview) && (
              <div className="row-desc">错误：{importPreview.error ?? importPreview.preview?.error ?? '未知错误'}</div>
            )}
            {importPreview.preview?.ok && (
              <>
                {importPreview.preview.instructions?.present && (
                  <div className="row-desc">
                    AGENTS.md 指令（sha256 {importPreview.preview.instructions.sha256?.slice(0, 12)}…）：
                    {importPreview.preview.instructions.excerpt?.slice(0, 200)}
                  </div>
                )}
                {importPreview.preview.knowledge.map((item) => (
                  <div className="row-desc" key={item.id}>
                    知识：{item.title} · {item.chars} 字 · sha256 {item.contentHash.slice(0, 12)}…
                    {item.duplicateContent ? ' · 本地已有相同内容（仍生成新快照）' : ''}
                    {item.license ? ` · 许可 ${item.license}` : ''}
                  </div>
                ))}
                {importPreview.preview.skills.map((item) => (
                  <div className="row-desc" key={item.name}>
                    Skill：{item.name} · {item.files} 个文件
                    {item.conflict ? ' · 已存在，将跳过' : item.valid ? '' : ` · 无效：${item.reason ?? ''}`}
                  </div>
                ))}
                {importPreview.preview.artifacts.map((item) => (
                  <div className="row-desc" key={item.path}>
                    成果：{item.path} · {fmtBytes(item.bytes)} · sha256 {item.sha256.slice(0, 12)}…
                  </div>
                ))}
                {importPreview.preview.skipped.length > 0 && (
                  <div className="row-desc">
                    将跳过：{importPreview.preview.skipped.map((item) => `${item.name}（${item.reason}）`).join('；')}
                  </div>
                )}
                {importPreview.preview.unsupported.length > 0 && (
                  <div className="row-desc">
                    未支持 / 未声明的文件：{importPreview.preview.unsupported.join('、')}
                  </div>
                )}
                {importPreview.preview.conflicts.length > 0 && (
                  <div className="row-desc">冲突：{importPreview.preview.conflicts.join('；')}</div>
                )}
                {importPreview.preview.skills.some((item) => item.replaceable) && (
                  <label className="row-desc">
                    <input
                      type="checkbox"
                      checked={replaceConflicts}
                      onChange={(event) => setReplaceConflicts(event.target.checked)}
                    />{' '}
                    替换已安装的同名 Skill（保留它原来的启用状态；本地 / 内置 / 插件包里的同名 Skill 仍跳过）
                  </label>
                )}
                {importPreview.preview.warnings.length > 0 && (
                  <div className="row-desc">提示：{importPreview.preview.warnings.slice(0, 20).join('；')}</div>
                )}
                <div className="row-desc">
                  知识归属：
                  <select value={importOwner} onChange={(event) => setImportOwner(event.target.value)}>
                    <option value="">所有智能体共享</option>
                    {agents.map((agent) => (
                      <option key={agent.id} value={agent.id}>
                        {agent.name}（{agent.id}）
                      </option>
                    ))}
                  </select>
                </div>
              </>
            )}
            <div>
              <button className="btn btn--ghost btn--sm" disabled={busy || !importPreview.ok} onClick={() => void doImport()}>
                确认导入
              </button>
              <button className="btn btn--ghost btn--sm" onClick={cancelImport}>
                取消
              </button>
            </div>
          </div>
        </div>
      )}

      {imports.length > 0 && (
        <div className="row">
          <div className="row-main">
            <div className="row-label">已导入的上下文包（{imports.length}）</div>
            <div className="row-desc" style={{ maxHeight: 360, overflowY: 'auto' }}>
              {imports.slice().reverse().map((record) => {
                const open = expandedImport === record.id
                return (
                  <div key={record.id} style={{ borderTop: '1px solid rgba(0,0,0,.08)', padding: '4px 0' }}>
                    <div>
                      {fmtTime(record.importedAt)} · {record.sourceName ?? record.id} · 知识 {record.knowledge.length}{' '}
                      · Skills {record.skills.filter((item) => item.ok).length} · 成果 {record.artifacts.length}
                      {record.instructions
                        ? ` · 指令${record.instructions.enabled === false ? '（已停用）' : ''}`
                        : ''}{' '}
                      <button
                        className="btn btn--ghost btn--sm"
                        onClick={() => setExpandedImport(open ? null : record.id)}
                      >
                        {open ? '收起详情' : '查看详情'}
                      </button>
                      <button className="btn btn--ghost btn--sm" onClick={() => void forgetImport(record)}>
                        移除记录
                      </button>
                    </div>
                    {open && (
                      <div className="row-desc" style={{ paddingLeft: 12 }}>
                        <div>
                          导入 id：{record.id}
                          {record.bundleCreatedAt ? ` · 包创建于 ${fmtTime(record.bundleCreatedAt)}` : ''}
                          {record.ownerAgentId ? ` · 归属身份 ${record.ownerAgentId}` : ' · 所有身份共享'}
                        </div>
                        {record.instructions && (
                          <div>
                            <label>
                              <input
                                type="checkbox"
                                checked={record.instructions.enabled !== false}
                                onChange={(event) => void toggleInstruction(record, event.target.checked)}
                              />{' '}
                              AGENTS.md 指令启用（{record.instructions.bytes} 字节 · sha256{' '}
                              {record.instructions.sha256.slice(0, 12)}…）
                            </label>
                          </div>
                        )}
                        {record.knowledge.map((item) => (
                          <div key={item.bundleId}>
                            知识：{item.title} · 本地资料 {item.materialId} · 快照{' '}
                            {item.snapshotId.slice(0, 18)}… · sha256 {item.contentHash.slice(0, 12)}…
                          </div>
                        ))}
                        {record.skills.map((item) => (
                          <div key={item.name}>
                            Skill：{item.name} ·{' '}
                            {item.ok
                              ? `已安装${item.installationId ? `（${item.installationId}）` : ''}`
                              : `未安装：${item.error ?? ''}`}
                          </div>
                        ))}
                        {record.artifacts.map((item) => (
                          <div key={item.relativePath}>
                            成果：{item.relativePath} · {fmtBytes(item.bytes)} · {item.localPath}
                          </div>
                        ))}
                        {record.unsupported.length > 0 && (
                          <div>未支持：{record.unsupported.join('、')}</div>
                        )}
                        {record.warnings.length > 0 && (
                          <div>提示：{record.warnings.slice(0, 10).join('；')}</div>
                        )}
                        <div>
                          <button
                            className="btn btn--ghost btn--sm"
                            disabled={busy}
                            onClick={() => void previewReexport(record)}
                          >
                            重新导出…
                          </button>
                        </div>
                        {reexport?.id === record.id && (
                          <div>
                            <div>
                              重新导出预览：{reexport.preview.ok ? '可以导出' : '不能导出'} ·{' '}
                              {reexport.preview.totals.files} 个文件 ·{' '}
                              {fmtBytes(reexport.preview.totals.bytes)}
                            </div>
                            {reexport.preview.error && (
                              <div>错误：{reexport.preview.error}</div>
                            )}
                            {reexport.preview.files.slice(0, 50).map((file) => (
                              <div key={file.path}>
                                {file.path} · {fmtBytes(file.bytes)}
                              </div>
                            ))}
                            {reexport.preview.skipped.length > 0 && (
                              <div>跳过：{reexport.preview.skipped.join('；')}</div>
                            )}
                            {reexport.preview.sensitive.length > 0 && (
                              <div>
                                <div>
                                  检测到 {reexport.preview.sensitive.length} 处疑似敏感信息：
                                </div>
                                {reexport.preview.sensitive.map((item, index) => (
                                  <div key={`${item.path}:${item.rule}:${index}`}>
                                    {item.path} · {item.rule} · {item.preview}
                                  </div>
                                ))}
                                <label>
                                  <input
                                    type="checkbox"
                                    checked={reexportAllowSensitive}
                                    onChange={(event) =>
                                      setReexportAllowSensitive(event.target.checked)
                                    }
                                  />{' '}
                                  我已核对以上内容，仍然允许继续导出
                                </label>
                              </div>
                            )}
                            <button
                              className="btn btn--ghost btn--sm"
                              disabled={busy || !reexport.preview.ok}
                              onClick={() => void doReexport()}
                            >
                              导出到目录…
                            </button>
                          </div>
                        )}
                      </div>
                    )}
                  </div>
                )
              })}
            </div>
          </div>
        </div>
      )}
    </section>
  )
}
