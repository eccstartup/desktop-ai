import { useEffect, useState, type CSSProperties } from 'react'
import type { AppEvent } from '../../../shared/api'
import type { SpeechBubbleContent } from '../../../shared/speech'
import { PetAvatar } from '../components/Avatar'

/**
 * 智能体互相交流时的「说话气泡」，由主进程贴在发言者头顶。
 * 它一直留着，直到用户点击：收起气泡并打开这段智能体会话。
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
    <div className="speech-window">
      <button
        key={bubble.createdAt}
        type="button"
        className="speech-bubble"
        style={
          {
            '--agent-color': bubble.agentColor,
            '--speech-tail-x': `${bubble.tailX ?? 196}px`
          } as CSSProperties
        }
        onClick={open}
        title={bubble.threadId ? '点击查看这段智能体对话' : '点击展开对话'}
        aria-label={`${bubble.agentName}说：${bubble.text}。点击查看对话`}
      >
        <span className="speech-head">
          <span className="speech-avatar">
            <PetAvatar avatar={bubble.agentAvatar} size={26} animate={false} />
          </span>
          <span className="speech-name">{bubble.agentName}</span>
          <span className="speech-open">
            {bubble.recipientNames?.length
              ? `→ ${bubble.recipientNames.join('、')}`
              : '点开对话'}
          </span>
        </span>
        <span className="speech-text">{bubble.text}</span>
      </button>
    </div>
  )
}
