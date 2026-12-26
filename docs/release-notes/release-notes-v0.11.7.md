# 知了 0.11.7 · 模型接入统一到 routerplus

常驻 macOS 桌面顶端的 AI 助手。0.11.7 把模型接入配置规范化，并把聊天、Agent、判断、连通测试和模型列表统一交给 [routerplus](https://github.com/eccstartup/routerplus)。

## 模型接入

- 内嵌 routerplus TypeScript 源码（`vendor/routerplus`，上游 commit `cb9463e`），无需额外发布 npm 依赖。
- `config.json` 的供应商新增规范化字段 `routerplus`：支持内置供应商 id、`endpoint`、`params`（如 Cloudflare 的 `account_id` / `gateway_id`）、`extraHeaders`，也支持完整的内联 Provider Preset。
- 聊天、Agent、判断（Jev）、连通测试和模型列表都改由 routerplus 解析 URL、认证头、协议与流式事件。
- 支持 Anthropic Messages、OpenAI Responses、OpenAI Chat Completions、Gemini、System One 等协议；统一处理系统提示、工具调用、工具结果、图片、思考参数和 usage。
- 模型列表支持 OpenAI / Gemini / Cloudflare 三种响应格式，并按 routerplus 的模型发现元数据选择地址。
- 旧版 `baseUrl` / `auth` / `paths` / `thinkingStyle` / `headers` 会自动转换成 routerplus 内联预设，已有 Key 引用、模型角色和自定义 OpenAI 兼容服务无需迁移。
- 默认 DeepSeek / TypeSafe 配置仍保留旧字段，避免已有协议与 Key 引用突然变化；通过向导新添加的供应商会直接写入 `routerplus` 字段。

## 设置页

- 供应商向导改用 routerplus 内置目录，支持选择端点、填写端点 URL 参数、推理强度和 OAuth Access Token；模型列表按 routerplus 的发现配置拉取。
- 判断模型页从预设添加供应商时也会写入规范化的 `routerplus` 配置。
- 版本号统一跟随 `package.json`：关于页读取 `app.getVersion()`，设置页使用构建时注入的版本并移除旧的 `0.11.3` 占位兜底。

## 验证

- `npm test`：59 个测试文件 / 257 个测试全部通过。
- `npm run typecheck`、`npm run build` 通过。
- `npm run pack` / `npm run dist` 可构建带稳定本机签名的 macOS arm64 应用和 DMG。
- 本次发布 macOS arm64。

## 下载

从 [Releases](https://github.com/eccstartup/desktop-ai/releases/tag/v0.11.7) 下载 `zhiliao-0.11.7-arm64.dmg`，或者直接在应用的「设置 → 权限与数据 → 软件更新」里检查更新。

## 从 0.11.6 升级

- 覆盖安装即可，配置、API Key、历史对话、记忆、身份、协作记录、资料、任务、目标、承诺候选、规则与通知都会保留。
- 旧版供应商配置不用手动迁移；想使用 routerplus 的端点选择、URL 参数和跨协议支持，可以在「添加供应商 / 模型」里重新保存对应供应商。
