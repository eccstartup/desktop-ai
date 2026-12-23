import { useEffect, useState } from 'react'
import type { AppEvent } from '../../../shared/api'
import type { LinesState } from '../../../shared/agents'

const EDGE_ACTIVE_STATUSES = new Set(['queued', 'running', 'pending-confirm', 'waiting-user'])

/**
 * 同一桌面内可见宠物之间的协作连线。窗口本身是透明、点击穿透的；
 * 进行中的关系会流动高亮，刚结束的关系短暂停留再淡出，端点隐藏后线消失。
 */
export function LinesApp() {
  const [state, setState] = useState<LinesState | null>(null)

  useEffect(() => {
    const off = window.zhiliao.onEvent((evt: AppEvent) => {
      if (evt.type === 'lines:state') {
        const next = evt.state as LinesState | null
        if (next && typeof next.desktopKey === 'string') setState(next)
      }
    })
    // 主进程 did-finish-load 时的状态推送可能早于 React 订阅；挂载后再主动拉一次。
    void window.zhiliao.linesRefresh().catch(() => undefined)
    return off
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
          const active = EDGE_ACTIVE_STATUSES.has(edge.status)
          const fallback =
            edge.kind === 'delegation' ? '委托' : edge.kind === 'shared' ? '共享' : '消息'
          const suffix = active
            ? ''
            : edge.status === 'done'
              ? ' ✓'
              : edge.status === 'failed'
                ? ' ✕'
                : ' · 停止'
          const label = `${edge.label ?? fallback}${suffix}`
          const labelWidth = Math.max(40, label.length * 11 + 12)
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
                strokeWidth={active ? 2.5 : 1.5}
                strokeDasharray={
                  edge.kind === 'message'
                    ? '7 5'
                    : edge.kind === 'shared'
                      ? '2 5'
                      : active
                        ? '10 5'
                        : undefined
                }
                strokeLinecap="round"
                markerEnd={marker}
                opacity={active ? 0.74 : 0.34}
              >
                {active ? (
                  <animate
                    attributeName="stroke-dashoffset"
                    from="24"
                    to="0"
                    dur={edge.kind === 'shared' ? '1.8s' : '1.1s'}
                    repeatCount="indefinite"
                  />
                ) : null}
              </line>
              <rect
                x={mx - labelWidth / 2}
                y={my - 9}
                width={labelWidth}
                height={18}
                rx={9}
                fill={active ? 'rgba(21, 22, 26, 0.86)' : 'rgba(21, 22, 26, 0.62)'}
                stroke={color}
                strokeOpacity={active ? 0.5 : 0.22}
              />
              <text
                x={mx}
                y={my + 4}
                textAnchor="middle"
                fontSize={10}
                fill={color}
                opacity={active ? 1 : 0.66}
                fontFamily="-apple-system, BlinkMacSystemFont, 'PingFang SC', sans-serif"
              >
                {label}
              </text>
            </g>
          )
        })}
      </svg>
    </div>
  )
}
