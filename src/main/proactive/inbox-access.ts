/**
 * 把当前运行的收件箱接口地址与令牌暴露给受控扩展进程（Skill 脚本、stdio MCP、插件 hooks）。
 *
 * 只在内存里保存，不把令牌写进插件目录或配置；进程退出即失效。
 * 这是给插件作者的标准写法：读 ZHILIAO_INBOX_URL / ZHILIAO_INBOX_TOKEN 后 POST JSON。
 */
let access: { url: string; token: string } | null = null

export function setInboxAccess(url: string, token: string): void {
  access = { url, token }
}

export function clearInboxAccess(): void {
  access = null
}

export function inboxPluginEnv(): Record<string, string> {
  if (!access) return {}
  return {
    ZHILIAO_INBOX_URL: access.url,
    ZHILIAO_INBOX_TOKEN: access.token
  }
}
