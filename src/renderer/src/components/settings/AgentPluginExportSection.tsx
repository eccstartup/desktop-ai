import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type {
  AgentPluginExportOptions,
  AgentPluginExportPreviewView,
  AgentPluginExportSelection
} from '../../../../shared/capability'

interface Props {
  onNote: (text: string) => void
}

function fmtBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes}B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)}KB`
  return `${(bytes / 1024 / 1024).toFixed(1)}MB`
}

/**
 * Agent Plugins 1.1.0 标准导出入口：只导出用户明确选择的 Skills + MCP 配置。
 * 导出前先看标准包文件清单、跳过项与敏感信息；不携带宿主配置、凭证或 hook 授权。
 */
export function AgentPluginExportSection({ onNote }: Props) {
  const [options, setOptions] = useState<AgentPluginExportOptions | null>(null)
  const [skillNames, setSkillNames] = useState<string[]>([])
  const [serverNames, setServerNames] = useState<string[]>([])
  const [name, setName] = useState('zhiliao-export')
  const [version, setVersion] = useState('1.0.0')
  const [description, setDescription] = useState('')
  const [preview, setPreview] = useState<AgentPluginExportPreviewView | null>(null)
  const [allowSensitive, setAllowSensitive] = useState(false)
  const [busy, setBusy] = useState(false)
  const previewRequestRef = useRef(0)

  const refresh = useCallback(() => {
    void window.zhiliao
      .agentPluginExportOptions()
      .then(setOptions)
      .catch(() => undefined)
  }, [])

  useEffect(() => {
    refresh()
    return window.zhiliao.onEvent((evt) => {
      if (
        evt.type === 'capability:changed' ||
        evt.type === 'skills:changed' ||
        evt.type === 'mcp:changed'
      ) {
        refresh()
      }
    })
  }, [refresh])

  const selection = useMemo<AgentPluginExportSelection>(
    () => ({
      name,
      ...(version.trim() ? { version: version.trim() } : {}),
      ...(description.trim() ? { description: description.trim() } : {}),
      skillNames,
      mcpServerNames: serverNames
    }),
    [name, version, description, skillNames, serverNames]
  )

  const resetPreview = (): void => {
    // 让在途的预览 / 导出响应失效，避免旧选择的结果覆盖新的选择。
    previewRequestRef.current += 1
    setPreview(null)
    setAllowSensitive(false)
  }

  const toggle = (list: string[], value: string, set: (next: string[]) => void): void => {
    set(list.includes(value) ? list.filter((item) => item !== value) : [...list, value])
    resetPreview()
  }

  const makePreview = async (): Promise<void> => {
    if (busy) return
    const request = ++previewRequestRef.current
    setBusy(true)
    try {
      const res = await window.zhiliao.agentPluginPreviewExport(selection)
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
      const res = await window.zhiliao.agentPluginExport(selection, { allowSensitive })
      if (res.canceled) return
      if (request !== previewRequestRef.current) return
      setPreview(res)
      if (!res.ok) {
        onNote(res.error ?? '导出失败')
        return
      }
      onNote(`已导出 Agent Plugins 包：${res.path ?? ''}`)
    } finally {
      setBusy(false)
    }
  }

  const skills = options?.skills ?? []
  const servers = options?.mcpServers ?? []
  const hasSelection = skillNames.length > 0 || serverNames.length > 0

  return (
    <section className="sec">
      <h2>Agent Plugins 导出</h2>
      <div className="row">
        <div className="row-main">
          <div className="row-label">导出标准 Agent Plugins 1.1.0（Skills + MCP）</div>
          <div className="row-desc">
            只写入 plugin.json、skills/ 与 mcp.json 的标准字段；不导出知了宿主配置、enabled / tools /
            exposure / timeoutMs / oauth、凭证、hooks 或 hook 授权。导出的 MCP Server 仍是外部进程配置，
            导入端需要重新配置密钥或授权。导出前会校验 Agent Skills 与 MCP 配置并扫描疑似敏感信息。
          </div>
        </div>
      </div>

      <div className="row">
        <div className="row-main">
          <div className="row-label">包信息</div>
          <div className="row-desc">
            <div>
              name（必填，小写字母、数字、连字符和点）：
              <input
                value={name}
                onChange={(event) => {
                  setName(event.target.value)
                  resetPreview()
                }}
                placeholder="zhiliao-export"
                style={{ minWidth: 280 }}
              />
            </div>
            <div>
              version（可选，建议 semver）：
              <input
                value={version}
                onChange={(event) => {
                  setVersion(event.target.value)
                  resetPreview()
                }}
                placeholder="1.0.0"
              />
              description（可选）：
              <input
                value={description}
                onChange={(event) => {
                  setDescription(event.target.value)
                  resetPreview()
                }}
                placeholder="从知了导出的 Skills 与 MCP 配置"
                style={{ minWidth: 320 }}
              />
            </div>
          </div>
        </div>
      </div>

      <div className="row">
        <div className="row-main">
          <div className="row-label">选择 Skills（{skillNames.length}）</div>
          <div className="row-desc" style={{ maxHeight: 160, overflowY: 'auto' }}>
            {skills.length === 0
              ? '没有可导出的用户 Skill。'
              : skills.map((skill) => (
                  <label key={skill.name} style={{ display: 'block' }}>
                    <input
                      type="checkbox"
                      disabled={!skill.exportable}
                      checked={skillNames.includes(skill.name)}
                      onChange={() => toggle(skillNames, skill.name, setSkillNames)}
                    />{' '}
                    {skill.name}
                    {skill.description ? ` · ${skill.description}` : ''}
                    {!skill.exportable ? `（不可导出：${skill.reason ?? '不符合 Agent Skills 规范'}）` : ''}
                  </label>
                ))}
          </div>
        </div>
      </div>

      <div className="row">
        <div className="row-main">
          <div className="row-label">选择 MCP Server（{serverNames.length}）</div>
          <div className="row-desc" style={{ maxHeight: 160, overflowY: 'auto' }}>
            {servers.length === 0
              ? '没有可导出的 MCP Server 配置。'
              : servers.map((server) => (
                  <label key={server.name} style={{ display: 'block' }}>
                    <input
                      type="checkbox"
                      disabled={!server.exportable}
                      checked={serverNames.includes(server.name)}
                      onChange={() => toggle(serverNames, server.name, setServerNames)}
                    />{' '}
                    {server.name} · {server.transport}
                    {!server.exportable ? `（不可导出：${server.reason ?? '不支持的标准传输'}）` : ''}
                  </label>
                ))}
          </div>
        </div>
      </div>

      <div className="row">
        <div className="row-main">
          <div className="row-label">预览与导出</div>
          <div className="row-desc">
            先构建标准包预览（在系统临时目录），确认后再选择目标目录写入；目标目录非空时默认不覆盖。
          </div>
        </div>
        <button
          className="btn btn--ghost btn--sm"
          disabled={busy || !hasSelection || !name.trim()}
          onClick={() => void makePreview()}
        >
          生成预览
        </button>
        <button
          className="btn btn--ghost btn--sm"
          disabled={busy || !preview?.ok}
          onClick={() => void doExport()}
        >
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
            {preview.manifest && (
              <div className="row-desc">
                Agent Plugins 1.1.0 · {preview.manifest.name}
                {preview.manifest.version ? ` · v${preview.manifest.version}` : ''}
              </div>
            )}
            {preview.files.length > 0 && (
              <div className="row-desc" style={{ maxHeight: 160, overflowY: 'auto' }}>
                {preview.files.slice(0, 100).map((file) => (
                  <div key={file.path}>
                    {file.path} · {fmtBytes(file.bytes)}
                  </div>
                ))}
                {preview.files.length > 100
                  ? `… 还有 ${preview.files.length - 100} 个文件`
                  : null}
              </div>
            )}
            {preview.skipped.length > 0 && (
              <div className="row-desc">跳过：{preview.skipped.join('；')}</div>
            )}
            {preview.warnings.length > 0 && (
              <div className="row-desc">提示：{preview.warnings.join('；')}</div>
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
    </section>
  )
}
