import type { AgentStep, AxNode, ScreenMap } from '../shared/types'

export function describeNodes(nodes: AxNode[], max = 120): string {
  return nodes
    .slice(0, max)
    .map((n) => {
      const flags: string[] = []
      if (n.actions.includes('AXPress')) flags.push('可点')
      if (n.actions.includes('AXSetValue')) flags.push('可输入')
      const value = n.value ? ` 值="${n.value.slice(0, 30)}"` : ''
      return `[${n.id}] ${n.role.replace(/^AX/, '')} 「${n.title.slice(0, 30)}」${value}${
        flags.length ? ` · ${flags.join('/')}` : ''
      }`
    })
    .join('\n')
}

export function toPoints(
  step: { rx?: number; ry?: number; x?: number; y?: number },
  map: ScreenMap
): [number, number] {
  // 优先用相对坐标（0~1）：模型看到的是缩放后的图，绝对像素换算会错位
  if (typeof step.rx === 'number' && typeof step.ry === 'number') {
    const rx = Math.min(1, Math.max(0, step.rx))
    const ry = Math.min(1, Math.max(0, step.ry))
    return [
      Math.round(map.originX + rx * map.screenWidth),
      Math.round(map.originY + ry * map.screenHeight)
    ]
  }
  const x = step.x ?? 0
  const y = step.y ?? 0
  return [
    Math.round(map.originX + (x * map.screenWidth) / Math.max(1, map.pixelWidth)),
    Math.round(map.originY + (y * map.screenHeight) / Math.max(1, map.pixelHeight))
  ]
}

export function stepLabel(step: AgentStep): string {
  switch (step.action) {
    case 'press':
      return `点击控件 #${step.id}${step.note ? `（${step.note}）` : ''}`
    case 'set_value':
      return `填写控件 #${step.id}${step.note ? `（${step.note}）` : ''}`
    case 'focus':
      return `聚焦控件 #${step.id}`
    case 'click':
      return `点击 (${(step.rx * 100).toFixed(0)}%, ${(step.ry * 100).toFixed(0)}%)`
    case 'double_click':
      return `双击 (${(step.rx * 100).toFixed(0)}%, ${(step.ry * 100).toFixed(0)}%)`
    case 'right_click':
      return `右键 (${(step.rx * 100).toFixed(0)}%, ${(step.ry * 100).toFixed(0)}%)`
    case 'type':
      return `输入「${step.text.slice(0, 24)}」`
    case 'key':
      return `按键 ${step.key}`
    case 'scroll':
      return step.dy > 0 ? '向下滚动' : '向上滚动'
    case 'wait':
      return `等待 ${step.ms}ms`
    case 'open':
      return `打开 ${step.target}`
    case 'activate':
      return `切到 ${step.app}`
    case 'shell':
      return `运行命令：${step.command.slice(0, 60)}`
    default:
      return '未知动作'
  }
}
