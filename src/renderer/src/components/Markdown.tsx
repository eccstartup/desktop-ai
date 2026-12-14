import { useMemo } from 'react'
import { renderMarkdown } from '../lib/markdown'

export function Markdown({ text }: { text: string }) {
  const html = useMemo(() => renderMarkdown(text), [text])

  function onClick(e: React.MouseEvent<HTMLDivElement>) {
    const anchor = (e.target as HTMLElement).closest('a')
    if (anchor && anchor.href) {
      e.preventDefault()
      void window.zhiliao.openExternal(anchor.href)
    }
  }

  return <div className="md" onClick={onClick} dangerouslySetInnerHTML={{ __html: html }} />
}
