import type { ToolRegistry } from './registry'
import type { RuntimeHooks } from '../hooks'

export function registerMcpConfigTool(registry: ToolRegistry): void {
  registry.register(
    {
      name: 'mcp_config',
      title: '配置 MCP 服务器',
      description:
        '查看、添加、修改、删除、启停、测试 MCP 服务器，或为需要 OAuth 的远程服务器发起授权/退出授权。添加时传 action=add、name 和 config；stdio 用 command/args/env，HTTP 用 url/headers/oauth；敏感值放 secrets 并用 ${secret:key} 引用，不要写进 config。OAuth 动作是 oauth_login / oauth_logout：会打开浏览器等用户完成授权（oauth_login 最长约 5 分钟）。',
      inputSchema: {
        type: 'object',
        properties: {
          action: {
            type: 'string',
            enum: [
              'list',
              'add',
              'update',
              'remove',
              'enable',
              'disable',
              'test',
              'oauth_login',
              'oauth_logout'
            ]
          },
          name: { type: 'string', description: '服务器名称，例如 filesystem / github' },
          config: {
            type: 'object',
            description:
              '服务器配置：{type:"stdio"|"http", command, args, env, url, headers, enabled, exposure:"auto"|"direct"|"deferred", tools:{allow,deny,confirm}, oauth:{clientId,clientSecret,callbackPort,scope,clientName,authServerMetadataUrl}, timeoutMs}'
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
      // 查看 / 测试免确认；添加、修改、删除、启停服务器会改配置或启动任意本地命令，必须由用户确认
      confirm: 'ask',
      timeoutMs: 6 * 60_000
    },
    async (args, ctx) => {
      const h = ctx.hooks as unknown as RuntimeHooks
      if (!h.mcpConfigure) return { ok: false, content: '', error: '当前任务不能配置 MCP' }
      const r = await h.mcpConfigure(args)
      return { ok: r.ok, content: r.content, error: r.error }
    }
  )
}
