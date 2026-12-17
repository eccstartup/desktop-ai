# 知了 · 桌面 AI 助手

**一只停在屏幕顶端的小虫子。看得懂你在看什么，也能替你把事情做完。**

[![License: MIT](https://img.shields.io/badge/License-MIT-green.svg)](LICENSE)
[![Latest release](https://img.shields.io/github/v/release/eccstartup/desktop-ai?label=release)](https://github.com/eccstartup/desktop-ai/releases/latest)

当前版本：**0.10.2**（所有桌面一致模式）。新版本说明见 [0.10.2 发布说明](docs/release-notes-v0.10.2.md)。

知了不是另一个需要你复制粘贴的聊天窗口。它常驻在 macOS 桌面顶端：选中文字按 `⌥Space`、框一块屏幕按 `⌥⇧Space`、点它一下或者直接开口，它就在你正在用的应用里回答问题。需要动手时，它也能通过无障碍树、鼠标键盘、文件系统和终端去点按钮、填表单、整理文件、跑命令——写入和删除前有备份，高风险操作有确认和硬边界。

它同时是一个**桌面多智能体系统**。知了、小美、小工、小蜜等身份各有独立的工作区、工具、模型、记忆和权限，可以跨桌面发消息、委托任务、读取工作进度、共享你明确选择的上下文。0.10.2 新增的「所有桌面一致」模式让同一组智能体在每个桌面以同一份布局出现，切换桌面不再残留上一桌面的宠物；想保留各桌面不同搭档时，原来的「按桌面分别调出」模式也还在。

如果你经常在浏览器、文档、IDE、终端和 IM 之间来回切换，或者希望 AI 不只是给建议、而是真的把下一步做完，知了就是为这些场景准备的。

## 你可以用它来

- **就地提问**：在 Safari、微信、PDF、IDE、终端里选中文字 → `⌥Space`；或在屏幕上框一块区域 → `⌥⇧Space`。
- **看清屏幕**：框选提取文字、翻译、转表格；点身体或 `⌥A` 截图提问。
- **语音对话**：点右耳或 `⌥V` 打电话，连续交流，回答可随时打断。
- **真的动手**：点亮 ⚡ 说一句目标，它会抓屏、规划、调用工具、操作界面并复核结果。
- **记住与主动**：Memory 记住偏好与项目上下文；Skills / MCP 复用工作流；关注任务、自动化、Telegram / 飞书在后台替你盯着。
- **多个伙伴一起干**：直接点名「让小美查一下」「让小工修一下」，消息、委托、工作内容共享和协作线程都有记录。
- **本地、可控**：模型、API Key、提示词、工具和权限都在本机配置；默认配置就能用，写入 / 删除有备份，危险操作要确认。

## 界面预览

![桌面宠物](docs/screenshots/pet.png)

| 回答气泡 | 完整面板 |
| --- | --- |
| ![气泡](docs/screenshots/bubble.png) | ![面板](docs/screenshots/panel.png) |

| 框选识图 |
| --- |
| ![框选](docs/screenshots/overlay.png) |

---

## 桌面上的它

桌面上的知了身体就是按钮：

| 部位 | 动作 |
| --- | --- |
| **头** | 展开 / 收起完整面板 |
| **左耳** | 框选屏幕，提取文字 / 翻译 / 表格 / 提问 |
| **右耳** | 打电话：连续语音对话，可随时打断 |
| **身体** | 点一下看屏幕（截图挂到输入框）；按住拖动换位置 |

配合全局快捷键：`⌥Space` 划词提问、`⌥⇧Space` 框选、`⌥V` 通话、`⌥A` 看屏幕、`⌥Z` 面板、`⌘N` 新对话、`⌥⇧Esc` 停止当前桌面工作、`⌥⇧M` 打开智能体菜单。

## 下载安装

到 [Releases](https://github.com/eccstartup/desktop-ai/releases) 下载最新的 `zhiliao-x.y.z-arm64.dmg`：

1. 打开 DMG，把「知了」拖进「应用程序」
2. 第一次打开被 Gatekeeper 拦下是正常的（本地自签名，没做 Apple 公证）：
   - 右键点图标 →「打开」→ 再点「打开」，或者
   - 终端执行 `xattr -dr com.apple.quarantine "/Applications/知了.app"`

只支持 Apple Silicon（arm64），系统要求 macOS 14+，在 macOS 26 上验证。

## 第一次用（三步）

1. **填 API Key**：点头 → 右上角滑杆图标 → 设置 → 把 [platform.deepseek.com](https://platform.deepseek.com/) 的 Key 粘进去 → 保存 → 测试连通
2. **给权限**：设置 → 权限，把「屏幕录制」「辅助功能」「麦克风」打开
3. **重启**：点设置里的「重启知了」（macOS 对这三个权限只认重启后的进程）

> 每次重新构建签名后，macOS 可能会把授权当成「另一个 app」而失效。知了用的是固定的自签名身份，同版本内不会掉；换新版本若掉了，去系统设置里把「知了」删掉再重新添加一次即可。

## 怎么用

### 1. 划词就问

在 Safari、微信、PDF、VS Code 里选中一段文字 → `⌥Space` → 气泡里直接出结论。

- 有辅助功能权限：直接读选区，**不动你的剪贴板**
- 没有：退回读取剪贴板（先 `⌘C` 再按也行）

### 2. 框一块屏幕来问

`⌥⇧Space` 或点左耳 → 拖一个框 → 工具条上选：

| 按钮 | 结果 |
| --- | --- |
| 提取文字 | 只出字，保留换行，代码自动包代码块 |
| 翻译 | 中文→英文、其他→中文，逐行对应 |
| 表格 | 转成 Markdown 表格 |
| 问这个 | 图挂到输入框，你再说想问什么 |

框选时可以在选区里点一个**红点**，它会优先解释红点处。

### 3. 语音

- **点右耳 / `⌥V`**：打电话。它听你说、用 DeepSeek ASR 转写，回答用语音读出来；**它讲话时你直接开口就能打断**（打断前会先做一次 ASR 确认，避免被噪音误触）
- 朗读引擎可切：macOS 系统语音（免费离线）/ DeepSeek 语音（Stella、Tide，约 ¥0.3/千字）

### 4. 看屏幕 & 动手

**普通看屏**：点身体 / `⌥A` / 眼睛图标 → 抓一张图挂到输入框，然后你说要做什么。

**自动模式**：点亮输入框左边的 ⚡，然后说一句**目标**：

> 在 Safari 里搜一下上海天气
>
> 把这张表单的姓名和手机号填好，提交前停下

它会自己循环：抓屏 → 规划 → 调用工具 → 等界面稳定 → 再抓屏复核；循环在主进程 Agent Runtime 里运行，默认不限制轮数（可在设置里配置预算，达到上限会暂停询问）。执行中在输入框按 Enter 会作为**引导**送到下一个安全边界；工具栏可暂停/继续、接管当前桌面，或把下一条输入排到任务后。右侧停止键仍会立即停止，未处理的引导会退回输入框。

动作集（参考 Selenium）：

| 动作 | 说明 |
| --- | --- |
| `press` / `set_value` / `focus` | 按无障碍元素操作：点按钮、填输入框、聚焦（最稳） |
| `click` / `double_click` / `right_click` | 按相对坐标点（0~1），用于没有无障碍元素的地方 |
| `type` | 输入文字（剪贴板 + ⌘V，中文长文本都行） |
| `key` | 快捷键，如 `cmd+a`、`enter`、`tab` |
| `scroll` / `wait` | 滚动 / 等待 |
| `open` / `activate` | 打开网址 / 切换到某个应用 |
| `shell` | 在终端里跑命令，输出贴回卡片（默认拦截 `sudo`、`rm -rf /` 这类危险命令） |

执行引擎：鼠标键盘走 **CGEvent 真实事件**，输入走**剪贴板 + ⌘V 并还原**，界面定位走**无障碍树（AXUIElement）**，每步之后等无障碍树指纹稳定再继续。

### 5. 桌面多智能体（0.10.0）

设置 → 智能体，在多智能体里可选「按桌面分别调出」或「所有桌面一致」两种使用方式。第一次进入多智能体模式会自动生成小美、小工、小蜜三个带独立工作区的身份（不会自动显示）；之后可以新建、复制、编辑身份，每个身份有自己的工作区、工具 / MCP / Skills、权限档案、模型和声音。

把宠物请到桌面上：菜单栏知了入口 / 右键任意宠物 / `⌥⇧M`。按桌面分别调出时，选择「在当前桌面显示」，每个桌面可以同时显示多只宠物，也各有自己的当前宠物；选择「所有桌面一致」时，显示 / 隐藏、当前宠物、宠物位置和浮层都在所有桌面同步（每个身份只保留一组窗口），新建桌面也会继承，切换桌面时不会残留上一桌面的宠物。

点开任意一只宠物，直接说人话就行：

> 你和小美说句话。
>
> 让小工修一下失败的测试，再把结果告诉我。
>
> 看看小美现在做到哪了。

普通聊天里只要叫得出对方的名字，或问「桌面上还有哪一个智能体」，就会自动交给 Agent Runtime 处理，不需要先点亮 ⚡。它们之间可以跨桌面发消息、委托任务、读取工作进度、共享你明确选中的内容；消息默认免确认，任务委托首次确认后记住信任，共享上下文每次确认。

每个身份只能用自己的工作区、工具和权限，协作不会把这些带走。按桌面分别调出时，隐藏宠物会停止它在这个桌面的工作；所有桌面一致模式下，隐藏会同时作用于所有桌面并停止它的全部工作。`⌥⇧Esc` 只停当前桌面；活动连线只画在同一个桌面里可见的宠物之间。完整用法和排障见 [桌面多智能体使用指南](docs/desktop-agents-guide.zh-CN.md)。

![身份形象：知了和 15 只不同品种的小猫](docs/screenshots/avatars.png)

### 6. 更多能力：Memory / Skills / MCP / 联网 / 主动 / IM

设置页里新增了「能力」区块（向下滚动找到 Agent 运行时、联网搜索、记忆、Skills、MCP、关注任务、IM、宠物网）：

- **Memory**：用户偏好、环境事实、任务经历；BM25 检索，跨会话生效；密钥/密码等敏感内容拒绝写入；设置里可搜索、删除、清空。
- **Skills**：`SKILL.md` + `scripts/` + `references/`/`assets/`，内置 `browser-search` / `form-fill` / `git-commit` / `mac-settings`；设置里可导入文件夹、启停、删除；随附参考文件按需读取，不必全部塞进上下文。
- **MCP**：兼容 `mcpServers` JSON，支持 stdio 与 Streamable HTTP；`mcp__<server>__<tool>` 统一注册，支持 allow/deny/确认与风险分级；工具很多时先通过 `tool_search` 按需发现，小规模连接继续直接调用，也可按 Server 设置 `auto` / `direct` / `deferred`；远程 MCP 支持 OAuth（metadata 发现、动态注册、PKCE、浏览器授权、token 加密保存与刷新）；设置里提供模板/表单/保存并测试，聊天里也可以直接说「帮我接入 GitHub MCP」让知了自己配置；也可以直接编辑 `mcp.json`。
- **资料**：设置 → 运行与能力 → 资料，可导入 Markdown/TXT/JSON/CSV 或网页正文，按标题切块并本地 BM25 检索；智能体按需调用 `list_materials` / `search_materials` / `read_material`，可共享给所有身份或归属某个智能体；只读，不会自动写入 Memory。
- **能力包**：本地导出/导入 Skills + MCP 服务器配置，方便换机或分享；不含 MCP 密钥和 OAuth token，导入的 MCP 默认停用。
- **联网搜索**：DeepSeek Search & Fetch API（`web_search` / `web_fetch`，复用现有 Key）；默认每任务最多 20 次 `web_search`，达到上限暂停询问；回答带 `[n]` 来源。
- **上下文压缩**：默认达到 200K tokens 自动压缩，保留目标、约束、来源、最近观察；设置里可改阈值/目标比例。
- **人类控制与恢复**：运行中可引导/排后续/暂停/接管当前桌面；暂停会释放 UI 执行权，恢复前重新观察界面；停止时把未处理的引导退回输入框。
- **可恢复任务**：任务检查点和事件日志保同一任务身份，恢复预算/计划/上下文；工具执行前记录意图，崩溃后对 UI、写入、网络等副作用不盲目重放，先标记结果未知并重新观察。
- **证据与完成验证**：截图/AX 观察和超长工具输出保存在本地任务证据/ artifact 中，可按需回看或分段读取；`finish` 可带文件、窗口、应用、界面文本等检查，通过才标为已验证，否则明确标为未验证；任务卡可点开最后画面。
- **视觉增强**：`observe` 支持 Set-of-mark 控件编号、区域放大、AX 变化提示；AX 读不到时可用系统 OCR 兜底。
- **项目上下文与 Thinking 深度**：项目根目录通过系统文件夹选择器选择 + 项目指令、项目记忆作用域；设置里可选 Thinking 深度（关闭 / 首轮规划 / 每轮，默认关闭以速度优先），输入框「深度」按钮可对本次任务启用首轮 thinking。
- **失败复盘**：失败任务生成教训候选，可在设置里采纳为记忆。
- **文件 / 工作区**：内置 `fs_list/read/search/write/append/move/delete`、`clipboard_*`、`get_context`；写/删前备份，任务卡可回滚。
- **主动智能体（关注任务）**：自然语言目标 + cron/间隔 + 通知策略，使用已连接的只读 MCP/文件/联网工具；`notify_user` 去重、安静时段、收件箱；不是专用邮件连接器。
- **IM 接入**：Telegram（Bot API 长轮询）与飞书（官方 Node SDK 长连接）；设置里是带步骤引导的连接向导，保存 Token 会自动测试并显示 Bot 用户名，生成配对码后可一键打开机器人配对（也支持 `/start pair_<码>`）；支持 `/new`、`/stop`、`/status`、`/continue` 等命令与按钮。Telegram 支持收发图片（Agent 可用 `send_image` 把截图/本机图片发回聊天，也可以直接接收用户发来的图片）；飞书目前仅文本。
- **子代理宠物网**：`spawn_subagent` 派生的子代理显示为桌面透明舞台里的小宠物（15 只不同品种小猫的 SVG 形象），头顶实时状态，悬停显示 `taskLabel` 短任务说明，完成后立即撤下；父子/兄弟通信有动态连线；关闭不影响子代理执行。
- **桌面多智能体**：多身份、按桌面显示或所有桌面一致显示、跨桌面消息 / 委托 / 共享上下文、委托信任与协作线程；详见 [桌面多智能体使用指南](docs/desktop-agents-guide.zh-CN.md)。
- **自动化**：定时 / 间隔 / 手动目标，按 `allowTools` 限制权限，结果进收件箱并可通知。
- **任务轨迹**：`userData/runs/<taskId>.jsonl`（脱敏），设置里可关闭。
- **任务事件与证据**：`userData/events/<taskId>.jsonl` 记录执行意图/结果/暂停/恢复等；`userData/evidence/<taskId>/` 保存观察，`userData/artifacts/<taskId>/` 保存超长工具输出；默认 7 天后清理证据，可在设置里调保留期或一键清空；不进入通用日志、不上传。
- **行为评测入口**：`npm run eval` 运行脚本化桌面智能体行为评测（控制、恢复、验证、证据、MCP 发现）；普通单元/集成测试仍用 `npm test`。

### 7. 历史 & 花费

- 面板右上角时钟图标：翻历史、点一条恢复上下文继续聊
- 设置 → 花费：今天 / 本月 / 累计（按 deepseek-flash 官方价估算）

### 快捷键总表

| 快捷键 | 作用 |
| --- | --- |
| `⌥ Space` | 划词（或剪贴板）提问 |
| `⌥ ⇧ Space` | 框选屏幕 |
| `⌥ A` | 看当前屏幕 |
| `⌥ V` | 语音通话开关 |
| `⌥ Z` | 展开 / 收起面板 |
| `⌘ N` | 新对话 |
| `⌥ ⇧ Esc` | 停止当前桌面工作 |
| `⌥ ⇧ M` | 打开智能体菜单 |
| `Esc` | 关闭 / 挂断 / 取消框选 |
| `Enter` | 发送 |

## 模型与配置（本地 config.json）

供应商、模型、API Key、提示词、工具和运行参数统一放在本地的一个配置文件里：`~/Library/Application Support/知了/config.json`。应用首次启动会自动生成完整文件，也可以从「设置 → 模型与配置」打开编辑。**默认配置就是当前版本的行为，什么都不改也能照常用；已有 API Key 不需要重新填写。**

常见用法：

- 引导式添加：设置 → 模型与配置 → 添加供应商 / 模型，内置 OpenAI、Claude、Gemini、DeepSeek、Kimi、GLM、千问、OpenRouter、SiliconFlow、Groq、xAI、Mistral、Ollama、LM Studio 等预设，自动填 Base URL 和常用模型，也可以直接从接口拉取模型列表
- 换成任意 OpenAI 兼容模型：在 `config.json` 的 `models.providers` 里加供应商，把 `models.roles` 指过去；`apiKey` 可直接写在文件里，也可用设置页保存加密 Key 或环境变量
- 分角色换模型：问答 / Agent / 规划 / 摘要 / 复核 / Jev / 语音 / 联网各自独立
- 改人设和提示词：助手名、用户称呼、平台、Agent 身份提示、普通问答提示、各口径提示
- 换工具：按名字禁用、改描述/风险/超时，或用外部命令注册新工具、同名替换内置工具

完整字段和示例见 [docs/configuration.md](docs/configuration.md)。

## 费用

| 项 | 单价 | 日常估算 |
| --- | --- | --- |
| deepseek-flash 问答 | 输入 $0.15/M（缓存命中 $0.003）· 输出 $0.6/M，高峰翻倍 | 50 次/天 ≈ ¥0.3 |
| 语音识别 | $0.058/小时（限时 5 折） | 20 分钟 ≈ ¥0.14 |
| 朗读（系统语音） | 免费 | ¥0 |
| 朗读（DeepSeek） | ≈ ¥0.3/千汉字 | 一次回答几分钱 |
| Jev 判断（可选） | 只算输入 token | 忽略不计 |

## 常见问题

**它说抓不到屏幕？**
屏幕录制权限没给到当前这个包。去 系统设置 → 隐私与安全性 → 屏幕录制，把「知了」用 `−` 删掉，再把 `知了.app` 拖进去，然后点设置里的「重启知了」。

**划词没反应，只能用剪贴板？**
辅助功能没授权，或者授权后没重启。同样建议删掉重加再重启。

**点击/输入没生效？**
设置 → 权限 → 「自动化」测一下；再看计划卡里的「实际点击屏幕坐标」，和执行后它自己的复核结论。

**找不到退出入口？**
菜单栏小圆点 →「退出知了」；或者设置页最下面。

**权限老是掉？**
用 `npm run pack` 自带的稳定签名身份（`.signing/zhiliao-sign.keychain`，密码只在本机签名脚本里使用）签名后，同一台机器上的更新不再需要重复授权；只有首次授权或替换应用身份时才需要。

## 开发

```bash
npm install
npm run dev      # 开发（Vite HMR）
npm run build    # 产出 out/
npm run pack     # 打包 .app 到 dist/mac-arm64（使用 .signing 稳定身份，更新不丢权限）
npm run dist     # 打 DMG
npm run typecheck
npm test         # vitest 纯逻辑单测
```

开源自构建不需要 Apple Developer ID：`npm run pack` / `npm run dist` 使用本地固定自签名，并会自动构建原生 Space helper 与逐 Space 窗口绑定 addon。

不花钱跑通全链路：

```bash
node scripts/dev/mock-server.cjs 8799
mkdir -p .cache/ud-demo && echo '{"baseUrl":"http://127.0.0.1:8799","showTray":false}' > .cache/ud-demo/settings.json
DEEPSEEK_API_KEY=sk-mock npx electron . --remote-debugging-port=9222 --user-data-dir=.cache/ud-demo
node scripts/dev/e2e-pet.mjs   # 热区 + 展开 + 流式回答
node scripts/dev/shots.mjs     # 重新生成 docs/screenshots
```

更细的说明见：

- [桌面多智能体使用指南](docs/desktop-agents-guide.zh-CN.md)：怎么开启、让宠物互相说话、跨桌面协作和排障
- [使用指南](docs/usage.zh-CN.md)：每个功能怎么点、参数怎么调
- [0.10.2 发布说明](docs/release-notes-v0.10.2.md)
- [0.10.1 发布说明](docs/release-notes-v0.10.1.md)
- [0.10.0 发布说明](docs/release-notes-v0.10.0.md)
- [架构说明](docs/architecture.md)：模块、数据流、为什么这么选
- [更新日志](CHANGELOG.md)

## 目录

```
src/main/      主进程：窗口、选区、截图、DeepSeek、ASR/TTS、无障碍、输入合成、历史
  agent/       Agent Runtime、模型适配、工具注册表、上下文压缩、策略/审计
  memory/      Memory 存储 + BM25 检索
  skills/      Skill 解析、内置示例、脚本执行
  mcp/         MCP stdio / HTTP 客户端与管理器
  web/         DeepSeek Search / Fetch 适配与缓存
  automation/  定时/间隔自动化
  proactive/   关注任务、通知收件箱
  channels/    Telegram / 飞书渠道与配对
src/preload/   contextBridge 暴露的最小 API
src/renderer/  React 界面：宠物、气泡、面板、遮罩、设置
src/shared/    共用类型
scripts/       打包签名、安装、预览、mock、e2e
docs/          使用指南、架构、截图
```

## 已知限制

- 只在 Apple Silicon + macOS 26 上验证过
- 部分 Java / 游戏 / Canvas 应用不暴露无障碍树，只能退回坐标点击
- 多显示器时按「鼠标所在的那块屏」截图
- 双显示器 / 跨显示器 Space 的多智能体真机验收仍在继续；单显示器多 Space 已验证
- 历史对话仍只存文字；任务最后画面保存在本地证据中，可按需在任务卡查看（默认保留 7 天），不把大量原图写进会话文件
- 默认本地构建未做 Apple 公证，需要手动绕过 Gatekeeper；公开分发的签名 / 公证流程见 [桌面智能体 macOS 回归记录](docs/desktop-agents-macos-regression.md)

## 路线图

- [x] 桌面宠物四部位交互
- [x] 划词 / 框选 / 识图 / 语音通话（可打断）
- [x] 对话历史、成本统计、固定签名
- [x] 无障碍树定位 + CGEvent 真实输入 + 每步读回校验
- [x] 自动模式（目标驱动、预算可配置、可随时停）
- [x] 执行后自动回滚 / 撤销（内置文件工具写前备份）
- [ ] Office 结构化编辑（AppleScript 直接改 PPT / Word 文本框）
- [ ] 多显示器框选
- [x] Agent Runtime（主进程循环、工具注册表、预算暂停、上下文压缩、原生 tools + actions 回退）
- [x] 多层 Memory、Skills、MCP、DeepSeek 联网搜索
- [x] 后台自动化、关注任务、通知收件箱
- [x] Telegram / 飞书 IM 接入与配对
- [x] 子代理与桌面宠物网
- [x] 桌面多智能体与对等协作（0.10.0）
- [x] 所有桌面一致的多智能体模式（0.10.2）

## 许可证

本项目采用 [MIT License](LICENSE) 开源，Copyright © 2026 eccstartup。

你可以自由使用、复制、修改、合并、发布、分发、再授权或销售本软件的副本，只需保留版权声明和许可声明。
