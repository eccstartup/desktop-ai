import { useEffect, useState, type CSSProperties } from 'react'
import type { AppEvent } from '../../../shared/api'
import type { SpeechBubbleContent } from '../../../shared/speech'
import { PetAvatar } from '../components/Avatar'

/**
 * 智能体在桌面角落的「说话气泡」。它一直留着，直到用户点击：
 * 先由主进程收起气泡并打开这个身份的完整对话面板。
 */
export function SpeechApp() {
  const [bubble, setBubble] = useState<SpeechBubbleContent | null>(null)
  const [opening, setOpening] = useState(false)

  useEffect(() => {
    let alive = true
    const off = window.zhiliao.onEvent((evt: AppEvent) => {
      if (evt.type === 'speech:show') {
        setBubble(evt.bubble)
        setOpening(false)
      }
    })
    void window.zhiliao.speechState().then((next) => {
      if (alive && next) setBubble(next)
    })
    return () => {
      alive = false
      off()
    }
  }, [])

  if (!bubble) return <div className="speech-window" />

  const open = (): void => {
    if (opening) return
    setOpening(true)
    void window.zhiliao
      .speechOpen()
      .then((result) => {
        if (!result.ok) setOpening(false)
      })
      .catch(() => setOpening(false))
  }

  return (
    <div className={`speech-window speech-window--${bubble.side}`}>
      <button
        key={bubble.createdAt}
        type="button"
        className="speech-bubble"
        style={{ '--agent-color': bubble.agentColor } as CSSProperties}
        onClick={open}
        title="点击展开对话"
        aria-label={`${bubble.agentName}说：${bubble.text}。点击展开对话`}
      >
        <span className="speech-head">
          <span className="speech-avatar">
            <PetAvatar avatar={bubble.agentAvatar} size={26} animate={false} />
          </span>
          <span className="speech-name">{bubble.agentName}</span>
          <span className="speech-open">点开对话</span>
        </span>
        <span className="speech-text">{bubble.text}</span>
      </button>
    </div>
  )
}
