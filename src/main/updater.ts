import { app, shell } from 'electron'
import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { Readable } from 'node:stream'
import type { ReadableStream as WebReadableStream } from 'node:stream/web'
import type { UpdateAsset, UpdateCheckResult, UpdateDownloadResult, UpdateProgressEvent } from '../shared/update'
import { prepareSupervisorInstall, type SupervisorInstallResult } from './self/supervisor-bridge'

const DEFAULT_RELEASE_API = 'https://api.github.com/repos/eccstartup/desktop-ai/releases/latest'
const FALLBACK_RELEASE_URL = 'https://github.com/eccstartup/desktop-ai/releases/latest'
const RELEASE_TIMEOUT_MS = 15_000
const DOWNLOAD_TIMEOUT_MS = 10 * 60_000

interface GitHubAsset {
  name?: string
  size?: number
  browser_download_url?: string
  digest?: string
}

interface GitHubRelease {
  draft?: boolean
  prerelease?: boolean
  tag_name?: string
  name?: string
  body?: string
  html_url?: string
  published_at?: string
  assets?: GitHubAsset[]
}

export interface ParsedVersion {
  major: number
  minor: number
  patch: number
  prerelease: string
}

export function parseVersion(value: string): ParsedVersion | null {
  const m = String(value ?? '')
    .trim()
    .replace(/^v/i, '')
    .match(/^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?/)
  if (!m) return null
  return {
    major: Number(m[1]),
    minor: Number(m[2]),
    patch: Number(m[3]),
    prerelease: m[4] ?? ''
  }
}

/** 语义版本比较：a > b 返回正数；正式版 > 同号预发布版。 */
export function compareVersions(a: string, b: string): number {
  const pa = parseVersion(a)
  const pb = parseVersion(b)
  if (!pa && !pb) return 0
  if (!pa) return -1
  if (!pb) return 1
  for (const key of ['major', 'minor', 'patch'] as const) {
    if (pa[key] !== pb[key]) return pa[key] - pb[key]
  }
  if (pa.prerelease === pb.prerelease) return 0
  if (!pa.prerelease) return 1
  if (!pb.prerelease) return -1
  return pa.prerelease.localeCompare(pb.prerelease)
}

function releaseApiUrl(): string {
  return process.env['ZHILIAO_UPDATE_API'] || DEFAULT_RELEASE_API
}

function pickAsset(assets: GitHubAsset[] | undefined): UpdateAsset | undefined {
  const list = (assets ?? [])
    .filter((a) => a && a.name && a.browser_download_url)
    .map((a) => ({
      name: String(a.name),
      size: Number(a.size) || 0,
      url: String(a.browser_download_url),
      digest: a.digest ? String(a.digest) : undefined
    }))
  if (!list.length) return undefined
  const arch = process.arch === 'arm64' ? 'arm64' : process.arch
  const dmgArm = list.find((a) => /\.dmg$/i.test(a.name) && new RegExp(arch, 'i').test(a.name))
  const dmg = list.find((a) => /\.dmg$/i.test(a.name))
  const zipArm = list.find((a) => /\.zip$/i.test(a.name) && new RegExp(arch, 'i').test(a.name))
  const zip = list.find((a) => /\.zip$/i.test(a.name))
  return dmgArm ?? dmg ?? zipArm ?? zip ?? list[0]
}

async function fetchLatestRelease(): Promise<{ release: GitHubRelease; result: UpdateCheckResult }> {
  const currentVersion = app.getVersion()
  const apiUrl = releaseApiUrl()
  let res: Response
  try {
    res = await fetch(apiUrl, {
      headers: {
        Accept: 'application/vnd.github+json',
        'User-Agent': `zhiliao/${currentVersion}`
      },
      signal: AbortSignal.timeout(RELEASE_TIMEOUT_MS)
    })
  } catch (err) {
    return {
      release: {},
      result: {
        ok: false,
        currentVersion,
        error: `检查更新失败：${err instanceof Error ? err.message : String(err)}`
      }
    }
  }
  if (!res.ok) {
    return {
      release: {},
      result: {
        ok: false,
        currentVersion,
        error:
          res.status === 404
            ? '还没有发布版本'
            : `检查更新失败：GitHub 返回 ${res.status}`
      }
    }
  }
  let release: GitHubRelease
  try {
    release = (await res.json()) as GitHubRelease
  } catch {
    return {
      release: {},
      result: { ok: false, currentVersion, error: '检查更新失败：发布信息无法解析' }
    }
  }
  const tag = String(release.tag_name ?? release.name ?? '').trim()
  const latestVersion = tag.replace(/^v/i, '')
  // 默认通道只分发正式版。自定义更新源仍可提供测试版本。
  if (
    apiUrl === DEFAULT_RELEASE_API &&
    (release.draft || release.prerelease || !/^\d+\.\d+\.\d+$/.test(latestVersion))
  ) {
    return {
      release,
      result: { ok: false, currentVersion, error: '检查更新失败：未取得有效的稳定版' }
    }
  }
  if (!parseVersion(latestVersion)) {
    return {
      release,
      result: { ok: false, currentVersion, error: '检查更新失败：发布版本号无效' }
    }
  }
  const asset = pickAsset(release.assets)
  return {
    release,
    result: {
      ok: true,
      currentVersion,
      latestVersion,
      hasUpdate: compareVersions(latestVersion, currentVersion) > 0,
      releaseUrl: release.html_url || FALLBACK_RELEASE_URL,
      notes: release.body ?? '',
      publishedAt: release.published_at,
      ...(asset ? { asset } : {})
    }
  }
}

export async function checkForUpdates(): Promise<UpdateCheckResult> {
  return (await fetchLatestRelease()).result
}

function preferredDownloadDir(): string {
  try {
    const downloads = app.getPath('downloads')
    if (downloads && fs.existsSync(downloads)) return path.join(downloads, 'zhiliao-updates')
  } catch {
    /* 测试或受限环境没有 downloads */
  }
  return path.join(app.getPath('temp'), 'zhiliao-updates')
}

function safeAssetName(name: string): string {
  const base = path.basename(name).replace(/[^\w.\-+]/g, '_')
  return base || 'zhiliao-update.dmg'
}

function fileDigest(file: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const hash = crypto.createHash('sha256')
    const stream = fs.createReadStream(file)
    stream.on('data', (chunk) => hash.update(chunk))
    stream.on('error', reject)
    stream.on('end', () => resolve(hash.digest('hex')))
  })
}

function isAllowedDownloadUrl(raw: string): boolean {
  try {
    const url = new URL(raw)
    if (url.protocol !== 'https:') return false
    return (
      url.hostname === 'github.com' ||
      url.hostname.endsWith('.githubusercontent.com') ||
      url.hostname.endsWith('.github.com')
    )
  } catch {
    return false
  }
}

export async function downloadUpdate(
  onProgress?: (event: UpdateProgressEvent) => void
): Promise<UpdateDownloadResult> {
  const { result } = await fetchLatestRelease()
  if (!result.ok) return { ok: false, error: result.error ?? '检查更新失败' }
  if (!result.hasUpdate) {
    return { ok: false, version: result.latestVersion, error: '已经是最新版本' }
  }
  const asset = result.asset
  if (!asset) return { ok: false, version: result.latestVersion, error: '这个版本没有可下载的安装包' }
  if (!isAllowedDownloadUrl(asset.url)) {
    return { ok: false, version: result.latestVersion, error: '安装包地址不在受信任的来源' }
  }
  const dir = preferredDownloadDir()
  fs.mkdirSync(dir, { recursive: true })
  const name = safeAssetName(asset.name)
  const target = path.join(dir, name)
  const temp = `${target}.download`
  // 已经下载过且大小一致就直接复用
  if (fs.existsSync(target) && (!asset.size || fs.statSync(target).size === asset.size)) {
    onProgress?.({ phase: 'done', name, received: asset.size, total: asset.size, percent: 100 })
    rememberDownloadedUpdate({
      path: target,
      name,
      size: fs.statSync(target).size,
      version: result.latestVersion,
      ...(asset.digest ? { digest: asset.digest } : {})
    })
    return { ok: true, path: target, name, size: fs.statSync(target).size, version: result.latestVersion }
  }

  let res: Response
  try {
    res = await fetch(asset.url, {
      headers: { 'User-Agent': `zhiliao/${result.currentVersion}` },
      signal: AbortSignal.timeout(DOWNLOAD_TIMEOUT_MS),
      redirect: 'follow'
    })
  } catch (err) {
    return {
      ok: false,
      version: result.latestVersion,
      error: `下载失败：${err instanceof Error ? err.message : String(err)}`
    }
  }
  if (!res.ok || !res.body) {
    return { ok: false, version: result.latestVersion, error: `下载失败：HTTP ${res.status}` }
  }
  const total = Number(res.headers.get('content-length')) || asset.size || 0
  const hash = crypto.createHash('sha256')
  let received = 0
  let lastSent = 0
  try {
    const nodeStream = Readable.fromWeb(res.body as unknown as WebReadableStream<Uint8Array>)
    const out = fs.createWriteStream(temp)
    await new Promise<void>((resolve, reject) => {
      const fail = (err: unknown): void => {
        out.destroy()
        reject(err)
      }
      nodeStream.on('data', (chunk: Buffer) => {
        received += chunk.length
        hash.update(chunk)
        const now = Date.now()
        if (now - lastSent > 120 || (total && received >= total)) {
          lastSent = now
          onProgress?.({
            phase: 'download',
            name,
            received,
            total,
            percent: total ? Math.min(100, Math.round((received / total) * 100)) : undefined
          })
        }
      })
      nodeStream.on('error', fail)
      out.on('error', fail)
      out.on('finish', () => resolve())
      nodeStream.pipe(out)
    })
    if (total && received !== total) {
      throw new Error(`安装包不完整（${received}/${total} 字节）`)
    }
    if (asset.digest) {
      onProgress?.({ phase: 'verify', name, received, total, percent: 100 })
      const expected = asset.digest.replace(/^sha256:/i, '').toLowerCase()
      const actual = hash.digest('hex').toLowerCase()
      if (expected.length === 64 && expected !== actual) {
        throw new Error('安装包校验失败，文件可能损坏，请重试')
      }
    }
    fs.renameSync(temp, target)
  } catch (err) {
    try {
      if (fs.existsSync(temp)) fs.rmSync(temp, { force: true })
    } catch {
      /* ignore */
    }
    const message = err instanceof Error ? err.message : String(err)
    onProgress?.({ phase: 'error', name, error: message })
    return { ok: false, version: result.latestVersion, error: `下载失败：${message}` }
  }
  onProgress?.({ phase: 'done', name, received, total, percent: 100 })
  rememberDownloadedUpdate({
    path: target,
    name,
    size: fs.statSync(target).size,
    version: result.latestVersion,
    ...(asset.digest ? { digest: asset.digest } : {})
  })
  return {
    ok: true,
    path: target,
    name,
    size: fs.statSync(target).size,
    version: result.latestVersion
  }
}

interface PendingUpdateInfo {
  path: string
  name?: string
  size?: number
  version?: string
  /** GitHub Release 提供的 `sha256:<hex>`（若存在）；交给独立更新器复核。 */
  digest?: string
  downloadedAt: number
}

function pendingUpdateFile(): string {
  return path.join(preferredDownloadDir(), '.zhiliao-update.json')
}

function rememberDownloadedUpdate(info: Omit<PendingUpdateInfo, 'downloadedAt'>): void {
  try {
    fs.writeFileSync(
      pendingUpdateFile(),
      JSON.stringify({ ...info, downloadedAt: Date.now() }, null, 2),
      { encoding: 'utf8', mode: 0o600 }
    )
  } catch {
    /* 标记只用于更新交接，写失败不影响下载结果 */
  }
}

/** 最近下载并等待安装的更新包；用于更新交接时记录候选版本。 */
export function latestDownloadedUpdate():
  | { path: string; version?: string; name?: string; digest?: string }
  | undefined {
  try {
    const raw = JSON.parse(fs.readFileSync(pendingUpdateFile(), 'utf8')) as Partial<PendingUpdateInfo>
    if (raw?.path && fs.existsSync(raw.path)) {
      return {
        path: raw.path,
        ...(typeof raw.version === 'string' ? { version: raw.version } : {}),
        ...(typeof raw.name === 'string' ? { name: raw.name } : {}),
        ...(typeof raw.digest === 'string' ? { digest: raw.digest } : {})
      }
    }
  } catch {
    /* 没有标记时回退到目录里最新的安装包 */
  }
  const dir = preferredDownloadDir()
  if (!fs.existsSync(dir)) return undefined
  const files = fs
    .readdirSync(dir)
    .filter((f) => /\.(dmg|zip)$/i.test(f) && !f.endsWith('.download'))
    .map((f) => path.join(dir, f))
    .sort((a, b) => fs.statSync(b).mtimeMs - fs.statSync(a).mtimeMs)
  const latest = files[0]
  if (!latest) return undefined
  const match = path.basename(latest).match(/(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?)/)
  return { path: latest, ...(match ? { version: match[1] } : {}) }
}

/** 打开已下载的安装包（DMG 会挂载到 Finder；把知了拖进「应用程序」覆盖后重启）。 */
export function openDownloadedUpdate(filePath: string): { ok: boolean; error?: string } {
  if (!filePath || !fs.existsSync(filePath)) return { ok: false, error: '安装包不存在，请重新下载' }
  const resolved = path.resolve(filePath)
  const dir = path.resolve(preferredDownloadDir())
  if (!resolved.startsWith(`${dir}${path.sep}`)) return { ok: false, error: '拒绝打开下载目录以外的文件' }
  void shell.openPath(resolved)
  return { ok: true }
}

/** 供测试使用：把安装包打开行为替换为可观测的无副作用实现。 */
export async function openLatestDownloadedUpdate(): Promise<{ ok: boolean; path?: string; error?: string }> {
  const latest = latestDownloadedUpdate()
  if (!latest) return { ok: false, error: '还没有下载安装包' }
  const res = openDownloadedUpdate(latest.path)
  return res.ok ? { ok: true, path: latest.path } : { ok: false, error: res.error }
}

export async function sha256File(file: string): Promise<string> {
  return fileDigest(file)
}

/**
 * 把已下载且校验过的安装包优先交给监督者 / 独立更新器安装到新版本槽。
 *
 * - 仅 macOS 且监督者已安装时 delegated=true；若缺少监督者 / 构建产物或平台不支持，
 *   返回 delegated=false 并记录原因，调用方应继续使用 openLatestDownloadedUpdate
 *   的原有“打开安装包”流程。
 * - 已经委托后若独立更新器失败，返回 ok=false（不再回退到打开 DMG，避免混淆），
 *   调用方应把 error 反馈给用户。
 */
export async function installUpdateViaSupervisor(
  dmgPath: string,
  version: string,
  digest?: string
): Promise<SupervisorInstallResult> {
  const result = await prepareSupervisorInstall(dmgPath, version, digest, {
    logger: (message) => console.warn(`[知了] 监督者安装：${message}`)
  })
  if (!result.delegated) {
    console.warn(
      `[知了] 监督者 / 独立更新器不可用，回退到打开安装包流程：${result.reason ?? result.error ?? '未知原因'}`
    )
  } else if (!result.ok) {
    console.warn(`[知了] 独立更新器委托失败：${result.error ?? '未知错误'}`)
  }
  return result
}
