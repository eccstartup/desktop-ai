/** 桌面扩展按工具停用的本地策略；只影响工具投影，不改变扩展权限与审批边界。 */

import path from 'node:path'
import { readDataJson, writeDataJson } from '../store'

interface ToolPolicyFile {
  formatVersion: 1
  disabled: Record<string, string[]>
}

function fileFor(agentId: string): string {
  return path.join('extensions', agentId, 'tool-policy.json')
}

export function readDisabledTools(agentId: string): Record<string, string[]> {
  const raw = readDataJson<Partial<ToolPolicyFile>>(fileFor(agentId), {})
  if (raw?.formatVersion !== 1 || !raw.disabled || typeof raw.disabled !== 'object') return {}
  const out: Record<string, string[]> = {}
  for (const [extensionId, tools] of Object.entries(raw.disabled)) {
    if (!Array.isArray(tools)) continue
    const clean = [...new Set(tools.filter((tool): tool is string => typeof tool === 'string' && tool.trim().length > 0))]
    if (clean.length) out[extensionId] = clean
  }
  return out
}

export function writeDisabledTools(agentId: string, disabled: Record<string, string[]>): void {
  writeDataJson(fileFor(agentId), { formatVersion: 1, disabled } satisfies ToolPolicyFile)
}

export function disabledToolsFor(agentId: string, extensionId: string): string[] {
  return readDisabledTools(agentId)[extensionId] ?? []
}
