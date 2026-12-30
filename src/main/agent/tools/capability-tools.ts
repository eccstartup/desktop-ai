import type { ToolRegistry, ToolContext } from './registry'
import type { RuntimeHooks } from '../hooks'

const h = (ctx: ToolContext): RuntimeHooks => ctx.hooks as unknown as RuntimeHooks

/**
 * 把“安装能力包/插件”开放给桌面对话里的智能体。
 * 只注册在桌面 chat / code 来源；预览只读，安装、启用 / 停用与卸载都固定要求确认。
 */
export function registerCapabilityPluginTools(registry: ToolRegistry): void {
  registry.register(
    {
      name: 'preview_capability_plugin',
      title: '预览待安装插件',
      description:
        '只读预览一个本机目录里的 Agent Plugin / Agent Skill：返回插件名、版本、Skills、MCP Server、文稿提供方（新文件格式）、声明需求、冲突和警告，不安装、不运行。用户说“帮我装插件”时先用它；sourcePath 必须是本机目录，不是网址。',
      inputSchema: {
        type: 'object',
        properties: {
          sourcePath: {
            type: 'string',
            description: '插件源码所在的本机目录，支持绝对路径、相对当前工作区的路径或 ~/ 开头'
          }
        },
        required: ['sourcePath']
      },
      source: 'builtin',
      risk: 'safe',
      maxOutputChars: 8000
    },
    async (args, ctx) => {
      const hook = h(ctx)
      if (!hook.previewCapabilityPlugin) {
        return { ok: false, content: '', error: '当前任务不能预览能力包。' }
      }
      return hook.previewCapabilityPlugin(String(args['sourcePath'] ?? ''))
    }
  )

  registry.register(
    {
      name: 'install_capability_plugin',
      title: '安装能力包插件',
      description:
        '安装一个已经预览过的本地 Agent Plugin / Agent Skill。必须带上预览返回的 contentHash；安装会复制目录并默认停用，不启用插件，也不运行其中的命令。之后用户要到设置 → 能力与连接 → 能力包 → 能力安装里自己启用或停用。',
      inputSchema: {
        type: 'object',
        properties: {
          sourcePath: { type: 'string', description: '要安装的本机插件目录，必须与预览时一致' },
          expectedHash: {
            type: 'string',
            description: 'preview_capability_plugin 返回的内容哈希；目录变了会拒绝安装'
          }
        },
        required: ['sourcePath', 'expectedHash']
      },
      source: 'builtin',
      risk: 'write',
      // 安装会复制用户的整个目录并写入 MCP 配置；即使仍保持停用，也必须先由用户确认。
      confirm: 'always',
      maxOutputChars: 6000
    },
    async (args, ctx) => {
      const hook = h(ctx)
      if (!hook.installCapabilityPlugin) {
        return { ok: false, content: '', error: '当前任务不能安装能力包。' }
      }
      return hook.installCapabilityPlugin({
        sourcePath: String(args['sourcePath'] ?? ''),
        expectedHash: String(args['expectedHash'] ?? '')
      })
    }
  )

  registry.register(
    {
      name: 'list_capability_plugins',
      title: '查看已安装能力包',
      description:
        '列出已经安装的 Agent Plugin / Agent Skill 及当前启用状态。只读，不改变启用状态。',
      inputSchema: {
        type: 'object',
        properties: {}
      },
      source: 'builtin',
      risk: 'safe',
      maxOutputChars: 8000
    },
    async (_args, ctx) => {
      const hook = h(ctx)
      if (!hook.listCapabilityPlugins) {
        return { ok: false, content: '', error: '当前任务不能查看能力包。' }
      }
      return hook.listCapabilityPlugins()
    }
  )

  registry.register(
    {
      name: 'set_capability_plugin_enabled',
      title: '启用或停用能力包',
      description:
        '启用或停用一个已安装的 Agent Plugin / Agent Skill。启用会让它的 Skills、MCP Server 与 hooks 对之后的新任务生效；停用只收紧之后的任务，不删除安装文件与数据。会请求用户确认。',
      inputSchema: {
        type: 'object',
        properties: {
          nameOrId: { type: 'string', description: '已安装插件的名称或 id；先用 list_capability_plugins 查看' },
          enabled: { type: 'boolean', description: 'true 启用，false 停用' }
        },
        required: ['nameOrId', 'enabled']
      },
      source: 'builtin',
      risk: 'write',
      confirm: 'always',
      maxOutputChars: 4000
    },
    async (args, ctx) => {
      const hook = h(ctx)
      if (!hook.setCapabilityPluginEnabled) {
        return { ok: false, content: '', error: '当前任务不能启停能力包。' }
      }
      return hook.setCapabilityPluginEnabled({
        nameOrId: String(args['nameOrId'] ?? ''),
        enabled: args['enabled'] === true
      })
    }
  )

  registry.register(
    {
      name: 'uninstall_capability_plugin',
      title: '卸载能力包',
      description:
        '卸载一个已安装的 Agent Plugin / Agent Skill：移除受管安装副本并清理它写入的 MCP 配置，之后的新任务不再看到它。默认保留插件数据目录；会请求用户确认。',
      inputSchema: {
        type: 'object',
        properties: {
          nameOrId: { type: 'string', description: '已安装插件的名称或 id；先用 list_capability_plugins 查看' },
          purgeData: { type: 'boolean', description: '是否同时删除插件自己的数据目录（默认 false）' }
        },
        required: ['nameOrId']
      },
      source: 'builtin',
      risk: 'write',
      confirm: 'always',
      maxOutputChars: 4000
    },
    async (args, ctx) => {
      const hook = h(ctx)
      if (!hook.uninstallCapabilityPlugin) {
        return { ok: false, content: '', error: '当前任务不能卸载能力包。' }
      }
      return hook.uninstallCapabilityPlugin({
        nameOrId: String(args['nameOrId'] ?? ''),
        ...(args['purgeData'] === true ? { purgeData: true } : {})
      })
    }
  )
}
