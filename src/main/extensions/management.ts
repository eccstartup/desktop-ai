/** 扩展本地来源、更新策略与重装所需的最小持久化记录。 */

import path from 'node:path'
import { readDataJson, writeDataJson } from '../store'

export type ExtensionUpdatePolicy = 'manual' | 'local-source'

interface ExtensionSourceRecord {
  path: string
  recordedAt: number
}

interface ManagementFile {
  formatVersion: 1
  sources: Record<string, ExtensionSourceRecord>
  updatePolicies: Record<string, ExtensionUpdatePolicy>
}

function fileFor(agentId: string): string {
  return path.join('extensions', agentId, 'management.json')
}

function read(agentId: string): ManagementFile {
  const raw = readDataJson<Partial<ManagementFile>>(fileFor(agentId), {})
  if (raw?.formatVersion !== 1) return { formatVersion: 1, sources: {}, updatePolicies: {} }
  return {
    formatVersion: 1,
    sources: raw.sources && typeof raw.sources === 'object' ? raw.sources : {},
    updatePolicies: raw.updatePolicies && typeof raw.updatePolicies === 'object' ? raw.updatePolicies : {}
  }
}

function write(agentId: string, file: ManagementFile): void {
  writeDataJson(fileFor(agentId), file)
}

export function recordExtensionSource(agentId: string, extensionId: string, sourceDirectory: string): void {
  const file = read(agentId)
  file.sources[extensionId] = { path: path.resolve(sourceDirectory), recordedAt: Date.now() }
  write(agentId, file)
}

export function getExtensionSource(agentId: string, extensionId: string): string | undefined {
  const entry = read(agentId).sources[extensionId]
  return entry && typeof entry.path === 'string' && entry.path ? entry.path : undefined
}

export function getExtensionUpdatePolicy(agentId: string, extensionId: string): ExtensionUpdatePolicy {
  const policy = read(agentId).updatePolicies[extensionId]
  return policy === 'local-source' ? 'local-source' : 'manual'
}

export function setExtensionUpdatePolicy(
  agentId: string,
  extensionId: string,
  policy: ExtensionUpdatePolicy
): void {
  const file = read(agentId)
  if (policy === 'local-source') file.updatePolicies[extensionId] = 'local-source'
  else delete file.updatePolicies[extensionId]
  write(agentId, file)
}
