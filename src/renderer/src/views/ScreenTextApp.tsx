import { useEffect, useRef, useState } from 'react'
import type { AppEvent } from '../../../shared/api'
import type { ScreenTextContent } from '../../../shared/screenText'

/**
 * 屏幕文字：贴在屏幕中央的大字回答。
 * 窗口铺满当前桌面、点击穿透、不抢焦点；主进程到时间会收起（durationMs: 0 时不自动收起）。
 */
export function ScreenTextApp() {
  const [content, setContent] = useState<ScreenTextContent | null>(null)
  const interactiveRef = useRef(false)

  useEffect(() => {
    let alive = true
    const off = window.zhiliao.onEvent((evt: AppEvent) => {
      if (evt.type === 'screen-text:show') setContent(evt.screenText)
    })
    void window.zhiliao.screenTextState().then((next) => {
      if (alive) setContent(next)
    })
    return () => {
      alive = false
      off()
    }
  }, [])

  // 整屏默认点击穿透；只有指针停在右上角 × 上时才接收鼠标，卡片其他地方继续穿透。
  useEffect(() => {
    const setInteractive = (next: boolean): void => {
      if (interactiveRef.current === next) return
      interactiveRef.current = next
      window.zhiliao.screenTextSetMouse(next)
    }
    const onMove = (e: MouseEvent): void => {
      const el = document.elementFromPoint(e.clientX, e.clientY)
      setInteractive(Boolean(el?.closest('.screen-text-close')))
    }
    const off = (): void => setInteractive(false)
    window.addEventListener('mousemove', onMove)
    window.addEventListener('mouseleave', off)
    return () => {
      window.removeEventListener('mousemove', onMove)
      window.removeEventListener('mouseleave', off)
      setInteractive(false)
    }
  }, [])

  if (!content) return <div className="screen-text-window" />
  const long = content.text.length > 140

  return (
    <div
      className="screen-text-window"
      role="status"
      aria-live="polite"
      aria-label={`${content.agentName}的屏幕文字：${content.text}`}
    >
      <div key={content.createdAt} className="screen-text-card">
        <div className="screen-text-top">
          {content.showAuthor ? (
            <div className="screen-text-author">
              <i style={{ background: content.agentColor }} />
              {content.agentName}
            </div>
          ) : null}
          <button
            type="button"
            className="screen-text-close"
            aria-label="关闭屏幕文字"
            title="关闭"
            onClick={() => void window.zhiliao.screenTextClose()}
          >
            ×
          </button>
        </div>
        <div className={`screen-text-body${long ? ' screen-text-body--long' : ''}`}>{content.text}</div>
        {content.durationMs > 0 ? (
          <div className="screen-text-timer" aria-hidden="true">
            <i style={{ animationDuration: `${content.durationMs}ms` }} />
          </div>
        ) : null}
      </div>
    </div>
  )
}
