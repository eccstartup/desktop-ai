# 模型与配置（本地 config.json）

模型、供应商、API Key、提示词、工具和运行参数统一放在本地的一个配置文件里：

- 默认路径：`~/Library/Application Support/知了/config.json`
- 也可用环境变量 `ZHILIAO_CONFIG_PATH` 指定其它路径
- **应用首次启动会自动生成一份完整的默认配置**，不需要手动创建
- 设置里的「模型与配置」页面就是这份文件的编辑界面，也可以直接用自己的编辑器改文件
- 改完保存后，新的聊天 / Agent 请求会使用新配置；设置页点「重新读取」刷新显示

**默认配置就是当前版本的行为，什么都不改也能照常使用。** 已有的主 API Key 继续通过 `apiKeyRef: "main"` 沿用，不需要重新填写。

---

## 一、模型与供应商

### 角色

每个用途都是独立的模型角色：

| 角色 | 用途 | 默认 |
| --- | --- | --- |
| `chat` | 划词 / 截图 / 普通问答 | `deepseek/<原 settings.model>` |
| `agent` | Agent 多步任务主模型 | 跟随 `chat` |
| `plan` | 任务首轮规划 | 留空时跟随旧版 `planModel` 或 `agent` |
| `summary` | 上下文压缩摘要 | 留空时跟随旧版 `summaryModel` 或 `agent` |
| `review` | 子代理复核 | 留空时跟随旧版 `reviewModel` 或 `agent` |
| `judge` | 判断「做完了吗 / 还在加载吗」 | TypeSafe Jev（也可填任意 OpenAI 兼容模型，如 `deepseek/deepseek-flash`） |
| `asr` | 语音识别（按供应商） | `deepseek` |
| `tts` | 语音合成（按供应商） | `deepseek` |
| `search` | 联网搜索（按供应商） | `deepseek` |
| `fetch` | 网页抓取（按供应商） | `deepseek` |

模型角色写成 `供应商id/模型id`；服务角色只写供应商 id；留空表示跟随默认。

### 添加一个供应商

#### 引导式添加（推荐）

在「设置 → 模型与配置 → 添加模型 / 供应商」里：

1. 从预设里选供应商：OpenAI、Anthropic Claude、Google Gemini、DeepSeek、Kimi、智谱 GLM、通义千问、OpenRouter、SiliconFlow、Groq、Together、xAI、Mistral、Ollama（本地）、LM Studio（本地），或「自定义」
2. 填 API Key（已有 Key 可以留空保持；也可以选直接写进 `config.json`），本地服务选「无需认证」
3. 默认模型已勾好；也可以点「从接口获取模型列表」按 `/models` 拉取该供应商当前可用的模型再勾选，或手动填写模型 ID
4. 选择是否同时把普通问答 / Agent 主模型切到这个模型，保存即可

同一供应商已经存在时会保留原有配置，只补充/更新模型。API Key 可以加密保存在本机，也可以直接写在 `config.json` 的 `apiKey` 字段。

#### 手动编辑

也可以直接编辑 `config.json`，在 `models.providers` 下加一项，再把角色指过去：

```json
{
  "models": {
    "providers": {
      "openai": {
        "id": "openai",
        "name": "OpenAI",
        "baseUrl": "https://api.openai.com/v1",
        "apiKey": "sk-你的Key",
        "thinkingStyle": "openai",
        "models": [
          {
            "id": "gpt-4.1-mini",
            "name": "GPT-4.1 mini",
            "vision": true,
            "tools": true,
            "thinking": false
          }
        ]
      }
    },
    "roles": {
      "chat": "openai/gpt-4.1-mini",
      "agent": "openai/gpt-4.1-mini"
    }
  }
}
```

也可以不在 JSON 里写 Key，改为：

- 在配置里写 `"apiKeyRef": "provider:openai"`，然后在「模型与配置 → 供应商密钥」保存专属 Key（加密存在本机）
- 或 `"apiKeyRef": "env:OPENAI_API_KEY"`，从环境变量读取
- 或 `"apiKeyRef": "main"`，复用设置里的主 Key

供应商字段：

- `id`：供应商 id，字母数字下划线连字符，例如 `openai`
- `baseUrl`：API 根地址，只支持 http/https
- `apiKey`：直接写在配置里的 Key；非空时优先于 `apiKeyRef`
- `apiKeyRef`：`main` / `jev` / `provider:<id>` / `env:<变量名>`
- `auth`：`bearer`（默认）或 `none`（本地/免 Key 服务）
- `reasoningEffort`：`thinkingStyle: openai` 时开启思考发送的 `reasoning_effort`，默认 `medium`（例如 Kimi 预设用 `high`）
- `protocol`：`chat`（默认，走 `/chat/completions`）或 `responses`（走 OpenAI Responses API，GPT-6 / Codex 等只支持 `/responses` 的模型使用）；模型上可单独覆盖
- `paths`：相对 `baseUrl` 的接口路径，默认：
  - 聊天 `/chat/completions`
  - Responses API `/responses`
  - 语音识别 `/v1/tools/asr`、语音合成 `/v1/tools/tts`
  - 搜索 `/v1/tools/search`、抓取 `/v1/tools/fetch`、判断 `/v1/systemone`
  - 模型列表 `/models`（向导的「从接口获取模型列表」使用）
- `thinkingStyle`：`deepseek` 发 `thinking: {type}`；`openai` 发 `reasoning_effort`；`none` 不发思考参数
- `extraBody`：合并进聊天请求体的额外参数
- `models`：模型清单。`vision` / `tools` / `thinking` 是能力声明；`tools: false` 时自动改用 ```actions 文本协议，`thinking: false` 时忽略深度思考设置
- 模型上可设 `omitTemperature: true`，请求里不发送 `temperature`（OpenAI GPT-5、Claude 等推理模型常用）
- `pricing`：每百万 token 美元价，用来记花费
  ```json
  {
    "cacheHitPerMillion": 0.003,
    "cacheMissPerMillion": 0.15,
    "outputPerMillion": 0.6,
    "peakCacheHitPerMillion": 0.006,
    "peakCacheMissPerMillion": 0.3,
    "peakOutputPerMillion": 1.2
  }
  ```
  `peak*` 不写则高峰和平时同价；都不写时按 0 计。

### 常见 OpenAI 兼容供应商的 baseUrl

填好后把 `models[].id` 换成该供应商实际提供的模型名：

| 供应商 | baseUrl |
| --- | --- |
| OpenAI | `https://api.openai.com/v1` |
| OpenRouter | `https://openrouter.ai/api/v1` |
| DeepSeek | `https://api.deepseek.com` |
| Kimi（Moonshot） | `https://api.moonshot.cn/v1` |
| 智谱 GLM | `https://open.bigmodel.cn/api/paas/v4` |
| 通义千问（DashScope 兼容模式） | `https://dashscope.aliyuncs.com/compatible-mode/v1` |
| SiliconFlow | `https://api.siliconflow.cn/v1` |
| Groq | `https://api.groq.com/openai/v1` |
| Together | `https://api.together.xyz/v1` |
| xAI | `https://api.x.ai/v1` |
| Mistral | `https://api.mistral.ai/v1` |
| Ollama（本地） | `http://localhost:11434/v1` |
| LM Studio（本地） | `http://localhost:1234/v1` |

只要对方提供 OpenAI 兼容的 `/chat/completions` 接口，就可以按上面的格式添加。不同服务对 `thinking` / tools 的支持不同，按实际情况配置 `thinkingStyle` 和模型的 `tools` / `thinking` 即可。

### 只支持 Responses API 的模型

有些网关（例如本地运行的 GitHub Copilot 代理）对 GPT-6 / Codex 等模型只开放 `/responses`，请求 `/chat/completions` 会返回 `model "..." is not accessible via the /chat/completions endpoint`。这时可以在供应商或模型上显式使用 Responses 协议：

```json
{
  "copilot": {
    "baseUrl": "http://127.0.0.1:4141/v1",
    "auth": "none",
    "protocol": "responses",
    "models": [{ "id": "gpt-6.3-astra", "tools": true, "thinking": false }]
  }
}
```

也可以只给单个模型加 `"protocol": "responses"`；`paths.responses` 可改 Responses 接口路径（默认 `/responses`）。如果未显式配置协议，而 `/chat/completions` 返回的正是上面的 `unsupported_api_for_model` 错误，知了会自动改用 `/responses` 重试一次。

### 默认供应商的 API Key

默认 `deepseek` 供应商的 `apiKeyRef` 是 `main`，会继续使用设置里已保存的主 Key；`apiKey` 留空即可，**不需要重新填写**。

如果想直接在配置文件里指定 Key，就在对应供应商里填 `apiKey`（例如 `"apiKey": "sk-..."`），它会优先于 `apiKeyRef`。注意：写进 `config.json` 的 Key 是明文。

---

## 二、身份与提示词

```json
{
  "identity": {
    "name": "小知",
    "userName": "小明",
    "platform": "macOS",
    "extraInstructions": "回答尽量简短。",
    "agentPrompt": "你是「{{name}}」的主进程 Agent，运行在 {{platform}}，服务 {{userName}}。",
    "basePrompt": "你是「{{name}}」，用户习惯划词或截图后让你直接给结论。",
    "modes": {
      "quick": "这次用三句话以内说完。"
    },
    "visionPrompt": "先一句话说清图里是什么，再解释术语。",
    "intents": {
      "translate": "只给译文，逐行对应。"
    }
  }
}
```

- 支持占位符 `{{name}}`、`{{userName}}`、`{{platform}}`
- `agentPrompt` / `basePrompt` / `modes` / `visionPrompt` / `intents` 留空会回退内置默认
- `extraInstructions` 追加到 Agent 身份提示和普通问答基础提示后面
- `modes` 对应 `quick` / `explain` / `expand`；`intents` 对应 `ask` / `ocr` / `translate` / `table` / `screen`
- `name` 用于提示词里的助手身份；界面标题和存储目录名不跟着变，避免历史数据路径变化

---

## 三、工具

默认所有内置工具都可用。可以按工具名禁用、改描述/风险/超时，或者用外部命令注册新工具，甚至同名替换内置工具。

```json
{
  "tools": {
    "disabled": ["notify_user"],
    "overrides": {
      "web_search": {
        "description": "用内部搜索服务查资料",
        "timeoutMs": 20000
      }
    },
    "custom": [
      {
        "name": "weather",
        "title": "查天气",
        "description": "查询城市天气",
        "inputSchema": {
          "type": "object",
          "properties": { "city": { "type": "string" } },
          "required": ["city"]
        },
        "risk": "safe",
        "timeoutMs": 15000,
        "run": {
          "command": "python3",
          "args": ["/path/to/weather.py", "{{city}}"],
          "env": { "API_TOKEN": "${secret:weather_token}" }
        }
      }
    ]
  }
}
```

- `disabled`：移除工具，支持内置 / MCP / 自定义工具名
- `overrides`：`enabled: false` 等同禁用；还能改 `title` / `description` / `guidance` / `risk` / `confirm` / `timeoutMs` / `maxOutputChars`
- `custom`：用外部命令注册工具
  - 与内置同名时替换内置实现（`overrides` 先应用，`custom` 后注册，最终以自定义工具为准）
  - `risk` 取值 `safe` / `ui` / `write` / `exec` / `network`
  - `run.args` 里的 `{{参数名}}` 替换成模型传入的值
  - 参数同时通过环境变量 `ZHILIAO_TOOL_ARGS`（JSON）传入，另有 `ZHILIAO_TOOL_NAME`、`ZHILIAO_TASK_ID`、`ZHILIAO_GOAL`
  - `run.env` 可用 `${secret:名字}` 引用 MCP 密钥里保存的值
  - 默认直接执行命令，不经过 shell；需要 shell 时显式写 `"shell": true`
  - 输出：纯文本作为结果；或 JSON `{ "ok": true, "content": "...", "image": "...", "error": "..." }`

内置工具名（部分）：`observe`、`click`、`press`、`type`、`key`、`scroll`、`shell`、`fs_read`、`fs_write`、`fs_search`、`web_search`、`web_fetch`、`memory_search`、`memory_write`、`spawn_subagent`、`load_skill`、`mcp_config`、`ask_user`、`finish` 等。

### MCP 服务器与 OAuth

MCP 配置在 `~/Library/Application Support/知了/mcp.json` 的 `mcpServers` 下。除了 `command/args/env`、`url/headers` 和 `tools` 过滤，还可以配置：

```json
{
  "mcpServers": {
    "remote-docs": {
      "type": "http",
      "url": "https://docs.example.com/mcp",
      "headers": { "Authorization": "Bearer ${secret:remote_docs_token}" },
      "exposure": "auto",
      "oauth": {
        "clientId": "",
        "clientSecret": "${secret:mcp_oauth_secret}",
        "callbackPort": 8765,
        "scope": "mcp:read",
        "authServerMetadataUrl": ""
      }
    }
  }
}
```

- `exposure`：`auto` 按工具总数决定是否按需发现；`direct` 始终直接声明给模型；`deferred` 只通过 `tool_search` 发现。
- `oauth`：客户端支持 protected resource metadata、authorization server metadata、动态客户端注册和 PKCE。`clientId` 留空时尝试动态注册；`callbackPort` 留空时用临时本地端口；`authServerMetadataUrl` 可用于跳过自动发现。
- 授权：设置 → MCP 服务器里点「OAuth 登录」，或在聊天里让知了用 `mcp_config` 的 `oauth_login`；`oauth_logout` 会清除该服务器的 token。
- token 加密保存在 `mcp-oauth.bin`，不会写进 `mcp.json`；`${secret:名字}` 引用的密钥仍保存在 `mcp-secrets.bin`。
- MCP 工具很多时会自动通过 `tool_search` 按需暴露；桌面动作、文件、观察等内置工具始终直接可用。

---

## 四、运行参数

```json
{
  "params": {
    "chatTimeoutMs": 180000,
    "chatHistoryTurns": 8,
    "chatHistoryChars": 4000,
    "agentHistoryTurns": 8,
    "agentHistoryChars": 1500,
    "defaultToolTimeoutMs": 60000,
    "defaultToolMaxOutputChars": 4000,
    "confirmTimeoutMs": 300000
  }
}
```

这些默认值就是改造前代码里的常量；其它 Agent 预算、上下文窗口、语音语速等仍沿用「设置」里原有的开关和数值。

---

## 五、注意事项

- 默认值就是旧版行为，不配置也能正常启动和使用。
- 旧字段继续兼容：主 API Key、`baseUrl`、`model`、`planModel` / `summaryModel` / `reviewModel`、Jev 设置会作为默认值写入首次生成的配置。
- `judge` 角色默认是 `typesafe/<jevModel>`，使用 System One 专用协议；把它改成其他供应商的 `provider/model`（例如 `deepseek/deepseek-flash`）后，判断层会改用 OpenAI 兼容 Chat Completions 并要求模型只返回 JSON 判断。
- `config.json` 写错时保存会被拒绝；如果是手动改坏了文件，应用不会覆盖它，修好 JSON 后重新读取即可。
- 配置文件里可以写 `apiKey`，这是明文；不想把 Key 放进文件时，请用 `apiKeyRef`（`main` / `jev` / `provider:<id>` / `env:NAME`）。
- 自定义工具命令和 Skill 脚本拥有当前用户权限，只使用自己信任的内容。
