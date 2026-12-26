# 知了 0.9.0

常驻 macOS 桌面顶端的 AI 助手，这一版从「一问一答 + 单轮自动执行」升级为真正的桌面 Agent。

## 同版本更新（2026-12-15）

- **本地 `config.json` 全局配置**：供应商、模型角色、API Key、身份提示词、工具和运行参数统一配置；首次启动自动生成完整默认配置，已有 API Key 通过 `apiKeyRef: main` 沿用，不需要重新填写。
- **引导式添加供应商 / 模型**：设置 → 模型与配置，内置 OpenAI、Anthropic Claude、Google Gemini、DeepSeek、Kimi、智谱 GLM、通义千问、OpenRouter、SiliconFlow、Groq、Together、xAI、Mistral、Ollama、LM Studio、自定义；支持从供应商 `/models` 接口拉取模型、本地免 Key 服务、Key 加密保存或直接写进配置。
- **配置页重排**：本地配置文件路径不会再被截断；添加模型改为四步向导和供应商预设卡片。
- **清理前确认**：清空全部聊天记录、删除单条聊天记录、清空追问历史前都会弹出确认。
- **安全与稳定性**：包含代码审计修复（窗口 sandbox / CSP / IPC 来源校验、MCP 配置确认、技能路径限制、危险命令黑名单、上下文压缩与文件搜索修复等）。

## 本次重点

- **主进程 Agent Runtime**：统一工具注册表、计划、工具循环、预算暂停询问、停止、确认、向用户提问；原生 function calling 优先，自动回退 `actions` JSON。
- **多层记忆**：工作记忆 / 会话记忆 / 情景记忆 / 语义记忆 / Skills；BM25 检索、敏感信息拒绝写入、去重、任务记忆、会话摘要。
- **Skills**：`SKILL.md` 渐进加载，内置浏览器搜索、表单填写、Git commit、系统设置等示例；支持导入、在线编辑和路径受限的脚本执行。
- **MCP**：stdio / Streamable HTTP，工具统一命名与风险分级、allow/deny/confirm、resources、断线重连；设置里提供模板和表单一键配置，聊天里也可以直接说「帮我接入 GitHub MCP」让知了自己配置。
- **联网搜索**：DeepSeek Search & Fetch API（`web_search` / `web_fetch`），带来源引用、缓存、错误重试、每任务 20 次搜索上限与暂停询问。
- **内置文件工具**：`fs_*`、剪贴板、当前窗口上下文；写/删前备份，支持任务级回滚；按需文件搜索，不做后台目录监控。
- **自动化和关注任务**：cron / 间隔 / 手动 / app / hotkey 触发；关注任务使用已连接的只读 MCP / 文件 / 联网工具，支持安静时段、摘要、去重、通知收件箱。
- **IM 接入**：Telegram 长轮询 + 飞书官方 SDK 长连接；配对码、私聊白名单、消息去重、预算/提问/确认的按钮与命令、通知路由。设置里是带步骤引导的连接向导。
- **子代理宠物网**：15 套 SVG 形象、透明舞台、点击穿透、实时状态、悬停任务说明、消息动态连线、完成后立即撤下。
- **视觉与上下文增强**：Set-of-mark 截图编号、`observe` 区域放大、AX 变化提示、macOS Vision OCR 兜底、200K 触发自动上下文压缩。
- **设置分页**：基础 / 外观与语音 / Agent / 记忆与技能 / 集成 / 自动化 / 权限与数据；路径配置使用系统文件夹选择器。
- **稳定签名**：签名脚本改用 `codesign --keychain`，后续更新保持应用身份不变，系统权限只需授权一次。

## 安装

1. 下载 `zhiliao-0.9.0-arm64.dmg`，打开后把「知了」拖进「应用程序」
2. 首次启动被 Gatekeeper 拦下是正常的（本地自签名）：
   - 右键点图标 →「打开」→ 再点「打开」
   - 或者 `xattr -dr com.apple.quarantine "/Applications/知了.app"`
3. 首次配置：填 DeepSeek API Key → 给「屏幕录制 / 辅助功能 / 麦克风」权限 → 点「重启知了」

只支持 Apple Silicon（arm64），macOS 14+，在 macOS 26 上验证。

## 说明

- 首次从旧身份换到稳定签名，可能还需要重新授权一次系统权限；之后更新会保持。
- Telegram / 飞书和真实 MCP Server 需要你自己的 Bot Token / 应用凭据或 Server 配置才能联调，代码和 mock 测试已经覆盖主流程。
- 未做 Apple 公证，首次打开按上面步骤绕过 Gatekeeper 即可。

详细用法见仓库里的 [README](../../README.md)、[使用指南](../usage.zh-CN.md)、[架构说明](../architecture.md)。
