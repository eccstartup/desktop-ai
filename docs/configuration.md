# 模型与配置（本地 config.json）

模型、供应商、API Key、提示词、工具和运行参数统一放在本地的一个配置文件里：

- 默认路径：`~/Library/Application Support/知了/config.json`
- 也可用环境变量 `ZHILIAO_CONFIG_PATH` 指定其它路径
- 模型 API 的 URL / Key 由 routerplus 的 Connection Catalog（`~/.config/routerplus/config.json`）管理，见下文「模型 API 配置：routerplus Connection Catalog」
- **应用首次启动会自动生成一份完整的默认配置**，不需要手动创建
- 设置里的「模型与配置」页面就是这份文件的编辑界面，也可以直接用自己的编辑器改文件
- 改完保存后，新的聊天 / Agent 请求会使用新配置；设置页点「重新读取」刷新显示

**默认配置就是当前版本的行为，什么都不改也能照常使用。** 升级后已有 API Key 会迁到 routerplus 的 Connection Catalog（见下文），不需要重新填写。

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
| `judge` | 判断「做完了吗 / 还在加载吗」 | TypeSafe Jev（也可填任意 routerplus 模型，如 `deepseek/deepseek-flash`） |
| `asr` | 语音识别（按供应商） | `deepseek` |
| `tts` | 语音合成（按供应商） | `deepseek` |
| `search` | 联网搜索（按供应商） | `deepseek` |
| `fetch` | 网页抓取（按供应商） | `deepseek` |

模型角色写成 `供应商id/模型id`；服务角色只写供应商 id；留空表示跟随默认。

聊天 / Agent / 判断 / 连通测试 / 模型列表都通过 routerplus 解析供应商、端点、认证头和协议；`asr` / `tts` / `search` / `fetch` 是知了自己的工具服务，仍使用供应商的 `baseUrl` + `paths`。

### 语音通话的千问实时模型

普通语音通话走上面的 ASR → Chat → TTS 流水线；在「设置 → 模型与判断 → 语音模型 → 实时语音（千问）」可以把通话切到 Qwen-Audio-Realtime。对应 `config.json` 的 `voiceRealtime`：

```json
"voiceRealtime": {
  "enabled": true,
  "model": "qwen-audio-3.1-realtime-flash",
  "voice": "",
  "turnDetection": "smart_turn_v2",
  "maxHistoryTurns": 20
}
```

- 连接信息不在 `voiceRealtime` 里：它走 routerplus Connection Catalog 的 `qwen-realtime` connection。`provider=qianwen`（千问AI平台），`endpoint` 选 `realtime_beijing` / `realtime_singapore`（地域），`api_key` 是千问 AI 平台的 Key，`extra_headers` 可放 `X-DashScope-WorkSpace`（默认业务空间不用填）。设置页可以改端点、业务空间和 Key，都会写回 Connection Catalog。
- 旧的 `voiceRealtime.region` / `voiceRealtime.workspaceId` 与加密存储里的 `qwen-realtime` Key 会在首次启动时迁到这条 connection（北京 → `realtime_beijing`、新加坡 → `realtime_singapore`，workspace 写进 `extra_headers`）；之后 `config.json` 只留上面这些通话参数，不再读旧字段。
- `voice`：留空使用服务端默认（3.1 为 `longanqian_v3.1`）。
- 启动时如果 Connection Catalog 可用，会自动补一条空的 `qwen-realtime` connection（默认 `realtime_beijing`）；也可以删掉它 / 改成别的 qwen realtime 端点。
- routerplus 的 `qianwen`（千问AI平台）provider 收录了北京 / 新加坡的 Anthropic 兼容（`/apps/anthropic` + `/v1/messages`）、OpenAI 兼容（`/compatible-mode/v1` + `/chat/completions`）与 Qwen-Audio-Realtime WebSocket 端点；实时语音使用 `wss://cn-beijing.maas.qianwenaiapi.com/api-ws/v1/realtime`（新加坡为 `wss://ap-southeast-1.maas.qianwenaiapi.com/...`）。旧版 `sk-sp-` 自动切 Token Plan 域名的逻辑还没有对应目录端点，Token Plan 实时语音会回退普通语音链路。
- 关闭、没有 Key / 没有可用连接或连接失败时自动回退到普通语音链路。

### 添加一个供应商

#### 引导式添加（推荐）

在「设置 → 模型与判断 → 模型与密钥 → 添加供应商 / 模型」里：

1. 从供应商列表选一个。列表由 routerplus 内置目录提供（DeepSeek、OpenAI、Anthropic、Google AI Studio、Moonshot Kimi、阿里云百炼、千问AI平台、智谱、OpenRouter、xAI、Ollama、MiniMax、火山方舟 等 49 家）；SiliconFlow、Groq、Together、Mistral、LM Studio 等也已进入目录。这里只列 `family=chat` 的端点，realtime / tts / embeddings 等留给对应功能页。
2. 选端点（一个供应商可能有按量 / 订阅 / 国内 / 国际等多个端点）。有 `url_params` 的端点（例如 Cloudflare 的 `account_id` / `gateway_id`）会显示对应输入框。
3. 填 API Key（已有 Key 可以留空保持；也可以选直接写进 `config.json`）。需要 OAuth 的供应商（如 ChatGPT / Kiro）在这里填 Access Token。
4. 模型清单可从 routerplus 的推荐模型里勾选，也可以点「从接口获取模型列表」按该供应商的模型发现配置拉取，或手动填写模型 ID。
5. 选择是否同时把普通问答 / Agent 主模型切到这个模型，保存即可。

同一供应商已经存在时会保留原有配置，只补充/更新模型。API Key 可以加密保存在本机，也可以直接写在 `config.json` 的 `apiKey` 字段。

#### 手动编辑（routerplus 标准配置）

在 `config.json` 的 `models.providers` 下加一项，把角色指过去。`routerplus` 字段就是规范化的连接配置：

```json
{
  "models": {
    "providers": {
      "claude": {
        "id": "claude",
        "name": "Claude",
        "routerplus": {
          "provider": "anthropic",
          "endpoint": "api_paygo"
        },
        "apiKeyRef": "env:ANTHROPIC_API_KEY",
        "models": [
          {
            "id": "claude-sonnet-4-5",
            "name": "Claude Sonnet 4.5",
            "vision": true,
            "tools": true,
            "thinking": true,
            "omitTemperature": true
          }
        ]
      }
    },
    "roles": {
      "chat": "claude/claude-sonnet-4-5",
      "agent": "claude/claude-sonnet-4-5"
    }
  }
}
```

`routerplus` 字段：

- `provider`：routerplus 内置供应商 id（如 `anthropic`、`deepseek`、`openai`、`cloudflare`），或一个完整的内联 Provider Preset 对象（自定义供应商 / 私有网关）。内联预设使用 routerplus 的 snake_case 字段（`display_name`、`endpoints`、`auth`、`required_headers` 等），保存时会校验并规范化。
- `endpoint`：端点 id；省略时使用供应商预设的 `default_endpoint`。可在 routerplus 的供应商目录里查看每个供应商有哪些端点。
- `params`：端点的 URL 参数，例如 Cloudflare 的 `{ "account_id": "...", "gateway_id": "..." }`。routerplus 会校验必填参数和格式。
- `extraHeaders`：额外请求头，支持 `{api_key}` / `{url_param}` 占位符；会和旧字段 `headers` 合并。

密钥不放在 `routerplus` 里，仍用：

- `"apiKeyRef": "provider:claude"`，然后在「模型与判断 → 供应商密钥」保存专属 Key（加密存在本机）
- `"apiKeyRef": "env:ANTHROPIC_API_KEY"`，从环境变量读取
- `"apiKeyRef": "main"` / `"jev"` 复用设置里的主 Key / Jev Key
- 或直接写 `"apiKey": "sk-..."`（明文，优先级高于 `apiKeyRef`）

聊天请求的 URL、认证头、协议（Anthropic Messages / OpenAI Responses / OpenAI Chat Completions / Gemini / System One 等）、思考参数和模型列表地址，都由 routerplus 根据 `provider` + `endpoint` 解析，不需要再手写 `baseUrl` 或 `paths`。

#### 旧版 / 自定义 OpenAI 兼容配置（继续兼容）

旧配置文件里的 `baseUrl`、`auth`、`paths`、`thinkingStyle` 仍然有效；运行时会被自动转换成一个 routerplus 内联供应商预设，聊天 / Agent / 判断 / 模型列表同样走 routerplus。新加的 OpenAI 兼容自定义服务仍可以用这种方式：

```json
{
  "models": {
    "providers": {
      "my-relay": {
        "id": "my-relay",
        "name": "My Relay",
        "baseUrl": "https://relay.example.com/v1",
        "apiKey": "sk-你的Key",
        "thinkingStyle": "openai",
        "models": [{ "id": "gpt-4.1-mini", "tools": true, "vision": true }]
      }
    },
    "roles": {
      "chat": "my-relay/gpt-4.1-mini"
    }
  }
}
```

供应商字段：

- `id`：供应商 id，字母数字下划线连字符，例如 `openai`
- `routerplus`：routerplus 标准化连接（见上）。有它时不需要 `baseUrl`。
- `baseUrl`：旧版 OpenAI 兼容根地址，只支持 http/https；也继续用于 `asr` / `tts` / `search` / `fetch` 这些自有工具服务。只填 `routerplus` 的供应商如果被服务角色引用，需要补 `baseUrl` + `paths`
- `apiKey`：直接写在配置里的 Key；非空时优先于 `apiKeyRef`
- `apiKeyRef`：`main` / `jev` / `provider:<id>` / `env:<变量名>`
- `auth`：旧版认证方式 `bearer`（默认）或 `none`（本地/免 Key 服务）；routerplus 连接由预设的 `auth` 决定
- `reasoningEffort`：开启思考时发送的推理强度（`minimal` / `low` / `medium` / `high` / `xhigh` / `max`）。对 routerplus 连接会按目标协议转换；旧版 `thinkingStyle: openai` 也会使用它，默认 `medium`
- `headers`：旧版额外请求头，会与 `routerplus.extraHeaders` 合并
- `protocol`：`chat`（默认，走 `/chat/completions`）或 `responses`（走 OpenAI Responses API，GPT-6 / Codex 等只支持 `/responses` 的模型使用）；模型上可单独覆盖。未显式配置时，若 `/chat/completions` 返回 `unsupported_api_for_model` 也会自动改用 `/responses` 重试
- `paths`：相对 `baseUrl` 的接口路径，默认：
  - 聊天 `/chat/completions`
  - Responses API `/responses`
  - 语音识别 `/v1/tools/asr`、语音合成 `/v1/tools/tts`
  - 搜索 `/v1/tools/search`、抓取 `/v1/tools/fetch`、判断 `/v1/systemone`
  - 模型列表 `/models`
- `thinkingStyle`：旧版思考参数写法（`deepseek` 发 `thinking: {type}`；`openai` 发 `reasoning_effort`；`none` 不发）。有 `routerplus` 时以 routerplus 协议为准，该字段被忽略
- `extraBody`：合并进聊天请求体的额外参数（routerplus 生成请求体后再合并）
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

### 旧版 OpenAI 兼容供应商的 baseUrl

只有在使用旧版字段或自有工具服务时才需要手写 baseUrl；有 routerplus 目录的供应商直接选预设即可。填好后把 `models[].id` 换成该供应商实际提供的模型名：

| 供应商 | baseUrl |
| --- | --- |
| OpenAI | `https://api.openai.com/v1` |
| OpenRouter | `https://openrouter.ai/api/v1` |
| DeepSeek | `https://api.deepseek.com` |
| Kimi（Moonshot） | `https://api.moonshot.cn/v1` |
| 智谱 GLM | `https://open.bigmodel.cn/api/paas/v4` |
| 通义千问 / 阿里云百炼（DashScope 兼容模式） | `https://dashscope.aliyuncs.com/compatible-mode/v1` |
| 千问AI平台（OpenAI 兼容） | `https://cn-beijing.maas.qianwenaiapi.com/compatible-mode/v1` |
| 千问AI平台（Anthropic 兼容） | `https://cn-beijing.maas.qianwenaiapi.com/apps/anthropic` |
| SiliconFlow | `https://api.siliconflow.cn/v1` |
| Groq | `https://api.groq.com/openai/v1` |
| Together | `https://api.together.xyz/v1` |
| xAI | `https://api.x.ai/v1` |
| Mistral | `https://api.mistral.ai/v1` |
| Ollama（本地） | `http://localhost:11434/v1` |
| LM Studio（本地） | `http://localhost:1234/v1` |

只要对方提供 OpenAI 兼容的 `/chat/completions` 接口，就可以按上面的旧格式添加；也可以直接用 `routerplus.provider` 内联一个自定义 Provider Preset。模型服务的 URL、认证头、协议细节交给 routerplus，`tools` / `thinking` / `vision` 仍按实际模型声明。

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

升级后，默认 DeepSeek 的主 Key 在 routerplus Connection Catalog 的 `deepseek` connection 里
（`api_key` 字段），由设置页的「模型与密钥」主 Key 输入同步。Jev 的 Key 在 `typesafe`
connection 里。Key 不再放在知了的 `config.json`：配置里只保留模型资料与角色选择。

如果想直接指定 Key，就编辑 Connection Catalog 中对应 connection 的 `api_key`（可能为空字符串
表示未填）；旧版 `config.json` 的 `apiKey` / `apiKeyRef` 仅在迁移前的旧配置里会被读取。

### 模型 API 配置：routerplus Connection Catalog

模型 API 的基础配置（provider、endpoint / URL、params、extra_headers、`api_key`）统一放在 routerplus
的 **Connection Catalog** 里。知了自己的 `config.json` 只保存模型清单、能力、价格、思考参数和
角色选择（`roles`），不再保存模型 API 的 URL 或 API Key。

- 默认路径：`~/.config/routerplus/config.json`
- 可用环境变量 `ROUTERPLUS_CONFIG_PATH` 指定其它路径
- 文件权限应为 `600`（里面有明文 Key；routerplus 的文件 API 写出时也会设成 0600）

```json
{
  "schema_version": 1,
  "connections": [
    {
      "id": "deepseek-personal",
      "label": "DeepSeek · 个人",
      "provider": "deepseek",
      "endpoint": "anthropic_endpoint",
      "api_key": "sk-…",
      "params": {},
      "extra_headers": {}
    },
    {
      "id": "deepseek-work",
      "label": "DeepSeek · 工作",
      "provider": "deepseek",
      "endpoint": "anthropic_endpoint",
      "api_key": "sk-…"
    },
    {
      "id": "anthropic",
      "provider": "anthropic",
      "api_key": ""
    }
  ]
}
```

- `id`：唯一的 connection 名字，知了 config.json 的 `models.roles` 用它（`<id>/<model>`）。
- `label`：可选显示名。`provider` 是 routerplus 内置供应商 id，或完整内联 Provider Preset
  （自定义 URL 用内联 Preset 的 `base_url` / `messages_path`）。`endpoint` / `params` /
  `extra_headers` 同 routerplus Connection Config。
- **配置里没有 `model` / `models`**：模型由应用通过模型发现 API（`listModels…`，走 provider
  的 modelEndpoint）拉取，在应用端让用户选。模型能力、上下文窗口、价格、temperature、thinking
  等也都是知了 config.json 的模型资料 / 参数，不在 Connection Catalog 里。
- `api_key` 可以省略或为空字符串（还没填 Key 的占位）；空 Key 仍能解析出 URL，但真发请求会报
  `MISSING_API_KEY`，也不会回退到旧加密密钥。
- **同一个模型多把 Key**：同一个 provider / endpoint 写多条不同 `id` / `label` / `api_key`
  的 connection；`models.roles.chat` 用 `deepseek-personal/deepseek-flash`、`agent` 用
  `deepseek-work/deepseek-flash` 就区分开了。两个 App 也可以用同一个 `id` 共用一把 Key。

知了里对应的变化：

- `config.json` 的 `models.roles` 仍然写 `<connection id>/<模型 id>`，模型清单 / 能力 / 价格 /
  `reasoningEffort` / `extraBody` 等还在 `models.providers.<id>`（只是模型资料，不是 API 配置）。
- `models.providers.<id>` 的 `routerplus` / `apiKey` / `apiKeyRef` 字段在升级迁移时移到
  Connection Catalog；保存设置时也会把 API 相关字段写进 Catalog，不会留在 config.json。
  旧的 `baseUrl` / `paths` 仍给知了自己的语音 / 搜索 / 抓取工具服务用，模型请求不依赖它。
- 从 0.11.8 升级后首次启动会自动把旧的 `config.json`（含加密 Key 解析后的值）和旧的
  `~/.config/routerplus/connection.json` 迁成 Connection Catalog；旧文件改名为
  `connection.json.bak`。已有 Connection Catalog 时不会覆盖。
- 设置页「模型与密钥」显示 Connection Catalog 状态与条数，也可以点
  「加载 routerplus 常用模型 API 模板」：把 routerplus 内置的 49 家 provider × 337 个 endpoint
  常用 API 模板追加进来（`api_key: ""`，不覆盖已有项）。模板也随 routerplus 版本更新。
- 也可以直接写 Connection Catalog；改完在设置页点「重新读取」。
- 旧的单个 Connection Config 文件（`~/.config/routerplus/connection.json`）与
  `config.json` 的 `routerplus` / `apiKey` 字段仅作旧配置兼容读取，迁移完成后不再使用。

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
    "visionPrompt": "先一句话说清图里是什么，再解释术语。",
    "intents": {
      "translate": "只给译文，逐行对应。"
    }
  }
}
```

- 支持占位符 `{{name}}`、`{{userName}}`、`{{platform}}`
- `agentPrompt` / `basePrompt` / `visionPrompt` / `intents` 留空会回退内置默认
- `extraInstructions` 追加到 Agent 身份提示和普通问答基础提示后面
- `intents` 对应 `ask` / `ocr` / `translate` / `table` / `screen`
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

内置工具名（部分）：`observe`、`click`、`press`、`type`、`key`、`scroll`、`shell`、`fs_read`、`fs_write`、`fs_search`、`web_search`、`web_fetch`、`memory_search`、`memory_read`、`memory_write`、`memory_forget`、`memory_share`、`memory_unshare`、`spawn_subagent`、`load_skill`、`mcp_config`、`ask_user`、`finish` 等。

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
- 聊天里 `mcp_config` 的 `list` / `test` 免确认；`add` / `update` / `remove` / `enable` / `disable` 和 OAuth 变更仍需确认。开启「确认模式」后，测试连接也会确认。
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
- `judge` 角色默认是 `typesafe/<jevModel>`，使用 System One 专用协议；把它改成其他供应商的 `provider/model`（例如 `anthropic/claude-sonnet-4-5`）后，判断层会按 routerplus 解析出的协议调用，并要求模型只返回 JSON 判断。
- `config.json` 写错时保存会被拒绝；如果是手动改坏了文件，应用不会覆盖它，修好 JSON 后重新读取即可。
- 模型 API 的 Key 现在只在 routerplus Connection Catalog（默认 `~/.config/routerplus/config.json`）里；该文件是明文，权限应为 600。旧 `config.json` 的 `apiKey` / `apiKeyRef` 会在升级迁移时移走。
- 自定义工具命令和 Skill 脚本拥有当前用户权限，只使用自己信任的内容。
