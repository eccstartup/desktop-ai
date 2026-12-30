/** 扩展本地来源、远程更新源、更新策略与重装所需的最小持久化记录。 */

import path from 'node:path'
import { readDataJson, writeDataJson } from '../store'

export type ExtensionUpdatePolicy = 'manual' | 'local-source' | 'remote'

export interface ExtensionReleaseRecord {
  keyId: string
  publisher?: string
}

interface ExtensionSourceRecord {
  path: string
  recordedAt: number
}

export interface ExtensionRemoteUpdateCandidate {
  version: string
  releaseUrl: string
  keyId: string
  publisher?: string
  checkedAt: number
}

export interface ExtensionRemoteSourceRecord {
  url: string
  updatedAt: number
  checkedAt?: number
  lastError?: string
  available?: ExtensionRemoteUpdateCandidate
}

interface ManagementFile {
  formatVersion: 1
  sources: Record<string, ExtensionSourceRecord>
  updatePolicies: Record<string, ExtensionUpdatePolicy>
  remoteSources: Record<string, ExtensionRemoteSourceRecord>
  releases: Record<string, ExtensionReleaseRecord>
}

function fileFor(agentId: string): string {
  return path.join('extensions', agentId, 'management.json')
}

function read(agentId: string): ManagementFile {
  const raw = readDataJson<Partial<ManagementFile>>(fileFor(agentId), {})
  if (raw?.formatVersion !== 1) {
    return { formatVersion: 1, sources: {}, updatePolicies: {}, remoteSources: {}, releases: {} }
  }
  return {
    formatVersion: 1,
    sources: raw.sources && typeof raw.sources === 'object' ? raw.sources : {},
    updatePolicies: raw.updatePolicies && typeof raw.updatePolicies === 'object' ? raw.updatePolicies : {},
    remoteSources:
      raw.remoteSources && typeof raw.remoteSources === 'object' ? raw.remoteSources : {},
    releases: raw.releases && typeof raw.releases === 'object' ? raw.releases : {}
  }
}

function write(agentId: string, file: ManagementFile): void {
  writeDataJson(fileFor(agentId), file)
}

export function recordExtensionSource(
  agentId: string,
  extensionId: string,
  sourceDirectory: string
): void {
  const file = read(agentId)
  file.sources[extensionId] = {
    path: path.resolve(sourceDirectory),
    recordedAt: Date.now()
  }
  write(agentId, file)
}

export function getExtensionSource(agentId: string, extensionId: string): string | undefined {
  const entry = read(agentId).sources[extensionId]
  return entry && typeof entry.path === 'string' && entry.path ? entry.path : undefined
}

export function clearExtensionSource(agentId: string, extensionId: string): void {
  const file = read(agentId)
  delete file.sources[extensionId]
  write(agentId, file)
}

export function getExtensionReleaseRecord(
  agentId: string,
  extensionId: string
): ExtensionReleaseRecord | undefined {
  const release = read(agentId).releases[extensionId]
  if (!release || typeof release.keyId !== 'string' || !release.keyId) return undefined
  return {
    keyId: release.keyId,
    ...(typeof release.publisher === 'string' && release.publisher ? { publisher: release.publisher } : {})
  }
}

/** 记录当前启用版本的发布签名身份；未签名版本清除旧记录。 */
export function recordExtensionRelease(
  agentId: string,
  extensionId: string,
  release: ExtensionReleaseRecord | undefined
): void {
  const file = read(agentId)
  if (release?.keyId) file.releases[extensionId] = release
  else delete file.releases[extensionId]
  write(agentId, file)
}

export function getExtensionUpdatePolicy(agentId: string, extensionId: string): ExtensionUpdatePolicy {
  const policy = read(agentId).updatePolicies[extensionId]
  if (policy === 'local-source') return 'local-source'
  if (policy === 'remote' && getExtensionRemoteSource(agentId, extensionId)) return 'remote'
  return 'manual'
}

export function setExtensionUpdatePolicy(
  agentId: string,
  extensionId: string,
  policy: ExtensionUpdatePolicy
): void {
  const file = read(agentId)
  if (policy === 'local-source') file.updatePolicies[extensionId] = 'local-source'
  else if (policy === 'remote' && file.remoteSources[extensionId]) file.updatePolicies[extensionId] = 'remote'
  else delete file.updatePolicies[extensionId]
  write(agentId, file)
}

export function getExtensionRemoteSource(
  agentId: string,
  extensionId: string
): ExtensionRemoteSourceRecord | undefined {
  const entry = read(agentId).remoteSources[extensionId]
  if (!entry || typeof entry.url !== 'string' || !entry.url) return undefined
  return entry
}

/** 保存 / 清除远程更新源；清除后更新策略回到手动。 */
export function setExtensionRemoteSource(
  agentId: string,
  extensionId: string,
  url: string | undefined
): void {
  const file = read(agentId)
  if (!url) {
    delete file.remoteSources[extensionId]
    if (file.updatePolicies[extensionId] === 'remote') delete file.updatePolicies[extensionId]
  } else {
    file.remoteSources[extensionId] = { url, updatedAt: Date.now() }
    file.updatePolicies[extensionId] = 'remote'
  }
  write(agentId, file)
}

/** 记录一次远程检查；只缓存受信任签名的新版本候选，不自动安装。 */
export function recordExtensionRemoteCheck(
  agentId: string,
  extensionId: string,
  result: {
    available?: ExtensionRemoteUpdateCandidate
    error?: string
    checkedAt?: number
  }
): void {
  const file = read(agentId)
  const source = file.remoteSources[extensionId]
  if (!source) return
  source.checkedAt = result.checkedAt ?? Date.now()
  if (result.error) source.lastError = result.error
  else delete source.lastError
  if (result.available) {
    if (result.available.releaseUrl === source.url) source.available = result.available
  } else {
    delete source.available
  }
  write(agentId, file)
}

/** 卸载后清理该扩展的管理记录，避免旧签名身份阻塞以后重新安装。 */
export function forgetExtensionManagement(agentId: string, extensionId: string): void {
  const file = read(agentId)
  delete file.sources[extensionId]
  delete file.updatePolicies[extensionId]
  delete file.remoteSources[extensionId]
  delete file.releases[extensionId]
  write(agentId, file)
}
