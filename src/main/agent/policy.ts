import type { ToolRisk, ToolSpec } from '../../shared/agent'
import type { Settings } from '../../shared/types'

/** 危险命令黑名单（沿用并扩展现有 shell 正则） */
const DANGEROUS =
  /(^|[\s;&|/])(sudo|doas|mkfs|shutdown|reboot|halt|poweroff)\b|rm\s+(?:-[^\s]+\s+)+(\/(\s|$)|~(\/(\s|$))?)|rm\s+-[a-zA-Z]*r[a-zA-Z]*f[a-zA-Z]*\s+(\/(\s|$)|~(\/(\s|$))?)|--no-preserve-root|dd\s+if=|git\s+push\s+--force|git\s+push\s+-f\b|:\(\)\s*\{|find\s+\/(?:\s|$)[^;&|]*-delete\b|>\s*\/dev\/(disk|sda)/i

/** Windows 上的破坏性命令（PowerShell / cmd）。黑名单只是兜底，主要依赖确认与边界。 */
const DANGEROUS_WINDOWS = new RegExp(
  [
    String.raw`(^|[\s;&|])format(?:\.com)?\s+[a-z]:`,
    String.raw`(^|[\s;&|])diskpart(?:\.exe)?(?:\s|$|/)`,
    String.raw`(^|[\s;&|])bcdedit(?:\.exe)?(?:\s|$)`,
    String.raw`\bRemove-Item\b[^\r\n]*(?:-Recurse[^\r\n]*-Force|-Force[^\r\n]*-Recurse)[^\r\n]*\b[a-z]:\\`,
    String.raw`\bRemove-Item\b[^\r\n]*(?:-Recurse[^\r\n]*-Force|-Force[^\r\n]*-Recurse)[^\r\n]*\s(?:\\|~|\$HOME)(?:\s|$|["'])`,
    String.raw`\b(?:rd|rmdir|del|erase)\b[^\r\n]*\/s[^\r\n]*\/q[^\r\n]*\s+[a-z]:\\`,
    String.raw`\breg(?:\.exe)?\s+delete\b[^\r\n]*\b(?:HKLM|HKEY_LOCAL_MACHINE)\b`,
    String.raw`\bvssadmin\b[^\r\n]*\bdelete\b`,
    String.raw`\bcipher\b[^\r\n]*\/w\b`,
    String.raw`\b(?:iwr|irm|Invoke-WebRequest|Invoke-RestMethod)\b[^\r\n|]*\|\s*(?:iex|Invoke-Expression)\b`,
    String.raw`\biex\s*\(`,
    String.raw`\b(?:Restart-Computer|Stop-Computer)\b`
  ].join('|'),
  'i'
)

export function isDangerousCommand(command: string): boolean {
  return DANGEROUS.test(command) || DANGEROUS_WINDOWS.test(command)
}

export function riskNeedsConfirm(
  spec: Pick<ToolSpec, 'risk' | 'confirm' | 'name'>,
  settings: Settings,
  args?: Record<string, unknown>
): boolean {
  if (spec.confirm === 'never') return false
  if (spec.confirm === 'always') return true
  // 查看 / 测试 MCP 不改配置，不弹确认；新增、修改、删除、启停与 OAuth 变更仍然要确认。
  const mcpConfigReadOnly =
    spec.name === 'mcp_config' &&
    (args?.['action'] === 'list' || args?.['action'] === 'test' || args?.['action'] === undefined)
  if (spec.confirm === 'ask' && !mcpConfigReadOnly) return true
  if (!settings.agent.confirmMode) {
    // 联网单独有「每次搜索确认」开关
    if (
      (spec.name === 'web_search' || spec.name === 'web_fetch') &&
      settings.web.confirmMode === 'ask'
    ) {
      return true
    }
    if (spec.name === 'run_skill_script' && settings.skills.confirmScripts) return true
    return false
  }
  if (settings.agent.confirmMode) {
    if (spec.risk === 'exec' || spec.risk === 'write' || spec.risk === 'network') return true
    if (spec.name === 'run_skill_script' || spec.name === 'memory_forget') return true
    if (spec.name === 'shell' && args && typeof args['command'] === 'string') return true
  }
  return spec.confirm === 'ask' && !mcpConfigReadOnly
}

export function riskLabel(risk: ToolRisk): string {
  switch (risk) {
    case 'safe':
      return '只读'
    case 'ui':
      return '界面操作'
    case 'write':
      return '写入'
    case 'exec':
      return '执行'
    case 'network':
      return '联网'
  }
}
