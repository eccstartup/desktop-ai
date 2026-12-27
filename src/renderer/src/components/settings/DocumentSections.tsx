import { useCallback, useEffect, useState } from 'react'
import type { DocumentCapability, DocumentProviderInfo } from '../../../../shared/documents'

function capabilityLabel(capability: DocumentCapability): string {
  switch (capability) {
    case 'read':
      return '读取'
    case 'render':
      return '阅读器'
    case 'edit':
      return '编辑'
    case 'create':
      return '新建'
  }
}

export function DocumentsSettings({ onNote }: { onNote: (text: string) => void }) {
  const [providers, setProviders] = useState<DocumentProviderInfo[] | null>(null)
  const [error, setError] = useState<string | null>(null)

  const refresh = useCallback(() => {
    setError(null)
    void window.zhiliao
      .documentsProviders()
      .then(setProviders)
      .catch((err: unknown) => setError(err instanceof Error ? err.message : String(err)))
  }, [])

  useEffect(() => {
    refresh()
    const onFocus = (): void => refresh()
    window.addEventListener('focus', onFocus)
    return () => window.removeEventListener('focus', onFocus)
  }, [refresh])

  const openReader = async (): Promise<void> => {
    const result = await window.zhiliao.openDocumentReader()
    if (result.ok) onNote('已打开文稿阅读器')
    else onNote(result.error ?? '无法打开文稿阅读器')
  }

  const builtins = providers?.filter((provider) => provider.providerKind === 'builtin') ?? []
  const plugins = providers?.filter((provider) => provider.providerKind === 'plugin') ?? []

  return (
    <section className="sec">
      <h2>文稿阅读器</h2>
      <div className="row">
        <div className="row-main">
          <div className="row-label">阅读、解析与操作</div>
          <div className="row-desc">
            智能体通过 document_read / document_edit / document_create 使用同一套文稿能力；你也可以在独立阅读器里按页、幻灯片或工作表查看。
            其他格式由能力包声明，启用后阅读器和智能体工具都会自动识别。
          </div>
        </div>
        <button className="btn btn--primary btn--sm" onClick={() => void openReader()}>
          打开阅读器
        </button>
      </div>
      {error && <div className="row-desc">读取文稿提供方失败：{error}</div>}
      <div className="row">
        <div className="row-main">
          <div className="row-label">内置格式</div>
          <div className="row-desc">
            {builtins.length
              ? builtins
                  .map(
                    (provider) =>
                      `${provider.name}（${provider.extensions.join(' ')}）— ${provider.capabilities.map(capabilityLabel).join(' / ')}`
                  )
                  .join('；')
              : '正在读取…'}
          </div>
        </div>
      </div>
      <div className="row">
        <div className="row-main">
          <div className="row-label">能力包提供的格式</div>
          {plugins.length === 0 ? (
            <div className="row-desc">
              还没有能力包声明文稿提供方。在 plugin.json 的 extensions["com.eccstartup.zhiliao"].documents 里声明格式和对应 MCP 工具后，启用能力包即可接入。
            </div>
          ) : (
            plugins.map((provider) => (
              <div className="row-desc" key={provider.id}>
                {provider.name} · {provider.extensions.join(' ')} · 能力包 {provider.pluginName} ·{' '}
                {provider.available ? '可用' : provider.unavailableReason ?? '不可用'}
              </div>
            ))
          )}
        </div>
        <button className="btn btn--ghost btn--sm" onClick={refresh}>
          刷新
        </button>
      </div>
      <div className="row">
        <div className="row-main">
          <div className="row-desc">
            Word、Excel、PowerPoint 支持读取与基础编辑，PDF 支持文字提取、逐页渲染和页面级操作（合并、提取、删除、旋转、元数据）。
            复杂版式重排、公式重算、扫描件 OCR 和旧版二进制 .doc / .xls / .ppt 不在内置范围内，可由能力包接入。
          </div>
        </div>
      </div>
    </section>
  )
}
