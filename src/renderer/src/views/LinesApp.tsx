import { useEffect, useState } from 'react'
import type { AppEvent } from '../../../shared/api'
import type { LinesState } from '../../../shared/agents'

/**
 * 同一桌面内可见宠物之间的协作连线。窗口本身是透明、点击穿透的；
 * 只画活动关系，关系结束或端点隐藏后线消失。
 */
export function LinesApp() {
  const [state, setState] = useState<LinesState | null>(null)

  useEffect(() => {
    return window.zhiliao.onEvent((evt: AppEvent) => {
      if (evt.type === 'lines:state') {
        const next = evt.state as LinesState | null
        if (next && typeof next.desktopKey === 'string') setState(next)
      }
    })
  }, [])

  if (!state || !state.edges.length) return null

  const centers = new Map<string, { x: number; y: number }>()
  for (const node of state.nodes) {
    centers.set(node.agentId, {
      x: node.x + node.width / 2,
      y: node.y + node.height / 2
    })
  }

  return (
    <div className="lines-root">
      <svg
        className="lines-svg"
        width={state.width}
        height={state.height}
        viewBox={`0 0 ${state.width} ${state.height}`}
        aria-hidden="true"
      >
        <defs>
          <marker id="line-arrow-message" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse">
            <path d="M 0 0 L 10 5 L 0 10 z" fill="#5ab7ff" />
          </marker>
          <marker id="line-arrow-delegation" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse">
            <path d="M 0 0 L 10 5 L 0 10 z" fill="#ffb257" />
          </marker>
          <marker id="line-arrow-shared" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse">
            <path d="M 0 0 L 10 5 L 0 10 z" fill="#58d68d" />
          </marker>
        </defs>
        {state.edges.map((edge) => {
          const a = centers.get(edge.from)
          const b = centers.get(edge.to)
          if (!a || !b) return null
          const color =
            edge.kind === 'delegation' ? '#ffb257' : edge.kind === 'shared' ? '#58d68d' : '#5ab7ff'
          const marker =
            edge.kind === 'delegation'
              ? 'url(#line-arrow-delegation)'
              : edge.kind === 'shared'
                ? 'url(#line-arrow-shared)'
                : 'url(#line-arrow-message)'
          // 端点缩到宠物边缘，避免盖住宠物脸
          const dx = b.x - a.x
          const dy = b.y - a.y
          const len = Math.max(1, Math.hypot(dx, dy))
          const pad = 42
          const x1 = a.x + (dx / len) * pad
          const y1 = a.y + (dy / len) * pad
          const x2 = b.x - (dx / len) * pad
          const y2 = b.y - (dy / len) * pad
          const mx = (x1 + x2) / 2
          const my = (y1 + y2) / 2
          return (
            <g key={edge.id}>
              <line
                x1={x1}
                y1={y1}
                x2={x2}
                y2={y2}
                stroke={color}
                strokeWidth={2}
                strokeDasharray={edge.kind === 'message' ? '7 5' : edge.kind === 'shared' ? '2 5' : undefined}
                markerEnd={marker}
                opacity={0.58}
              />
              <rect
                x={mx - 20}
                y={my - 9}
                width={40}
                height={18}
                rx={9}
                fill="rgba(21, 22, 26, 0.78)"
                stroke={color}
                strokeOpacity={0.35}
              />
              <text
                x={mx}
                y={my + 4}
                textAnchor="middle"
                fontSize={10}
                fill={color}
                fontFamily="-apple-system, BlinkMacSystemFont, 'PingFang SC', sans-serif"
              >
                {edge.label ?? (edge.kind === 'delegation' ? '委托' : '消息')}
              </text>
            </g>
          )
        })}
      </svg>
    </div>
  )
}
