import { useEffect, useState } from 'react'
import type { AppEvent } from '../../../shared/api'
import type { ScreenTextContent } from '../../../shared/screenText'

/**
 * 屏幕文字：贴在屏幕中央的大字回答。
 * 窗口铺满当前桌面、点击穿透、不抢焦点；主进程到时间会收起（durationMs: 0 时不自动收起）。
 */
export function ScreenTextApp() {
  const [content, setContent] = useState<ScreenTextContent | null>(null)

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
        {content.showAuthor ? (
          <div className="screen-text-author">
            <i style={{ background: content.agentColor }} />
            {content.agentName}
          </div>
        ) : null}
        <div className={`screen-text-body${long ? ' screen-text-body--long' : ''}`}>{content.text}</div>
      </div>
    </div>
  )
}
