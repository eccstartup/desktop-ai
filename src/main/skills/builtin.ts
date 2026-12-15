export interface BuiltinSkill {
  name: string
  description: string
  version: number
  triggers: string[]
  tools: string[]
  risk: 'safe' | 'ui' | 'write' | 'exec' | 'network'
  body: string
}

export const BUILTIN_SKILLS: BuiltinSkill[] = [
  {
    name: 'browser-search',
    description: '在浏览器中搜索关键词并读取结果摘要',
    version: 1,
    triggers: ['搜索', 'Safari', '浏览器'],
    tools: ['observe', 'press', 'set_value', 'key', 'type', 'web_search'],
    risk: 'ui',
    body: `# 何时用
用户要求用浏览器搜索或查看网页内容时。

# 步骤
1. 先 observe 确认浏览器在前台；不在就用 activate 切到 Safari。
2. 聚焦地址栏（key: cmd+l），输入查询词，回车。
3. 等页面稳定后再 observe，把前三条结果读给用户。

# 注意
- 不要替用户点登录、付款、提交类按钮。
- 搜索失败先确认网络与前台应用。
- 如果只是想查资料，优先用 web_search，不必操作浏览器。`
  },
  {
    name: 'form-fill',
    description: '读取表单、填写字段，提交前停下确认',
    version: 1,
    triggers: ['表单', '填写', '注册'],
    tools: ['observe', 'set_value', 'press'],
    risk: 'ui',
    body: `# 何时用
用户要求填写网页或应用里的表单时。

# 步骤
1. observe 读取表单字段和当前值。
2. 按字段逐项 set_value；必填但用户没给的字段用 ask_user 询问。
3. 填写后重新 observe 核对。
4. 提交、支付、发送类按钮必须先停下来确认，绝不自动点击。

# 注意
- 密码、验证码、银行卡号不要写入记忆。
- 拿不准的字段不要乱填。`
  },
  {
    name: 'git-commit',
    description: '查看改动、暂存、写提交信息并提交（不自动 push）',
    version: 1,
    triggers: ['提交', 'git', 'commit'],
    tools: ['shell', 'fs_read', 'fs_list'],
    risk: 'exec',
    body: `# 何时用
用户要求把当前仓库改动提交时。

# 步骤
1. shell 运行 git status -sb 和 git diff --stat 查看改动。
2. 根据用户意图选择要暂存的文件（git add <paths>）。
3. 写清楚的中文提交信息，执行 git commit -m "..."。
4. 汇报提交结果。

# 注意
- 永远不要自动 git push --force。
- 不要提交含密钥的文件；发现 .env、secret 等先提醒用户。`
  },
  {
    name: 'mac-settings',
    description: '通过系统设置界面修改某项权限或选项',
    version: 1,
    triggers: ['系统设置', '权限', '辅助功能'],
    tools: ['observe', 'click', 'press', 'key'],
    risk: 'ui',
    body: `# 何时用
用户要求修改 macOS 系统设置里的权限或选项时。

# 步骤
1. activate 系统设置。
2. observe 定位对应的设置面板。
3. 按需要点击/切换开关。
4. 修改后 observe 确认状态，并告诉用户结果。

# 注意
- 不要替用户关闭安全相关开关，除非用户明确要求。
- 找不到面板时可以用设置搜索框。`
  }
]
