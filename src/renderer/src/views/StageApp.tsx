import { useEffect, useMemo, useRef, useState } from 'react'
import type { AppEvent } from '../../../shared/api'
import type { StageAnchor, StageMessage, StageSubagent } from '../../../shared/agent'
import { PetAvatar, avatarLabel } from '../components/Avatar'

interface SubagentNode extends StageSubagent {
  taskId?: string
  x?: number
  y?: number
}

function pointOnRing(root: { x: number; y: number }, index: number, count: number, width: number, height: number): { x: number; y: number } {
  const maxRadius = Math.max(90, Math.min(width, height) * 0.34)
  let radius = Math.min(maxRadius, 90 + count * 18)
  let angle = (Math.PI * 2 * index) / Math.max(1, count) - Math.PI / 2
  // 避免压到主宠物
  if (count > 1) angle += 0.0001
  let x = root.x + Math.cos(angle) * radius * 1.25
  let y = root.y + Math.sin(angle) * radius
  const margin = 50
  if (x < margin || x > width - margin || y < margin || y > height - margin) {
    radius *= 0.7
    x = Math.max(margin, Math.min(width - margin, root.x + Math.cos(angle) * radius * 1.25))
    y = Math.max(margin, Math.min(height - margin, root.y + Math.sin(angle) * radius))
  }
  return { x, y }
}

export function StageApp() {
  const [nodes, setNodes] = useState<SubagentNode[]>([])
  const [messages, setMessages] = useState<StageMessage[]>([])
  const [petPosition, setPetPosition] = useState({ x: 300, y: 200 })
  const [selected, setSelected] = useState<string | null>(null)
  const [hover, setHover] = useState<string | null>(null)
  const [anchor, setAnchor] = useState<StageAnchor | null>(null)
  const interactiveRef = useRef(false)
  const [now, setNow] = useState(Date.now())
  const [settings, setSettings] = useState({ nodeSize: 56, showAnimations: true, stageWidth: 900, stageHeight: 620 })

  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 500)
    return () => window.clearInterval(timer)
  }, [])

  useEffect(() => {
    void window.zhiliao.stageState().then((state) => {
      setNodes((state.subagents as SubagentNode[]) ?? [])
      setMessages((state.messages as StageMessage[]) ?? [])
      setPetPosition(state.petPosition ?? { x: 300, y: 200 })
      if (state.settings) setSettings(state.settings as typeof settings)
      setAnchor(state.anchor ?? null)
    })
    return window.zhiliao.onEvent((evt: AppEvent) => {
      switch (evt.type) {
        case 'stage:state': {
          setNodes((evt.subagents as SubagentNode[]) ?? [])
          setMessages((evt.messages as StageMessage[]) ?? [])
          if (evt.petPosition) setPetPosition(evt.petPosition)
          if (evt.settings) setSettings(evt.settings as typeof settings)
          setAnchor(evt.anchor ?? null)
          break
        }
        case 'stage:pet-position':
          setPetPosition({ x: evt.x, y: evt.y })
          break
        case 'agent:subagent-spawned':
          setNodes((list) =>
            list.some((n) => n.subagentId === evt.subagentId)
              ? list
              : [
                  ...list,
                  {
                    subagentId: evt.subagentId,
                    parentId: evt.parentId,
                    role: evt.role,
                    avatar: evt.avatar,
                    title: evt.title,
                    taskLabel: evt.taskLabel,
                    state: 'spawning',
                    label: '来了…',
                    taskId: (evt as { taskId?: string }).taskId
                  }
                ]
          )
          break
        case 'agent:subagent-status':
          setNodes((list) =>
            list.map((n) =>
              n.subagentId === evt.subagentId
                ? { ...n, state: evt.state as StageSubagent['state'], label: evt.label ?? n.label, tool: evt.tool ?? n.tool, step: evt.step ?? n.step }
                : n
            )
          )
          break
        case 'agent:subagent-message':
          setMessages((list) => [
            ...list.slice(-50),
            { from: evt.from, to: evt.to, kind: evt.kind, preview: evt.preview, ts: evt.ts }
          ])
          setNodes((list) =>
            list.map((n) =>
              n.subagentId === evt.from || n.subagentId === evt.to
                ? { ...n, state: 'message', label: evt.kind === 'question' ? '收到消息' : '发消息' }
                : n
            )
          )
          break
        case 'agent:subagent-done':
          setNodes((list) =>
            list.map((n) =>
              n.subagentId === evt.subagentId
                ? { ...n, state: evt.ok ? 'done' : 'failed', label: evt.ok ? '完成' : '失败 !' }
                : n
            )
          )
          break
        case 'agent:subagent-removed':
          setNodes((list) => list.filter((n) => n.subagentId !== evt.subagentId))
          setSelected((cur) => (cur === evt.subagentId ? null : cur))
          break
        case 'stage:empty':
          setNodes([])
          setMessages([])
          setSelected(null)
          setAnchor(null)
          break
        default:
          break
      }
    })
  }, [])

  // 点击穿透：只有指针在宠物节点上时才接收鼠标
  useEffect(() => {
    const onMove = (e: MouseEvent): void => {
      const el = document.elementFromPoint(e.clientX, e.clientY)
      const interactive = Boolean(el?.closest('[data-pet-node], .stage-detail'))
      if (interactive !== interactiveRef.current) {
        interactiveRef.current = interactive
        window.zhiliao.stageSetMouse(interactive)
      }
    }
    const off = (): void => {
      if (interactiveRef.current) {
        interactiveRef.current = false
        window.zhiliao.stageSetMouse(false)
      }
    }
    window.addEventListener('mousemove', onMove)
    window.addEventListener('mouseleave', off)
    return () => {
      window.removeEventListener('mousemove', onMove)
      window.removeEventListener('mouseleave', off)
      off()
    }
  }, [])

  const width = window.innerWidth
  const height = window.innerHeight

  const positioned = useMemo(() => {
    return nodes.map((n, i) => {
      const p = pointOnRing(petPosition, i, nodes.length, width, height)
      return { ...n, x: p.x, y: p.y }
    })
  }, [nodes, petPosition, width, height])

  const nodeById = useMemo(() => {
    const map = new Map<string, SubagentNode>()
    for (const n of positioned) map.set(n.subagentId, n)
    return map
  }, [positioned])

  const nodeSize = Math.max(40, Math.min(96, settings.nodeSize || 56))
  const selectedNode = selected ? nodeById.get(selected) : null

  const recentMessages = messages.filter((m) => now - m.ts < 6000)
  const speechByNode = new Map<string, StageMessage>()
  for (const message of recentMessages) speechByNode.set(message.from, message)

  return (
    <div className="stage" data-anim={settings.showAnimations ? 'on' : 'off'}>
      <svg className="stage-edges" width="100%" height="100%">
        {positioned.map((n) => {
          const failed = n.state === 'failed'
          const done = n.state === 'done'
          return (
            <line
              key={`edge-${n.subagentId}`}
              x1={petPosition.x}
              y1={petPosition.y}
              x2={n.x ?? petPosition.x}
              y2={n.y ?? petPosition.y}
              className={`stage-edge ${failed ? 'stage-edge--fail' : ''} ${done ? 'stage-edge--done' : ''}`}
            />
          )
        })}
        {recentMessages.map((m, i) => {
          const from = nodeById.get(m.from)
          const to = nodeById.get(m.to)
          const x1 = from?.x ?? petPosition.x
          const y1 = from?.y ?? petPosition.y
          const x2 = to?.x ?? petPosition.x
          const y2 = to?.y ?? petPosition.y
          return (
            <line
              key={`msg-${m.ts}-${i}`}
              x1={x1}
              y1={y1}
              x2={x2}
              y2={y2}
              className={`stage-edge stage-edge--message stage-edge--pulse stage-edge--${m.kind}`}
            >
              <title>
                {m.from} → {m.to}：{m.preview}
              </title>
            </line>
          )
        })}
      </svg>

      <div
        className="stage-root"
        style={{ left: petPosition.x - nodeSize / 2, top: petPosition.y - nodeSize / 2 }}
        data-pet-node="root"
        title={anchor?.name}
      >
        <PetAvatar avatar={anchor?.avatar ?? 'zhiliao'} size={nodeSize} animate={settings.showAnimations} />
      </div>

      {positioned.map((n) => (
        <div
          key={n.subagentId}
          className={`stage-node stage-node--${n.state}`}
          style={{ left: (n.x ?? 0) - nodeSize / 2, top: (n.y ?? 0) - nodeSize / 2, width: nodeSize }}
          data-pet-node={n.subagentId}
          onMouseEnter={() => setHover(n.subagentId)}
          onMouseLeave={() => setHover((cur) => (cur === n.subagentId ? null : cur))}
          onClick={() => setSelected((cur) => (cur === n.subagentId ? null : n.subagentId))}
          role="button"
          tabIndex={0}
          aria-label={`${n.title}：${n.label ?? n.state}`}
          onKeyDown={(e) => {
            if (e.key === 'Enter') setSelected((cur) => (cur === n.subagentId ? null : n.subagentId))
          }}
        >
          {speechByNode.get(n.subagentId) ? (
            <div className="stage-speech">{speechByNode.get(n.subagentId)?.preview}</div>
          ) : (
            <div className="stage-bubble">{n.label ?? (n.state === 'spawning' ? '来了…' : '工作中…')}</div>
          )}
          <PetAvatar avatar={n.avatar} size={nodeSize} animate={settings.showAnimations} />
          <div className="stage-name">
            {avatarLabel(n.avatar)} · {n.title.slice(0, 8)}
          </div>
          {hover === n.subagentId && (
            <div className="stage-tip">
              <strong>{n.title}</strong>
              <div>{n.taskLabel || '（暂无任务说明）'}</div>
              <div className="stage-tip-meta">
                {n.role} · {n.label ?? n.state}
                {n.tool ? ` · ${n.tool}` : ''}
              </div>
            </div>
          )}
        </div>
      ))}

      {selectedNode && (
        <div className="stage-detail" onClick={(e) => e.stopPropagation()}>
          <div className="stage-detail-head">
            <strong>{selectedNode.title}</strong>
            <button className="stage-detail-x" onClick={() => setSelected(null)} aria-label="关闭">
              ×
            </button>
          </div>
          <div className="stage-detail-row">角色：{selectedNode.role}</div>
          <div className="stage-detail-row">任务：{selectedNode.taskLabel}</div>
          <div className="stage-detail-row">
            状态：{selectedNode.state} · {selectedNode.label ?? ''}
            {selectedNode.tool ? ` · 工具 ${selectedNode.tool}` : ''}
            {selectedNode.step ? ` · 第 ${selectedNode.step} 步` : ''}
          </div>
          <div className="stage-detail-row">
            消息：
            {messages
              .filter((m) => m.from === selectedNode.subagentId || m.to === selectedNode.subagentId)
              .slice(-5)
              .map((m, i) => (
                <div key={i}>
                  {m.from} → {m.to}（{m.kind}）：{m.preview}
                </div>
              ))}
          </div>
          {selectedNode.taskId && (
            <button
              className="btn btn--danger btn--sm"
              onClick={() => {
                if (selectedNode.taskId) void window.zhiliao.agentStop(selectedNode.taskId)
              }}
            >
              停止这个子代理
            </button>
          )}
        </div>
      )}
    </div>
  )
}
