/**
 * 独立更新器入口（out/supervisor/updater.mjs）。
 *
 * 它不属于被更新的应用进程：下载（或接收本地安装包）、按提供的摘要校验、
 * 安装到独立版本槽、验证版本与代码签名，然后把候选登记请求放进监督者的
 * 队列并退出。候选是否激活由监督者根据启动握手与观察期决定。
 *
 * 用法见 docs/supervisor.md。应用侧不要调用这里的 CLI 参数拼接；
 * 使用 src/main/self/supervisor-bridge.ts 导出的
 * prepareSupervisorInstall / installUpdateViaSupervisor。
 */

import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import type { CommandRunner } from './commands'
import {
  assertSafeVersion,
  atomicWriteJson,
  defaultSupervisorRoot,
  ensureDir,
  normalizeSha256,
  readJsonFile,
  removeFile,
  slotIdFor
} from './fs-utils'
import {
  APP_BUNDLE_NAME,
  VersionSlotInstaller,
  readReceipts,
  sha256File,
  type SpctlPolicy,
  type VersionSlotReceipt
} from './installer'
import {
  SUPERVISOR_PROTOCOL_VERSION,
  parseSupervisorRequest,
  type SupervisorRequest,
  type SupervisorRequestDone
} from './protocol'

export interface UpdaterSource {
  url?: string
  dmg?: string
  app?: string
}

export interface UpdaterOptions {
  root?: string
  source: UpdaterSource
  version?: string
  sha256?: string
  checksumFile?: string
  teamId?: string
  requireTeamId?: boolean
  spctlPolicy?: SpctlPolicy
  waitMs?: number
  pollMs?: number
  clock?: () => number
  runner?: CommandRunner
  fetchImpl?: typeof fetch
  hashFile?: (file: string) => Promise<string>
  logger?: (message: string) => void
  pidAlive?: (pid: number) => boolean
  sleep?: (ms: number) => Promise<void>
}

export interface UpdaterResult {
  ok: boolean
  slotId?: string
  version?: string
  requestId?: string
  requestFile?: string
  alreadyActive?: boolean
  supervisorNotified?: boolean
  waited?: boolean
  outcome?: 'accepted' | 'rejected' | 'queued' | 'not-requested'
  message?: string
  error?: string
}

interface KernelStateLike {
  formatVersion?: number
  current?: string
  stable?: string
  candidate?: string
  slots?: Record<string, { kind?: string; status?: string; version?: string; path?: string }>
}

interface LockFileLike {
  pid?: number
}

interface ChecksumEntry {
  digest: string
  name: string
}

const DEFAULT_WAIT_MS = 15_000
const DOWNLOAD_TIMEOUT_MS = 10 * 60_000

function defaultPidAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false
  try {
    process.kill(pid, 0)
    return true
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === 'EPERM'
  }
}

function sleepReal(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

function safeDownloadName(value: string): string {
  const base = path.basename(value).replace(/[^\w.\-+]/g, '_')
  return base || 'zhiliao-update.dmg'
}

export function parseChecksumFile(file: string): ChecksumEntry[] {
  const text = fs.readFileSync(file, 'utf8')
  const entries: ChecksumEntry[] = []
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim()
    if (!line || line.startsWith('#')) continue
    const match = /^([0-9a-fA-F]{64})\s+\*?(.+)$/.exec(line)
    if (!match) continue
    entries.push({ digest: match[1].toLowerCase(), name: match[2].trim().replace(/^\.\//, '') })
  }
  return entries
}

export function digestFromChecksumFile(file: string, targetName: string): string | undefined {
  const entries = parseChecksumFile(file)
  const base = path.basename(targetName)
  const matched = entries.find((entry) => entry.name === targetName || path.basename(entry.name) === base)
  if (matched) return matched.digest
  if (entries.length === 1) return entries[0].digest
  return undefined
}

async function downloadToFile(input: {
  url: string
  target: string
  expectedSha256: string
  fetchImpl: typeof fetch
  hashFile: (file: string) => Promise<string>
  logger: (message: string) => void
  clock: () => number
}): Promise<{ file: string; sha256: string; reused: boolean }> {
  let url: URL
  try {
    url = new URL(input.url)
  } catch {
    throw new Error(`下载地址无效：${input.url}`)
  }
  if (url.protocol !== 'https:') throw new Error('更新器只接受 HTTPS 下载地址；本地安装包请使用 --dmg')
  ensureDir(path.dirname(input.target))
  if (fs.existsSync(input.target)) {
    const existing = await input.hashFile(input.target)
    if (existing === input.expectedSha256) {
      input.logger(`复用已下载安装包：${input.target}`)
      return { file: input.target, sha256: existing, reused: true }
    }
  }
  let res: Response
  try {
    res = await input.fetchImpl(url.toString(), {
      headers: { 'User-Agent': `zhiliao-updater/${SUPERVISOR_PROTOCOL_VERSION}` },
      redirect: 'follow',
      signal: AbortSignal.timeout(DOWNLOAD_TIMEOUT_MS)
    })
  } catch (err) {
    throw new Error(`下载失败：${err instanceof Error ? err.message : String(err)}`)
  }
  if (!res.ok || !res.body) throw new Error(`下载失败：HTTP ${res.status}`)
  const total = Number(res.headers.get('content-length')) || 0
  const tmp = `${input.target}.part-${process.pid}`
  removeFile(tmp)
  const fd = fs.openSync(tmp, 'wx', 0o600)
  const hash = crypto.createHash('sha256')
  let received = 0
  let lastLog = 0
  try {
    const reader = res.body.getReader()
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      if (!value) continue
      hash.update(value)
      fs.writeSync(fd, value)
      received += value.length
      const now = input.clock()
      if (now - lastLog > 2000) {
        lastLog = now
        input.logger(
          `下载中：${total ? `${Math.round((received / total) * 100)}%` : `${received} 字节`}`
        )
      }
    }
    fs.fsyncSync(fd)
  } catch (err) {
    removeFile(tmp)
    throw new Error(`下载失败：${err instanceof Error ? err.message : String(err)}`)
  } finally {
    try {
      fs.closeSync(fd)
    } catch {
      /* ignore */
    }
  }
  if (total && received !== total) {
    removeFile(tmp)
    throw new Error(`安装包不完整（${received}/${total} 字节）`)
  }
  const actual = hash.digest('hex')
  if (actual !== input.expectedSha256) {
    removeFile(tmp)
    throw new Error(`安装包 sha256 不匹配：预期 ${input.expectedSha256}，实际 ${actual}`)
  }
  fs.renameSync(tmp, input.target)
  return { file: input.target, sha256: actual, reused: false }
}

function localSlotId(version: string, sourcePath: string): string {
  const digest = crypto.createHash('sha256').update(path.resolve(sourcePath)).digest('hex')
  return slotIdFor(version, digest)
}

function readKernelState(root: string): KernelStateLike | undefined {
  return readJsonFile<KernelStateLike>(path.join(root, 'state.json'))
}

function readLock(root: string): LockFileLike | undefined {
  return readJsonFile<LockFileLike>(path.join(root, 'supervisor.lock.json'))
}

function requestResult(result: UpdaterResult): void {
  process.stdout.write(`ZHILIAO_UPDATER_RESULT ${JSON.stringify(result)}\n`)
}

function latestSuccessfulReceipt(root: string, slotId: string): VersionSlotReceipt | undefined {
  const receipts = readReceipts(root).filter((item) => item.ok && item.slotId === slotId)
  return receipts[receipts.length - 1]
}

/**
 * 更新器主流程。测试可注入 runner / fetchImpl / hashFile，不访问真实命令与网络。
 */
export async function runUpdater(options: UpdaterOptions): Promise<UpdaterResult> {
  const clock = options.clock ?? (() => Date.now())
  const root = path.resolve(options.root ?? defaultSupervisorRoot())
  const logger = options.logger ?? (() => undefined)
  const hashFile = options.hashFile ?? sha256File
  const pidAlive = options.pidAlive ?? defaultPidAlive
  const sleep = options.sleep ?? sleepReal
  const fetchImpl =
    options.fetchImpl ?? (typeof globalThis.fetch === 'function' ? globalThis.fetch.bind(globalThis) : undefined)
  const version = options.version?.trim()
  if (version) {
    try {
      assertSafeVersion(version)
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) }
    }
  }
  const sourceCount = [options.source.url, options.source.dmg, options.source.app].filter(Boolean).length
  if (sourceCount !== 1) {
    return { ok: false, error: '必须且只能指定 --url、--dmg 或 --app 之一' }
  }
  if (options.checksumFile && (options.source.app || options.source.url === undefined)) {
    // 校验清单也可以用于本地 DMG；只拒绝已解包 .app。
    if (options.source.app) return { ok: false, error: '校验清单不适用于已解包 .app；请使用 DMG 或 --sha256' }
  }
  if (options.requireTeamId && !options.teamId) {
    return { ok: false, error: '要求验证 TeamIdentifier 时必须提供 --team-id' }
  }

  try {
    let targetName = ''
    if (options.source.dmg) targetName = path.basename(options.source.dmg)
    else if (options.source.url) {
      try {
        targetName = safeDownloadName(decodeURIComponent(path.basename(new URL(options.source.url).pathname)))
      } catch {
        return { ok: false, error: `下载地址无效：${options.source.url}` }
      }
    } else if (options.source.app) targetName = path.basename(options.source.app)

    let expectedSha256: string | undefined
    if (options.sha256) {
      expectedSha256 = normalizeSha256(options.sha256)
    } else if (options.checksumFile) {
      const fromFile = digestFromChecksumFile(options.checksumFile, targetName)
      if (!fromFile) return { ok: false, error: `校验清单 ${options.checksumFile} 中找不到 ${targetName} 的摘要` }
      expectedSha256 = normalizeSha256(fromFile)
    }
    if ((options.source.url || options.source.dmg) && !expectedSha256) {
      return { ok: false, error: '缺少安装包 sha256：请提供 --sha256 或 --checksum-file' }
    }
    if (options.source.app && expectedSha256) {
      return { ok: false, error: '已解包 .app 无法按单文件 sha256 核验；请使用 --dmg / --url' }
    }

    let localFile: string
    if (options.source.dmg) {
      localFile = path.resolve(options.source.dmg)
      if (!fs.existsSync(localFile)) return { ok: false, error: `安装包不存在：${localFile}` }
      targetName = path.basename(localFile)
    } else if (options.source.url) {
      if (!fetchImpl) return { ok: false, error: '当前环境没有可用的 fetch（需要 Node.js 18+）' }
      const download = await downloadToFile({
        url: options.source.url,
        target: path.join(root, 'downloads', targetName),
        expectedSha256: expectedSha256!,
        fetchImpl,
        hashFile,
        logger,
        clock
      })
      localFile = download.file
    } else {
      localFile = path.resolve(options.source.app!)
      if (!fs.existsSync(localFile)) return { ok: false, error: `应用不存在：${localFile}` }
    }

    // 候选 id 必须只由可信的版本与摘要决定；已解包 .app 用路径摘要生成命名空间。
    let slotId: string
    if (options.source.app) {
      if (!version) return { ok: false, error: '使用 --app 时必须提供 --version' }
      slotId = localSlotId(version, localFile)
    } else {
      if (!expectedSha256) return { ok: false, error: '缺少 sha256，无法生成版本槽' }
      if (!version) return { ok: false, error: '必须提供 --version' }
      slotId = slotIdFor(version, expectedSha256)
    }

    const slotDir = path.join(root, 'versions', slotId)
    const slotApp = path.join(slotDir, APP_BUNDLE_NAME)
    const state = readKernelState(root)
    if (state?.slots?.[slotId]?.kind === 'quarantined' || state?.slots?.[slotId]?.status === 'quarantined') {
      return { ok: false, slotId, error: '该版本槽已被监督者隔离，拒绝重新激活' }
    }
    if (state?.current === slotId) {
      return {
        ok: true,
        slotId,
        version,
        alreadyActive: true,
        outcome: 'not-requested',
        message: `版本 ${version} 已经是监督者记录中的当前版本，无需重复安装`
      }
    }
    if (state?.stable === slotId) {
      return {
        ok: false,
        slotId,
        error: '该版本槽是上一稳定版本，不能作为新候选激活；如需回退请由监督者状态机执行'
      }
    }

    let receipt = latestSuccessfulReceipt(root, slotId)
    if (fs.existsSync(slotDir)) {
      if (!receipt) return { ok: false, slotId, error: '版本槽目录已存在但没有安装凭据，拒绝覆盖' }
      if (receipt.path !== slotApp) return { ok: false, slotId, error: '版本槽安装凭据路径不一致，拒绝复用' }
      if (version && receipt.version !== version) {
        return { ok: false, slotId, error: `版本槽内容版本为 ${receipt.version}，与预期 ${version} 不一致` }
      }
      if (expectedSha256 && receipt.sourceSha256 !== expectedSha256) {
        return { ok: false, slotId, error: '版本槽内容摘要与本次安装包不一致' }
      }
      logger(`复用已安装的版本槽：${slotId}`)
    } else {
      const installer = new VersionSlotInstaller({
        root,
        ...(options.runner ? { runner: options.runner } : {}),
        clock,
        hashFile,
        platform: 'darwin',
        spctlPolicy: options.spctlPolicy ?? 'warn',
        ...(options.teamId ? { requireTeamId: options.teamId } : {}),
        logger
      })
      const installed = await installer.install({
        source: localFile,
        slotId,
        ...(version ? { version } : {}),
        ...(expectedSha256 ? { sha256: expectedSha256 } : {}),
        sourceType: options.source.app ? 'app' : 'dmg'
      })
      if (!installed.ok) {
        return { ok: false, slotId, error: installed.error ?? '版本槽安装失败' }
      }
      receipt = installed.receipt
      logger(`候选版本已安装到版本槽：${slotId}`)
    }
    if (!fs.existsSync(slotApp)) return { ok: false, slotId, error: '版本槽中的应用不存在' }
    if (!receipt?.codesign?.ok) return { ok: false, slotId, error: '缺少代码签名核验记录，拒绝通知监督者' }

    const now = clock()
    const request: SupervisorRequest = {
      formatVersion: SUPERVISOR_PROTOCOL_VERSION,
      id: `req-${now}-${crypto.randomBytes(4).toString('hex')}`,
      action: 'activate-candidate',
      slotId,
      version: version ?? receipt.version ?? '',
      path: slotApp,
      requestedAt: now,
      pid: process.pid
    }
    const requestDir = path.join(root, 'requests')
    ensureDir(requestDir)
    const requestFile = path.join(requestDir, `${request.id}.json`)
    atomicWriteJson(requestFile, request)
    logger(`已写入监督者候选请求：${requestFile}`)

    const lock = readLock(root)
    const supervisorRunning = Boolean(lock?.pid && Number.isInteger(lock.pid) && pidAlive(lock.pid))
    const waitMs = options.waitMs ?? DEFAULT_WAIT_MS
    const pollMs = options.pollMs ?? 150
    if (!supervisorRunning) {
      return {
        ok: true,
        slotId,
        version: version ?? receipt.version,
        requestId: request.id,
        requestFile,
        supervisorNotified: false,
        outcome: 'queued',
        message: '监督者当前未运行；候选请求已排队，监督者启动后会处理'
      }
    }
    const doneFile = path.join(root, 'requests', 'done', `${request.id}.json`)
    const deadline = Date.now() + Math.max(0, waitMs)
    for (;;) {
      const done = readJsonFile<SupervisorRequestDone>(doneFile)
      if (done?.result) {
        if (done.result.outcome === 'accepted') {
          logger(`监督者已接受候选请求：${done.result.reason ?? 'ok'}`)
          return {
            ok: true,
            slotId,
            version: version ?? receipt.version,
            requestId: request.id,
            requestFile,
            supervisorNotified: true,
            waited: true,
            outcome: 'accepted',
            ...(done.result.reason ? { message: done.result.reason } : {})
          }
        }
        return {
          ok: false,
          slotId,
          version: version ?? receipt.version,
          requestId: request.id,
          requestFile,
          supervisorNotified: true,
          waited: true,
          outcome: 'rejected',
          error: done.result.reason ?? '监督者拒绝了候选请求'
        }
      }
      if (Date.now() >= deadline) break
      await sleep(Math.min(pollMs, Math.max(0, deadline - Date.now())))
    }
    return {
      ok: true,
      slotId,
      version: version ?? receipt.version,
      requestId: request.id,
      requestFile,
      supervisorNotified: true,
      waited: true,
      outcome: 'queued',
      message: '候选请求已排队；监督者尚未确认，将在处理时切换'
    }
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) }
  }
}

export interface UpdaterCliOptions extends UpdaterOptions {
  quiet?: boolean
}

export function parseUpdaterArgs(argv: string[]): UpdaterCliOptions | { error: string; help?: boolean } {
  const source: UpdaterSource = {}
  const options: Partial<UpdaterCliOptions> = { source }
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]
    const next = (): string => {
      const value = argv[i + 1]
      if (value === undefined || value.startsWith('--')) throw new Error(`缺少参数值：${arg}`)
      i += 1
      return value
    }
    try {
      switch (arg) {
        case '--url':
          source.url = next()
          break
        case '--dmg':
          source.dmg = next()
          break
        case '--app':
          source.app = next()
          break
        case '--version':
          options.version = next()
          break
        case '--sha256':
          options.sha256 = next()
          break
        case '--checksum-file':
          options.checksumFile = next()
          break
        case '--team-id':
          options.teamId = next()
          break
        case '--require-team-id':
          options.requireTeamId = true
          break
        case '--spctl-policy': {
          const value = next()
          if (value !== 'warn' && value !== 'skip' && value !== 'require') {
            throw new Error('--spctl-policy 只能是 warn / skip / require')
          }
          options.spctlPolicy = value
          break
        }
        case '--wait-ms':
          options.waitMs = Number(next())
          break
        case '--root':
          options.root = next()
          break
        case '--quiet':
          options.quiet = true
          break
        case '--help':
        case '-h':
          return { error: '', help: true }
        default:
          throw new Error(`未知参数：${arg}`)
      }
    } catch (err) {
      return { error: err instanceof Error ? err.message : String(err) }
    }
  }
  return options as UpdaterCliOptions
}

const USAGE = `用法：
  node updater.mjs --url <https://...> --version <x.y.z> --sha256 <hex> [--team-id <TEAMID>]
  node updater.mjs --dmg <path> --version <x.y.z> --sha256 <hex> | --checksum-file <SHA256SUMS>
  node updater.mjs --app <path/to/知了.app> --version <x.y.z>
选项：
  --root <dir>               监督者根目录（默认 $ZHILIAO_SUPERVISOR_ROOT 或 ~/Library/Application Support/知了/supervisor）
  --team-id <TEAMID>         要求 Developer ID TeamIdentifier 一致（ad-hoc / 自签名将被拒绝）
  --require-team-id          要求必须验证 TeamIdentifier
  --spctl-policy <warn|skip|require>  默认 warn：执行并记录，失败仅警告
  --wait-ms <ms>             等待监督者确认候选请求的时间（默认 15000）
  --quiet                    不输出日志
`

export async function runUpdaterCli(argv: string[]): Promise<UpdaterResult> {
  const parsed = parseUpdaterArgs(argv)
  if ('error' in parsed && (parsed.error || parsed.help)) {
    if (parsed.help) {
      process.stdout.write(USAGE)
      const result: UpdaterResult = { ok: true, outcome: 'not-requested', message: 'help' }
      requestResult(result)
      return result
    }
    const result: UpdaterResult = { ok: false, error: parsed.error }
    requestResult(result)
    return result
  }
  const cli = parsed as UpdaterCliOptions
  const logger = cli.quiet ? () => undefined : (message: string) => process.stderr.write(`[zhiliao-updater] ${message}\n`)
  const result = await runUpdater({ ...cli, logger })
  if (!result.ok && result.error) process.stderr.write(`[zhiliao-updater] 失败：${result.error}\n`)
  requestResult(result)
  return result
}

function isMainModule(): boolean {
  const entry = process.argv[1]
  if (!entry) return false
  try {
    return path.resolve(entry) === fileURLToPath(import.meta.url)
  } catch {
    return false
  }
}

if (isMainModule()) {
  void runUpdaterCli(process.argv.slice(2))
    .catch((err) => {
      const result: UpdaterResult = { ok: false, error: err instanceof Error ? err.message : String(err) }
      requestResult(result)
      return result
    })
    .then((result) => {
      process.exitCode = result.ok ? 0 : 1
    })
}

// 让 parseSupervisorRequest 的类型导入在打包时不被摇树（供宿主 / 测试共享协议校验）。
export { parseSupervisorRequest }
