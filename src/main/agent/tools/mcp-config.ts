import type { ToolRegistry } from './registry'
import type { RuntimeHooks } from '../hooks'

export function registerMcpConfigTool(registry: ToolRegistry): void {
  registry.register(
    {
      name: 'mcp_config',
      title: '配置 MCP 服务器',
      description:
        '查看、添加、修改、删除、启停或测试 MCP 服务器。用户要求接入外部工具（文件系统、GitHub、数据库、邮件等）时使用。添加时传 action=add、name 和 config；stdio 用 command/args/env，HTTP 用 url/headers；敏感值放 secrets（如 {"github_token":"..."}）并在 env/headers 中用 ${secret:github_token} 引用，不要写进 config。缺信息先用 ask_user 询问。',
      inputSchema: {
        type: 'object',
        properties: {
          action: { type: 'string', enum: ['list', 'add', 'update', 'remove', 'enable', 'disable', 'test'] },
          name: { type: 'string', description: '服务器名称，例如 filesystem / github' },
          config: {
            type: 'object',
            description:
              '服务器配置：{type:"stdio"|"http", command, args, env, url, headers, enabled, tools:{allow,deny,confirm}, timeoutMs}'
          },
          secrets: {
            type: 'object',
            description: '要写入 mcp-secrets.bin 的敏感值，key 与 ${secret:key} 对应'
          }
        },
        required: ['action']
      },
      source: 'builtin',
      risk: 'write',
      // 添加服务器会启动任意本地命令 / 访问带凭据的远端，必须由用户确认
      confirm: 'ask',
      timeoutMs: 90_000
    },
    async (args, ctx) => {
      const h = ctx.hooks as unknown as RuntimeHooks
      if (!h.mcpConfigure) return { ok: false, content: '', error: '当前任务不能配置 MCP' }
      const r = await h.mcpConfigure(args)
      return { ok: r.ok, content: r.content, error: r.error }
    }
  )
}
