import { useEffect, useMemo, useState } from 'react'
import type { MaterialCitation, MaterialCitationDetail } from '../../../shared/agent'
import { platformText } from '../lib/platformText'

const STATE_LABEL: Record<string, string> = {
  current: '当前版本',
  outdated: '资料已更新，沿用旧版本',
  missing: '快照不可用',
  disabled: '资料已停用'
}

function placeOf(c: MaterialCitation): string {
  const heading = c.headingPath?.length ? c.headingPath.join(' › ') : c.heading
  const range = c.charStart !== undefined ? `字符 ${c.charStart}–${c.charEnd ?? c.charStart}` : ''
  return [heading, c.chunkId ? `块 ${c.chunkId}` : '', range].filter(Boolean).join(' · ')
}

function sourceLabel(citation: MaterialCitation, detail?: MaterialCitationDetail): string {
  const source = detail?.source ?? citation.source
  if (source.kind === 'web') return source.url ?? '网页来源'
  if (source.kind === 'file') return source.path ?? '本地文件'
  return '粘贴文本'
}

/**
 * 回答中的资料引用卡片：展示引用时的摘录、快照与字符定位；
 * 资料更新后旧卡片仍打开旧快照并标注已过期，可切换到最新版本。
 */
export function CitationCards({ citations }: { citations: MaterialCitation[] }) {
  const [details, setDetails] = useState<Record<string, MaterialCitationDetail>>({})
  const [active, setActive] = useState<MaterialCitation | null>(null)
  const [activeDetail, setActiveDetail] = useState<MaterialCitationDetail | null>(null)
  const [viewingLatest, setViewingLatest] = useState(false)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')

  const signature = useMemo(
    () => citations.map((c) => `${c.ref}:${c.materialId}:${c.snapshotId}:${c.chunkId ?? ''}`).join('|'),
    [citations]
  )

  useEffect(() => {
    let alive = true
    const list = citations
    if (!list.length) {
      setDetails({})
      return
    }
    void Promise.all(
      list.map(async (c) => {
        const r = await window.zhiliao.materialsCitation(c).catch(
          (): MaterialCitationDetail => ({ ok: false, error: '读取引用失败' })
        )
        return [c.ref, r] as const
      })
    ).then((rows) => {
      if (!alive) return
      const map: Record<string, MaterialCitationDetail> = {}
      for (const [ref, r] of rows) map[ref] = r
      setDetails(map)
    })
    return () => {
      alive = false
    }
    // signature 覆盖引用列表变化，避免消息重新渲染导致重复请求
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [signature])

  const open = (citation: MaterialCitation): void => {
    setActive(citation)
    setViewingLatest(false)
    setActiveDetail(details[citation.ref] ?? null)
    setError('')
    if (details[citation.ref]) return
    setLoading(true)
    void window.zhiliao
      .materialsCitation(citation)
      .then((r) => {
        if (!r.ok) setError(r.error ?? '引用详情不可用')
        setActiveDetail(r)
      })
      .catch(() => setError('引用详情不可用'))
      .finally(() => setLoading(false))
  }

  const viewLatest = (): void => {
    if (!active || !activeDetail?.status?.latestSnapshotId) return
    setLoading(true)
    setError('')
    void window.zhiliao
      .materialsCitation({
        ...active,
        snapshotId: activeDetail.status.latestSnapshotId
      })
      .then((r) => {
        if (!r.ok) {
          setError(r.error ?? '最新版本不可用')
          return
        }
        setActiveDetail(r)
        setViewingLatest(true)
      })
      .catch(() => setError('最新版本不可用'))
      .finally(() => setLoading(false))
  }

  const backToCited = (): void => {
    if (!active) return
    setViewingLatest(false)
    setError('')
    void window.zhiliao
      .materialsCitation(active)
      .then((r) => setActiveDetail(r))
      .catch(() => setError('引用详情不可用'))
  }

  if (!citations.length) return null
  const state = activeDetail?.status?.state
  const citedState = active ? (details[active.ref]?.status?.state ?? state) : state
  const activeSource = active ? sourceLabel(active, activeDetail ?? undefined) : ''

  return (
    <div className="citation-block">
      <div className="citation-head">资料引用</div>
      <div className="citation-cards">
        {citations.map((c) => {
          const d = details[c.ref]
          const st = d?.status?.state
          return (
            <button key={c.ref} className="citation-card" onClick={() => open(c)}>
              <span className="citation-ref">[资料 {c.ref}]</span>
              <span className="citation-title">{c.title}</span>
              {placeOf(c) && <span className="citation-place">{placeOf(c)}</span>}
              {st && st !== 'current' && <span className={`pill citation-pill--${st}`}>{STATE_LABEL[st]}</span>}
            </button>
          )
        })}
      </div>
      {active && (
        <div className="citation-modal" role="dialog" aria-label="资料引用" onClick={() => setActive(null)}>
          <div className="citation-dialog" onClick={(e) => e.stopPropagation()}>
            <div className="citation-dialog-head">
              <div>
                <div className="evidence-title">
                  [资料 {active.ref}] {active.title}
                </div>
                <div className="evidence-sub">
                  快照 {viewingLatest ? activeDetail?.snapshotId ?? '—' : active.snapshotId}
                  {activeDetail?.snapshotCreatedAt
                    ? ` · 导入于 ${new Date(activeDetail.snapshotCreatedAt).toLocaleString('zh-CN')}`
                    : active.snapshotCreatedAt
                      ? ` · 导入于 ${new Date(active.snapshotCreatedAt).toLocaleString('zh-CN')}`
                      : ''}
                  {placeOf(active) ? ` · ${placeOf(active)}` : ''}
                </div>
              </div>
              <button className="icon-btn" onClick={() => setActive(null)} aria-label="关闭">
                ×
              </button>
            </div>
            {state && (
              <div className={`citation-state citation-state--${state}`}>
                {STATE_LABEL[state] ?? state}
                {state === 'outdated' && activeDetail?.status?.latestCreatedAt
                  ? `（最新版本导入于 ${new Date(activeDetail.status.latestCreatedAt).toLocaleString('zh-CN')}）`
                  : ''}
              </div>
            )}
            {loading && <div className="evidence-empty">正在读取快照…</div>}
            {error && <div className="evidence-empty">{error}</div>}
            {!loading && activeDetail?.ok && (
              <>
                <div className="citation-excerpt">
                  <div className="citation-label">{viewingLatest ? '最新版本原文摘录' : '引用时的原文摘录'}</div>
                  <pre>{active.excerpt}</pre>
                </div>
                {activeDetail.text && activeDetail.text !== active.excerpt && (
                  <div className="citation-excerpt">
                    <div className="citation-label">
                      {viewingLatest ? '最新版本对应片段' : '引用时的快照片段'}
                    </div>
                    <pre>{activeDetail.text}</pre>
                  </div>
                )}
                <div className="evidence-sub citation-source">来源：{activeSource}</div>
                <div className="citation-actions">
                  <button
                    className="btn btn--ghost btn--sm"
                    onClick={() => {
                      void window.zhiliao.materialsReveal(active.materialId).then((r) => {
                        if (!r.ok) setError(r.error ?? '无法定位原文')
                      })
                    }}
                  >
                    {active.source.kind === 'web'
                      ? '打开原网页'
                      : platformText('在 Finder 中显示原文', '在资源管理器中显示原文')}
                  </button>
                  {citedState === 'outdated' &&
                    (viewingLatest ? (
                      <button className="btn btn--ghost btn--sm" onClick={backToCited}>
                        回到引用时的旧版本
                      </button>
                    ) : (
                      <button className="btn btn--primary btn--sm" onClick={viewLatest}>
                        查看最新版本
                      </button>
                    ))}
                  <button
                    className="btn btn--ghost btn--sm"
                    onClick={() => {
                      void window.zhiliao.copy(
                        `[资料 ${active.ref}] ${active.title}${placeOf(active) ? `（${placeOf(active)}）` : ''}`
                      )
                    }}
                  >
                    复制引用
                  </button>
                </div>
              </>
            )}
          </div>
        </div>
      )}
    </div>
  )
}
