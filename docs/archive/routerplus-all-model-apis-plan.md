# routerplus 全模型 API Provider 目录计划

> 目标：routerplus 不只覆盖 LLM 对话，还要把**所有常见的模型 API 类型**都收进 Provider Catalog，
> 让应用通过 routerplus 的 Provider/Option 列表发现 API、填 Key、拉模型，而不是各自维护。
> 本计划由 routerplus 仓库实施并持续搜索/更新；知了这边等 routerplus 更新后接入。

## 现状（2026-12-22，routerplus `b4deefd`）

- `catalog/providers.json`：28 家 provider、60 个 endpoint。
- `protocol` 只有 `messages`（55 个 endpoint）和 `systemone`（5 个）。
- 调用层支持 7 种 **对话**协议（Anthropic Messages、OpenAI Responses、OpenAI Chat
  Completions、Gemini generateContent、Gemini Interactions、Kiro、System One）。
- **没有** realtime、ASR、TTS、embedding、rerank、image、video、music、moderation、OCR 等。
- `alibaba`（阿里云百炼）也只有 4 个 Anthropic 兼容的 chat endpoint，没有百炼的实时语音。
- 结论：routerplus 现在是「LLM 对话 provider 预设」，不是「全部模型 API 目录」。

## 1. 要覆盖的 API family

按「同一种调用形状」分 family；每个 provider 的每个 endpoint 必须归到一个 family。
下表厂商只是**搜索起点**，routerplus 侧逐家核实官方文档后才写入 catalog。

| family | 用途 | 搜索起点（待核实） | 优先级 |
| --- | --- | --- | --- |
| `chat` | 文本/多模态对话（现有） | OpenAI、Anthropic、Gemini、DeepSeek、Qwen、Kimi、GLM、OpenRouter、xAI、Ollama… | P0 已有，补全 |
| `realtime` | 实时语音到语音（WebSocket / WebRTC） | OpenAI Realtime、Qwen Realtime（千问实时语音）、Gemini Live、Azure OpenAI Realtime、豆包 Realtime、MiniMax Realtime、xAI Voice、ElevenLabs Conversational AI | P1 |
| `speech_to_text` | 语音转文字 ASR | OpenAI Audio Transcriptions、DeepSeek `/v1/tools/asr`、阿里 Paraformer、腾讯、百度、讯飞、Azure Speech、Google STT、Groq Whisper、Mistral Voxtral、ElevenLabs Scribe、Deepgram、AssemblyAI | P1 |
| `speech_translation` | 语音翻译 | OpenAI Audio Translations、Google / Azure Speech translation | P2 |
| `text_to_speech` | 文字转语音 TTS | OpenAI Audio Speech、DeepSeek `/v1/tools/tts`、阿里 CosyVoice、腾讯、百度、讯飞、MiniMax speech、ElevenLabs、Google TTS、Azure、Fish Audio、火山 | P1 |
| `embeddings` | 文本向量 | OpenAI、Cohere、Voyage AI、Jina、Google、Mistral、阿里、智谱、百度、BGE / SiliconFlow | P2 |
| `rerank` | 重排序 | Cohere、Jina、Voyage、阿里 gte-rerank、BGE reranker（SiliconFlow 等） | P2 |
| `image_generation` | 文生图 | OpenAI Images、Google Imagen / Gemini 图像、Stability、Black Forest Labs FLUX、阿里 Wanx、MiniMax、xAI Image、Replicate / fal | P2 |
| `image_edit` | 图生图 / 编辑 | OpenAI Images edits、Gemini、FLUX Kontext、Stability、阿里 | P3 |
| `video_generation` | 文/图生视频 | Google Veo、OpenAI Sora、Kling、Seedance（豆包）、MiniMax Hailuo、Runway、Luma、阿里 Wan | P3 |
| `music_generation` | 音乐生成 | Suno、ElevenLabs Music、Google Lyria | P3 |
| `moderation` | 内容审核 | OpenAI Moderation、Azure Content Safety、Google 安全分类 | P3 |
| `ocr` | OCR / 文档解析 | Mistral OCR、Google Document AI、Azure Document Intelligence、阿里 / 腾讯 / 百度 OCR | P3 |
| `3d_generation` | 3D 模型生成 | Meshy、Tripo、Stability 3D、腾讯混元 3D | P4 |
| `embedding` 之外的专用 API（如语音克隆、声音设计） | 可用 `other` 或继续拆 family | ElevenLabs Voice Design、Fish Audio Voice Clone 等 | 视搜索情况 |

> 每加一个新 family，先定「请求形状 / 响应形状 / 认证方式 / 模型列表怎么拿」，再大规模加厂商。

## 2. 数据结构（建议，字段名可按 routerplus 现有风格定）

目前 `ProviderEndpoint` 只有 `base_url` / `messages_path` / `protocol`（`messages|systemone`）/
`example_models` 等。新 family 需要在 `endpoints[]` 上扩展能力，类似：

```jsonc
{
  "id": "qwen_realtime",
  "display_name": { "zh": "通义千问实时语音", … },
  "homepage": "https://…",
  "docs_url": "https://…",
  "api_key_url": "https://…",
  "auth": { "type": "api_key", "header_name": "Authorization", "header_format": "bearer" },
  "url_params": [ { "id": "workspace_id", … } ],
  "endpoints": [
    {
      "id": "beijing",
      "family": "realtime",
      "transport": "websocket",
      "base_url": "wss://cn-beijing.maas.qianwenaiapi.com",
      "path": "/api-ws/v1/realtime?model={model}",
      "protocol": "qwen_realtime",
      "headers": { … },
      "example_models": ["qwen-audio-3.1-realtime-flash", …]
    }
  ]
}
```

建议的 schema 变更：

- **`family`**（endpoint 必填，向后兼容时旧 endpoint 可默认 `chat`）：上表枚举，独立于 protocol。
  同一个 provider 可以有多个 family 的 endpoint（OpenAI 就有 chat + realtime + audio + embedding…）。
- **endpoint 的 URL 表示**：
  - `transport`：`http`（默认）| `websocket`（之后可加 `webrtc` 等）。
  - 现在的 `messages_path` 泛化成 `path` / 保留 `messages_path` 兼容别名；必须支持 query
    模板（如 `?model={model}`）和 `{model}` / `{url_param}` 占位。
  - realtime 的 `base_url` 用 `wss://…`；WebSocket 子协议、握手头等用 endpoint 级 `headers` /
    `required_headers` 表达。
- **protocol**：协议枚举扩展，或拆成 `family` + `api_style`；现有 `messages` / `systemone`
  与 `apiStyleFor` 的推导保持兼容。
- **auth**：目前 auth 类型与 chat 协议绑定（api_key / openai_* / gemini_* / oauth）。
  补通用 `bearer` / `header` / `query` 认证，让 Azure（`api-key` header）、Google（query
  key）等非 OpenAI 形状也能进 catalog。
- **模型发现 / 示例**：`model_discovery.envelope` 目前只有 openai / gemini / cloudflare
  等对话模型列表格式，需要加各 family 常见的模型清单接口格式；没有列表 API 的厂商至少把
  常用模型放 `example_models`，App 也可以手填 model id。**不要**把模型能力、价格、temperature、
  thinking 等 App 参数写进 provider catalog（维持之前的分工）。
- **来源**：建议给 endpoint 加可选 `source_url` / `verified_at`（或供应商级 `sources[]`），
  记录这条配置来自哪份官方文档、哪天核对的；catalog 要可审查、可复查。
- **凭据**：Provider Catalog 不存 Key；Key 在 Connection Catalog（`connections[]` 的
  `api_key`，空字符串可占位），由 routerplus 的 connection-template 自动生成每个
  endpoint 一条空 Key 模板（28×60 会变成新的全部 endpoint 数）。

## 3. routerplus 仓库要改什么

1. **schema / 类型 / 校验**（三语言）
   - `schema/provider-preset.schema.json`（+ catalog）：加 `family`、`transport`、`path` 等。
   - `typescript/src/types.ts`、`config.ts`、`validate.ts`、`connection.ts`：
     `EndpointFamily`、`Transport`、protocol 枚举、URL 模板(query)。
   - Python `config.py` / `connection.py`，Rust `config.rs` / `connection.rs` 同步。
   - `testdata/config-cases.json` 加 family、transport、query 模板、新 auth 的夹具。
2. **Connection Catalog / 模板**
   - `connection-template.json` 由 `catalog/providers.json` 重新生成：新增 endpoint 自动成为
     「常用模型 API」空 Key 模板项（`id` 仍 `<provider>-<endpoint>`，稳定不变）。
   - `docs/config-format.md` 的 Connection Catalog 一节说明：模板里现在包含全部 family，
     不只 chat。
3. **调用层**
   - 第一阶段先做到「**目录 + 配置解析**」：provider 能被解析、endpoint 能解析出 URL / headers /
     auth、Connection Catalog 能存 Key；不要求 routerplus 立刻实现该 family 的调用。
   - 之后按优先级给常用 family 加 `call*` API / 适配器：`realtime`（WebSocket）、
     `speech_to_text` / `text_to_speech`（multipart / 二进制响应）、`embeddings`、`images` 等。
     每种都先有 `call-*.md` 文档与共享 `call-cases.json` 夹具。
   - 不做「猜测式」protocol 推断：未支持的 family endpoint 解析出 `api_style` / metadata 即可。
4. **文档**
   - README 增加「模型 API family 覆盖表」，每个 family 列出已覆盖 provider 数 / endpoint 数。
   - `docs/config-format.md` 给出每个 family 的示例 endpoint（realtime 的 wss、TTS 的
     `/audio/speech`、embedding 的 `/embeddings`…）。
   - `docs/calling-models.md` 标注哪些 family 已能调，哪些只有配置。
5. **测试**
   - 三语言共享夹具：family 未知 / transport 未知 / 缺 path / wss base_url / query 模板等
     正反例都要覆盖。
   - 生成模板测试：所有 catalog endpoint 都进模板、id 唯一、`api_key: ""`、无 model。

## 4. 搜索与添加方法（给 routerplus 侧）

### 4.1 搜索资料源

- 官方 API 文档（docs / API reference / SDK README / OpenAPI / protobuf / 官方 GitHub）。
- 官方模型页 / 定价页（拿当前模型 ID 与 `example_models`）。
- 官方「模型列表」接口（能发现的放 `model_discovery`）。
- 横向对照（只用来找遗漏，最终仍回官方核实）：
  - LiteLLM Providers 文档、models.dev 的 provider/model 列表、OpenRouter 模型页、
    Cloudflare AI Gateway / Vercel AI Gateway 的 provider 清单、
    Open WebUI / LibreChat / Cline / Continue 等开源客户端的 provider 列表。
- 这些第三方页面只当线索；endpoint、URL、认证头必须以官方文档为准。

### 4.2 每家 provider 的搜索清单（逐项打勾）

- [ ] 有没有非 chat 的模型 API：realtime / ASR / TTS / embedding / rerank / image / video /
      music / moderation / OCR / 3D？
- [ ] 官方 base URL / region host / WebSocket host；path / query 模板。
- [ ] 认证方式：Bearer？`x-api-key`？`api-key`？query key？workspace/region header？
- [ ] 模型列表获取方式（`GET /models`、其它格式、或只有静态示例）。
- [ ] 全量模型 ID / 常用 `example_models`。
- [ ] URL 参数（region、workspace、account、gateway、deployment 等）及是否必填。
- [ ] 端点需要的额外 header（`anthropic-version`、`api-version`、realtime 子协议等）。
- [ ] 官方文档链接与核对日期。
- [ ] 是否有 OpenAI 兼容端点可以复用现有 provider pattern（有也仍要标 family / path）。
- [ ] 是否有地区 / 订阅 / 按量 / Token Plan 等多端点，需要拆多个 endpoint。

搜索 query 模板（在官方站内开）：
`<vendor> API reference <family> endpoint`、`<vendor> realtime websocket URL`、
`<vendor> text to speech API curl`、`<vendor> embeddings endpoint base_url`、
`<vendor> models list API`、`<vendor> openai compatible endpoint`。

### 4.3 验收标准（每个 family / provider）

- 官方文档能复现：base_url + path + auth + model 字段位置正确；示例 cURL 能对上。
- 至少覆盖 `example_models` 里的当前常用模型；模型列表接口可用则配置 discovery。
- provider endpoint 全进 Connection Catalog 模板，`api_key` 空、无 model，权限 0600。
- 三语言解析一致、测试全绿、文档覆盖表更新、来源链接可查。
- 同一 provider 多端点不重不漏；重复 id 校验报错。

## 5. 建议执行顺序

1. **Phase 0**：schema + `family` / `transport` / `path` / 通用 auth + 模板生成 + 测试夹具。
2. **Phase 1（先补你刚问的语音）**：`realtime`（Qwen Realtime 北京 / 新加坡 / Token Plan、
   OpenAI Realtime、Gemini Live、Azure、豆包、MiniMax…），再 `speech_to_text` + `text_to_speech`。
3. **Phase 2**：`embeddings`、`rerank`、`image_generation` / `image_edit`。
4. **Phase 3**：`video_generation`、`music_generation`、`moderation`、`ocr`、`3d_generation`。
5. **Phase 4**：按第三方 provider 清单做覆盖度审计，列缺口；之后每次更新 catalog 时同步
   重建 connection-template，并保留 coverage 表。

## 6. routerplus 更新后知了这边怎么接

- 知了更新 `vendor/routerplus`，按新增 `family` 更新 UI：
  - `realtime`：`voiceRealtime` 的 `region` / `workspaceId` / Key / URL 改由 Connection Catalog
    的 `qwen-realtime` connection 提供；知了 config 只留 `enabled`、`model`、`voice`、
    `turnDetection`、`maxHistoryTurns`。
  - `speech_to_text` / `text_to_speech`：替换现在读 `deepseek` provider 的 `baseUrl` /
    `paths` / Key 的路径；`models.roles.asr` / `tts` 等只选 provider/model，URL/Key 走 catalog。
  - `embeddings` / `image` 等若知了要做对应功能，同样 `id` 从 Connection Catalog 选，
    模型参数留在知了 config。
- 知了 `models.providers` 里遗留的 `baseUrl` / `paths`（现在给 ASR / TTS / 搜索 / 抓取用）
  可以随这些 family 的 catalog 覆盖逐项删掉。
- 非模型工具服务（web_search / fetch）是否也进 routerplus，由 routerplus 决定它是否想扩
  「tool API」；至少当前的 ASR / TTS / 实时语音是模型 API，应优先归 routerplus。
