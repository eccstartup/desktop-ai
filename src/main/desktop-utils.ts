import type { AgentStep, AxNode } from '../shared/types'

export { toPoints, relativeToPoint, pixelToPoint } from './agent/coords'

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
    case 'drag':
      return `拖拽 (${(step.fromRx * 100).toFixed(1)}%, ${(step.fromRy * 100).toFixed(1)}%) → (${(
        step.toRx * 100
      ).toFixed(1)}%, ${(step.toRy * 100).toFixed(1)}%)`
    case 'switch_desktop':
      return step.direction === 'left' ? '切换到左侧桌面' : '切换到右侧桌面'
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
