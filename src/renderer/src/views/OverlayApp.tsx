import { useCallback, useEffect, useState } from 'react'
import type { OverlaySource } from '../../../shared/api'
import type { ShotIntent, ShotResult } from '../../../shared/types'
import { makeDemoDesktop } from '../lib/demo'

interface Rect {
  x: number
  y: number
  w: number
  h: number
}

interface Point {
  x: number
  y: number
}

function normalize(a: Point, b: Point): Rect {
  return {
    x: Math.min(a.x, b.x),
    y: Math.min(a.y, b.y),
    w: Math.abs(a.x - b.x),
    h: Math.abs(a.y - b.y)
  }
}

function inside(r: Rect, p: Point): boolean {
  return p.x >= r.x && p.x <= r.x + r.w && p.y >= r.y && p.y <= r.y + r.h
}

export function OverlayApp() {
  const [src, setSrc] = useState<OverlaySource | null>(null)
  const [rect, setRect] = useState<Rect | null>(null)
  const [marker, setMarker] = useState<Point | null>(null)
  const [selecting, setSelecting] = useState(false)
  const [start, setStart] = useState<Point | null>(null)
  const [moved, setMoved] = useState(false)

  useEffect(() => {
    const preview = location.hash.includes('preview')
    window.zhiliao.overlay
      .ready()
      .catch(() => null)
      .then((s) => {
        if (s) {
          setSrc(s)
          return
        }
        if (!preview) {
          void window.zhiliao.overlay.cancel()
          return
        }
        // 仅用于本地预览界面：#/overlay?preview
        const demo = makeDemoDesktop()
        setSrc(demo)
        setRect({ x: 260, y: 210, w: 560, h: 260 })
        setMarker({ x: 300, y: 120 })
      })
  }, [])

  const cancel = useCallback(() => {
    void window.zhiliao.overlay.cancel()
  }, [])

  const confirm = useCallback(async (intent: ShotIntent = 'ask', area?: Rect | null) => {
    const picked = area ?? rect
    if (!src || !picked || picked.w < 4 || picked.h < 4) return
    const scaleX = src.pixelWidth / src.cssWidth
    const scaleY = src.pixelHeight / src.cssHeight
    const sx = Math.max(0, Math.round(picked.x * scaleX))
    const sy = Math.max(0, Math.round(picked.y * scaleY))
    const sw = Math.min(src.pixelWidth - sx, Math.max(1, Math.round(picked.w * scaleX)))
    const sh = Math.min(src.pixelHeight - sy, Math.max(1, Math.round(picked.h * scaleY)))

    const img = new Image()
    img.src = src.image
    await img.decode()

    const maxSide = 1600
    const down = Math.min(1, maxSide / Math.max(sw, sh))
    const w = Math.max(1, Math.round(sw * down))
    const h = Math.max(1, Math.round(sh * down))

    const canvas = document.createElement('canvas')
    canvas.width = w
    canvas.height = h
    const ctx = canvas.getContext('2d')
    if (!ctx) return
    ctx.drawImage(img, sx, sy, sw, sh, 0, 0, w, h)

    let markerOut: Point | null = null
    if (marker) {
      const mx = (marker.x * scaleX) * down
      const my = (marker.y * scaleY) * down
      const radius = Math.max(7, Math.min(w, h) * 0.02)
      ctx.beginPath()
      ctx.arc(mx, my, radius + 3.5, 0, Math.PI * 2)
      ctx.fillStyle = 'rgba(255,255,255,0.92)'
      ctx.fill()
      ctx.beginPath()
      ctx.arc(mx, my, radius, 0, Math.PI * 2)
      ctx.fillStyle = '#e03131'
      ctx.fill()
      markerOut = { x: Math.round(mx), y: Math.round(my) }
    }

    const result: ShotResult = {
      dataUrl: canvas.toDataURL('image/png'),
      width: w,
      height: h,
      marker: markerOut,
      intent
    }
    await window.zhiliao.overlay.confirm(result)
  }, [marker, rect, src])

  useEffect(() => {
    function onKey(e: KeyboardEvent): void {
      if (e.key === 'Escape') cancel()
      if (e.key === 'Enter') void confirm('ask')
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [cancel, confirm])

  function onDown(e: React.MouseEvent): void {
    if (e.button !== 0) return
    e.preventDefault()
    setStart({ x: e.clientX, y: e.clientY })
    setMoved(false)
    setSelecting(true)
  }

  function onMove(e: React.MouseEvent): void {
    if (!start) return
    const dx = e.clientX - start.x
    const dy = e.clientY - start.y
    if (Math.abs(dx) > 3 || Math.abs(dy) > 3) setMoved(true)
    if (!moved && Math.abs(dx) <= 3 && Math.abs(dy) <= 3) return
    setRect(normalize(start, { x: e.clientX, y: e.clientY }))
    setMarker(null)
  }

  function onUp(e: React.MouseEvent): void {
    if (!start) return
    const begin = start
    setStart(null)
    setSelecting(false)

    const dx = e.clientX - begin.x
    const dy = e.clientY - begin.y
    if (!moved || Math.abs(dx) < 6 || Math.abs(dy) < 6) {
      if (rect && inside(rect, { x: e.clientX, y: e.clientY })) {
        setMarker({ x: e.clientX - rect.x, y: e.clientY - rect.y })
      } else {
        setRect(null)
        setMarker(null)
      }
      return
    }
    setRect(normalize(begin, { x: e.clientX, y: e.clientY }))
    setMarker(null)
  }

  const scaleX = src ? src.pixelWidth / src.cssWidth : 1
  const scaleY = src ? src.pixelHeight / src.cssHeight : 1

  const toolbarStyle = (): React.CSSProperties => {
    if (!rect) return {}
    const top = rect.y + rect.h + 12
    const below = top + 56 < (src?.cssHeight ?? window.innerHeight)
    return {
      left: Math.max(12, Math.min(rect.x, window.innerWidth - 320)),
      top: below ? top : Math.max(12, rect.y - 60)
    }
  }

  return (
    <div
      className={`ovl ${selecting ? 'ovl--selecting' : ''}`}
      onMouseDown={onDown}
      onMouseMove={onMove}
      onMouseUp={onUp}
    >
      {src && <img className="ovl-img" src={src.image} alt="" draggable={false} />}

      {!rect && <div className="ovl-dim" />}

      {rect && (
        <>
          <div
            className="ovl-sel"
            style={{ left: rect.x, top: rect.y, width: rect.w, height: rect.h }}
          />
          <div
            className="ovl-size"
            style={{ left: rect.x, top: Math.max(6, rect.y - 26) }}
          >
            {Math.round(rect.w * scaleX)} × {Math.round(rect.h * scaleY)}
          </div>
        </>
      )}

      {rect && marker && (
        <div
          className="ovl-marker"
          style={{ left: rect.x + marker.x, top: rect.y + marker.y }}
        />
      )}

      {rect && !selecting && (
        <div className="ovl-toolbar" style={toolbarStyle()} onMouseDown={(e) => e.stopPropagation()}>
          <div className="ovl-tip">
            {marker ? '已标记红点，我会优先解释它' : '点选区里的词句，可以加个红点让我重点讲'}
          </div>
          <div className="ovl-actions">
            <button className="btn btn--ghost btn--sm" onClick={() => void confirm('ocr')}>
              提取文字
            </button>
            <button className="btn btn--ghost btn--sm" onClick={() => void confirm('translate')}>
              翻译
            </button>
            <button className="btn btn--ghost btn--sm" onClick={() => void confirm('table')}>
              表格
            </button>
            <span className="ovl-sep" />
            <button className="btn btn--primary btn--sm" onClick={() => void confirm('ask')}>
              问这个
            </button>
            <button className="btn btn--ghost btn--sm" onClick={cancel}>
              取消
            </button>
          </div>
        </div>
      )}

      {!rect && (
        <>
          <div className="ovl-hint">拖动框选要问的区域 · Esc 取消</div>
          <button
            type="button"
            className="btn btn--ghost btn--sm ovl-full"
            onMouseDown={(e) => e.stopPropagation()}
            onClick={() =>
              void confirm('ask', {
                x: 0,
                y: 0,
                w: src?.cssWidth ?? 0,
                h: src?.cssHeight ?? 0
              })
            }
          >
            截取整个屏幕
          </button>
        </>
      )}
    </div>
  )
}
