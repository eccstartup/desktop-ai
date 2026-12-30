/**
 * 内核自更新工具：让知了在对话 / 代码模式里修改随应用携带的内核源码，
 * 用应用自身的离线工具链编译、跑内核测试、本地签名，再受控重启到新版本槽。
 *
 * 权限边界：
 * - 只能访问 userData/kernel/source 内的内核源码副本，不触碰开发仓库；
 * - 构建器 / 测试 / 编译器 / 签名钥匙都由宿主固定，模型不能追加命令或参数；
 * - 激活只会登记候选并重启，观察期 / 失败回滚由稳定引导与监督者负责；
 * - 这些工具只在桌面 chat / code 任务中暴露，不从 IM、自动化或对等消息开放。
 */

import type { ToolRegistry } from './registry'
import { kernelManager } from '../../kernel/manager'

export const KERNEL_TOOL_NAMES = [
  'kernel_status',
  'kernel_list',
  'kernel_read',
  'kernel_write',
  'kernel_build',
  'kernel_activate',
  'kernel_rollback',
  'kernel_restart'
] as const

const MAX_SOURCE_OUTPUT = 20_000

function clip(text: string, max = MAX_SOURCE_OUTPUT): string {
  return text.length > max ? `${text.slice(0, max)}\n...（已截断，完整长度 ${text.length}）` : text
}

export function registerKernelTools(registry: ToolRegistry): void {
  registry.register(
    {
      name: 'kernel_status',
      title: '查看内核版本',
      description:
        '查看知了内核版本槽：当前运行 / 上一稳定 / 候选版本、构建与测试结果、最近回滚原因、受管内核源码路径和离线工具链状态。',
      inputSchema: { type: 'object', properties: {}, required: [] },
      source: 'builtin',
      risk: 'safe',
      maxOutputChars: 8000
    },
    async () => {
      const status = kernelManager().status()
      const summary = {
        ...status,
        slots: status.slots.slice(0, 12)
      }
      return { ok: true, content: JSON.stringify(summary, null, 2) }
    }
  )

  registry.register(
    {
      name: 'kernel_list',
      title: '列出内核源码',
      description: '列出随应用携带、可自更新的内核源码副本中的文件（相对路径）。',
      inputSchema: {
        type: 'object',
        properties: { prefix: { type: 'string', description: '只列出此前缀下的文件（可选）' } },
        required: []
      },
      source: 'builtin',
      risk: 'safe',
      maxOutputChars: 6000
    },
    async (args) => {
      const prefix = typeof args['prefix'] === 'string' ? args['prefix'].replace(/\\/g, '/') : ''
      const files = kernelManager()
        .listSourceFiles()
        .filter((file) => !prefix || file.startsWith(prefix))
      return {
        ok: true,
        content: files.length
          ? files.join('\n')
          : '没有匹配的内核源码文件（可先调用 kernel_status 查看 sourcePath）'
      }
    }
  )

  registry.register(
    {
      name: 'kernel_read',
      title: '读取内核源码',
      description: '读取受管内核源码副本中的单个 .ts / .tsx / .json / .md 文件。',
      inputSchema: {
        type: 'object',
        properties: {
          path: { type: 'string', description: '相对内核源码根目录的路径，如 self/reflection.ts' }
        },
        required: ['path']
      },
      source: 'builtin',
      risk: 'safe',
      maxOutputChars: 20000
    },
    async (args) => {
      const relative = typeof args['path'] === 'string' ? args['path'] : ''
      const result = kernelManager().readSourceFile(relative)
      if (!result.ok) return { ok: false, content: '', error: result.error ?? '读取失败' }
      return { ok: true, content: clip(result.content ?? '') }
    }
  )

  registry.register(
    {
      name: 'kernel_write',
      title: '修改内核源码',
      description:
        '创建或覆盖受管内核源码副本中的单个内核源文件。只允许 .ts / .tsx / .json / .md，路径必须在内核源码根目录内。修改后应调用 kernel_build 编译并运行内核测试。',
      inputSchema: {
        type: 'object',
        properties: {
          path: { type: 'string', description: '相对内核源码根目录的路径' },
          content: { type: 'string', description: '完整的文件内容' }
        },
        required: ['path', 'content']
      },
      source: 'builtin',
      risk: 'write',
      maxOutputChars: 3000
    },
    async (args) => {
      const relative = typeof args['path'] === 'string' ? args['path'] : ''
      const content = typeof args['content'] === 'string' ? args['content'] : ''
      const result = kernelManager().writeSourceFile(relative, content)
      if (!result.ok) return { ok: false, content: '', error: result.error ?? '写入失败' }
      return {
        ok: true,
        content: `已写入 ${relative}（${Buffer.byteLength(content, 'utf8')} 字节）。下一步调用 kernel_build 验证；不要直接修改安装包或签名 / 权限边界。`
      }
    }
  )

  registry.register(
    {
      name: 'kernel_build',
      title: '构建并验证内核',
      description:
        '用应用自带的离线工具链编译受管内核源码、运行内核全部测试、校验产出并做本地签名，生成不可变内核版本槽。不会重启，也不会替换当前运行版本。',
      inputSchema: { type: 'object', properties: {}, required: [] },
      source: 'builtin',
      risk: 'exec',
      timeoutMs: 360_000,
      maxOutputChars: 12000
    },
    async () => {
      const result = await kernelManager().build()
      if (!result.ok) {
        return {
          ok: false,
          content: JSON.stringify(result, null, 2),
          error: result.reason ?? `内核构建失败（${result.stage}）`
        }
      }
      return {
        ok: true,
        content: `${JSON.stringify(result, null, 2)}\n\n构建与验证通过，版本槽 ${result.slotId} 已签名。调用 kernel_activate 才会重启试用；不激活则当前稳定版本不受影响。`
      }
    }
  )

  registry.register(
    {
      name: 'kernel_activate',
      title: '激活内核版本槽并重启',
      description:
        '登记一个已构建 / 已验证的内核版本槽为候选，写更新交接后重启应用。新版本启动自检通过会进入观察期，失败会自动回滚上一稳定版本；不覆盖当前运行版本。',
      inputSchema: {
        type: 'object',
        properties: {
          slotId: { type: 'string', description: '要激活的内核版本槽 id（省略则用最近一次成功构建）' }
        },
        required: []
      },
      source: 'builtin',
      risk: 'exec',
      maxOutputChars: 4000
    },
    async (args) => {
      const slotId = typeof args['slotId'] === 'string' ? args['slotId'] : undefined
      const result = await kernelManager().activate(slotId)
      return {
        ok: result.ok,
        content: result.message ?? result.reason ?? '',
        ...(result.ok ? {} : { error: result.reason ?? '激活失败' })
      }
    }
  )

  registry.register(
    {
      name: 'kernel_rollback',
      title: '回滚内核候选',
      description:
        '放弃正在试用的候选内核并回滚到上一稳定版本，恢复被候选停用的不兼容扩展，然后重启应用。',
      inputSchema: { type: 'object', properties: {}, required: [] },
      source: 'builtin',
      risk: 'exec',
      maxOutputChars: 3000
    },
    async () => {
      const result = kernelManager().rollback()
      return {
        ok: result.ok,
        content: result.message ?? result.reason ?? '',
        ...(result.ok ? {} : { error: result.reason ?? '回滚失败' })
      }
    }
  )

  registry.register(
    {
      name: 'kernel_restart',
      title: '重启知了',
      description: '不改变内核版本，只重启应用主进程；由监督者管理时会在同一应用版本槽上重新拉起。',
      inputSchema: { type: 'object', properties: {}, required: [] },
      source: 'builtin',
      risk: 'exec',
      maxOutputChars: 2000
    },
    async () => {
      const result = kernelManager().restart()
      return { ok: result.ok, content: result.message ?? '正在重启' }
    }
  )
}
