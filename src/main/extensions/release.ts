/**
 * 可执行扩展的发布签名与本地信任钥匙。
 *
 * 扩展目录可以带一个 `release.json`：它列出除自身之外的全部文件、大小与
 * sha256，并由发布者的 Ed25519 私钥签名。签名只证明「这组字节由该钥匙发布」，
 * 发布者身份仍由用户显式导入的公钥决定；导入公钥后，签名版本才可用于远程更新。
 *
 * 没带 `release.json` 的本地目录仍按「用户亲手选择本地目录」处理，保持原路径；
 * 但已经签名的扩展不会被未签发版本覆盖。远程源必须签名且签名钥匙受信任。
 */

import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { readDataJson, writeDataJson } from '../store'
import { isSafeExtensionPath } from '../../../vendor/zhiliao-core/src/extensions/types'
import { readExtensionManifest } from '../../../vendor/zhiliao-core/src/runtime/index'

export const EXTENSION_RELEASE_FORMAT_VERSION = 1
export const EXTENSION_RELEASE_FILE = 'release.json'
const EXTENSION_TRUST_FILE = 'extension-trust.json'
const MAX_RELEASE_BYTES = 1024 * 1024
const MAX_FILES = 2000
const MAX_FILE_BYTES = 50 * 1024 * 1024
const MAX_TOTAL_BYTES = 50 * 1024 * 1024
const MAX_DEPTH = 8
const EXTENSION_ID_RE = /^[a-z0-9][a-z0-9-]{0,63}:[a-z0-9][a-z0-9-]{0,63}$/
const VERSION_RE = /^\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?$/
const SHA256_RE = /^[a-f0-9]{64}$/
const KEY_ID_RE = /^[a-f0-9]{16}$/

export interface ExtensionReleaseFile {
  path: string
  size: number
  sha256: string
}

export interface ExtensionReleaseSignature {
  algorithm: 'ed25519'
  keyId: string
  value: string
}

export interface ExtensionRelease {
  formatVersion: number
  id: string
  version: string
  publisher?: string
  createdAt?: string
  files: ExtensionReleaseFile[]
  signature: ExtensionReleaseSignature
}

export interface ExtensionReleaseTrustKey {
  keyId: string
  publicKey: string
  publisher?: string
  addedAt: number
}

export type ExtensionReleaseStatus = 'unsigned' | 'verified' | 'untrusted' | 'invalid'

export interface ExtensionReleaseVerification {
  status: ExtensionReleaseStatus
  keyId?: string
  publisher?: string
  errors: string[]
  warnings: string[]
  release?: ExtensionRelease
}

interface ExtensionTrustFile {
  formatVersion: 1
  keys: Record<string, ExtensionReleaseTrustKey>
}

function isObject(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

/** 递归按键排序，避免发布清单重新格式化后签名结果变化。 */
function stableJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map((item) => stableJson(item)).join(',')}]`
  if (isObject(value)) {
    const keys = Object.keys(value)
      .filter((key) => value[key] !== undefined)
      .sort()
    return `{${keys.map((key) => `${JSON.stringify(key)}:${stableJson(value[key])}`).join(',')}}`
  }
  return JSON.stringify(value) ?? 'null'
}

function releasePayload(release: Omit<ExtensionRelease, 'signature'>): string {
  return stableJson(release)
}

function normalizePublicKey(publicKeyInput: string): { publicKey: string; keyId: string } {
  if (!publicKeyInput.trim() || /PRIVATE KEY/.test(publicKeyInput)) {
    throw new Error('需要 Ed25519 公钥 PEM（不能包含私钥）')
  }
  let key: crypto.KeyObject
  try {
    key = crypto.createPublicKey(publicKeyInput)
  } catch {
    throw new Error('发布公钥不是合法的 PEM 公钥')
  }
  if (key.asymmetricKeyType !== 'ed25519') throw new Error('发布公钥必须是 Ed25519')
  const canonical = key.export({ type: 'spki', format: 'pem' }).toString()
  const keyId = crypto
    .createHash('sha256')
    .update(key.export({ type: 'spki', format: 'der' }))
    .digest('hex')
    .slice(0, 16)
  return { publicKey: canonical, keyId }
}

export function deriveExtensionReleaseKeyId(publicKeyPem: string): string {
  return normalizePublicKey(publicKeyPem).keyId
}

function readTrustFile(): ExtensionTrustFile {
  const raw = readDataJson<Partial<ExtensionTrustFile>>(EXTENSION_TRUST_FILE, {})
  const keys: Record<string, ExtensionReleaseTrustKey> = {}
  if (raw?.formatVersion === 1 && raw.keys && typeof raw.keys === 'object') {
    for (const [keyId, value] of Object.entries(raw.keys)) {
      if (!isObject(value) || !KEY_ID_RE.test(keyId) || value.keyId !== keyId) continue
      if (typeof value.publicKey !== 'string' || !value.publicKey.trim()) continue
      try {
        const normalized = normalizePublicKey(value.publicKey)
        if (normalized.keyId !== keyId) continue
        keys[keyId] = {
          keyId,
          publicKey: normalized.publicKey,
          ...(typeof value.publisher === 'string' && value.publisher.trim()
            ? { publisher: value.publisher.trim().slice(0, 200) }
            : {}),
          addedAt: typeof value.addedAt === 'number' && Number.isFinite(value.addedAt) ? value.addedAt : 0
        }
      } catch {
        /* 忽略损坏的钥匙条目，不让它扩大信任范围 */
      }
    }
  }
  return { formatVersion: 1, keys }
}

function writeTrustFile(file: ExtensionTrustFile): void {
  writeDataJson(EXTENSION_TRUST_FILE, file)
}

export function listExtensionReleaseTrustKeys(): ExtensionReleaseTrustKey[] {
  return Object.values(readTrustFile().keys).sort((a, b) => b.addedAt - a.addedAt)
}

export function getExtensionReleaseTrustKey(keyId: string): ExtensionReleaseTrustKey | undefined {
  return readTrustFile().keys[keyId]
}

/** 用户显式导入发布公钥；keyId 由公钥本身导出，不能由导入文件指定。 */
export function addExtensionReleaseTrustKey(input: {
  publicKey: string
  publisher?: string
}): { ok: boolean; error?: string; key?: ExtensionReleaseTrustKey } {
  if (!isObject(input) || typeof input.publicKey !== 'string') {
    return { ok: false, error: '公钥文件需要 publicKey 字段' }
  }
  if ('privateKey' in input) {
    return { ok: false, error: '只能导入发布公钥，不能导入私钥' }
  }
  try {
    const normalized = normalizePublicKey(input.publicKey)
    const file = readTrustFile()
    const key: ExtensionReleaseTrustKey = {
      keyId: normalized.keyId,
      publicKey: normalized.publicKey,
      ...(typeof input.publisher === 'string' && input.publisher.trim()
        ? { publisher: input.publisher.trim().slice(0, 200) }
        : {}),
      addedAt: Date.now()
    }
    file.keys[key.keyId] = key
    writeTrustFile(file)
    return { ok: true, key }
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) }
  }
}

export function removeExtensionReleaseTrustKey(keyId: string): { ok: boolean; error?: string } {
  if (!KEY_ID_RE.test(keyId)) return { ok: false, error: '公钥 keyId 无效' }
  const file = readTrustFile()
  if (!file.keys[keyId]) return { ok: false, error: '没有这个发布公钥' }
  delete file.keys[keyId]
  writeTrustFile(file)
  return { ok: true }
}

function validateReleaseFiles(raw: unknown, errors: string[]): ExtensionReleaseFile[] | undefined {
  if (!Array.isArray(raw)) {
    errors.push('发布清单 files 必须是数组')
    return undefined
  }
  if (raw.length === 0) errors.push('发布清单没有文件')
  if (raw.length > MAX_FILES) errors.push(`发布清单文件数超过上限 ${MAX_FILES}`)
  const files: ExtensionReleaseFile[] = []
  const seen = new Set<string>()
  let total = 0
  for (const [index, item] of raw.entries()) {
    if (!isObject(item)) {
      errors.push(`files[${index}] 必须是对象`)
      continue
    }
    const relative = item['path']
    if (
      typeof relative !== 'string' ||
      !isSafeExtensionPath(relative) ||
      relative === EXTENSION_RELEASE_FILE
    ) {
      errors.push(`files[${index}].path 必须是扩展根目录内的安全相对路径（且不能是 release.json）`)
      continue
    }
    if (seen.has(relative)) {
      errors.push(`发布清单重复列出文件：${relative}`)
      continue
    }
    seen.add(relative)
    const size = item['size']
    if (typeof size !== 'number' || !Number.isInteger(size) || size < 0 || size > MAX_FILE_BYTES) {
      errors.push(`files[${index}].size 无效或超出上限`)
      continue
    }
    const sha256 = item['sha256']
    if (typeof sha256 !== 'string' || !SHA256_RE.test(sha256)) {
      errors.push(`files[${index}].sha256 无效`)
      continue
    }
    if (seen.size > MAX_FILES) {
      errors.push(`发布清单文件数超过上限 ${MAX_FILES}`)
      break
    }
    total += size
    if (total > MAX_TOTAL_BYTES) {
      errors.push('发布清单文件总大小超过上限')
      break
    }
    files.push({ path: relative, size, sha256 })
  }
  if (!seen.has('manifest.json')) errors.push('发布清单必须包含 manifest.json')
  return files
}

export function parseExtensionRelease(
  value: unknown
): { ok: boolean; release?: ExtensionRelease; errors: string[] } {
  const errors: string[] = []
  if (!isObject(value)) return { ok: false, errors: ['发布清单必须是对象'] }
  const allowed = new Set(['formatVersion', 'id', 'version', 'publisher', 'createdAt', 'files', 'signature'])
  for (const key of Object.keys(value)) {
    if (!allowed.has(key)) errors.push(`发布清单包含未知字段：${key}`)
  }
  if (value['formatVersion'] !== EXTENSION_RELEASE_FORMAT_VERSION) {
    errors.push(`只接受发布清单格式版本 ${EXTENSION_RELEASE_FORMAT_VERSION}`)
  }
  if (typeof value['id'] !== 'string' || !EXTENSION_ID_RE.test(value['id'])) {
    errors.push('发布清单 id 无效')
  }
  if (typeof value['version'] !== 'string' || !VERSION_RE.test(value['version'])) {
    errors.push('发布清单 version 必须是 x.y.z 语义化版本')
  }
  const publisher = value['publisher']
  if (publisher !== undefined && (typeof publisher !== 'string' || !publisher.trim())) {
    errors.push('发布清单 publisher 必须是非空字符串')
  }
  const createdAt = value['createdAt']
  if (createdAt !== undefined && (typeof createdAt !== 'string' || createdAt.length > 100)) {
    errors.push('发布清单 createdAt 无效')
  }
  const files = validateReleaseFiles(value['files'], errors)
  const signature = value['signature']
  if (!isObject(signature)) {
    errors.push('发布清单缺少 signature')
  } else {
    const allowedSignature = new Set(['algorithm', 'keyId', 'value'])
    for (const key of Object.keys(signature)) {
      if (!allowedSignature.has(key)) errors.push(`signature 包含未知字段：${key}`)
    }
    if (signature['algorithm'] !== 'ed25519') errors.push('发布签名算法必须是 ed25519')
    if (typeof signature['keyId'] !== 'string' || !KEY_ID_RE.test(signature['keyId'])) {
      errors.push('发布签名 keyId 无效')
    }
    if (typeof signature['value'] !== 'string') {
      errors.push('发布签名 value 必须是 base64')
    } else {
      const bytes = Buffer.from(signature['value'], 'base64')
      if (bytes.length !== 64) errors.push('Ed25519 发布签名长度无效')
    }
  }
  if (errors.length || !files || typeof value['id'] !== 'string' || typeof value['version'] !== 'string') {
    return { ok: false, errors }
  }
  const sig = signature as Record<string, unknown>
  return {
    ok: true,
    errors: [],
    release: {
      formatVersion: EXTENSION_RELEASE_FORMAT_VERSION,
      id: value['id'],
      version: value['version'],
      ...(typeof publisher === 'string' ? { publisher: publisher.trim() } : {}),
      ...(typeof createdAt === 'string' ? { createdAt } : {}),
      files,
      signature: {
        algorithm: 'ed25519',
        keyId: sig['keyId'] as string,
        value: sig['value'] as string
      }
    }
  }
}

function verifyReleaseSignature(
  release: ExtensionRelease
): { status: 'verified' | 'untrusted' | 'invalid'; errors: string[] } {
  const key = getExtensionReleaseTrustKey(release.signature.keyId)
  if (!key) {
    return {
      status: 'untrusted',
      errors: [`发布签名公钥未受信任：${release.signature.keyId}（请先在设置中导入发布公钥）`]
    }
  }
  try {
    const { signature: _signature, ...unsigned } = release
    const ok = crypto.verify(
      null,
      Buffer.from(releasePayload(unsigned)),
      key.publicKey,
      Buffer.from(release.signature.value, 'base64')
    )
    if (!ok) return { status: 'invalid', errors: ['扩展发布签名校验失败'] }
  } catch (err) {
    return {
      status: 'invalid',
      errors: [`扩展发布签名校验失败：${err instanceof Error ? err.message : String(err)}`]
    }
  }
  return { status: 'verified', errors: [] }
}

/**
 * 只检查发布清单的签名与受信任钥匙，不读取扩展文件或清单。
 * 远程源在下载前先用它确认版本由受信任发布者签发。
 */
export function verifyExtensionReleaseDescriptor(releaseInput: unknown): ExtensionReleaseVerification {
  const parsed = parseExtensionRelease(releaseInput)
  if (!parsed.ok || !parsed.release) {
    return { status: 'invalid', errors: parsed.errors, warnings: [] }
  }
  const release = parsed.release
  const signature = verifyReleaseSignature(release)
  const key = getExtensionReleaseTrustKey(release.signature.keyId)
  return {
    status: signature.status,
    errors: signature.errors,
    warnings: [],
    release,
    ...(release.signature.keyId ? { keyId: release.signature.keyId } : {}),
    ...(key?.publisher ?? release.publisher
      ? { publisher: key?.publisher ?? release.publisher }
      : {})
  }
}

interface ScannedReleaseFile extends ExtensionReleaseFile {}

function scanExtensionReleaseFiles(
  root: string
): { ok: true; files: ScannedReleaseFile[] } | { ok: false; error: string } {
  let realRoot: string
  try {
    const stat = fs.lstatSync(root)
    if (!stat.isDirectory() || stat.isSymbolicLink()) return { ok: false, error: '扩展目录必须是普通目录' }
    realRoot = fs.realpathSync(root)
  } catch {
    return { ok: false, error: '扩展目录不存在' }
  }
  const files: ScannedReleaseFile[] = []
  let total = 0
  let failure: string | undefined
  const walk = (dir: string, depth: number): void => {
    if (failure) return
    if (depth > MAX_DEPTH) {
      failure = `扩展目录超过 ${MAX_DEPTH} 层`
      return
    }
    let entries: fs.Dirent[]
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true })
    } catch (err) {
      failure = `读取扩展目录失败：${err instanceof Error ? err.message : String(err)}`
      return
    }
    entries.sort((a, b) => a.name.localeCompare(b.name))
    for (const entry of entries) {
      if (failure) return
      const abs = path.join(dir, entry.name)
      const relative = path.relative(realRoot, abs).split(path.sep).join('/')
      if (relative === EXTENSION_RELEASE_FILE) continue
      if (entry.isSymbolicLink()) {
        failure = `扩展目录不允许符号链接：${relative}`
        return
      }
      if (entry.isDirectory()) {
        walk(abs, depth + 1)
        continue
      }
      if (!entry.isFile()) {
        failure = `扩展目录包含不支持的条目：${relative}`
        return
      }
      if (files.length >= MAX_FILES) {
        failure = `扩展文件数超过上限 ${MAX_FILES}`
        return
      }
      let buffer: Buffer
      try {
        buffer = fs.readFileSync(abs)
      } catch (err) {
        failure = `读取扩展文件失败：${err instanceof Error ? err.message : String(err)}`
        return
      }
      total += buffer.length
      if (total > MAX_TOTAL_BYTES) {
        failure = '扩展总体积超过 50MB'
        return
      }
      files.push({
        path: relative,
        size: buffer.length,
        sha256: crypto.createHash('sha256').update(buffer).digest('hex')
      })
    }
  }
  walk(realRoot, 0)
  if (failure) return { ok: false, error: failure }
  files.sort((a, b) => a.path.localeCompare(b.path))
  return { ok: true, files }
}

function readReleaseFile(
  root: string
): { ok: true; value: unknown } | { ok: false; missing?: boolean; error: string } {
  const file = path.join(root, EXTENSION_RELEASE_FILE)
  let stat: fs.Stats
  try {
    stat = fs.lstatSync(file)
  } catch {
    return { ok: false, missing: true, error: '没有发布清单' }
  }
  if (!stat.isFile() || stat.isSymbolicLink()) {
    return { ok: false, error: 'release.json 必须是普通文件' }
  }
  if (stat.size > MAX_RELEASE_BYTES) return { ok: false, error: 'release.json 超过 1MB' }
  try {
    return { ok: true, value: JSON.parse(fs.readFileSync(file, 'utf8')) as unknown }
  } catch {
    return { ok: false, error: 'release.json 不是合法 JSON' }
  }
}

/** 校验扩展目录的内容列表、清单对应关系与发布签名。 */
export function verifyExtensionReleaseDirectory(root: string): ExtensionReleaseVerification {
  const read = readReleaseFile(root)
  if (!read.ok && read.missing) {
    return { status: 'unsigned', errors: [], warnings: ['此版本没有发布签名（本地目录安装）'] }
  }
  if (!read.ok) return { status: 'invalid', errors: [read.error], warnings: [] }
  const parsed = parseExtensionRelease(read.value)
  if (!parsed.ok || !parsed.release) {
    return { status: 'invalid', errors: parsed.errors, warnings: [] }
  }
  const release = parsed.release
  const errors: string[] = []
  const scanned = scanExtensionReleaseFiles(root)
  if (!scanned.ok) {
    return { status: 'invalid', errors: [scanned.error], warnings: [] }
  }
  const actual = new Map(scanned.files.map((file) => [file.path, file] as const))
  const listed = new Map(release.files.map((file) => [file.path, file] as const))
  if (actual.size !== listed.size) {
    errors.push(`发布清单列出 ${listed.size} 个文件，目录实际有 ${actual.size} 个`)
  }
  for (const listedFile of release.files) {
    const actualFile = actual.get(listedFile.path)
    if (!actualFile) {
      errors.push(`发布清单中的文件缺失：${listedFile.path}`)
      continue
    }
    if (actualFile.size !== listedFile.size) errors.push(`文件大小与发布清单不符：${listedFile.path}`)
    if (actualFile.sha256 !== listedFile.sha256) errors.push(`文件 sha256 与发布清单不符：${listedFile.path}`)
  }
  for (const actualFile of scanned.files) {
    if (!listed.has(actualFile.path)) errors.push(`目录包含发布清单之外的文件：${actualFile.path}`)
  }
  const manifest = readExtensionManifest(root)
  if (!manifest.ok || !manifest.manifest) {
    errors.push(...(manifest.errors.length ? manifest.errors : ['扩展清单无效']))
  } else {
    const m = manifest.manifest
    if (m.id !== release.id) errors.push('发布清单 id 与 manifest.json 不一致')
    if (m.version !== release.version) errors.push('发布清单 version 与 manifest.json 不一致')
    if (m.publisher && release.publisher && m.publisher !== release.publisher) {
      errors.push('发布清单 publisher 与 manifest.json 不一致')
    }
  }
  const signature = verifyReleaseSignature(release)
  errors.push(...signature.errors)
  const key = getExtensionReleaseTrustKey(release.signature.keyId)
  return {
    status: errors.length ? (signature.status === 'untrusted' && errors.length === signature.errors.length ? 'untrusted' : 'invalid') : signature.status,
    keyId: release.signature.keyId,
    ...(key?.publisher ?? release.publisher
      ? { publisher: key?.publisher ?? release.publisher }
      : {}),
    errors,
    warnings: manifest.warnings ?? [],
    release
  }
}

/** 为扩展目录生成 release.json；私钥只用于签名，不会被写入扩展目录。 */
export function signExtensionDirectory(
  root: string,
  privateKeyPem: string,
  options: { createdAt?: string } = {}
): ExtensionRelease {
  if (/PUBLIC KEY/.test(privateKeyPem) && !/PRIVATE KEY/.test(privateKeyPem)) {
    throw new Error('签名需要 Ed25519 私钥 PEM')
  }
  let privateKey: crypto.KeyObject
  try {
    privateKey = crypto.createPrivateKey(privateKeyPem)
  } catch {
    throw new Error('签名私钥不是合法的 PEM')
  }
  if (privateKey.asymmetricKeyType !== 'ed25519') throw new Error('签名私钥必须是 Ed25519')
  const publicKey = crypto.createPublicKey(privateKey)
  const { keyId } = normalizePublicKey(publicKey.export({ type: 'spki', format: 'pem' }).toString())
  const manifest = readExtensionManifest(root)
  if (!manifest.ok || !manifest.manifest) {
    throw new Error(manifest.errors.join('；') || '扩展清单无效，不能签名')
  }
  const scanned = scanExtensionReleaseFiles(root)
  if (!scanned.ok) throw new Error(scanned.error)
  const unsigned: Omit<ExtensionRelease, 'signature'> = {
    formatVersion: EXTENSION_RELEASE_FORMAT_VERSION,
    id: manifest.manifest.id,
    version: manifest.manifest.version,
    ...(manifest.manifest.publisher ? { publisher: manifest.manifest.publisher } : {}),
    createdAt: options.createdAt ?? new Date().toISOString(),
    files: scanned.files
  }
  const signature = crypto.sign(null, Buffer.from(releasePayload(unsigned)), privateKey).toString('base64')
  const release: ExtensionRelease = {
    ...unsigned,
    signature: { algorithm: 'ed25519', keyId, value: signature }
  }
  const parsed = parseExtensionRelease(release)
  if (!parsed.ok) throw new Error(parsed.errors.join('；'))
  fs.writeFileSync(
    path.join(root, EXTENSION_RELEASE_FILE),
    `${JSON.stringify(release, null, 2)}\n`,
    { mode: 0o600 }
  )
  return release
}

/** 读取发布清单文件的原始 JSON，供远程源下载器保留签名字节语义。 */
export function parseExtensionReleaseText(text: string): ReturnType<typeof parseExtensionRelease> {
  try {
    return parseExtensionRelease(JSON.parse(text) as unknown)
  } catch {
    return { ok: false, errors: ['发布清单不是合法 JSON'] }
  }
}
