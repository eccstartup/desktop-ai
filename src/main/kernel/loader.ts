/**
 * 稳定宿主的内核加载器。
 *
 * 桌面主进程的稳定代码把 vendor/zhiliao-core 的导入外部化为
 * `zhiliao-kernel/<模块>`；这里在入口模块加载前安装解析钩子，按
 * userData/kernel/state.json 选择已验证的版本槽，并让 Node 的
 * require(esm) 直接加载该槽的 ESM 产物。版本切换只换 userData 中的槽，
 * 不重建也不覆盖 Electron 应用二进制。
 */

import fs from 'node:fs'
import path from 'node:path'
import Module from 'node:module'
import { app } from 'electron'
import {
  chooseKernelSlot,
  failKernelCandidate,
  failKernelVersion,
  type KernelSelection
} from '../../../vendor/zhiliao-core/src/self/kernel-update'

const KERNEL_REQUEST_PREFIX = 'zhiliao-kernel/'
const RESOLVE_MARK = '__zhiliaoKernelResolveFilename__'

let selectionCache: KernelSelection | undefined
let resolverInstalled = false

function appPathSafe(): string {
  try {
    return app.getAppPath()
  } catch {
    return process.cwd()
  }
}

function resourcesRoot(): string {
  const fromEnv = process.env['ZHILIAO_KERNEL_ROOT']
  if (fromEnv && fromEnv.trim()) return path.resolve(fromEnv.trim())
  try {
    const userData = app.getPath('userData')
    if (userData) return path.join(userData, 'kernel')
  } catch {
    /* 测试或受限环境 */
  }
  return path.join(process.env['HOME'] ?? process.cwd(), 'Library', 'Application Support', '知了', 'kernel')
}

export function kernelRootDir(): string {
  return resourcesRoot()
}

/** 随应用附加的内核资源目录（默认 bundle、源码、测试与工具链）。 */
export function kernelResourcesDir(): string {
  const override = process.env['ZHILIAO_KERNEL_RESOURCES']
  if (override && override.trim()) return path.resolve(override.trim())
  if (process.env['ZHILIAO_KERNEL_ROOT']) {
    const root = path.resolve(process.env['ZHILIAO_KERNEL_ROOT'])
    const sibling = path.join(root, 'resources')
    if (fs.existsSync(sibling)) return sibling
  }
  const dev = path.join(appPathSafe(), 'out', 'kernel')
  if (fs.existsSync(dev)) return dev
  try {
    const resources = (process as unknown as { resourcesPath?: string }).resourcesPath
    if (resources) return path.join(resources, 'kernel')
  } catch {
    /* ignore */
  }
  return dev
}

/** 默认内核 bundle 所在目录（其下包含 dist/ 与 manifest.json）。 */
export function defaultKernelDir(): string {
  const override = process.env['ZHILIAO_KERNEL_DEFAULT']
  if (override && override.trim()) return path.resolve(override.trim())
  const packaged = path.join(kernelResourcesDir(), 'default')
  if (fs.existsSync(path.join(packaged, 'dist', 'index.js'))) return packaged
  // 开发环境还没运行 build-kernel 时，退回内核仓库已构建的 dist（不依赖外网）。
  const devDist = path.join(appPathSafe(), 'vendor', 'zhiliao-core')
  if (fs.existsSync(path.join(devDist, 'dist', 'index.js'))) return devDist
  return packaged
}

/** 用户区可写内核源码副本；模型通过受限工具修改它，而不是开发仓库。 */
export function kernelSourceDir(): string {
  return path.join(kernelRootDir(), 'source')
}

export function kernelToolchainDir(): string {
  return path.join(kernelResourcesDir(), 'toolchain')
}

export function kernelBuilderPath(): string {
  return path.join(kernelResourcesDir(), 'builder.mjs')
}

export function kernelTestsDir(): string {
  return path.join(kernelResourcesDir(), 'tests')
}

function resolveSelection(): KernelSelection {
  if (selectionCache) return selectionCache
  selectionCache = chooseKernelSlot(kernelRootDir(), defaultKernelDir())
  return selectionCache
}

export function currentKernelSelection(): KernelSelection {
  return resolveSelection()
}

export function currentKernelSelectionId(): string {
  return resolveSelection().id
}

function pathInside(base: string, target: string): boolean {
  const root = path.resolve(base)
  const absolute = path.resolve(target)
  return absolute === root || absolute.startsWith(root + path.sep)
}

function resolveKernelRequest(request: string): string | undefined {
  if (!request.startsWith(KERNEL_REQUEST_PREFIX)) return undefined
  const selection = resolveSelection()
  const subpath = request.slice(KERNEL_REQUEST_PREFIX.length)
  if (!subpath || subpath.includes('\0') || path.isAbsolute(subpath)) return undefined
  const normalized = path.posix.normalize(subpath.replace(/\\/g, '/'))
  if (normalized.startsWith('../') || normalized === '..') return undefined
  const distDir = path.join(selection.dir, 'dist')
  const base = path.join(distDir, normalized)
  const candidates = [base]
  if (!base.endsWith('.js')) candidates.push(`${base}.js`)
  candidates.push(path.join(base, 'index.js'))
  for (const candidate of candidates) {
    if (!pathInside(distDir, candidate)) continue
    try {
      if (fs.statSync(candidate).isFile()) return candidate
    } catch {
      /* 继续尝试下一个 */
    }
  }
  return undefined
}

/** 安装 require 解析钩子；必须在任何宿主模块导入 zhiliao-kernel/* 之前调用。 */
export function installKernelResolver(): void {
  if (resolverInstalled) return
  const moduleAny = Module as unknown as Record<string, unknown>
  if (moduleAny[RESOLVE_MARK]) {
    resolverInstalled = true
    return
  }
  const moduleWithResolve = Module as unknown as {
    _resolveFilename: (
      request: string,
      parent: NodeModule | undefined,
      isMain: boolean,
      options: unknown
    ) => string
  }
  const original = moduleWithResolve._resolveFilename as unknown as (
    request: string,
    parent: NodeModule | undefined,
    isMain: boolean,
    options: unknown
  ) => string
  const patched = function resolveKernel(
    this: unknown,
    request: string,
    parent: NodeModule | undefined,
    isMain: boolean,
    options: unknown
  ): string {
    if (typeof request === 'string' && request === 'zhiliao-kernel') {
      const index = resolveKernelRequest(`${KERNEL_REQUEST_PREFIX}index.js`)
      if (index) return index
    }
    if (typeof request === 'string' && request.startsWith(KERNEL_REQUEST_PREFIX)) {
      const resolved = resolveKernelRequest(request)
      if (resolved) return resolved
      throw new Error(`找不到内核模块 ${request}（当前版本槽 ${resolveSelection().id}）`)
    }
    return original.call(this, request, parent, isMain, options)
  }
  ;(Module as unknown as { _resolveFilename: typeof patched })._resolveFilename = patched
  moduleAny[RESOLVE_MARK] = true
  resolverInstalled = true
}

/**
 * 在导入宿主入口模块之前预加载所选内核 bundle：
 * - 清单 / 哈希 / 签名由 chooseKernelSlot 校验；
 * - 这里实际 require 入口并运行内核最小自检；失败则标记该槽并回退稳定版本；
 * - 返回最终选中的版本槽。所有内核版本本身都失败时抛错，让宿主明确停止。
 */
export function preflightKernel(): KernelSelection {
  installKernelResolver()
  const root = kernelRootDir()
  let lastError = ''
  let rolledBackFrom: string | undefined
  let rollbackReason: string | undefined
  for (let attempt = 0; attempt < 5; attempt++) {
    const selection = resolveSelection()
    const entry = path.join(selection.dir, 'dist', 'index.js')
    try {
      if (!fs.existsSync(entry)) throw new Error(`缺少内核入口：${entry}`)
      const loaded = requireKernelEntry(entry) as { runKernelSelfCheck?: () => { ok: boolean; checks?: Array<{ name: string; ok: boolean }> } }
      if (typeof loaded.runKernelSelfCheck === 'function') {
        const selfCheck = loaded.runKernelSelfCheck()
        if (!selfCheck.ok) {
          const failed = selfCheck.checks?.filter((item) => !item.ok).map((item) => item.name) ?? []
          throw new Error(`内核自检失败：${failed.join('、') || '未知项'}`)
        }
      }
      if (rolledBackFrom && selectionCache && !selectionCache.rolledBackFrom) {
        selectionCache = {
          ...selectionCache,
          rolledBackFrom,
          ...(rollbackReason ? { rollbackReason } : {})
        }
      }
      return selectionCache ?? selection
    } catch (err) {
      lastError = err instanceof Error ? err.message : String(err)
      if (selection.trial && !selection.bundled) {
        rolledBackFrom = selection.id
        rollbackReason = `候选内核 ${selection.id} 启动加载失败：${lastError}`
        failKernelCandidate(root, selection.id, rollbackReason)
      } else if (!selection.bundled) {
        rolledBackFrom = selection.id
        rollbackReason = `内核 ${selection.id} 启动加载失败：${lastError}`
        failKernelVersion(root, selection.id, rollbackReason)
      } else {
        throw new Error(`默认内核启动失败：${lastError}`)
      }
      selectionCache = undefined
    }
  }
  throw new Error(`内核版本槽反复加载失败：${lastError}`)
}

function requireKernelEntry(entry: string): unknown {
  // 构建产物为 CommonJS；Node 22+ 支持同步 require ESM bundle（无顶层 await）。
  const localRequire = Module.createRequire(path.join(path.dirname(entry), 'package.json'))
  return localRequire(entry)
}
