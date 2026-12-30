import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

/** 创建私有目录；监督者根目录下包含应用路径与版本信息，默认仅当前用户可读写。 */
export function ensureDir(dir: string): void {
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 })
}

/** 原子写入：临时文件 + fsync + rename，避免监督者 / 应用在读取时看到半截 JSON。 */
export function atomicWrite(file: string, text: string, mode = 0o600): void {
  ensureDir(path.dirname(file))
  const tmp = `${file}.${process.pid}.${crypto.randomUUID()}.tmp`
  const fd = fs.openSync(tmp, 'wx', mode)
  try {
    fs.writeFileSync(fd, text)
    fs.fsyncSync(fd)
  } finally {
    fs.closeSync(fd)
  }
  fs.renameSync(tmp, file)
}

export function atomicWriteJson(file: string, value: unknown, mode = 0o600): void {
  atomicWrite(file, `${JSON.stringify(value, null, 2)}\n`, mode)
}

export function readJsonFile<T>(file: string): T | undefined {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8')) as T
  } catch {
    return undefined
  }
}

export function readTextFile(file: string): string | undefined {
  try {
    return fs.readFileSync(file, 'utf8')
  } catch {
    return undefined
  }
}

export function removeFile(file: string): void {
  try {
    fs.rmSync(file, { force: true })
  } catch {
    /* ignore */
  }
}

export function removeDir(dir: string): void {
  try {
    fs.rmSync(dir, { recursive: true, force: true })
  } catch {
    /* ignore */
  }
}

/** 版本槽 id 会进入路径，必须拒绝分隔符、`..` 与空值。 */
export function assertSafeSlotId(slotId: string): void {
  if (!/^[A-Za-z0-9._-]{1,120}$/.test(slotId) || slotId === '.' || slotId === '..') {
    throw new Error(`无效的版本槽 id：${slotId}`)
  }
  if (slotId.includes('..')) throw new Error(`无效的版本槽 id：${slotId}`)
}

/** 版本号只用作文件名与命名空间，不允许路径分隔符。 */
export function assertSafeVersion(version: string): void {
  if (!/^[0-9A-Za-z.+_-]{1,64}$/.test(version)) {
    throw new Error(`无效的版本号：${version}`)
  }
}

/** 稳定且可读的版本槽 id：版本号 + 安装内容摘要前缀。 */
export function slotIdFor(version: string, digest: string): string {
  assertSafeVersion(version)
  const clean = digest.toLowerCase().replace(/[^0-9a-f]/g, '')
  if (clean.length < 12) throw new Error('摘要长度不足，无法生成版本槽 id')
  return `zhiliao-${version}-${clean.slice(0, 12)}`
}

/** 接受 `sha256:<hex>` 或裸 hex，统一为 64 位小写十六进制。 */
export function normalizeSha256(value: string): string {
  const clean = value.trim().replace(/^sha256:/i, '').toLowerCase()
  if (!/^[0-9a-f]{64}$/.test(clean)) throw new Error('sha256 摘要格式无效（需要 64 位十六进制）')
  return clean
}

/**
 * 监督者根目录默认与桌面应用 userData 对齐：
 * ~/Library/Application Support/知了/supervisor。设置 ZHILIAO_SUPERVISOR_ROOT 可覆盖。
 */
export function defaultSupervisorRoot(env: NodeJS.ProcessEnv = process.env): string {
  const override = env['ZHILIAO_SUPERVISOR_ROOT']
  if (override && override.trim()) return path.resolve(override.trim())
  return path.join(os.homedir(), 'Library', 'Application Support', '知了', 'supervisor')
}
