/**
 * 版本槽安装器。
 *
 * 只负责把一个已经下载的 DMG / 已解包 .app 放进独立版本槽，并做
 * 版本、签名、spctl 与摘要核验。它不判断候选是否健康，也不启动应用：
 * 那些属于监督者。安装过程只写入 versions/<slotId>，从不覆盖已验证槽位。
 */

import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import {
  combinedOutput,
  nodeCommandRunner,
  parseCodesignDetails,
  type CodeSignatureDetails,
  type CommandRunner
} from './commands'
import {
  assertSafeSlotId,
  atomicWriteJson,
  ensureDir,
  normalizeSha256,
  readJsonFile,
  removeDir
} from './fs-utils'

export const APP_BUNDLE_NAME = '知了.app'
export const DEFAULT_BUNDLE_ID = 'com.eccstartup.zhiliao'
const INSTALLER_VERSION = 1

export type SpctlPolicy = 'warn' | 'skip' | 'require'

export interface InstallerOptions {
  root: string
  runner?: CommandRunner
  clock?: () => number
  hashFile?: (file: string) => Promise<string>
  platform?: string
  /** 默认 warn：执行 spctl 并记录结果，失败只警告（本仓库当前自签名发布无法通过 spctl）。 */
  spctlPolicy?: SpctlPolicy
  /** 配置后要求 Developer ID TeamIdentifier 完全一致；ad-hoc / 自签名会失败。 */
  requireTeamId?: string
  bundleId?: string
  logger?: (message: string) => void
}

export interface InstallSlotInput {
  source: string
  slotId: string
  version?: string
  sha256?: string
  sourceType?: 'dmg' | 'app'
}

export interface VersionSlotReceipt {
  formatVersion: number
  ok: boolean
  slotId: string
  version?: string
  path?: string
  sourceType: 'dmg' | 'app'
  source: string
  expectedSha256?: string
  sourceSha256?: string
  digestVerified: boolean
  versionVerified: boolean
  bundleId?: string
  codesign?: {
    ok: boolean
    identifier?: string
    teamIdentifier?: string
    authorities?: string[]
    adhoc?: boolean
    detail?: string
  }
  spctl?: { ok: boolean; skipped: boolean; enforced: boolean; detail?: string }
  installedAt: number
  durationMs?: number
  error?: string
}

export interface ReceiptsFile {
  formatVersion: number
  receipts: VersionSlotReceipt[]
}

export interface InstallSlotResult {
  ok: boolean
  slotId: string
  version?: string
  path?: string
  receipt: VersionSlotReceipt
  error?: string
}

export function sha256File(file: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const hash = crypto.createHash('sha256')
    const stream = fs.createReadStream(file)
    stream.on('data', (chunk) => hash.update(chunk))
    stream.on('error', reject)
    stream.on('end', () => resolve(hash.digest('hex')))
  })
}

export function receiptsPath(root: string): string {
  return path.join(root, 'receipts.json')
}

export function readReceipts(root: string): VersionSlotReceipt[] {
  const file = readJsonFile<ReceiptsFile>(receiptsPath(root))
  return Array.isArray(file?.receipts) ? file.receipts : []
}

function isAppBundle(dir: string): boolean {
  try {
    return fs.statSync(dir).isDirectory() && fs.statSync(path.join(dir, 'Contents', 'Info.plist')).isFile()
  } catch {
    return false
  }
}

function appsIn(directory: string): string[] {
  return fs
    .readdirSync(directory, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && entry.name.endsWith('.app'))
    .map((entry) => path.join(directory, entry.name))
    .filter(isAppBundle)
}

export class VersionSlotInstaller {
  readonly root: string
  private readonly runner: CommandRunner
  private readonly clock: () => number
  private readonly hashFile: (file: string) => Promise<string>
  private readonly platform: string
  private readonly spctlPolicy: SpctlPolicy
  private readonly requireTeamId?: string
  private readonly bundleId: string
  private readonly logger: (message: string) => void

  constructor(options: InstallerOptions) {
    this.root = options.root
    this.runner = options.runner ?? nodeCommandRunner
    this.clock = options.clock ?? (() => Date.now())
    this.hashFile = options.hashFile ?? sha256File
    this.platform = options.platform ?? process.platform
    this.spctlPolicy = options.spctlPolicy ?? 'warn'
    this.requireTeamId = options.requireTeamId
    this.bundleId = options.bundleId ?? DEFAULT_BUNDLE_ID
    this.logger = options.logger ?? (() => undefined)
  }

  slotDir(slotId: string): string {
    assertSafeSlotId(slotId)
    return path.join(this.root, 'versions', slotId)
  }

  slotAppPath(slotId: string): string {
    return path.join(this.slotDir(slotId), APP_BUNDLE_NAME)
  }

  private appendReceipt(receipt: VersionSlotReceipt): void {
    try {
      const file = receiptsPath(this.root)
      const current = readReceipts(this.root)
      current.push(receipt)
      // 保留最近 200 条，避免 receipts.json 无限增长；失败的安装记录同样保留用于审计。
      atomicWriteJson(file, { formatVersion: INSTALLER_VERSION, receipts: current.slice(-200) } satisfies ReceiptsFile)
    } catch (err) {
      this.logger(`写入 receipts.json 失败：${err instanceof Error ? err.message : String(err)}`)
    }
  }

  private async readPlistValue(plist: string, key: string): Promise<string | undefined> {
    const res = await this.runner(
      '/usr/libexec/PlistBuddy',
      ['-c', `Print :${key}`, plist],
      { timeoutMs: 20_000 }
    )
    if (res.code !== 0) return undefined
    const value = res.stdout.trim()
    return value || undefined
  }

  private async inspectApp(appPath: string): Promise<{
    version: string
    bundleId?: string
    codesign: CodeSignatureDetails
    codesignOutput: string
  }> {
    const plist = path.join(appPath, 'Contents', 'Info.plist')
    if (!fs.existsSync(plist)) throw new Error('应用缺少 Contents/Info.plist')
    const version = await this.readPlistValue(plist, 'CFBundleShortVersionString')
    if (!version) throw new Error('无法读取 CFBundleShortVersionString')
    const bundleId = await this.readPlistValue(plist, 'CFBundleIdentifier')

    const verify = await this.runner(
      'codesign',
      ['--verify', '--deep', '--strict', appPath],
      { timeoutMs: 180_000 }
    )
    if (verify.code !== 0) {
      throw new Error(`代码签名校验失败：${combinedOutput(verify) || 'codesign 返回非零退出码'}`)
    }
    const details = await this.runner(
      'codesign',
      ['-dv', '--verbose=4', appPath],
      { timeoutMs: 60_000 }
    )
    if (details.code !== 0) {
      throw new Error(`无法读取代码签名身份：${combinedOutput(details)}`)
    }
    const output = `${details.stdout}\n${details.stderr}`
    return { version, ...(bundleId ? { bundleId } : {}), codesign: parseCodesignDetails(output), codesignOutput: output }
  }

  /**
   * 安装到 versions/<slotId>/知了.app。失败不会留下半安装的槽位；
   * 无论成功失败都会追加一条 receipt（包括 spctl 被跳过的原因）。
   */
  async install(input: InstallSlotInput): Promise<InstallSlotResult> {
    const startedAt = this.clock()
    const receipt: VersionSlotReceipt = {
      formatVersion: INSTALLER_VERSION,
      ok: false,
      slotId: input.slotId,
      ...(input.version ? { version: input.version } : {}),
      sourceType: input.sourceType ?? 'dmg',
      source: input.source,
      digestVerified: false,
      versionVerified: false,
      installedAt: startedAt
    }
    let stagingDir: string | undefined
    let stagingApp: string | undefined
    let mounted = false
    let mountPoint: string | undefined
    let moved = false
    try {
      if (this.platform !== 'darwin') throw new Error('版本槽安装器仅支持 macOS')
      assertSafeSlotId(input.slotId)
      if (input.sha256) receipt.expectedSha256 = normalizeSha256(input.sha256)
      const source = path.resolve(input.source)
      let sourceType = input.sourceType
      if (!sourceType) {
        if (!fs.existsSync(source)) throw new Error(`安装源不存在：${source}`)
        sourceType = fs.statSync(source).isDirectory() ? 'app' : 'dmg'
      }
      receipt.sourceType = sourceType

      const slotDir = this.slotDir(input.slotId)
      if (fs.existsSync(slotDir)) throw new Error(`版本槽已存在，不会覆盖：${input.slotId}`)
      if (sourceType === 'app') {
        if (!isAppBundle(source)) throw new Error('安装源不是有效的 .app 应用包')
        if (input.sha256) throw new Error('已解包的 .app 安装源无法按单文件 sha256 核验；请改用 DMG 或校验清单')
      } else {
        if (!fs.existsSync(source) || !fs.statSync(source).isFile()) throw new Error(`安装源不存在：${source}`)
        if (!/\.dmg$/i.test(source)) throw new Error('DMG 安装源必须是 .dmg 文件')
        const actual = await this.hashFile(source)
        receipt.sourceSha256 = actual
        if (!receipt.expectedSha256) throw new Error('缺少安装包 sha256，无法校验来源')
        if (actual !== receipt.expectedSha256) {
          throw new Error(`安装包 sha256 不匹配：预期 ${receipt.expectedSha256}，实际 ${actual}`)
        }
        receipt.digestVerified = true
      }

      ensureDir(path.join(this.root, 'versions'))
      ensureDir(path.join(this.root, 'tmp'))
      const suffix = `${process.pid}-${crypto.randomUUID().slice(0, 8)}`
      stagingDir = path.join(this.root, 'versions', `.staging-${input.slotId}-${suffix}`)
      stagingApp = path.join(stagingDir, APP_BUNDLE_NAME)
      ensureDir(stagingDir)

      let sourceApp: string
      if (sourceType === 'dmg') {
        mountPoint = path.join(this.root, 'tmp', `.mount-${input.slotId}-${suffix}`)
        ensureDir(mountPoint)
        const attach = await this.runner(
          'hdiutil',
          ['attach', '-nobrowse', '-readonly', '-noverify', '-mountpoint', mountPoint, source],
          { timeoutMs: 180_000 }
        )
        if (attach.code !== 0) {
          throw new Error(`挂载 DMG 失败：${combinedOutput(attach)}`)
        }
        mounted = true
        // 挂载后优先找 知了.app，找不到时要求挂载卷里恰好只有一个 .app。
        const apps = appsIn(mountPoint)
        const preferred = apps.find((app) => path.basename(app) === APP_BUNDLE_NAME) ?? apps[0]
        if (!preferred) throw new Error('DMG 中没有可安装的 .app 应用包')
        if (apps.length > 1 && !apps.some((app) => path.basename(app) === APP_BUNDLE_NAME)) {
          throw new Error('DMG 中包含多个 .app，无法确定安装目标')
        }
        sourceApp = preferred
      } else {
        sourceApp = source
      }

      const copy = await this.runner('ditto', [sourceApp, stagingApp], { timeoutMs: 300_000 })
      if (copy.code !== 0) throw new Error(`复制应用到版本槽失败：${combinedOutput(copy)}`)

      // 先 detach 再做耗时的签名 / spctl 校验，避免长时间占用挂载卷。
      if (mounted && mountPoint) {
        const detach = await this.runner('hdiutil', ['detach', mountPoint], { timeoutMs: 120_000 })
        if (detach.code !== 0) {
          const forced = await this.runner('hdiutil', ['detach', '-force', mountPoint], { timeoutMs: 60_000 })
          if (forced.code !== 0) {
            throw new Error(`卸载 DMG 失败：${combinedOutput(detach)}`)
          }
        }
        mounted = false
        removeDir(mountPoint)
        mountPoint = undefined
      }

      const inspected = await this.inspectApp(stagingApp)
      receipt.version = inspected.version
      receipt.bundleId = inspected.bundleId
      if (input.version) {
        if (inspected.version !== input.version) {
          throw new Error(`版本不匹配：Info.plist 为 ${inspected.version}，预期 ${input.version}`)
        }
        receipt.versionVerified = true
      }
      if (this.bundleId && inspected.bundleId && inspected.bundleId !== this.bundleId) {
        throw new Error(`应用标识不匹配：${inspected.bundleId}，预期 ${this.bundleId}`)
      }
      if (this.bundleId && !inspected.bundleId) {
        throw new Error('应用缺少 CFBundleIdentifier')
      }
      if (inspected.codesign.identifier && this.bundleId && inspected.codesign.identifier !== this.bundleId) {
        throw new Error(`代码签名 Identifier 不匹配：${inspected.codesign.identifier}`)
      }
      if (this.requireTeamId) {
        if (!inspected.codesign.teamIdentifier) {
          throw new Error('应用没有 Developer ID TeamIdentifier（ad-hoc / 自签名），拒绝安装')
        }
        if (inspected.codesign.teamIdentifier !== this.requireTeamId) {
          throw new Error(
            `TeamIdentifier 不匹配：${inspected.codesign.teamIdentifier}，预期 ${this.requireTeamId}`
          )
        }
      }
      receipt.codesign = {
        ok: true,
        ...(inspected.codesign.identifier ? { identifier: inspected.codesign.identifier } : {}),
        ...(inspected.codesign.teamIdentifier ? { teamIdentifier: inspected.codesign.teamIdentifier } : {}),
        ...(inspected.codesign.authorities.length ? { authorities: inspected.codesign.authorities } : {}),
        adhoc: inspected.codesign.adhoc
      }

      if (this.spctlPolicy === 'skip') {
        receipt.spctl = {
          ok: false,
          skipped: true,
          enforced: false,
          detail: '按配置跳过 spctl（自签 / CI 场景）；已记录，未执行'
        }
        this.logger(`已跳过 spctl 校验（${input.slotId}）`)
      } else {
        const spctl = await this.runner(
          'spctl',
          ['--assess', '--type', 'execute', '--verbose=4', stagingApp],
          { timeoutMs: 120_000 }
        )
        const ok = spctl.code === 0
        const detail = combinedOutput(spctl)
        receipt.spctl = { ok, skipped: false, enforced: this.spctlPolicy === 'require', ...(detail ? { detail } : {}) }
        if (!ok) {
          if (this.spctlPolicy === 'require') {
            throw new Error(`spctl 评估未通过：${detail || 'spctl 返回非零退出码'}`)
          }
          this.logger(`spctl 未通过（仅警告，未强制）：${detail || spctl.code}`)
        }
      }

      fs.renameSync(stagingDir, slotDir)
      moved = true
      receipt.ok = true
      receipt.path = path.join(slotDir, APP_BUNDLE_NAME)
      receipt.installedAt = this.clock()
      receipt.durationMs = receipt.installedAt - startedAt
      return { ok: true, slotId: input.slotId, version: receipt.version, path: receipt.path, receipt }
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err)
      receipt.ok = false
      receipt.error = message
      receipt.installedAt = this.clock()
      receipt.durationMs = receipt.installedAt - startedAt
      this.logger(`版本槽安装失败（${input.slotId}）：${message}`)
      return { ok: false, slotId: input.slotId, ...(receipt.version ? { version: receipt.version } : {}), receipt, error: message }
    } finally {
      if (mounted && mountPoint) {
        // 任何失败路径都尝试卸载，避免残留挂载卷。
        try {
          const detach = await this.runner('hdiutil', ['detach', mountPoint], { timeoutMs: 60_000 })
          if (detach.code !== 0) {
            await this.runner('hdiutil', ['detach', '-force', mountPoint], { timeoutMs: 60_000 })
          }
        } catch {
          /* ignore */
        }
        removeDir(mountPoint)
      }
      if (!moved && stagingDir) removeDir(stagingDir)
      this.appendReceipt(receipt)
    }
  }

  /** 读取已安装槽位的信息（不做任何修改）；供状态展示与测试使用。 */
  async installedVersion(slotId: string): Promise<string | undefined> {
    const app = this.slotAppPath(slotId)
    if (!isAppBundle(app)) return undefined
    const plist = path.join(app, 'Contents', 'Info.plist')
    return this.readPlistValue(plist, 'CFBundleShortVersionString')
  }
}
