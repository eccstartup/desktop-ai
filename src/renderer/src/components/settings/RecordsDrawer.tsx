import { useEffect, useRef } from 'react'
import type { ReactNode } from 'react'

/**
 * 统一的右侧记录抽屉：历史记录只在这里展开，不再把长列表铺在设置页里。
 * 打开时焦点进入抽屉，Esc / 点遮罩 / 关闭按钮关闭，焦点回到触发按钮；
 * 抽屉 fixed 覆盖在内容上，不改变设置页内容区的滚动位置。
 */
export function RecordsDrawer({
  open,
  title,
  subtitle,
  onClose,
  children,
  tabs,
  footer
}: {
  open: boolean
  title: string
  subtitle?: ReactNode
  onClose: () => void
  children: ReactNode
  tabs?: ReactNode
  footer?: ReactNode
}) {
  const panelRef = useRef<HTMLDivElement>(null)
  const restoreRef = useRef<HTMLElement | null>(null)
  const onCloseRef = useRef(onClose)
  onCloseRef.current = onClose
  const openRef = useRef(open)

  useEffect(() => {
    if (!open) return
    const active = document.activeElement
    restoreRef.current = active instanceof HTMLElement ? active : null
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') {
        event.preventDefault()
        onCloseRef.current()
        return
      }
      if (event.key !== 'Tab' || !panelRef.current) return
      const focusables = panelRef.current.querySelectorAll<HTMLElement>(
        'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])'
      )
      if (!focusables.length) {
        event.preventDefault()
        panelRef.current.focus()
        return
      }
      const first = focusables[0]
      const last = focusables[focusables.length - 1]
      const current = document.activeElement
      if (event.shiftKey && (current === first || current === panelRef.current)) {
        event.preventDefault()
        last.focus()
      } else if (!event.shiftKey && current === last) {
        event.preventDefault()
        first.focus()
      }
    }
    document.addEventListener('keydown', onKeyDown, true)
    const raf = window.requestAnimationFrame(() => panelRef.current?.focus())
    return () => {
      document.removeEventListener('keydown', onKeyDown, true)
      window.cancelAnimationFrame(raf)
      const restore = restoreRef.current
      if (restore && document.contains(restore)) restore.focus()
    }
  }, [open])

  // 抽屉关闭时不让页面滚动（由父组件控制 open，这里只做兜底）
  useEffect(() => {
    openRef.current = open
  }, [open])

  if (!open) return null

  return (
    <div
      className="records-overlay"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose()
      }}
    >
      <aside
        className="records-drawer"
        role="dialog"
        aria-modal="true"
        aria-label={title}
        tabIndex={-1}
        ref={panelRef}
      >
        <header className="records-head">
          <div className="records-head-main">
            <div className="records-title">{title}</div>
            {subtitle ? <div className="records-sub">{subtitle}</div> : null}
          </div>
          <button className="icon-btn" onClick={onClose} aria-label="关闭抽屉" title="关闭（Esc）">
            ×
          </button>
        </header>
        {tabs ? <div className="records-tabs">{tabs}</div> : null}
        <div className="records-body">{children}</div>
        {footer ? <footer className="records-foot">{footer}</footer> : null}
      </aside>
    </div>
  )
}
