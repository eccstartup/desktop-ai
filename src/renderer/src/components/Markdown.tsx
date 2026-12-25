import { useEffect, useMemo, useRef, useState } from 'react'
import { renderMarkdown } from '../lib/markdown'

/**
 * 流式输出时每个 delta 都全文 renderMarkdown 是 O(n²)。
 * 这里在 streaming 期间每隔 90ms 才把当前快照交给 markdown-it；
 * 流结束后立刻用最终文本完整解析（Markdown 的块结构不能被切碎）。
 */
const STREAM_RENDER_INTERVAL_MS = 90

export function Markdown({ text, streaming = false }: { text: string; streaming?: boolean }) {
  const [renderedText, setRenderedText] = useState(text)
  const latestTextRef = useRef(text)
  latestTextRef.current = text

  useEffect(() => {
    if (!streaming) return
    setRenderedText(latestTextRef.current)
    const timer = window.setInterval(() => {
      setRenderedText(latestTextRef.current)
    }, STREAM_RENDER_INTERVAL_MS)
    return () => window.clearInterval(timer)
  }, [streaming])

  // 非流式直接用最新 text，避免还要等一次 effect 才更新最终 Markdown。
  const html = useMemo(
    () => renderMarkdown(streaming ? renderedText : text),
    [streaming, renderedText, text]
  )

  function onClick(e: React.MouseEvent<HTMLDivElement>) {
    const anchor = (e.target as HTMLElement).closest('a')
    if (anchor && anchor.href) {
      e.preventDefault()
      void window.zhiliao.openExternal(anchor.href)
    }
  }

  return <div className="md" onClick={onClick} dangerouslySetInnerHTML={{ __html: html }} />
}
