import { useEffect, useRef } from 'react'
import type { ComposerMenuItem } from '../../../shared/composer'

interface ComposerMenuProps {
  items: ComposerMenuItem[]
  activeIndex: number
  loading?: boolean
  emptyText?: string
  footer?: string
  onHover: (index: number) => void
  onPick: (item: ComposerMenuItem, index: number) => void
}

/**
 * 输入框上方的 `/` 指令 / `@` 引用菜单。
 * 焦点留在 textarea 里（鼠标按下不夺焦），键盘由 ChatApp 的 onKeyDown 驱动。
 */
export function ComposerMenu({
  items,
  activeIndex,
  loading,
  emptyText = '没有匹配的指令或引用',
  footer,
  onHover,
  onPick
}: ComposerMenuProps) {
  const activeRef = useRef<HTMLButtonElement | null>(null)

  useEffect(() => {
    activeRef.current?.scrollIntoView({ block: 'nearest' })
  }, [activeIndex, items.length])

  return (
    <div
      className="composer-menu"
      role="listbox"
      aria-label="指令与引用"
      onMouseDown={(e) => {
        // 保持 textarea 焦点，菜单才能继续接受键盘输入。
        e.preventDefault()
      }}
    >
      <div className="composer-menu-body">
        {items.length === 0 ? (
          <div className="composer-menu-empty">{loading ? '正在找…' : emptyText}</div>
        ) : (
          items.map((item, index) => {
            const showGroup = index === 0 || items[index - 1].group !== item.group
            return (
              <div key={item.id} className="composer-menu-entry">
                {showGroup && <div className="composer-menu-group">{item.group}</div>}
                <button
                  type="button"
                  role="option"
                  aria-selected={index === activeIndex}
                  ref={index === activeIndex ? activeRef : undefined}
                  className={`composer-menu-item ${index === activeIndex ? 'composer-menu-item--on' : ''}`}
                  title={item.hint || item.description || item.label}
                  onMouseEnter={() => onHover(index)}
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => onPick(item, index)}
                >
                  <span className="composer-menu-line">
                    <span className="composer-menu-label">{item.label}</span>
                    {item.alias && <span className="composer-menu-alias">{item.alias}</span>}
                  </span>
                  {item.description && (
                    <span className="composer-menu-desc">{item.description}</span>
                  )}
                </button>
              </div>
            )
          })
        )}
      </div>
      <div className="composer-menu-foot">
        <span>↑↓ 选择</span>
        <span>Enter / Tab 确认</span>
        <span>Esc 关闭</span>
        {footer && <span className="composer-menu-foot-extra">{footer}</span>}
      </div>
    </div>
  )
}
