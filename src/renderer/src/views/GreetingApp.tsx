import { useEffect, useState } from 'react'
import type { GreetingContent } from '../../../shared/nudge'
import { Mascot } from '../components/Mascot'
import { CloseIcon } from '../components/Icons'

/**
 * 左上 / 右上角的招呼卡：打招呼、提示新信息，并把「现在能做什么」变成可点的一条条任务。
 * 点击动作后主进程负责打开面板 / 收件箱 / 简报并隐藏这张卡。
 */
export function GreetingApp() {
  const [content, setContent] = useState<GreetingContent | null>(null)

  useEffect(() => {
    void window.zhiliao.greetingState().then((c) => {
      if (c) setContent(c)
    })
    const off = window.zhiliao.onEvent((evt) => {
      if (evt.type === 'greeting:show') setContent(evt.content)
    })
    return off
  }, [])

  if (!content) return <div className="greeting-window" />

  return (
    <div className="greeting-window">
      <div className="greeting-card">
        <button
          className="greeting-close"
          title="关闭"
          aria-label="关闭招呼卡"
          onClick={() => void window.zhiliao.greetingDismiss()}
        >
          <CloseIcon size={13} />
        </button>
        <div className="greeting-head">
          <div className="greeting-orb">
            <Mascot size={28} />
          </div>
          <div className="greeting-copy">
            <div className="greeting-line">{content.greeting}</div>
            <div className="greeting-title">{content.title}</div>
          </div>
        </div>
        {content.message ? <div className="greeting-message">{content.message}</div> : null}
        {content.suggestions.length > 0 ? (
          <div className="greeting-suggestions">
            {content.suggestions.map((s) => (
              <button
                key={s.id}
                className="chip"
                title={s.prompt}
                onClick={() =>
                  void window.zhiliao.greetingAction({
                    id: `suggestion-${s.id}`,
                    label: s.label,
                    kind: 'prefill',
                    text: s.prompt
                  })
                }
              >
                {s.label}
              </button>
            ))}
          </div>
        ) : null}
        <div className="greeting-actions">
          {content.actions.map((a) => (
            <button
              key={a.id}
              className={`btn btn--sm ${a.kind === 'chat' ? 'btn--primary' : 'btn--ghost'}`}
              onClick={() => void window.zhiliao.greetingAction(a)}
            >
              {a.label}
            </button>
          ))}
        </div>
      </div>
    </div>
  )
}
