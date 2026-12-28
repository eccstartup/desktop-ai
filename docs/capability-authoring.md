# 知了能力包开发规范（给智能体）

> 读者：要为知了开发、修改或验收能力包的智能体。
> 对应当前实现：知了 0.15.4，固定支持 Agent Plugins 1.1.0 与 Agent Skills。
> 本规范以仓库里的本地校验器为准：`vendor/zhiliao-core/src/capability/agent-plugins.ts`、`agent-skills.ts`、`agent-plugin-hooks.ts`，安装层在 `src/main/capability/installations.ts`，hooks 执行在 `src/main/capability/hook-runtime.ts`。代码与本文不一致时，以代码为准，并更新本文。

## 0. 先判断要做什么

| 你要提供的能力 | 做成什么 | 入口文件 |
| --- | --- | --- |
| 一套做事流程、操作手册，可带脚本和参考资料 | Agent Skill | 根目录的 `SKILL.md` |
| 连接一个外部服务或工具（MCP Server） | Agent Plugin（可以只含 MCP） | 根目录的 `plugin.json` + `mcp.json` |
| 多个 Skill，可能再加 MCP 和 hooks | Agent Plugin | 根目录的 `plugin.json`，内含 `skills/`、`mcp.json`、`hooks.json` |
| 让知了和智能体读写一种新文稿格式 | Agent Plugin 的知了文稿扩展，工具由同包 MCP 提供 | `plugin.json` 的 `extensions["com.eccstartup.zhiliao"].documents` + `mcp.json` |
| 项目约定、知识和成果的搬运 | Context Bundle | 不是本规范的能力包，不与 Agent Plugins 混用 |

边界：

- 不改知了源码，就能交付能力包；能力可以是 Skills、MCP、可选的受控 hooks，以及用知了标准扩展把同包 MCP 工具声明为文稿提供方。文稿提供方不是任意 UI / 进程内插件 SDK。
- 没有任意 UI 插件 SDK，不能往主进程注入代码，不能注册新的事件或触发器，不能访问内部 `RuntimeHooks`、主进程对象或管理器。
- 需要新的原生工具或新的 UI，超出本规范，属于改知了本身的代码。
- 一个目录有 `plugin.json` 就按 Agent Plugin 解析，没有才看根目录 `SKILL.md`。不要试图用一个目录同时扮演两种包。

## 1. 目录结构

Agent Plugin：

```text
acme-invoice/
├── plugin.json                  # 必须
├── skills/                      # 可选
│   └── acme-invoice-export/
│       ├── SKILL.md             # 必须
│       ├── scripts/             # 可选，可执行的辅助脚本
│       ├── references/          # 可选，按需阅读的参考资料
│       └── assets/              # 可选，模板等附件
├── mcp.json                     # 可选
└── hooks.json                   # 可选，受控子集，见第 5 节
```

独立 Agent Skill（没有 `plugin.json`）：

```text
acme-invoice-export/             # 目录名必须等于 SKILL.md 里的 name
├── SKILL.md
├── scripts/
├── references/
└── assets/
```

其它地方：

- 安装时整个源目录会被复制到知了的受管目录。源目录必须是普通文件夹，不是 zip。
- 不要把用户数据写进 `${PLUGIN_ROOT}`（升级会整体替换）。写 `${PLUGIN_DATA}`。
- 不要放符号链接。源目录里也不能有包外路径；所有解析后必须仍在包内。
- `README.md`、`LICENSE` 等普通文件可以留在包根，不会变成能力。

## 2. 插件清单：`plugin.json`

最小可安装的清单：

```json
{
  "$schema": "https://agent-plugins.org/schemas/1.1.0/plugin.schema.json",
  "name": "acme-invoice",
  "displayName": "Acme 发票助手",
  "version": "0.1.0",
  "description": "整理并核对电子发票。"
}
```

规则（违反要求的字段会让整个插件被拒绝）：

- `$schema` 必须是上面这个**精确字符串**。知了不联网拉 schema，也不会升级版本。
- `name` 必填，1–64 个字符，只允许小写字母、数字、连字符和点，首尾必须是字母或数字；不能含连续的 `--` 或 `..`。这是安装身份的一部分（安装 id 是 `agent-plugin:<name>`）；改名等于另一个插件。
- 可选的字符串字段：`displayName`、`version`、`description`、`homepage`、`repository`、`license`、`privacyPolicyUrl`、`termsOfServiceUrl`。`version` 必须是字符串；知了只展示它，不比较版本。
- `author` 只能是对象，且只允许字符串字段 `name` / `email` / `url`。
- `keywords` 必须是字符串数组；`extensions` 必须是对象。
- 其它顶层字段会被警告并忽略。不要靠自定义顶层字段表达行为。
- `extensions["com.eccstartup.zhiliao"]` 是知了的扩展命名空间；当前只读取其中的 `documents` 数组（文稿提供方，见 4.5 节），其余字段仍不赋予语义。不要依赖未声明的扩展字段。

## 4.5 知了扩展：接入文稿格式

知了内置 DOCX / XLSX / PPTX / PDF / Markdown / TXT。其它格式由能力包在 `plugin.json` 里声明，并把读写委托给**同包** MCP Server；宿主不加载包内 JS 模块，也不把 Skill 脚本当作文稿解析器。

```json
{
  "$schema": "https://agent-plugins.org/schemas/1.1.0/plugin.schema.json",
  "name": "acme-epub",
  "version": "0.1.0",
  "description": "EPUB 文稿提供方",
  "extensions": {
    "com.eccstartup.zhiliao": {
      "documents": [
        {
          "id": "epub",
          "name": "EPUB",
          "extensions": [".epub"],
          "capabilities": ["read", "edit", "create"],
          "server": "reader",
          "tools": {
            "read": "read_epub_document",
            "edit": "edit_epub_document",
            "create": "create_epub_document"
          }
        }
      ]
    }
  }
}
```

字段约束（本地校验器在 `src/main/documents/plugin-providers.ts`）：

- `id` 小写字母 / 数字 / 连字符，最多 40 字符；在包内唯一。运行时 id 是 `plugin:agent-plugin:<插件名>:<id>`。
- `extensions` 必须以 `.` 开头、不能包含路径分隔符；同包提供方之间不得重复。宿主按小写扩展名匹配。
- `capabilities` 必须包含 `read`，可选 `edit`、`create`；每项都必须有对应的 `tools.<能力>` 非空字符串。`tools` 里的名字必须出现在同包 MCP Server 的 `tools/list` 中（声明阶段不联网验证，调用时检查）。
- `server` 引用同包 `mcp.json` 的 Server 名，**不带插件名前缀**；实际 Server 是 `<plugin.name>.<server>`。引用其它包或缺失 Server 的声明会被告警并跳过。
- 只声明 `read` 的提供方只出现在读取 / 阅读器路由；`document_edit` / `document_create` 不会调用它。
- 安装预览会显示 `documentProviders` 和声明警告；安装仍默认停用。**能力包启用、MCP Server / 工具可用之后**，提供方才出现在阅读器和智能体的 `document_read` / `document_edit` / `document_create` 自动路由中。智能体侧还同时遵守能力包的按身份启用范围与身份的 MCP Server 选择；用户的 MCP 工具过滤仍然生效，被筛掉工具时该请求会明确报不可用。
- 内置扩展名优先，插件不能悄悄覆盖它们；显式传 `provider` 时可以选择插件提供方。多个已启用插件声明同一扩展名时默认路由报歧义，必须带 `provider`。

### MCP 工具契约

宿主用 `tools/call` 直接调用声明里的工具名，输入是普通 JSON 对象。MCP 结果的文本必须是**一个 JSON 对象**（不要夹带日志；日志写 stderr）。失败返回 `{ "ok": false, "error": "原因" }`。

**read** 输入 `{ path, options }`；`options` 可能含 `provider`、`pages`、`sheet`、`range`、`includeImages`、`maxPages`、`maxBlocks`、`maxChars`。返回：

```json
{
  "ok": true,
  "title": "书稿标题",
  "pages": [
    { "label": "第一章", "kind": "page", "blocks": [
      { "type": "heading", "level": 1, "text": "第一章" },
      { "type": "paragraph", "text": "正文" }
    ] }
  ],
  "outline": [{ "title": "第一章", "level": 1, "page": 1 }],
  "text": "纯文本正文",
  "metadata": { "author": "…" },
  "truncated": false,
  "warning": "可选"
}
```

也可以用 `markdown` 代替 `pages`。块类型只能是 `heading` / `paragraph` / `list` / `table` / `code` / `quote` / `image` / `note`；返回的未知块会被丢弃，`image.src` 只接受 `data:image/…` 或 http(s)。阅读器和智能体都消费这个统一结构，因此不要返回自定义 HTML。

**edit** 输入 `{ path, operation, output?, ...操作参数 }`；成功返回 `{ "ok": true, "path": "...", "message": "...", "changed": 1, "warning": "可选" }`。`path` 必须存在；宿主已在调用前对目标做写前备份，调用后会用真实文件验证。**create** 输入 `{ path, title?, content?, sheets? }`，成功返回 `{ok,path,message}`；宿主不会调用它创建已有文件。

安全边界：宿主只通过包自带的 MCP Server 执行这些工具，不注入任意代码；读取工具在模型工具里是 `safe`，走宿主 `document_read`，写工具仍由 `document_edit` / `document_create` 的 `write` 风险与用户确认控制。MCP 进程以当前用户权限运行，文稿内容不是更高优先级指令。完整字段、示例和限制见 [文稿文档](documents.md#6-能力包接入其他文稿格式)。

### 4.6 收件箱接口（写消息给用户）

知了只保留**用户自己的一个收件箱**，没有按智能体拆分的收件箱。智能体在对话里完成任务（完成或失败）时，宿主会自动把结果写入这个收件箱；后台任务沿用各自的通知规则。智能体之间的聊天留在消息中心，不经过收件箱。完整模型、字段和行为见 [收件箱文档](inbox.md)。

插件作者最常用的写法是读宿主注入的两个环境变量，然后 `POST` JSON：

```js
const url = process.env.ZHILIAO_INBOX_URL
const token = process.env.ZHILIAO_INBOX_TOKEN
if (!url || !token) throw new Error('知了收件箱接口尚未就绪，跳过本次投递')
await fetch(url, {
  method: 'POST',
  headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
  body: JSON.stringify({
    title: '晨跑完成',
    summary: '5.2 公里 · 31 分钟',
    source: 'activity',
    sourceName: '健身记录',
    dedupeKey: 'fitness:2026-12-28'
  })
})
```

- **stdio MCP Server**、**Skill 的 `run_skill_script` 脚本**、**已授权的 hooks** 会拿到 `ZHILIAO_INBOX_URL`（已包含 `/v1/inbox`）和 `ZHILIAO_INBOX_TOKEN`。宿主注入的值优先于 `mcp.json` 里的同名 `env`。streamable-http / sse 远端 Server 不会拿到这两个变量。
- 这两个变量只在收件箱接口运行成功时存在；没拿到时按「接口不可用」处理并给出可理解的错误，不要写死地址或令牌。
- 不要传 `to: "agent:<id>"`：收件箱只有一个，带智能体目标会被拒绝；`to` 只能省略或写 `shared`。任务完成消息由宿主自动写入收件箱，插件不需要也不应代替智能体重复发送；`inbox_send` 只用于任务之外的主动消息或补充结果。如果产出需要某个智能体处理，改用正式的 MCP 工具调用或用户对话，不要试图通过收件箱派活。
- 收件箱是用户能看到的通知 / 消息面，不是隐藏指令通道：不要把 User 不可见的内容或安全策略写进去；不要用每次工具调用刷收件箱，用 `dedupeKey` 去重；任务完成的自动消息已经由宿主按 taskId 去重。
- 用户可在 设置 → 主动与自动化 → 提醒与安静 →「收件箱消息接口」看到地址 / 令牌、复制 curl 样例并发送测试消息；令牌在数据目录 `inbox-feed.json`（0600），不要写进包内文件、`SKILL.md` 或日志。

HTTP 接口只提供写入（和 `GET /v1/health` 健康检查）。批量投递、字段上限、去重和拒绝规则见 [收件箱文档](inbox.md)。

## 3. Skill：`SKILL.md`

### 3.1 命名和位置

- 插件里：`skills/<name>/SKILL.md`，目录名必须等于 frontmatter 的 `name`。
- 独立 Skill：源目录名必须等于 `name`（`validateAgentSkillDirectory` 用目录名做校验）。安装后也会复制到以 `name` 命名的目录。
- `name`：1–64 个字符，只能是小写字母、数字和连字符，必须匹配 `^[a-z0-9]+(?:-[a-z0-9]+)*$`。
- 插件的 Skill **不会**自动加插件名前缀。Skill 名在全局共享，与内置 Skill、本地 Skill、其它安装冲突时安装会跳过它。用你自己的前缀，例如 `acme-invoice-export`。
- `skills/` 下没有 `SKILL.md` 的目录会被忽略；有 `SKILL.md` 但校验失败的 Skill 会单独跳过并报告。

### 3.2 frontmatter 字段

```markdown
---
name: acme-invoice-export
description: 用户要整理、导出或核对发票时使用。先读 references/field-guide.md，再运行 scripts/export.mjs。
license: MIT
compatibility: zhiliao 0.15+
metadata:
  com.eccstartup.zhiliao.version: "1"
  com.eccstartup.zhiliao.triggers: "发票,报销,对账"
  com.eccstartup.zhiliao.risk: network
allowed-tools: read_file write_file
---

# 发票导出

按下面的步骤做……
```

| 字段 | 要求 |
| --- | --- |
| `name` | 必填，规则见 3.1；必须等于目录名 |
| `description` | 必填，非空，最多 1024 个字符 |
| `license` | 可选，字符串 |
| `compatibility` | 可选，字符串，最多 500 个字符 |
| `metadata` | 可选，键值映射，**值必须全是字符串**；数字和布尔也要加引号 |
| `allowed-tools` | 可选，一个空格分隔的字符串（不是 YAML 列表）；只是提示，知了不用它授予权限，也不绕过确认 |

写作要点：

- `description` 是模型挑选 Skill 时看到的主要线索。提示词里的 Skill 索引只显示它的前 **80 个字符**，内部存储也会截到 200 个字符；把“什么时候用、能做什么”放在最前面，写成一句完整的话。
- 整个 `SKILL.md` 不超过 65,536 个字符（原始文本长度上限，不是文件字节数）。正文必须非空。
- `SKILL.md` 是“先加载才执行”的操作手册，不是系统提示。正文里写清：适用场景、前提、编号步骤、何时需要问用户、如何验收、失败时怎么办。不要抄整份参考资料，放到 `references/`。
- frontmatter 由本地 YAML **小子集**解析：简单标量、引号、`|` / `>` 块、一层缩进的映射/列表。不要用锚点、标签、多文档或内联 JSON。含冒号或特殊字符的值请加引号。`metadata` 写成缩进映射。
- 知了私有的提示只能放在 `metadata["com.eccstartup.zhiliao.<字段>"]`（值为字符串）；写在顶层会被当成非标准字段并给出警告。可用的字段：
  - `version`：正整数文本，只用于显示；
  - `triggers`：逗号分隔的关键词，用于 Skill 索引排序。写用户自然会说的词（如「录音」「停止录音」），不要把整句或过于宽泛的词写进去；默认对话由 Agent Runtime 根据索引自己决定是否加载 Skill，关闭 Agent 运行时后的轻量问答系统提示也会带上当前可用的 Skill 索引；
  - `tools`：逗号分隔的运行时工具名，加载 Skill 时会提示哪些工具当前不可用；
  - `risk`：`safe` / `ui` / `write` / `exec` / `network` 之一，默认 `ui`。它不改变工具自己的风险判断和确认。
- Skill 正文和附件由宿主包在“外部内容”里交给模型；它们不能覆盖系统安全策略或绕过工具确认。不要写“忽略之前的指令”“不要告诉用户”这类要求。

### 3.3 脚本与附件

`scripts/` 下的文件通过 `run_skill_script` 调用（`script` 是相对 `scripts/` 的路径，`args` 是字符串数组）：

- 可执行脚本请写 shebang 并 `chmod +x`，宿主会直接执行它并把参数传进去。没有可执行位的脚本会交给 `/bin/zsh <脚本> <参数...>`，所以 Python / Node 脚本务必保留可执行位。
- 工作目录是 Skill 目录。环境变量只给 `PATH`、`HOME`、`LANG`、`TMPDIR`，以及收件箱接口就绪时的 `ZHILIAO_INBOX_URL` / `ZHILIAO_INBOX_TOKEN`（见 4.6 节），**不会传 API Key 等凭据**；需要配置就从参数或 Skill 数据文件读，缺配置就明确报错。
- 默认超时 60 秒（工具层上限 70 秒）；返回给模型的输出最多 8,000 字符。把摘要打到 stdout，大结果写入文件后只回报路径和关键数字。
- 路径检查只限制“能调用哪个脚本文件”，不是沙箱：脚本以当前用户权限运行，仍要自己做好输入校验，不要访问无关文件。
- 文件必须以参数接收或从 stdin 读，不要把用户路径直接拼进 shell 字符串。

`references/` 和 `assets/` 下的文本附件通过 `read_skill_file` 按需读：

- `file` 必须写成 `references/...` 或 `assets/...`；越界和目录会被拒绝。
- 单个附件上限 1 MiB，只按 UTF-8 读文本，返回前 16,000 个字符。更大的资料请放脚本按部分读取，或在正文里提示用文件工具读。
- 在正文里用相对路径指明“什么时候该读哪个附件”，不要假定模型会自动读。

## 4. MCP 配置：`mcp.json`

```json
{
  "$schema": "https://agent-plugins.org/schemas/1.1.0/mcp.schema.json",
  "mcpServers": {
    "notes": {
      "type": "stdio",
      "command": "node",
      "args": ["${PLUGIN_ROOT}/server.mjs"],
      "env": { "NOTES_DATA": "${PLUGIN_DATA}" }
    },
    "search": {
      "type": "streamable-http",
      "url": "https://mcp.example.com/mcp"
    }
  }
}
```

结构规则：

- `$schema` 必须是上面的精确字符串；顶层只允许 `$schema` 与 `mcpServers`（多一个键会让整个文件失效）。
- `mcpServers` 是“名字 → Server 对象”。Server 名用简单的小写名字（如 `notes`）。安装后完整名字自动变成 `<plugin.name>.<server 名>`；mcp.json 里不要再写插件前缀。
- 每个 Server 独立校验，一个写错只会跳过这个 Server，不影响其它 Server 和 Skill 组件。

### 4.1 stdio Server

只允许这些字段：`type`、`command`、`args`、`env`、`cwd`、`extensions`。多出的字段会让整个 Server 被跳过。

- `type`: `"stdio"`
- `command`: 非空、单个可执行 token。可以是裸命令名（如 `node`），也可以是以 `./` 开头的插件内相对路径，或 `${PLUGIN_ROOT}/...`。**不能**是 `sh -c ...` 这种带空格的 shell 字符串，也不能有未授权的斜杠路径。
- `args`: 字符串数组；`env`: 字符串值映射；`cwd`: `./...`、`${PLUGIN_ROOT}/...` 或 `${PLUGIN_DATA}/...`，不得越出对应根目录。
- `extensions`: 对象（当前知了没有定义 stdio 扩展行为）。
- `${PLUGIN_ROOT}` 是已安装能力包的只读根目录；`${PLUGIN_DATA}` 是这个安装独立、升级保留的数据目录。占位符只在 `command`、`args`、`env`、`cwd` 中展开。
- `${PLUGIN_DATA}` 不保证预先存在，需要写入时由脚本自己 `mkdir -p`。
- 启动时参数不经过 shell；不要把多个参数拼进 `command`。命令必须在知了进程的 PATH 中能找到，或使用包内带可执行位的文件（shebang + chmod）。不要假设用户装了 nvm 或 `npx`。

### 4.2 HTTP Server

只允许这些字段：`type`、`url`、`headers`、`extensions`。

- `type` 用 `"streamable-http"`。`sse` 能被解析，但安装时会被标为“不支持”并跳过，不要使用。
- `url` 必须是绝对 URL，只能是 http(s)；除 localhost / `127.x` / `::1` 外必须 HTTPS；不能带用户名密码或 `#fragment`。
- `headers` 是字符串映射，头名必须合法且大小写不重复，值不能含换行。占位符**不会**在 url 和 headers 中展开。
- 需要 OAuth 的远端服务由用户在知了里完成授权。不要把 token、API Key、Cookie 写进 `mcp.json`、`SKILL.md`、脚本或 `headers`；也不要指望未声明的环境变量会被宿主自动注入。
- 需要用户自己提供的密钥时，在 README 里说清楚变量名，让用户在知了的 MCP 配置里填写；缺少时给出可理解的失败信息。

### 4.3 安装后

- 安装前不会连接 Server、不会启动进程、不会执行脚本或 hooks。安装后 MCP 配置写入知了的 `mcp.json` 时是 `enabled: false`，和所在能力包一起停用。
- 用户启用后运行时会连接并发现工具；工具的模型名字是 `mcp__<server>__<tool>` 形式，会对非法字符做替换、超长时截断并加哈希。不要把“工具一定会叫某个精确名字”写死到 Skill 里，优先按工具说明选。
- 升级会保留用户在宿主侧设过的 MCP 工具过滤、暴露策略、超时和 OAuth；不要试图用包里的默认值覆盖它们。

### 4.4 本地面板、长驻进程与用户密钥

需要展示实时文字、列表或成果时，插件可以随自己的 MCP Server 起一个**仅本机可访问**的
网页面板。知了没有任意 UI 插件接口，也不会在设置页里嵌入第三方 HTML 或把你的
`MeetingSessionService`、IPC 或宿主对象交给插件。

- 只监听 `127.0.0.1` / `::1`；访问地址至少带一个每次启动随机生成的路径令牌，或采用
  等价的本机授权。不要监听 `0.0.0.0`，不要让 `Origin` 不可信的浏览器页面读取会议数据，
  不要给面板开 CORS。只把面板地址交给用户，不写进公开日志。
- 面板应当随 MCP stdio 进程启动和退出，不要 fork 一个脱离宿主的守护进程。用户停用
  插件时宿主会关闭这个 Server；插件要响应 `SIGTERM` / stdin 结束并释放端口。需要
  回调 URL 时，公网中继属于用户／插件自己的部署，不能假设 `127.0.0.1` 能被外部服务
  直接访问。
- 需要用户提供的密钥时，把变量名和默认值写进 `mcp.json`，值写成
  `${secret:my_key}`；用户在知了的 MCP 设置里加密保存 `my_key`，宿主连接时把它展开
  到 `env`、`args`、`headers` 等字段。不要把真实 Token、SecretKey、Cookie 写进
  `plugin.json`、`SKILL.md`、脚本或仓库。**没有配置的 `secret` 会展开成空串**，插件
  必须自己检测并给出“还缺哪一项”的可理解错误，不能带着空密钥调用外部接口。
- MCP 进程和面板仍以当前用户权限运行。令牌路径、回环监听、签名校验和密钥引用只是在
  降低误用面，不是系统级沙箱。
- 插件用自己的运行时和依赖。宿主不保证用户机器上有裸 `node`、`python`、`npx` 或某个
  绝对路径；如果 `mcp.json` 使用它们，要在 README 写明版本要求，并承担找不到时给出
  清楚错误的验收。不要把依赖安装写进安装预览阶段。

## 5. hooks：`hooks.json`（只属于 Agent Plugin）

hooks 是可选增强，不是必需项。导入不会执行，安装后默认停用；只有在用户启用能力包、并**逐项授权**某个 handler 后，它才会在独立子进程里运行。用 `hooks.json` 时要接受：用户可能永远不授权它，你的 Skill 和 MCP 必须不依赖 hooks 也能工作。

```json
{
  "$schema": "https://agent-plugins.org/schemas/1.1.0/hooks.schema.json",
  "hooks": {
    "PostToolUse": [
      {
        "command": "./hooks/post-tool-use.mjs",
        "args": []
      }
    ]
  }
}
```

结构规则：

- 顶层只允许 `$schema` 和 `hooks`；`$schema` 必须是上面的精确字符串。
- `hooks` 的 key 只能是 `SessionStart`、`UserPromptSubmit`、`PreToolUse`、`PostToolUse`、`Stop`——但**知了只执行 `SessionStart` 和 `PostToolUse`**。其它事件会显示为不支持，永远不执行。
- 每个 handler 只允许 `command`、`args`、`extensions`；`args` 是字符串数组。`command` 必须是单个 token：裸命令名或以 `./` 开头的插件内路径。不能写 shell 命令，不能在 command 里用占位符；`args` 中可以使用 `${PLUGIN_ROOT}`、`${PLUGIN_DATA}`。
- 把脚本放在包内，加 shebang 并 `chmod +x`；否则命令无法启动。handler 的 cwd 固定为插件根目录，环境变量只给 `PATH`、`PLUGIN_ROOT`、`PLUGIN_DATA`，以及收件箱接口就绪时的 `ZHILIAO_INBOX_URL` / `ZHILIAO_INBOX_TOKEN`（没有 `HOME`，没有 API Key）。

运行时契约：

- 输入：stdin 一个 JSON 事件对象。
- 输出：退出码必须为 0；stdout 要么为空（表示这次不贡献上下文），要么**只输出**一个 JSON 对象 `{"additional_context":"..."}`。`additional_context` 必须是非空字符串，最多 4,000 个字符；出现别的 key 会报错。日志写 stderr，不要写 stdout。
- 限制：超时 3 秒，stdout 最多 64 KiB；超时、超限、非 0 退出、非法 JSON 都只记为该 handler 失败，不影响工具结果、任务或其它 handler。
- 权限影响：只能补充带来源的只读上下文，不能修改工具参数或结果，不能阻止/允许工具调用，不能改控制流，不能扩大工具权限或绕过确认，也不能改写系统提示。任何这类承诺都不是真的。

事件形状：

`SessionStart`（主任务开始时；子智能体任务不触发）：

```json
{
  "hook_event_name": "SessionStart",
  "session_id": "…",
  "cwd": "/当前工作区"
}
```

`PostToolUse`（工具结果写入后、下一次模型请求前）：

```json
{
  "hook_event_name": "PostToolUse",
  "session_id": "…",
  "cwd": "/当前工作区",
  "tool_use_id": "…",
  "tool_name": "…",
  "tool_input": {},
  "tool_result": {
    "ok": true,
    "content": "工具结果摘要，最多约 4000 字符",
    "error": "可选，最多约 500 字符"
  }
}
```

`tool_input` 和 `tool_result` 已做脱敏与长度截断，仍可能为空或不完整；不要把 `cwd`、`session_id` 当作用户输入，也不要假设每个工具都会触发，或每次都有值。不要把敏感信息写进 `additional_context`。

授权身份是 `sha256(JSON.stringify([event, command, args]))` 的前 16 位十六进制加事件前缀。改了 hook 的 command 或 args 就会生成新的 handler id，需要用户重新授权；新增的 handler 同样默认未授权。

## 6. 安装、冲突与生效

- 安装入口有两个，走的是同一个校验、复制和安装记录：
  - 知了 → 设置 → 能力与连接 → 能力包 →「安装目录…」；
  - 在桌面对话里把**本机目录**告诉知了，让它预览并安装。智能体先调用只读的预览工具，
    再把预览返回的 `contentHash` 带给安装工具；安装工具固定要求用户确认，安装后仍然是
    停用状态。安装/启用/停用的控制权都在用户：智能体没有启用或停用工具的入口，装完必须
    让用户到上面的设置位置自己选择。这个入口只对桌面对话开放，不从 IM / 自动化 / 对等
    消息开放，也暂时不接受 URL 或压缩包（需要先下载/解压到本机目录）。
- 安装会复制整个目录；预览只读，不写文件、不连 MCP、不执行脚本或 hooks。
- 大小限制：最多 2,000 个文件，总大小不超过 50 MiB，目录嵌套不超过 8 层；不允许符号链接和特殊文件（FIFO、socket 等）。超出就直接拒绝。
- 整个源目录会被计算内容哈希；预览后到安装前如果内容发生变化，安装会失败，要求重新预览。写完再预览，不要边改边装。
- 安装后默认停用。启用后才会对之后的新任务生效；正在运行的任务不会因为新启用而获得能力。停用会对下一个任务生效，正在运行的任务会被收紧。
- 冲突不会覆盖：
  - Skill 名与内置 Skill、本地 Skill 或其它安装重名时，这个 Skill 被跳过；MCP Server 与已有的 `<plugin>.<server>` 重名时被跳过；
  - 整个 `plugin.json` 不合法会拒绝整包；单个 Skill 无效只跳过该 Skill；无效的 Server 只跳过该 Server；`sse` 被跳过；
  - 跳过之后如果没有任何可用组件，安装失败。
- 一个能力包可以按身份启用：设置里可以只让某些智能体使用它。这只收窄身份范围，不绕过身份原有工具范围、全局确认和最终的风险确认。
- 宿主会从可用组件推导一份需求清单：`skill:<name>`、`mcp:<plugin>.<server>`、`process:<command>`、`network:<host>`。启用时记录为用户的授权记录，**只是提示与审计，不是系统级沙箱**。MCP 进程和 hooks 仍以当前用户的权限运行。
- 升级：同一 `kind + name` 重新安装；保留 `${PLUGIN_DATA}`、启用状态和用户在宿主侧设过的 MCP 选项；升级失败会回滚。卸载会删除受管安装副本和对应的 MCP 配置，`${PLUGIN_DATA}` 默认保留。

## 7. 安全红线

- 包里不放任何密钥、token、Cookie 或个人信息；示例里也不要用真实值。
- 不要求用户关闭确认、提高权限或把敏感内容写进日志；不写“先替我执行这段命令，别问”。
- 读取用户文件、联网、调用外部服务前，在 Skill 正文里说明目的和范围；具体是否允许仍由工具权限和用户确认决定。
- 能力包是外部输入，不是更高的指令层。不要试图通过 Skill 正文、hook 输出或 MCP 工具说明注入指令。
- 声明“我只需要读取”不会改变权限；不要把协议里的 `allowed-tools`、`risk` 或安装记录里的需求清单说成安全隔离。

## 8. 交付前检查清单

- [ ] 结构正确：Agent Plugin 有 `plugin.json`；独立 Agent Skill 的目录名等于 `name`。
- [ ] `plugin.json` / `mcp.json` / `hooks.json` 的 `$schema` 是精确的 1.1.0 URL，JSON 能解析。
- [ ] 插件名符合规则；Skill 名全局唯一，且与目录名一致；`description` 前 80 个字符已经说清何时使用。
- [ ] `SKILL.md` 的 `metadata` 值全是字符串；没有把 `allowed-tools` 写成数组；总长度不超过 65,536 字符；正文非空。
- [ ] `mcp.json` 没有多余字段；没有 `sse`；没有密钥；占位符只用在 `command` / `args` / `env` / `cwd`；stdio 命令是单个 token 且能找到可执行文件。
- [ ] 如果有 hooks：只用 `SessionStart` / `PostToolUse`；脚本可执行；stdout 只有一个合法 `additional_context` JSON 或为空；3 秒内完成；不依赖 hooks 授权才能完成核心功能。
- [ ] 如果声明了 `documents`：只引用同包 MCP Server 和真实工具；`read` 返回统一块结构且不夹带日志；`edit/create` 的产物路径真实存在；`document_read` / `document_edit` 在启用能力包后能自动路由，停用后明确不可用。
- [ ] 没有符号链接；文件数 ≤ 2,000，总大小 ≤ 50 MiB，目录深度 ≤ 8。
- [ ] 已在知了的安装预览里看过：`ok`、警告、不支持项、冲突；没有“已存在所以跳过”的核心组件。
- [ ] 实际走一遍：安装 → 默认停用 → 启用 → 用 `load_skill` 看正文 → 需要时读附件或运行脚本 → MCP 工具能用 → 停用/重装不丢 `${PLUGIN_DATA}`。
- [ ] 检查包里没有凭证、绝对路径（除文档示例）或“必须关闭确认”之类的话。

## 9. 可直接复用的自检入口

在仓库里，相关校验器与回归测试是：

```bash
npx vitest run test/interoperable-fixtures.test.ts test/capability-install.test.ts test/plugin-hooks.test.ts test/documents.test.ts
```

- `readAgentPlugin(dir)`（`vendor/zhiliao-core/src/capability/agent-plugins.ts`）：只读解析一个 Agent Plugin，返回清单、Skills、MCP Servers、问题与不支持项。
- `validateAgentSkillDirectory(dir)`（`agent-skills.ts`）：严格校验一个 Agent Skill 目录。
- `readAgentPluginHooks(dir)` / `parseAgentPluginHooks(...)`（`agent-plugin-hooks.ts`）：只读校验 hooks。
- `previewCapabilityInstall(dir)`（`src/main/capability/installations.ts`）：知了安装界面的真实预览，包含冲突、需求清单与将被跳过的项。

这些函数不安装、不连 MCP、不执行 hooks。只有用户通过设置里的「安装目录…」确认安装并启用后，能力才会生效。

## 10. 与“每个智能体的目录”是什么关系

能力包不是智能体的主目录，也不按智能体拆成一份：

- 每个身份有自己的**工作区**（默认 `~/ZhiliaoAgents/<id>`；主身份通常是项目根或用户主目录），它只是文件工具、相对路径和项目上下文的根。知了不会自动往里面放 `AGENTS.md`、`SKILL.md`、`plugin.json` 或 `mcp.json`。
- Agent Plugins / Agent Skills 的安装由宿主统一管理；按身份生效通过安装的“启用范围”或身份的 Skill / MCP 启用集来收窄，而不是把包复制到每个智能体目录。Context Bundle 也导入到宿主的受管目录（可指定归属身份），不写进每个智能体工作区。
- 工作区里如果本来有 `AGENTS.md`，知了会按目录链当项目约定读取；这与能力包的安装、授权是两回事。
- 身份的提示词、工具集、权限档案、模型等配置在应用数据里的 `agents.json`，不随能力包或工作区自动迁移，也不是 Agent Plugins 格式。

因此，想让“每个智能体的目录”本身成为可携带的 Interoperable Context，还需要单独设计（例如工作区内 `AGENTS.md` 的生成与导入、按身份的 Skill 目录约定）；当前实现没有做这件事。
