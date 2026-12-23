import { useEffect, useRef, useState } from 'react'
import type { AppEvent } from '../../../shared/api'
import type { AgentIdentity } from '../../../shared/agents'
import { Mascot } from '../components/Mascot'
import { PetAvatar } from '../components/Avatar'
import { BriefingIcon, ScriptIcon } from '../components/Icons'

/**
 * 桌面宠物：头 = 展开面板，左耳 = 框选截图，右耳 = 打电话，肚子 = Skydive 边做边说，其它地方按住拖动。
 * 拖拽是自己实现的（不走 -webkit-app-region），因为透明窗口上系统拖拽区不可靠；
 * 这样按在头上也能拖，只是没移动时才算「点击」。
 */
export function PetApp() {
  const [call, setCall] = useState(false)
  const [dragging, setDragging] = useState(false)
  const [agent, setAgent] = useState<AgentIdentity | null>(null)
  const [briefing, setBriefing] = useState<{ id: string; count: number } | null>(null)
  const [scriptCount, setScriptCount] = useState(0)
  const drag = useRef<{ startX: number; startY: number; moved: boolean } | null>(null)
  const suppress = useRef(false)
  const rootRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    const loadAgent = (): void => {
      void window.zhiliao.agentWindowContext().then(async (ctx) => {
        if (ctx.agentId) setAgent(await window.zhiliao.agentGet(ctx.agentId))
      })
    }
    loadAgent()
    const off = window.zhiliao.onEvent((evt: AppEvent) => {
      if (evt.type === 'call:state') setCall(evt.active)
      if (evt.type === 'agents:changed') loadAgent()
    })
    return off
  }, [])

  useEffect(() => {
    const load = (): void => {
      void window.zhiliao
        .scriptsList()
        .then((list) => setScriptCount(list.filter((s) => s.status === 'running').length))
        .catch(() => undefined)
    }
    load()
    const off = window.zhiliao.onEvent((evt) => {
      if (evt.type === 'scripts:changed') {
        setScriptCount(evt.scripts.filter((s) => s.status === 'running').length)
      }
    })
    return off
  }, [])

  useEffect(() => {
    const load = (): void => {
      void window.zhiliao
        .briefingsList(60)
        .then((list) => {
          const unread = list.filter((b) => !b.read && !b.quiet)
          setBriefing(unread.length ? { id: unread[0].id, count: unread.length } : null)
        })
        .catch(() => undefined)
    }
    load()
    const off = window.zhiliao.onEvent((evt) => {
      if (
        evt.type === 'briefing:new' ||
        evt.type === 'briefing:updated' ||
        evt.type === 'briefing:open'
      ) {
        load()
      }
    })
    return off
  }, [])

  // 把当前宠物的头像栅格化成 36px 图标，交给主进程做状态栏图标
  useEffect(() => {
    if (!agent) return
    const svg = rootRef.current?.querySelector('svg.pet-art') as SVGSVGElement | null
    if (!svg) return
    let cancelled = false
    const clone = svg.cloneNode(true) as SVGSVGElement
    clone.setAttribute('xmlns', 'http://www.w3.org/2000/svg')
    clone.setAttribute('width', '36')
    clone.setAttribute('height', '36')
    clone.style.width = '36px'
    clone.style.height = '36px'
    const xml = new XMLSerializer().serializeToString(clone)
    const img = new Image()
    img.onload = () => {
      if (cancelled) return
      const canvas = document.createElement('canvas')
      canvas.width = 36
      canvas.height = 36
      const ctx = canvas.getContext('2d')
      if (!ctx) return
      ctx.clearRect(0, 0, 36, 36)
      const color = /^#[0-9a-f]{3,8}$/i.test(agent.color) ? agent.color : '#5bc0dd'
      ctx.beginPath()
      ctx.arc(18, 18, 17, 0, Math.PI * 2)
      ctx.closePath()
      ctx.fillStyle = color
      ctx.fill()
      ctx.lineWidth = 1
      ctx.strokeStyle = 'rgba(255,255,255,0.35)'
      ctx.stroke()
      ctx.imageSmoothingEnabled = true
      ctx.imageSmoothingQuality = 'high'
      ctx.drawImage(img, 2, 2, 32, 32)
      void window.zhiliao.reportPetIcon(canvas.toDataURL('image/png'))
    }
    img.onerror = () => undefined
    img.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(xml)}`
    return () => {
      cancelled = true
    }
  }, [agent])

  const onPointerDown = (e: React.PointerEvent): void => {
    if (e.button !== 0) return
    drag.current = { startX: e.screenX, startY: e.screenY, moved: false }
  }

  const onPointerMove = (e: React.PointerEvent): void => {
    const d = drag.current
    if (!d) return
    const dx = e.screenX - d.startX
    const dy = e.screenY - d.startY
    if (!d.moved) {
      if (Math.hypot(dx, dy) < 3) return
      d.moved = true
      suppress.current = true
      setDragging(true)
      try {
        ;(e.currentTarget as HTMLElement).setPointerCapture(e.pointerId)
      } catch {
        /* ignore */
      }
      window.zhiliao.petDragStart(d.startX, d.startY)
    }
    window.zhiliao.petDragMove(e.screenX, e.screenY)
  }

  const finishDrag = (): void => {
    const d = drag.current
    drag.current = null
    if (!d?.moved) return
    window.zhiliao.petDragEnd()
    setDragging(false)
    window.setTimeout(() => {
      suppress.current = false
    }, 80)
  }

  const act = (fn: () => void) => () => {
    if (suppress.current) return
    fn()
  }

  return (
    <div
      ref={rootRef}
      className={`pet ${call ? 'pet--call' : ''} ${dragging ? 'pet--dragging' : ''} ${
        agent && agent.avatar !== 'zhiliao' ? 'pet--cat' : ''
      }`}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={finishDrag}
      onPointerCancel={finishDrag}
      onContextMenu={(e) => {
        e.preventDefault()
        window.zhiliao.petContextMenu()
      }}
    >
      <div className="pet-drag" onClick={act(() => void window.zhiliao.skydiveToggle())} />
      {agent && agent.kind !== 'main' ? (
        <PetAvatar avatar={agent.avatar} size="100%" className="pet-art" />
      ) : (
        <Mascot className="pet-art" />
      )}
      {agent && <div className="pet-name">{agent.name}</div>}

      {briefing && (
        <button
          className="pet-briefing"
          title={`每日简报 · ${briefing.count} 条未读`}
          onClick={(e) => {
            e.stopPropagation()
            void window.zhiliao.briefingOpen(briefing.id)
          }}
        >
          <BriefingIcon size={12} />
          <span>{briefing.count > 9 ? '9+' : briefing.count}</span>
        </button>
      )}

      {scriptCount > 0 && (
        <button
          className="pet-scripts"
          title={`${scriptCount} 个脚本在运行，点击查看 / 停止`}
          onClick={(e) => {
            e.stopPropagation()
            void window.zhiliao.scriptsOpen()
          }}
        >
          <ScriptIcon size={11} />
          <span>{scriptCount > 9 ? '9+' : scriptCount}</span>
        </button>
      )}

      <button
        className="hotspot hit-head"
        onClick={act(() => void window.zhiliao.togglePanel())}
        aria-label="展开窗口"
        title=""
      />
      <button
        className="hotspot hit-ear-l"
        onClick={act(() => void window.zhiliao.capture())}
        aria-label="框选截图提问"
        title=""
      />
      <button
        className="hotspot hit-ear-r"
        onClick={act(() => void window.zhiliao.voiceToggle())}
        aria-label="语音通话"
        title=""
      />

      <div className="pet-tip tip--drag">Skydive · 边做边说</div>
      <div className="pet-tip tip--head">展开窗口</div>
      <div className="pet-tip tip--l">框选截图</div>
      <div className="pet-tip tip--r">打电话</div>

      <div className="pet-live" data-on={call} />
    </div>
  )
}
