# 知了 0.11.4 · 判断模型多提供商与设置图标修正

常驻 macOS 桌面顶端的 AI 助手。0.11.4 修正了设置页左上角的应用图标，并让「自动判断」不再只能使用 TypeSafe Jev：DeepSeek、OpenAI、Claude、Gemini 等任意已配置的 OpenAI 兼容 Chat 模型都可以作为判断模型。

## 设置页图标

- 设置页左上角的 logo 改为应用图标「小美」（三花猫），与关于页、应用图标和状态栏图标保持一致；不再使用旧的知了吉祥物。

## 自动判断（Jev）支持更多提供商

- 「模型与判断 → 自动判断（Jev）」新增判断提供商与判断模型选择。
- 保留 TypeSafe Jev：继续使用 System One 专用协议 `/v1/systemone`，只下判断、不生成正文，原有 Jev Key / 端点 / 模型配置继续生效。
- 新增 OpenAI 兼容 Chat 协议：把「目标完成了吗（noul）」「界面现在是什么状态（choice）」等问题转成只返回 JSON 的提示词，解析模型输出并归一化成同一套 `answers` 结果；支持代码块包裹的 JSON，choice 会按 criteria 归一化。
- 判断模型角色 `models.roles.judge` 与页面联动：选择 TypeSafe 会同步 `jevModel`，选择其他供应商会把 `judge` 角色写成 `供应商/模型`，请求走该供应商的 Chat Completions 路径。
- 可以从内置预设一键添加提供商并设为判断模型：OpenAI、Anthropic Claude、Google Gemini、Kimi、智谱 GLM、通义千问、OpenRouter、SiliconFlow、Groq、Together、xAI、Mistral 等；添加后可直接在页面里保存该供应商的 Key，或跳到「模型与密钥」配置。
- 判断测试按钮现在测试当前选中的提供商、模型与 Key，并显示使用的 token 数。

## 验证

- 新增 `test/judge.test.ts`：覆盖 TypeSafe 默认协议、Chat 协议请求与 JSON 解析、非 JSON 响应错误提示、缺少 API Key。
- `npm test`：51 个测试文件 / 209 个测试全部通过。
- `npm run typecheck`、`npm run build` 通过。

## 下载

从 [Releases](https://github.com/eccstartup/desktop-ai/releases/tag/v0.11.4) 下载 `zhiliao-0.11.4-arm64.dmg`，或者直接在应用的「设置 → 权限与数据 → 软件更新」里检查更新。

## 从 0.11.3 升级

- 覆盖安装即可，配置、API Key、历史对话、记忆、身份、协作记录、资料、任务、目标、承诺候选、规则与通知都会保留。
- 默认判断模型仍是 TypeSafe Jev，行为不变；想换成其他模型时可到 设置 → 模型与判断 → 自动判断（Jev）选择或添加提供商。
- 如果选择的是 OpenAI 兼容 Chat 模型，需要确保该供应商已配置 Key；DeepSeek 会复用「模型与密钥」里的 DeepSeek API Key。
