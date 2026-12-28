import { useEffect, useRef, useState } from 'react'
import type { ThemeMode } from '../../../shared/types'

const OPTIONS: Array<{ key: ThemeMode; label: string; hint: string }> = [
  { key: 'light', label: '浅色', hint: '明亮清爽的浅色界面' },
  { key: 'dark', label: '深色', hint: '沿用原有的深色外观' },
  { key: 'system', label: '跟随系统', hint: '随 macOS 外观自动切换' }
]

export function ThemeGlyph({ mode, size = 16 }: { mode: ThemeMode; size?: number }) {
  if (mode === 'light') {
    return (
      <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" aria-hidden="true">
        <circle cx="12" cy="12" r="4.2" />
        <path d="M12 2.5v2.2M12 19.3v2.2M2.5 12h2.2M19.3 12h2.2M5.3 5.3l1.6 1.6M17.1 17.1l1.6 1.6M18.7 5.3l-1.6 1.6M6.9 17.1l-1.6 1.6" />
      </svg>
    )
  }
  if (mode === 'dark') {
    return (
      <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinejoin="round" aria-hidden="true">
        <path d="M20 14.6A8.6 8.6 0 0 1 9.4 4 8.6 8.6 0 1 0 20 14.6Z" />
      </svg>
    )
  }
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <rect x="3" y="4.5" width="18" height="12.5" rx="2.2" />
      <path d="M9 20h6M12 17v3" />
    </svg>
  )
}

/** 聊天窗口标题栏里的主题下拉：不用进设置页也能立刻切换。 */
export function ThemeMenu({
  theme,
  onChange
}: {
  theme: ThemeMode
  onChange: (theme: ThemeMode) => void
}) {
  const [open, setOpen] = useState(false)
  const rootRef = useRef<HTMLDivElement>(null)
  const current = OPTIONS.find((o) => o.key === theme) ?? OPTIONS[2]

  useEffect(() => {
    if (!open) return
    const onPointerDown = (e: PointerEvent): void => {
      if (!rootRef.current?.contains(e.target as Node)) setOpen(false)
    }
    const onKeyDown = (e: KeyboardEvent): void => {
      if (e.key !== 'Escape') return
      // 只收起菜单，不把这次 Esc 继续传给聊天窗口的「关闭窗口」快捷键。
      e.preventDefault()
      e.stopImmediatePropagation()
      setOpen(false)
    }
    window.addEventListener('pointerdown', onPointerDown)
    window.addEventListener('keydown', onKeyDown, true)
    return () => {
      window.removeEventListener('pointerdown', onPointerDown)
      window.removeEventListener('keydown', onKeyDown, true)
    }
  }, [open])

  return (
    <div className="theme-menu" ref={rootRef}>
      <button
        type="button"
        className={`icon-btn theme-menu-button ${open ? 'icon-btn--on' : ''}`}
        title={`主题：${current.label}（点击切换）`}
        aria-label={`切换主题，当前是${current.label}`}
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
      >
        <ThemeGlyph mode={theme} />
      </button>
      {open && (
        <div className="theme-menu-list" role="menu" aria-label="主题">
          {OPTIONS.map((o) => (
            <button
              type="button"
              key={o.key}
              role="menuitemradio"
              aria-checked={theme === o.key}
              className={`theme-menu-item ${theme === o.key ? 'theme-menu-item--on' : ''}`}
              title={o.hint}
              onClick={() => {
                onChange(o.key)
                setOpen(false)
              }}
            >
              <ThemeGlyph mode={o.key} size={15} />
              <span>{o.label}</span>
              <span className="theme-menu-check" aria-hidden="true">
                {theme === o.key ? '✓' : ''}
              </span>
            </button>
          ))}
        </div>
      )}
    </div>
  )
}
