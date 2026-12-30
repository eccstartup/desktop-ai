/**
 * 可执行扩展凭据的安全存储。
 *
 * 只保存 Electron safeStorage（macOS 上由系统钥匙串保护）加密后的密文；
 * 明文只在扩展真正被授权调用时，经受限子进程消息按扩展 id 注入，
 * 不进入扩展目录、日志、自我状态、模型提示词或 IPC 返回值。
 */

import { safeStorage } from 'electron'
import { readDataJson, writeDataJsonDurable } from '../store'

const FILE = 'extension-credentials.json'
const FORMAT_VERSION = 1
const MAX_VALUE_BYTES = 16 * 1024

interface EncryptedCredential {
  /** safeStorage 加密后的 base64 密文；绝不保存明文。 */
  value: string
  updatedAt: number
}

interface CredentialDocument {
  formatVersion: number
  entries: Record<string, Record<string, Record<string, EncryptedCredential>>>
  updatedAt?: number
}

export interface ExtensionCredentialStatus {
  name: string
  configured: boolean
  updatedAt?: number
}

export interface CredentialUpdateResult {
  ok: boolean
  error?: string
  configured?: boolean
}

function load(): CredentialDocument {
  const raw = readDataJson<Partial<CredentialDocument>>(FILE, {})
  if (raw?.formatVersion === FORMAT_VERSION && raw.entries && typeof raw.entries === 'object' && !Array.isArray(raw.entries)) {
    return { formatVersion: FORMAT_VERSION, entries: raw.entries, ...(typeof raw.updatedAt === 'number' ? { updatedAt: raw.updatedAt } : {}) }
  }
  return { formatVersion: FORMAT_VERSION, entries: {} }
}

function save(doc: CredentialDocument): { ok: boolean; error?: string } {
  try {
    doc.updatedAt = Date.now()
    writeDataJsonDurable(FILE, doc)
    return { ok: true }
  } catch (err) {
    return { ok: false, error: `凭据保存失败：${err instanceof Error ? err.message : String(err)}` }
  }
}

function encryptionReady(): boolean {
  try {
    return safeStorage.isEncryptionAvailable()
  } catch {
    return false
  }
}

function decrypt(entry: EncryptedCredential): string | undefined {
  try {
    const text = safeStorage.decryptString(Buffer.from(entry.value, 'base64'))
    return typeof text === 'string' ? text : undefined
  } catch {
    return undefined
  }
}

function clean(doc: CredentialDocument, agentId: string, extensionId: string, name?: string): void {
  const byExtension = doc.entries[agentId]
  if (!byExtension) return
  const values = byExtension[extensionId]
  if (!values) return
  if (name) delete values[name]
  if (name && Object.keys(values).length === 0) delete byExtension[extensionId]
  if (Object.keys(byExtension).length === 0) delete doc.entries[agentId]
}

export function listExtensionCredentialStatus(
  agentId: string,
  extensionId: string,
  names: string[]
): ExtensionCredentialStatus[] {
  const doc = load()
  const values = doc.entries[agentId]?.[extensionId] ?? {}
  return names.map((name) => {
    const entry = values[name]
    const configured = Boolean(entry && decrypt(entry) !== undefined)
    return {
      name,
      configured,
      ...(entry && typeof entry.updatedAt === 'number' ? { updatedAt: entry.updatedAt } : {})
    }
  })
}

/** 设定 / 轮换一个指定扩展的凭据值；空值拒绝，返回只包含是否配置成功。 */
export function setExtensionCredential(
  agentId: string,
  extensionId: string,
  name: string,
  value: string
): CredentialUpdateResult {
  if (!agentId || !extensionId || !name.trim()) return { ok: false, error: '缺少身份、扩展或凭据名称' }
  if (!value) return { ok: false, error: '凭据值不能为空' }
  if (Buffer.byteLength(value, 'utf8') > MAX_VALUE_BYTES) return { ok: false, error: '凭据值超过 16KB 限制' }
  if (!encryptionReady()) {
    return { ok: false, error: '系统钥匙串加密当前不可用，拒绝以明文保存凭据' }
  }
  try {
    const encrypted = safeStorage.encryptString(value).toString('base64')
    const doc = load()
    const byExtension = (doc.entries[agentId] ??= {})
    const values = (byExtension[extensionId] ??= {})
    values[name] = { value: encrypted, updatedAt: Date.now() }
    const saved = save(doc)
    return saved.ok ? { ok: true, configured: true } : saved
  } catch (err) {
    return { ok: false, error: `凭据加密失败：${err instanceof Error ? err.message : String(err)}` }
  }
}

export function clearExtensionCredential(
  agentId: string,
  extensionId: string,
  name: string
): CredentialUpdateResult {
  if (!agentId || !extensionId || !name.trim()) return { ok: false, error: '缺少身份、扩展或凭据名称' }
  const doc = load()
  clean(doc, agentId, extensionId, name)
  const saved = save(doc)
  return saved.ok ? { ok: true, configured: false } : saved
}

/**
 * 供宿主构造扩展运行时策略：按扩展 id 分组的明文映射。只在宿主内存里使用，
 * 不写文件、不返回给渲染层 / 模型 / 扩展日志。
 */
export function credentialValuesByExtensionForAgent(
  agentId: string
): Record<string, Record<string, string>> {
  const doc = load()
  const result: Record<string, Record<string, string>> = {}
  for (const [extensionId, values] of Object.entries(doc.entries[agentId] ?? {})) {
    const decrypted: Record<string, string> = {}
    for (const [name, entry] of Object.entries(values)) {
      const value = decrypt(entry)
      if (value !== undefined) decrypted[name] = value
    }
    if (Object.keys(decrypted).length) result[extensionId] = decrypted
  }
  return result
}
