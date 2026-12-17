import { useEffect, useMemo, useState } from 'react'
import type { EvidenceSummary } from '../../../shared/agent'

interface EvidenceDetail {
  ok: boolean
  image?: string
  app?: string
  title?: string
  createdAt?: number
  treeText?: string
  round?: number
  error?: string
}

/**
 * 任务视觉历史浏览器：按时间回看所有观察帧（截图 + AX 摘要 + 窗口信息），
 * 不再只能看最后一张画面。证据过期/被清理时明确说明，不伪装成当前界面。
 */
export function EvidenceHistory({
  taskId,
  initialEvidenceId,
  onClose
}: {
  taskId: string
  initialEvidenceId?: string
  onClose: () => void
}) {
  const [items, setItems] = useState<EvidenceSummary[] | null>(null)
  const [error, setError] = useState('')
  const [activeId, setActiveId] = useState<string | undefined>(initialEvidenceId)
  const [detail, setDetail] = useState<EvidenceDetail | null>(null)
  const [detailError, setDetailError] = useState('')
  const [loadingDetail, setLoadingDetail] = useState(false)

  useEffect(() => {
    let alive = true
    void window.zhiliao
      .agentEvidenceList(taskId)
      .then((r) => {
        if (!alive) return
        if (!r.ok) {
          setError(r.error ?? '无法读取视觉历史')
          setItems([])
          return
        }
        const list = r.items ?? []
        setItems(list)
        setActiveId((cur) => {
          if (cur && list.some((i) => i.id === cur)) return cur
          if (initialEvidenceId && list.some((i) => i.id === initialEvidenceId)) {
            return initialEvidenceId
          }
          return list[0]?.id
        })
      })
      .catch(() => {
        if (!alive) return
        setError('无法读取视觉历史')
        setItems([])
      })
    return () => {
      alive = false
    }
  }, [taskId, initialEvidenceId])

  useEffect(() => {
    if (!activeId) {
      setDetail(null)
      return
    }
    let alive = true
    setLoadingDetail(true)
    setDetailError('')
    void window.zhiliao
      .agentEvidence(taskId, activeId)
      .then((r) => {
        if (!alive) return
        setDetail(r)
        if (!r.ok) setDetailError(r.error ?? '这条画面证据已不可用')
      })
      .catch(() => {
        if (!alive) return
        setDetailError('读取证据失败')
        setDetail(null)
      })
      .finally(() => {
        if (alive) setLoadingDetail(false)
      })
    return () => {
      alive = false
    }
  }, [taskId, activeId])

  const index = useMemo(() => {
    if (!items || !activeId) return -1
    return items.findIndex((i) => i.id === activeId)
  }, [items, activeId])

  const active = index >= 0 && items ? items[index] : undefined
  const step = (delta: number): void => {
    if (!items?.length) return
    const next = Math.min(items.length - 1, Math.max(0, (index < 0 ? 0 : index) + delta))
    setActiveId(items[next].id)
  }

  return (
    <div className="evidence-modal" role="dialog" aria-label="视觉历史" onClick={onClose}>
      <div className="evidence-dialog" onClick={(e) => e.stopPropagation()}>
        <div className="evidence-head">
          <div>
            <div className="evidence-title">视觉历史</div>
            <div className="evidence-sub">
              任务 {taskId} · {items ? `${items.length} 帧观察` : '读取中…'}
            </div>
          </div>
          <button className="icon-btn" onClick={onClose} aria-label="关闭">
            ×
          </button>
        </div>
        <div className="evidence-body">
          <div className="evidence-list">
            {items === null && <div className="evidence-empty">正在读取历史画面…</div>}
            {items && !items.length && (
              <div className="evidence-empty">
                {error || '这个任务没有保存可回看的画面（可能已超过保留期或已被清空）。'}
              </div>
            )}
            {items?.map((item) => (
              <button
                key={item.id}
                className={`evidence-item ${item.id === activeId ? 'evidence-item--on' : ''}`}
                onClick={() => setActiveId(item.id)}
              >
                <div className="evidence-item-head">
                  <span>{item.app || '未知应用'}</span>
                  <span>{new Date(item.createdAt).toLocaleTimeString('zh-CN')}</span>
                </div>
                <div className="evidence-item-title">{item.title || '无窗口标题'}</div>
                <div className="evidence-item-meta">
                  {item.round !== undefined ? `第 ${item.round} 轮` : ''}
                  {item.hasImage ? ' · 有截图' : ' · 仅 AX'}
                </div>
                {item.treePreview && <div className="evidence-item-preview">{item.treePreview}</div>}
              </button>
            ))}
          </div>
          <div className="evidence-view">
            <div className="evidence-toolbar">
              <button className="btn btn--ghost btn--sm" disabled={index <= 0} onClick={() => step(-1)}>
                上一帧
              </button>
              <button
                className="btn btn--ghost btn--sm"
                disabled={!items || index < 0 || index >= items.length - 1}
                onClick={() => step(1)}
              >
                下一帧
              </button>
              {active && (
                <span className="evidence-view-meta">
                  {new Date(active.createdAt).toLocaleString('zh-CN')}
                  {active.round !== undefined ? ` · 第 ${active.round} 轮` : ''}
                </span>
              )}
            </div>
            {loadingDetail && <div className="evidence-empty">正在读取这一帧…</div>}
            {detailError && <div className="evidence-empty">{detailError}</div>}
            {!loadingDetail && detail?.ok && (
              <>
                <div className="evidence-frame-meta">
                  {detail.app || '未知应用'}
                  {detail.title ? ` · ${detail.title}` : ''}
                  {detail.createdAt ? ` · ${new Date(detail.createdAt).toLocaleString('zh-CN')}` : ''}
                </div>
                {detail.image ? (
                  <img className="evidence-image" src={detail.image} alt="历史观察截图" />
                ) : (
                  <div className="evidence-empty">这一帧没有保存截图（仅 AX/窗口信息）。</div>
                )}
                {detail.treeText && (
                  <pre className="evidence-tree">{detail.treeText.slice(0, 8000)}</pre>
                )}
                <div className="evidence-note">
                  这是历史证据，不是当前界面；任何 UI 动作之前都要重新观察当前屏幕。
                </div>
              </>
            )}
            {!loadingDetail && !detailError && !detail && active && (
              <div className="evidence-empty">请选择左侧的一帧查看。</div>
            )}
          </div>
        </div>
      </div>
    </div>
  )
}
