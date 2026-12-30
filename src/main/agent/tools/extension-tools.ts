/**
 * 可执行扩展的对话管理工具：让知了在桌面对话 / 代码任务里查看、编写、安装、
 * 启用、停用与卸载自己使用的扩展。
 *
 * 权限边界：
 * - 只操作当前身份的扩展；不暴露跨身份修改入口；
 * - 安装 / 编写会再次请求用户确认；授权仍由扩展运行时按预授权范围判断，
 *   缺权限 / 凭据时停在等待授权，不自动批准新增权限；
 * - 卸载默认保留扩展自己的数据，不触碰用户工作区；
 * - 只在桌面 chat / code 任务注册，不从 IM、自动化、关注任务或对等消息开放。
 */

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import type { ToolRegistry, ToolContext } from './registry'
import {
  activateDesktopExtension,
  desktopExtensionSummaries,
  disableDesktopExtension,
  ensureDesktopExtensions,
  installDesktopExtension,
  previewDesktopExtension,
  uninstallDesktopExtension
} from '../../extensions/service'
import { growDesktopExtension } from '../../extensions/growth'

export const EXTENSION_TOOL_NAMES = [
  'list_extensions',
  'preview_extension',
  'install_extension',
  'enable_extension',
  'disable_extension',
  'uninstall_extension',
  'grow_extension'
] as const

const MAX_EXTENSION_OUTPUT = 8000

function agentIdOf(ctx: ToolContext): string | undefined {
  return typeof ctx.agentId === 'string' && ctx.agentId.trim() ? ctx.agentId : undefined
}

function resolveLocalDirectory(
  input: string,
  baseDir?: string
): { ok: true; path: string } | { ok: false; error: string } {
  const raw = typeof input === 'string' ? input.trim() : ''
  if (!raw) return { ok: false, error: '请提供扩展目录的本地路径。' }
  let local = raw
  if (/^file:\/\//i.test(raw)) {
    try {
      local = fileURLToPath(raw)
    } catch {
      return { ok: false, error: 'file:// 地址无法解析成有效的本地路径。' }
    }
  } else if (/^[a-z][a-z\d+.-]*:\/\//i.test(raw)) {
    return {
      ok: false,
      error: '这里只接受本机目录，不接受网址；请先把扩展下载到本机目录。'
    }
  }
  if (local === '~') local = os.homedir()
  else if (local.startsWith('~/') || local.startsWith(`~${path.sep}`)) {
    local = path.join(os.homedir(), local.slice(2))
  }
  const absolute = path.isAbsolute(local)
    ? local
    : path.resolve(baseDir || process.cwd(), local)
  try {
    const real = fs.realpathSync(absolute)
    if (!fs.statSync(real).isDirectory()) {
      return { ok: false, error: '这个路径不是目录；请给我扩展目录，而不是某个文件。' }
    }
    return { ok: true, path: real }
  } catch {
    return { ok: false, error: '找不到这个本地目录，或者它不可读。' }
  }
}

async function notifyExtensionsChanged(reason: string): Promise<void> {
  try {
    const [{ emitAll }, { agentRuntime }] = await Promise.all([
      import('../../windows'),
      import('../runtime')
    ])
    emitAll({ type: 'extensions:changed' })
    emitAll({ type: 'capability:changed' })
    agentRuntime.notifyCapabilityChanged(reason)
  } catch {
    /* 无窗口 / 测试宿主不需要广播 */
  }
}

function summarizeExtension(item: ReturnType<typeof desktopExtensionSummaries>[number]): Record<string, unknown> {
  return {
    id: item.id,
    name: item.name,
    version: item.activeVersion ?? item.version,
    enabled: item.enabled,
    status: item.status,
    health: item.health,
    ...(item.healthReason ? { healthReason: item.healthReason } : {}),
    tools: item.tools,
    requires: item.requires,
    missingPermissions: item.missingPermissions,
    missingCredentials: item.credentials.filter((credential) => !credential.configured).map((credential) => credential.name),
    signature: item.signature?.status,
    updatePolicy: item.updatePolicy,
    ...(item.updateAvailable ? { updateAvailable: item.updateAvailable } : {})
  }
}

export function registerExtensionTools(registry: ToolRegistry): void {
  registry.register(
    {
      name: 'list_extensions',
      title: '查看可执行扩展',
      description:
        '列出当前身份的可执行扩展：id、名称、版本、是否启用 / 运行状态、工具、所需权限与缺失权限 / 凭据、签名与更新策略。用户说“卸载某个插件”“看看装了哪些插件”时先调用它确认 id。',
      inputSchema: { type: 'object', properties: {}, required: [] },
      source: 'builtin',
      risk: 'safe',
      maxOutputChars: MAX_EXTENSION_OUTPUT
    },
    async (_args, ctx) => {
      const agentId = agentIdOf(ctx)
      await ensureDesktopExtensions(agentId)
      const list = desktopExtensionSummaries(agentId).map(summarizeExtension)
      return {
        ok: true,
        content: list.length
          ? JSON.stringify(list, null, 2)
          : '当前身份还没有安装可执行扩展。可以用 grow_extension 让它自己编写并安装一个，或用 preview_extension / install_extension 安装已有的本地扩展。'
      }
    }
  )

  registry.register(
    {
      name: 'preview_extension',
      title: '预览可执行扩展',
      description:
        '只读预览一个本地可执行扩展目录：清单、工具、所需权限与凭据、验证用例、发布签名校验和警告；不安装、不运行。安装前先调用它。',
      inputSchema: {
        type: 'object',
        properties: {
          sourcePath: { type: 'string', description: '扩展源码所在的本机目录（绝对路径、相对当前工作区或 ~/ 开头）' }
        },
        required: ['sourcePath']
      },
      source: 'builtin',
      risk: 'safe',
      maxOutputChars: MAX_EXTENSION_OUTPUT
    },
    async (args, ctx) => {
      const resolved = resolveLocalDirectory(String(args['sourcePath'] ?? ''), ctx.workspaceRoot)
      if (!resolved.ok) return { ok: false, content: '', error: resolved.error }
      const preview = previewDesktopExtension(resolved.path)
      return {
        ok: preview.ok,
        content: JSON.stringify({ ...preview, sourcePath: resolved.path }, null, 2),
        ...(preview.ok ? {} : { error: preview.errors.join('；') || '扩展预览失败' })
      }
    }
  )

  registry.register(
    {
      name: 'install_extension',
      title: '安装可执行扩展',
      description:
        '把一个本地可执行扩展目录安装到当前身份。安装前应先 preview_extension；默认在宿主预授权范围内启用，缺权限 / 凭据时停在等待授权而不是自动授予。安装会请求用户确认。',
      inputSchema: {
        type: 'object',
        properties: {
          sourcePath: { type: 'string', description: '扩展源码所在的本机目录' },
          activate: {
            type: 'boolean',
            description: '是否在安装后尝试启用（默认 true；仍受预授权与权限确认约束）'
          }
        },
        required: ['sourcePath']
      },
      source: 'builtin',
      risk: 'exec',
      confirm: 'always',
      timeoutMs: 300_000,
      maxOutputChars: MAX_EXTENSION_OUTPUT
    },
    async (args, ctx) => {
      const resolved = resolveLocalDirectory(String(args['sourcePath'] ?? ''), ctx.workspaceRoot)
      if (!resolved.ok) return { ok: false, content: '', error: resolved.error }
      const agentId = agentIdOf(ctx)
      const result = await installDesktopExtension(agentId, resolved.path, {
        activate: args['activate'] !== false
      })
      if (!result.ok) {
        return {
          ok: false,
          content: JSON.stringify(result, null, 2),
          error: result.errors.join('；') || `扩展安装失败（${result.stage}）`
        }
      }
      try {
        const { reconcileDesktopGrowth } = await import('../../extensions/growth')
        await reconcileDesktopGrowth(agentId, result.id)
      } catch {
        /* 演化结算失败不影响安装结果 */
      }
      await notifyExtensionsChanged('extension-installed')
      // 桌面策略默认 autoActivate=false：安装完成后主动按同一权限策略尝试启用；
      // 缺权限 / 凭据仍会停在等待授权，不自动批准。用户说“安装上去”通常也期望可用。
      let activation = result.activation
      if (args['activate'] !== false && !result.activated) {
        activation = await activateDesktopExtension(agentId, result.id, { approve: false })
      }
      const activated = activation?.ok === true
      const missing =
        activation && !activation.ok && 'missing' in activation ? activation.missing : undefined
      return {
        ok: true,
        content: JSON.stringify(
          {
            installed: true,
            extensionId: result.id,
            version: result.version,
            activated,
            warnings: result.warnings,
            ...(missing?.length
              ? {
                  pendingApproval: true,
                  missingPermissions: missing,
                  note: '扩展已安装但缺少权限，尚未启用；需要用户在设置里批准权限。'
                }
              : activation && !activation.ok
                ? {
                    pendingApproval: true,
                    activationReason: activation.reason,
                    note: '扩展已安装但尚未启用；请先处理上面的原因。'
                  }
              : {}),
            ...(activated
              ? { note: '已在预授权范围内启用；之后的新任务可以使用它的工具。' }
              : { note: '扩展尚未启用；不要声称已经可用。' })
          },
          null,
          2
        )
      }
    }
  )

  registry.register(
    {
      name: 'enable_extension',
      title: '启用可执行扩展',
      description:
        '尝试启用一个已安装的可执行扩展。不会自动批准新增权限或凭据；缺少时返回等待授权。启用会请求用户确认。',
      inputSchema: {
        type: 'object',
        properties: { extensionId: { type: 'string', description: '扩展 id，先用 list_extensions 查看' } },
        required: ['extensionId']
      },
      source: 'builtin',
      risk: 'exec',
      confirm: 'always',
      timeoutMs: 120_000,
      maxOutputChars: MAX_EXTENSION_OUTPUT
    },
    async (args, ctx) => {
      const id = String(args['extensionId'] ?? '').trim()
      if (!id) return { ok: false, content: '', error: '需要 extensionId' }
      const agentId = agentIdOf(ctx)
      const result = await activateDesktopExtension(agentId, id, { approve: false })
      if (!result.ok) {
        return {
          ok: false,
          content: JSON.stringify(result, null, 2),
          error: result.reason
        }
      }
      try {
        const { reconcileDesktopGrowth } = await import('../../extensions/growth')
        await reconcileDesktopGrowth(agentId, result.record.id)
      } catch {
        /* 演化结算失败不影响启用结果 */
      }
      await notifyExtensionsChanged('extension-enabled')
      return {
        ok: true,
        content: `已启用扩展 ${result.record.id}（${result.record.activeVersion ?? '当前版本'}）。`
      }
    }
  )

  registry.register(
    {
      name: 'disable_extension',
      title: '停用可执行扩展',
      description: '停用一个已启用的可执行扩展；不删除安装文件和用户数据，之后可以再次启用。',
      inputSchema: {
        type: 'object',
        properties: { extensionId: { type: 'string', description: '扩展 id，先用 list_extensions 查看' } },
        required: ['extensionId']
      },
      source: 'builtin',
      risk: 'write',
      maxOutputChars: 3000
    },
    async (args, ctx) => {
      const id = String(args['extensionId'] ?? '').trim()
      if (!id) return { ok: false, content: '', error: '需要 extensionId' }
      const result = await disableDesktopExtension(agentIdOf(ctx), id)
      if (!result.ok) return { ok: false, content: '', error: result.reason ?? '停用失败' }
      await notifyExtensionsChanged('extension-disabled')
      return { ok: true, content: `已停用扩展 ${id}。` }
    }
  )

  registry.register(
    {
      name: 'uninstall_extension',
      title: '卸载可执行扩展',
      description:
        '卸载一个已安装的可执行扩展，停止它的子进程并删除受管安装文件。默认保留扩展自己的数据目录；卸载会请求用户确认。',
      inputSchema: {
        type: 'object',
        properties: {
          extensionId: { type: 'string', description: '扩展 id，先用 list_extensions 查看' },
          purgeData: {
            type: 'boolean',
            description: '是否同时删除该扩展自己的数据目录（默认 false，保留数据）'
          }
        },
        required: ['extensionId']
      },
      source: 'builtin',
      risk: 'exec',
      confirm: 'always',
      timeoutMs: 120_000,
      maxOutputChars: 4000
    },
    async (args, ctx) => {
      const id = String(args['extensionId'] ?? '').trim()
      if (!id) return { ok: false, content: '', error: '需要 extensionId' }
      const agentId = agentIdOf(ctx)
      const result = await uninstallDesktopExtension(agentId, id, {
        keepData: args['purgeData'] !== true
      })
      if (!result.ok) return { ok: false, content: '', error: result.reason }
      try {
        const { abandonPendingExtensionGrowth } = await import('../../extensions/growth')
        await abandonPendingExtensionGrowth(agentId, result.id)
      } catch {
        /* 演化放弃失败不影响卸载结果 */
      }
      await notifyExtensionsChanged('extension-uninstalled')
      return {
        ok: true,
        content: JSON.stringify(
          {
            uninstalled: true,
            extensionId: result.id,
            removedVersions: result.removedVersions,
            keptData: result.keptData
          },
          null,
          2
        )
      }
    }
  )

  registry.register(
    {
      name: 'grow_extension',
      title: '编写并安装扩展',
      description:
        '根据用户描述的能力目标，让知了自己编写一个可执行扩展，经过隔离验证后安装；在宿主预授权范围内自动启用，缺权限 / 凭据时停在等待授权。消耗扩展获取的独立模型预算，会请求用户确认；也可以用于“帮我做一个插件”这类请求。',
      inputSchema: {
        type: 'object',
        properties: {
          goal: { type: 'string', description: '想要获得的能力，用一两句话说明用途（例如“读取剪贴板里的表格并导出 CSV”）' }
        },
        required: ['goal']
      },
      source: 'builtin',
      risk: 'exec',
      confirm: 'always',
      timeoutMs: 600_000,
      maxOutputChars: MAX_EXTENSION_OUTPUT
    },
    async (args, ctx) => {
      const goal = String(args['goal'] ?? '').trim()
      if (!goal) return { ok: false, content: '', error: '需要 goal 描述想要的能力' }
      const agentId = agentIdOf(ctx)
      const result = await growDesktopExtension(agentId, { goal, source: 'manual' })
      if (result.ok) {
        return {
          ok: true,
          content: JSON.stringify(
            {
              ...result,
              note: `扩展 ${result.extensionId ?? ''} 已安装并在预授权范围内启用。`
            },
            null,
            2
          )
        }
      }
      const statusText =
        result.status === 'needs-approval'
          ? '扩展已编写并安装，但缺少权限 / 凭据，停在等待授权；请用户在设置里批准后再启用。'
          : '扩展没有成功获得；以下为真实原因。'
      return {
        ok: false,
        content: JSON.stringify({ ...result, note: statusText }, null, 2),
        error: result.reason ?? result.errors?.join('；') ?? statusText
      }
    }
  )
}
