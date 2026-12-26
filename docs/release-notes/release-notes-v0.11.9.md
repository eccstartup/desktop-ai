# 知了 0.11.9 · 模型配置统一到 routerplus

常驻 macOS 桌面顶端的 AI 助手。0.11.9 把模型 API 和千问实时语音的配置都交给 routerplus 的 Connection Catalog 统一管理，并同步升级 routerplus 目录到 49 家 provider / 337 个 endpoint。

## 模型配置统一到 routerplus

- 模型 API 的基础配置（provider / endpoint / URL / params / api_key）改由 `~/.config/routerplus/config.json` 的 `connections[]` 管理（可用 `ROUTERPLUS_CONFIG_PATH` 覆盖路径）。知了 `config.json` 只保留模型清单 / 能力 / 价格 / 思考参数和 `models.roles` 选择（`<connection id>/<model>`）。
- 同一个 provider / 模型需要多把 Key 时，可以建多条不同 `id` 的 connection，角色按 connection id 选择。
- 升级首次启动自动迁移：旧 `config.json` 里的 provider `routerplus` / `apiKey` / `apiKeyRef` 与旧的单连接 `~/.config/routerplus/connection.json` 会生成 Connection Catalog；旧单连接文件改名为 `connection.json.bak`。已有 Connection Catalog 时不会覆盖。
- 设置页「模型与密钥」显示 Connection Catalog 状态和条数，也可以点「加载 routerplus 常用模型 API 模板」把内置的 49 家 provider × 337 个 endpoint 模板 connection（`api_key: ""`、无 model）追加进来，不覆盖已有项。设置页保存供应商连接 / Key 时写回 Connection Catalog，不再写进 `config.json`。
- 同步 routerplus 源码到 `3b1ed69`：目录新增 realtime / ASR / TTS / embeddings / rerank / 图像等 model family，新增 `callEndpoint` 通用调用与静态目录刷新。
- 新增 `qianwen`（千问AI平台）provider，收录北京 / 新加坡的 Anthropic 兼容（`/apps/anthropic`）、OpenAI 兼容（`/compatible-mode/v1`）和 Qwen-Audio-Realtime WebSocket 端点。
- 「添加供应商 / 模型」只列 `chat` 端点，聊天模型候选只取 chat 端点的示例模型；SiliconFlow、Groq、Together、Mistral、LM Studio 等旧手写预设已进入 routerplus 目录，不再单独维护。

## 千问实时语音

- 实时语音的连接信息改由 routerplus Connection Catalog 的 `qwen-realtime` connection 管理：`provider=qianwen`，`endpoint` 为 `realtime_beijing` / `realtime_singapore`，URL / 认证头 / 业务空间头都由 routerplus 解析。
- 千问实时语音地址为 `wss://cn-beijing.maas.qianwenaiapi.com/api-ws/v1/realtime?model=...`（新加坡为 `wss://ap-southeast-1.maas.qianwenaiapi.com/...`）；API Key 为千问AI平台（platform.qianwenai.com）的 Key。
- 知了 `config.json` 的 `voiceRealtime` 只保留 `enabled` / `model` / `voice` / `turnDetection` / `maxHistoryTurns`。首次启动会把旧的 `region` / `workspaceId` 和加密存储里的 `qwen-realtime` Key 迁入这条 connection（北京 → `realtime_beijing`、新加坡 → `realtime_singapore`，业务空间写进 `X-DashScope-WorkSpace` 请求头）。
- 设置页的实时语音区块显示 routerplus connection 状态、解析后的 URL 和目录里的 example_models，可切换北京 / 新加坡端点；修改端点、业务空间、API Key 都写回 Connection Catalog。
- 已知边界：routerplus 目录还没有 Token Plan（`sk-sp-`）的实时语音端点，Token Plan 实时语音会回退普通语音链路。

## 验证

- `npm test`：63 个测试文件 / 286 个测试全部通过。
- `npm run typecheck`、`npm run build`、`npm run pack` 和 `npm run dist` 通过。
- 本次发布 macOS arm64。

## 下载

从 [Releases](https://github.com/eccstartup/desktop-ai/releases/tag/v0.11.9) 下载 `zhiliao-0.11.9-arm64.dmg`，或者直接在应用的「设置 → 权限与数据 → 软件更新」里检查更新。

## 从 0.11.8 升级

- 覆盖安装即可，配置、API Key、历史对话、记忆、身份、协作记录、资料、任务、目标、承诺候选、规则与通知都会保留。
- 千问实时语音的旧配置会自动迁移到 routerplus Connection Catalog 的 `qwen-realtime` connection，不需要重新填写 Key。
- 首次启动后模型 API 配置会统一到 `~/.config/routerplus/config.json`；旧的 `config.json` 中的 provider 连接字段自动移除。
