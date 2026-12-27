import { useCallback, useEffect, useRef, useState } from 'react'
import * as pdfjs from 'pdfjs-dist'
import type { PDFDocumentProxy } from 'pdfjs-dist'
import workerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url'
import type {
  DocumentBlock,
  DocumentPage,
  DocumentProviderInfo,
  DocumentReadResult
} from '../../../shared/documents'
import { Markdown } from '../components/Markdown'

pdfjs.GlobalWorkerOptions.workerSrc = workerUrl

interface RecentDocument {
  path: string
  name: string
  at: number
}

const RECENT_KEY = 'zhiliao.documents.recent.v1'

function readRecent(): RecentDocument[] {
  try {
    const raw = JSON.parse(localStorage.getItem(RECENT_KEY) ?? '[]') as unknown
    if (!Array.isArray(raw)) return []
    return raw
      .filter((item): item is RecentDocument => Boolean(item && typeof item === 'object' && typeof (item as RecentDocument).path === 'string'))
      .slice(0, 8)
  } catch {
    return []
  }
}

function formatSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`
}

function kindLabel(unit: string): string {
  return unit === 'page' ? '页' : unit === 'slide' ? '张幻灯片' : unit === 'sheet' ? '个工作表' : ''
}

function BlockView({ block }: { block: DocumentBlock }): React.JSX.Element {
  switch (block.type) {
    case 'heading': {
      const Tag = (`h${Math.min(6, Math.max(1, block.level))}` as 'h1')
      return <Tag className={`doc-heading doc-heading--${Math.min(6, Math.max(1, block.level))}`}>{block.text}</Tag>
    }
    case 'paragraph':
      return (
        <p className="doc-paragraph">
          {block.runs?.length
            ? block.runs.map((run, index) => {
                let node: React.ReactNode = run.text
                if (run.code) node = <code className="doc-inline-code">{node}</code>
                if (run.italic) node = <em>{node}</em>
                if (run.bold) node = <strong>{node}</strong>
                return <span key={index}>{node}</span>
              })
            : block.text}
        </p>
      )
    case 'list':
      return block.ordered ? (
        <ol className="doc-list">
          {block.items.map((item, index) => (
            <li key={index}>{item}</li>
          ))}
        </ol>
      ) : (
        <ul className="doc-list">
          {block.items.map((item, index) => (
            <li key={index}>{item}</li>
          ))}
        </ul>
      )
    case 'table':
      return (
        <div className="doc-table-wrap">
          <table className="doc-table">
            {block.rows.length > 0 && (
              <tbody>
                {block.rows.map((row, rowIndex) => (
                  <tr key={rowIndex}>
                    {row.map((cell, cellIndex) =>
                      rowIndex === 0 && block.header ? (
                        <th key={cellIndex}>{cell}</th>
                      ) : (
                        <td key={cellIndex}>{cell}</td>
                      )
                    )}
                  </tr>
                ))}
              </tbody>
            )}
          </table>
        </div>
      )
    case 'code':
      return (
        <pre className="doc-code">
          <code>{block.text}</code>
        </pre>
      )
    case 'quote':
      return <blockquote className="doc-quote">{block.text}</blockquote>
    case 'image':
      return (
        <figure className="doc-figure">
          <img src={block.src} alt={block.alt ?? ''} />
          {block.alt && <figcaption>{block.alt}</figcaption>}
        </figure>
      )
    case 'note':
      return <div className="doc-note">{block.text}</div>
  }
}

function PageView({ page }: { page: DocumentPage }): React.JSX.Element {
  return (
    <section className="doc-page" id={`doc-page-${page.index}`}>
      {page.kind !== 'document' && <div className="doc-page-label">{page.label}</div>}
      {page.blocks.map((block, index) => (
        <BlockView key={index} block={block} />
      ))}
    </section>
  )
}

function PdfViewer({
  base64,
  page,
  total,
  onPageChange,
  onPageCount
}: {
  base64: string
  page: number
  total: number
  onPageChange: (page: number) => void
  onPageCount: (count: number) => void
}): React.JSX.Element {
  const [pdf, setPdf] = useState<PDFDocumentProxy | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [zoom, setZoom] = useState(1)
  const [width, setWidth] = useState(0)
  const [pageInput, setPageInput] = useState(String(page))
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const hostRef = useRef<HTMLDivElement>(null)
  const statusRef = useRef<'idle' | 'rendered' | 'error'>('idle')
  const [ready, setReady] = useState(0)

  useEffect(() => {
    let active = true
    let task: ReturnType<typeof pdfjs.getDocument> | null = null
    setPdf(null)
    setError(null)
    try {
      const binary = atob(base64)
      const bytes = new Uint8Array(binary.length)
      for (let index = 0; index < binary.length; index++) bytes[index] = binary.charCodeAt(index)
      task = pdfjs.getDocument({ data: bytes })
      void task.promise.then(
        (doc) => {
          if (!active) {
            void task?.destroy().catch(() => undefined)
            return
          }
          setPdf(doc)
          onPageCount(doc.numPages)
        },
        (err: unknown) => {
          if (active) setError(err instanceof Error ? err.message : String(err))
        }
      )
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    }
    return () => {
      active = false
      void task?.destroy().catch(() => undefined)
    }
  }, [base64, onPageCount])

  useEffect(() => {
    const host = hostRef.current
    if (!host) return
    const update = (): void => setWidth(host.clientWidth)
    update()
    const observer = new ResizeObserver(update)
    observer.observe(host)
    return () => observer.disconnect()
  }, [])

  useEffect(() => {
    if (!pdf || !width) return
    let cancelled = false
    let task: { cancel: () => void; promise: Promise<void> } | null = null
    void (async () => {
      try {
        const current = await pdf.getPage(Math.max(1, Math.min(total || pdf.numPages, page)))
        if (cancelled) return
        const base = current.getViewport({ scale: 1 })
        const scale = Math.max(0.3, Math.min(2.2, (width - 56) / base.width)) * zoom
        const viewport = current.getViewport({ scale })
        const canvas = canvasRef.current
        if (!canvas) return
        const dpr = Math.min(2, window.devicePixelRatio || 1)
        canvas.width = Math.floor(viewport.width * dpr)
        canvas.height = Math.floor(viewport.height * dpr)
        canvas.style.width = `${Math.floor(viewport.width)}px`
        canvas.style.height = `${Math.floor(viewport.height)}px`
        const ctx = canvas.getContext('2d')
        if (!ctx) return
        task = current.render({
          canvas,
          canvasContext: ctx,
          viewport,
          transform: dpr !== 1 ? [dpr, 0, 0, dpr, 0, 0] : undefined
        })
        await task.promise
        if (!cancelled) setReady((value) => value + 1)
        statusRef.current = 'rendered'
      } catch (err) {
        if (cancelled) return
        const name = (err as { name?: string } | null)?.name
        if (name === 'RenderingCancelledException') return
        setError(err instanceof Error ? err.message : String(err))
        statusRef.current = 'error'
      }
    })()
    return () => {
      cancelled = true
      task?.cancel()
    }
  }, [pdf, page, total, width, zoom])

  useEffect(() => {
    setPageInput(String(page))
  }, [page])

  const go = (next: number): void => {
    const clamped = Math.max(1, Math.min(total, next))
    if (clamped !== page) onPageChange(clamped)
  }

  return (
    <div className="doc-pdf" ref={hostRef}>
      <div className="doc-pdf-toolbar">
        <button className="btn btn--ghost btn--sm" disabled={page <= 1} onClick={() => go(page - 1)}>
          上一页
        </button>
        <span className="doc-pdf-counter">
          <input
            aria-label="PDF 页码"
            value={pageInput}
            onChange={(event) => setPageInput(event.target.value.replace(/[^\d]/g, ''))}
            onKeyDown={(event) => {
              if (event.key === 'Enter') go(Number(pageInput) || 1)
            }}
          />
          / {total || pdf?.numPages || '…'}
        </span>
        <button className="btn btn--ghost btn--sm" disabled={page >= total} onClick={() => go(page + 1)}>
          下一页
        </button>
        <span className="doc-pdf-spacer" />
        <button className="btn btn--ghost btn--sm" onClick={() => setZoom((value) => Math.max(0.6, value - 0.15))}>
          缩小
        </button>
        <span className="doc-pdf-zoom">{Math.round(zoom * 100)}%</span>
        <button className="btn btn--ghost btn--sm" onClick={() => setZoom((value) => Math.min(2.4, value + 0.15))}>
          放大
        </button>
      </div>
      {error && <div className="doc-error">PDF 渲染失败：{error}。可切换到「文字」查看提取出的正文。</div>}
      <div className="doc-pdf-canvas">
        <canvas ref={canvasRef} aria-label={`PDF 第 ${page} 页`} />
      </div>
    </div>
  )
}

function EmptyState({
  recent,
  providers,
  onPick,
  onRecent,
  busy
}: {
  recent: RecentDocument[]
  providers: DocumentProviderInfo[]
  onPick: () => void
  onRecent: (path: string) => void
  busy: boolean
}): React.JSX.Element {
  return (
    <div className="doc-empty">
      <div className="doc-empty-mark">稿</div>
      <h2>打开一份文稿</h2>
      <p>
        内置支持 Word、Excel、PowerPoint、PDF、Markdown 与纯文本。其他格式由能力包声明，启用后与内置格式出现在同一个阅读器里。
      </p>
      <button className="btn btn--primary" disabled={busy} onClick={onPick}>
        {busy ? '正在打开…' : '选择文稿…'}
      </button>
      {recent.length > 0 && (
        <div className="doc-recent">
          <div className="doc-recent-title">最近打开</div>
          {recent.map((item) => (
            <button key={item.path} className="doc-recent-item" title={item.path} onClick={() => onRecent(item.path)}>
              <span>{item.name}</span>
              <small>{item.path}</small>
            </button>
          ))}
        </div>
      )}
      <div className="doc-empty-providers">
        {providers
          .filter((provider) => provider.available)
          .map((provider) => (
            <span key={provider.id} className="doc-format-chip">
              {provider.name} · {provider.extensions.join(' ')}
            </span>
          ))}
      </div>
    </div>
  )
}

export function DocumentsApp(): React.JSX.Element {
  const [path, setPath] = useState('')
  const [result, setResult] = useState<DocumentReadResult | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [loading, setLoading] = useState(false)
  const [pdfData, setPdfData] = useState<string | null>(null)
  const [pdfError, setPdfError] = useState<string | null>(null)
  const [pdfPage, setPdfPage] = useState(1)
  const [pdfTotal, setPdfTotal] = useState(0)
  const [view, setView] = useState<'rendered' | 'text'>('rendered')
  const [recent, setRecent] = useState<RecentDocument[]>(readRecent)
  const [providers, setProviders] = useState<DocumentProviderInfo[]>([])
  const requestRef = useRef(0)

  const load = useCallback(async (target: string): Promise<void> => {
    const request = ++requestRef.current
    setPath(target)
    setLoading(true)
    setError(null)
    setPdfError(null)
    setPdfData(null)
    setPdfPage(1)
    setPdfTotal(0)
    setView('rendered')
    setResult(null)
    try {
      const read = await window.zhiliao.documentsRead(target, {
        includeImages: true,
        maxChars: 1_000_000,
        maxBlocks: 3000
      })
      if (request !== requestRef.current) return
      if (!read.ok || !read.document) {
        setError(read.error ?? '无法读取这份文稿')
        setResult(null)
        return
      }
      setResult(read)
      const name = read.document.name || target.split('/').pop() || '文稿'
      setRecent((current) => {
        const next = [{ path: target, name, at: Date.now() }, ...current.filter((item) => item.path !== target)].slice(0, 8)
        try {
          localStorage.setItem(RECENT_KEY, JSON.stringify(next))
        } catch {
          /* ignore */
        }
        return next
      })
      if (read.document.format === 'pdf') {
        const payload = await window.zhiliao.documentsPdf(target)
        if (request !== requestRef.current) return
        if (payload.ok && payload.dataBase64) {
          setPdfData(payload.dataBase64)
          setPdfTotal(read.document.count)
        } else setPdfError(payload.error ?? 'PDF 无法渲染，可查看文字')
      }
    } catch (err) {
      if (request !== requestRef.current) return
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      if (request === requestRef.current) setLoading(false)
    }
  }, [])

  useEffect(() => {
    void window.zhiliao.documentsProviders().then(setProviders).catch(() => undefined)
    const off = window.zhiliao.onEvent((event) => {
      if (event.type === 'documents:open' && event.path) void load(event.path)
    })
    void window.zhiliao
      .documentsTakeOpen()
      .then((pending) => {
        if (pending?.path) void load(pending.path)
      })
      .catch(() => undefined)
    return off
  }, [load])

  const pick = useCallback(async (): Promise<void> => {
    const picked = await window.zhiliao.documentsPick()
    if (!picked.canceled && picked.path) await load(picked.path)
  }, [load])

  useEffect(() => {
    if (result?.document?.title) document.title = `${result.document.title} · 知了文稿`
    else if (path) document.title = `${path.split('/').pop() ?? '文稿'} · 知了文稿`
    else document.title = '知了 · 文稿'
  }, [result, path])

  const documentInfo = result?.document
  const isPdf = documentInfo?.format === 'pdf'
  const outline = result?.outline ?? []
  const [outlineOpen, setOutlineOpen] = useState(true)

  return (
    <div className="doc-app">
      <header className="doc-topbar">
        <div className="doc-topbar-title">
          <span className="doc-topbar-mark">稿</span>
          <div>
            <strong>{documentInfo?.name ?? '文稿阅读器'}</strong>
            <span title={path}>{documentInfo?.title ? `${documentInfo.title} · ` : ''}{path || '内置文稿与能力包格式'}</span>
          </div>
        </div>
        <div className="doc-topbar-actions">
          {documentInfo && (
            <span className="doc-format-badge">
              {documentInfo.format.toUpperCase()} · {documentInfo.providerName}
            </span>
          )}
          {documentInfo && (
            <button className="btn btn--ghost btn--sm" onClick={() => void load(path)}>
              重新读取
            </button>
          )}
          {documentInfo && (
            <button
              className="btn btn--ghost btn--sm"
              title="把这份文稿和任务预填到对话中，由智能体用 document_edit 处理"
              onClick={() =>
                void window.zhiliao.showPanel(
                  `请先用 document_read 读取这份文稿：${path}\n\n我想让你：`
                )
              }
            >
              让知了处理…
            </button>
          )}
          <button className="btn btn--primary btn--sm" onClick={() => void pick()}>
            打开…
          </button>
        </div>
      </header>
      <div className="doc-body">
        {result && documentInfo && (
          <aside className="doc-sidebar">
            <div className="doc-meta-card">
              <div><span>类型</span><strong>{documentInfo.format}</strong></div>
              <div><span>提供方</span><strong>{documentInfo.providerName}</strong></div>
              <div><span>大小</span><strong>{formatSize(documentInfo.size)}</strong></div>
              <div><span>数量</span><strong>{documentInfo.count} {kindLabel(documentInfo.unit) || '份'}</strong></div>
            </div>
            {result.warning && <div className="doc-side-warning">{result.warning}</div>}
            {outline.length > 0 && (
              <div className="doc-outline">
                <button className="doc-outline-head" onClick={() => setOutlineOpen((value) => !value)}>
                  <span>目录</span>
                  <span>{outlineOpen ? '收起' : '展开'}</span>
                </button>
                {outlineOpen && (
                  <div className="doc-outline-list">
                    {outline.map((item, index) => (
                      <button
                        key={index}
                        className="doc-outline-item"
                        style={{ paddingLeft: `${10 + Math.max(0, item.level - 1) * 12}px` }}
                        onClick={() => {
                          if (isPdf && item.page) {
                            setPdfPage(item.page)
                            setView('rendered')
                          } else if (item.page) {
                            document.getElementById(`doc-page-${item.page}`)?.scrollIntoView({ behavior: 'smooth', block: 'start' })
                          }
                        }}
                      >
                        {item.title}
                        {item.page && item.page > 1 ? <small>{item.page}</small> : null}
                      </button>
                    ))}
                  </div>
                )}
              </div>
            )}
            {recent.length > 0 && (
              <div className="doc-sidebar-recent">
                <div className="doc-sidebar-title">最近打开</div>
                {recent.slice(0, 5).map((item) => (
                  <button
                    key={item.path}
                    className={`doc-sidebar-recent-item${item.path === path ? ' is-active' : ''}`}
                    title={item.path}
                    onClick={() => void load(item.path)}
                  >
                    {item.name}
                  </button>
                ))}
              </div>
            )}
          </aside>
        )}
        <main className="doc-main">
          {loading && <div className="doc-loading">正在解析文稿…</div>}
          {!loading && error && (
            <div className="doc-error-state">
              <div className="doc-error">无法打开这份文稿</div>
              <p>{error}</p>
              <button className="btn btn--primary btn--sm" onClick={() => void pick()}>
                换一份文稿
              </button>
            </div>
          )}
          {!loading && !error && !result && (
            <EmptyState recent={recent} providers={providers} busy={loading} onPick={() => void pick()} onRecent={(target) => void load(target)} />
          )}
          {!loading && !error && result && documentInfo && (
            <>
              {documentInfo.format === 'markdown' && result.markdown !== undefined ? (
                <div className="doc-document">
                  <Markdown text={result.markdown} />
                </div>
              ) : isPdf && view === 'rendered' ? (
                pdfData ? (
                  <PdfViewer
                    base64={pdfData}
                    page={pdfPage}
                    total={pdfTotal || documentInfo.count}
                    onPageChange={setPdfPage}
                    onPageCount={setPdfTotal}
                  />
                ) : pdfError ? (
                  <div className="doc-error">{pdfError}。可切换到「文字」查看提取出的正文。</div>
                ) : (
                  <div className="doc-loading">正在准备 PDF 页面…</div>
                )
              ) : (
                <div className="doc-document">
                  {(result.pages ?? []).map((page) => (
                    <PageView key={page.index} page={page} />
                  ))}
                  {isPdf && !result.pages?.length && <div className="doc-loading">没有可显示的文字</div>}
                </div>
              )}
              {isPdf && (
                <div className="doc-view-switch">
                  <button
                    className={`btn btn--sm ${view === 'rendered' ? 'btn--primary' : 'btn--ghost'}`}
                    onClick={() => setView('rendered')}
                  >
                    页面
                  </button>
                  <button
                    className={`btn btn--sm ${view === 'text' ? 'btn--primary' : 'btn--ghost'}`}
                    onClick={() => setView('text')}
                  >
                    文字
                  </button>
                </div>
              )}
            </>
          )}
        </main>
      </div>
    </div>
  )
}
