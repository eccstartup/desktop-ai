# 知了 · 桌面 AI 助手

**一只停在屏幕顶端的小虫子。看得懂你在看什么，也能替你把事情做完。**

[![License: MIT](https://img.shields.io/badge/License-MIT-green.svg)](LICENSE)
[![Latest release](https://img.shields.io/github/v/release/eccstartup/desktop-ai?label=release)](https://github.com/eccstartup/desktop-ai/releases/latest)

[最新版本与发布说明](https://github.com/eccstartup/desktop-ai/releases/latest) · [更新日志](CHANGELOG.md)

![桌面宠物](docs/screenshots/pet.png)

知了不是另一个需要你复制粘贴的聊天窗口。它常驻在 macOS 桌面顶端（Windows 11 版使用同一套能力，产品显示名为 `Zhiliao`）：选中文字按 `⌥Space`、框一块屏幕按 `⌥⇧Space`、点它一下，或者直接开口，它就在你正在用的应用里回答你。需要动手时，它会通过无障碍树、鼠标键盘、文件系统和终端去点按钮、填表单、整理文件、跑命令。写入和删除前有备份，高风险操作要确认，你也能随时叫停。

它同时是一个**桌面多智能体系统**：知了、小美、小工、小蜜……每个身份都有自己的工作区、工具、模型、记忆和权限，可以互相说话、委托任务、共享你明确选择的上下文。

如果你经常在浏览器、文档、IDE、终端和 IM 之间来回切换，或者希望 AI 不只是给建议、而是真的把下一步做完，知了就是为这些场景准备的。

## 它能做什么

- **就地提问**：在 Safari、微信、PDF、IDE、终端里选中文字 → `⌥Space`；框一块屏幕 → `⌥⇧Space`。结果先出现在对话气泡里，要连续追问再展开完整面板。
- **看清屏幕**：框选后可以提取文字、翻译、转表格，或者把截图挂到输入框再问；`⌥A` 截取整个屏幕。
- **说一句目标，它真的动手**：点亮 ⚡ 说目标，它抓屏、规划、调用工具、操作界面，并在每一步之后复核结果。
- **边做边说**：点肚子进入 **Skydive**。不用点亮 ⚡，开口说目标，它一边看屏幕、动手，一边用语音说出下一步和结果；中途再开口会成为对当前任务的引导，保留已经做完的部分。
- **电话里也能干活**：右耳 / `⌥V` 进入通话，连续对话、随时打断；需要看屏幕、用工具或者找其他智能体时，会把活交给同一身份的 Agent Runtime，再把结果念给你听。
- **一桌子的智能体**：直接说「让小美查一下」「让小工修一下」。消息、委托、工作进度、共享上下文和协作连线都有记录。
- **不用你一直盯着**：关注任务按定时、应用、文件、网页、日历、邮件、剪贴板、窗口、IM 等触发；提醒进收件箱，能反馈、稍后提醒，也能「让他去做」。每天还有分好组的简报。
- **会记住，也能扩展**：Memory 记住偏好，资料库沉淀长期材料，Skills / MCP 复用工作流，DeepSeek 联网搜索查最新信息，能力包方便换机与分享。

## 界面预览

| 回答气泡 | 完整面板 |
| --- | --- |
| ![气泡](docs/screenshots/bubble.png) | ![面板](docs/screenshots/panel.png) |

| 框选屏幕 | 设置 |
| --- | --- |
| ![框选](docs/screenshots/overlay.png) | ![设置](docs/screenshots/settings.png) |

## 下载安装

到 [Releases](https://github.com/eccstartup/desktop-ai/releases) 下载最新的 `zhiliao-x.y.z-arm64.dmg`：

1. 打开 DMG，把「知了」拖进「应用程序」
2. 第一次打开被 Gatekeeper 拦下是正常的（本地自签名，没做 Apple 公证）：
   - 右键点图标 →「打开」→ 再点「打开」，或者
   - 终端执行 `xattr -dr com.apple.quarantine "/Applications/知了.app"`

只支持 Apple Silicon（arm64），系统要求 macOS 14+，在 macOS 26 上验证。

### Windows 11（x64）

到 [Releases](https://github.com/eccstartup/desktop-ai/releases) 下载 `zhiliao-x.y.z-win-x64.exe`，按提示安装（默认装到当前用户目录，不需要管理员权限）。

Windows 版目前**没有代码签名**，第一次运行会被 SmartScreen 拦下：点「更多信息」→「仍要运行」即可。安装包的 SHA-256 会在发布说明里公布。

- **产品名是 `Zhiliao`**：安装目录 `%LOCALAPPDATA%\Programs\Zhiliao`，数据目录 `%APPDATA%\Zhiliao`；界面里的助手仍叫「知了」。
- **快捷键**：划词 `Ctrl+Alt+Space`、框选 `Ctrl+Alt+Shift+Space`、看屏幕 `Alt+A`、语音 `Alt+V`、面板 `Alt+Z`、停止当前工作 `Ctrl+Alt+Shift+Esc`、智能体菜单 `Ctrl+Alt+Shift+M`。
- **多智能体**：单智能体 / 多智能体（按显示器分别调出）/ 多智能体（全局一致）三种使用方式保留；Windows 没有 Space，按桌面分别调出的维度对应显示器；全局一致模式是一组全局窗口，不会在每块显示器上复制。
- **权限**：Windows 版只需要麦克风；没有屏幕录制 / 辅助功能授权步骤，也不需要改完权限重启。
- **当前限制**：宠物只在当前 Windows 虚拟桌面可见，不会跟随虚拟桌面切换；不支持原生日历 / 邮件主动来源（可用对应 MCP 替代）；无法操作以管理员身份运行的目标窗口；系统 OCR 依赖已安装的 Windows OCR 语言包；不做自动更新，下载新安装包覆盖安装即可。

从源码构建 Windows 版（在 Windows 上，Node 24+，系统自带 .NET Framework 4.8）：

```powershell
npm ci
npm run dist:win   # 生成 dist\zhiliao-x.y.z-win-x64.exe
```

构建会先用 `scripts/build-win-helper.ps1` 把 `native/win/*.cs` 编译成 `native/bin/zhiliao-win-helper.exe`，再打进安装包的 `resources`。`npm run pack:win` 只生成未安装的 `dist\win-unpacked`。不做代码签名，SmartScreen 提示是预期行为。

## 第一次用（三步）

1. **连接主模型**：打开设置 → 快速设置。从 DeepSeek 控制台获取 Key，粘贴保存后点「测试连通」。已有其他模型也可以继续使用。
2. **按需授权**：只用文字聊天可以跳过全部权限。划词和界面操作需要辅助功能，看屏幕需要屏幕录制，通话需要麦克风。
3. **按需开启 Jev 或千问**：快速设置里可以分别保存自动判断和实时通话的 Key，并手动开启对应功能。

> 每次重新构建签名后，macOS 可能会把授权当成「另一个 app」而失效。知了用的是固定的自签名身份，同版本内不会掉；换新版本若掉了，去系统设置里把「知了」删掉再重新添加一次即可。

> Windows 版：只需填 API Key；需要语音时在系统隐私设置里允许麦克风即可。没有「辅助功能」「屏幕录制」授权步骤，也不需要重启。

## 日常怎么用

### 看：划词、框选、截屏

**划词**：选中一段文字 → `⌥Space`，气泡里直接出结论。

- 有辅助功能权限：直接读选区，**不动你的剪贴板**
- 没有：退回读取剪贴板（先 `⌘C` 再按也行）

**框选**：`⌥⇧Space` 或点左耳 → 拖一个框 → 在工具条上选：

| 按钮 | 结果 |
| --- | --- |
| 提取文字 | 只出字，保留换行，代码自动包代码块 |
| 翻译 | 中文→英文、其他→中文，逐行对应 |
| 表格 | 转成 Markdown 表格 |
| 问这个 | 图挂到输入框，你再说想问什么 |

框选时可以在选区里点一个**红点**，它会优先解释红点处。

**整屏**：`⌥A`，或对话气泡 / 面板标题栏的眼睛按钮、面板输入框旁的眼睛按钮，以及左耳框选遮罩上的「截取整个屏幕」。截到的图会挂到输入框，你再说想做什么。

**回答出现在哪。** 知了有几种长相不同的输出，别混：

| 界面 | 是什么 |
| --- | --- |
| 对话气泡 / 面板 | 带输入框的聊天窗口。`⌥Z` 开关面板，面板里能翻历史、连续追问 |
| 屏幕文字回答 | 屏幕中央的黑底白字浮层。**没有语音输出**时自动显示普通聊天或 Agent 任务的回答；6–30 秒后收起，点击穿透、不抢焦点；也可以 `screen_text` 主动写一句。设置 → 外观与交互 → 语音与朗读 →「屏幕文字回答」可关 |
| 角落说话气泡 | 智能体用 `speech_bubble` 说的一两句口语，停在屏幕左上 / 右上角直到你点击；点一下会展开该身份的完整面板 |
| 招呼卡 | 左上 / 右上角的问候小卡片，带未读计数和能直接点的能力建议。默认不自动弹出，菜单栏头像 / 右键宠物 →「让知了打个招呼」手动召唤；点芯片只预填输入框 |

### 说：语音通话与 Skydive

| | 通话（右耳 / `⌥V`） | Skydive（点肚子） |
| --- | --- | --- |
| 定位 | 连续语音对话 | 语音驱动的自动模式，边看、边做、边说 |
| 怎么开始 | 点右耳或按 `⌥V` | 点一下肚子，或菜单栏头像 →「Skydive · 边做边说」 |
| 能做什么 | 聊天；需要动手时把请求交给同一身份的 Agent Runtime | 每一句都直接交给同一身份的 Agent Runtime，不用先点亮 ⚡ |
| 说到一半再开口 | 打断当前回答，刚说的话成为下一轮，不用重说 | 作为对当前任务的**引导**继续做，保留已完成的部分 |
| 怎么结束 | 再按 `⌥V` / 挂断 | 再点肚子、`Esc`、挂断或全局打断键 |

- **随时打断**：它正在想、正在说，你都可以直接开口；会先做一次 ASR 确认，避免被外放漏音或噪音误触。确认后立刻停播，你刚说的话直接成为下一句。回答边生成边按句朗读。
- **打电话也能动手**：每个身份打电话仍是自己（小美不会自称知了）；看屏幕、操作界面、读写文件、跑命令、查记忆 / 资料或联系其他智能体，都交给同一身份的 Agent Runtime，结果再念给你听。挂断或打断会停掉对应任务。
- **千问实时语音（可选）**：设置 → 模型与判断 → 语音模型 → 实时语音（千问）。默认模型 `qwen-audio-3.1-realtime-flash`；端点、业务空间、API Key 由 routerplus Connection Catalog 的 `qwen-realtime` connection 统一管理。支持 `smart_turn_v2` 语义轮次与服务端自动打断；没配置好或关闭时自动回退普通语音链路。
- **朗读引擎**：macOS 系统语音（免费离线）或 DeepSeek 语音（Stella、Tide，约 ¥0.3/千字），在设置里切换。

### 做：自动模式

点亮输入框左边的 ⚡，然后说一句**目标**：

> 在 Safari 里搜一下上海天气
>
> 把这张表单的姓名和手机号填好，提交前停下

它会自己循环：抓屏 → 规划 → 调用工具 → 等界面稳定 → 再抓屏复核。循环在主进程 Agent Runtime 里运行，默认不限制轮数（可在设置里配置预算，达到上限会暂停询问）。

**过程可引导、可接管**：执行中在输入框按 Enter 会作为**引导**送到下一个安全边界；工具栏可以暂停 / 继续、接管当前桌面，或把下一条输入排到任务后。右侧停止键会立即停止，未处理的引导会退回输入框。暂停会释放 UI 执行权，恢复前重新观察界面。

动作集（参考 Selenium）：

| 动作 | 说明 |
| --- | --- |
| `press` / `set_value` / `focus` | 按无障碍元素操作：点按钮、填输入框、聚焦（最稳） |
| `click` / `double_click` / `right_click` | 按相对坐标点（0~1，至少 4 位小数），用于没有无障碍元素的地方；局部放大观察后按放大图换算 |
| `drag` | 按住鼠标左键拖拽（拖动滑块 / 文件 / 窗口、框选或选中文字） |
| `switch_desktop` | 切到左 / 右侧桌面（macOS 空间 Ctrl+←/→，Windows 虚拟桌面 Win+Ctrl+←/→） |
| `type` | 输入文字（剪贴板 + ⌘V，中文长文本都行） |
| `key` | 快捷键，如 `cmd+a`、`enter`、`tab` |
| `scroll` / `wait` | 滚动 / 等待 |
| `open` / `activate` | 打开网址 / 切换到某个应用 |
| `shell` | 在终端里跑命令，输出贴回卡片（默认拦截 `sudo`、`rm -rf /` 这类危险命令） |

执行引擎：鼠标键盘走 **CGEvent 真实事件**，输入走**剪贴板 + ⌘V 并还原**，界面定位走**无障碍树（AXUIElement）**，每步之后等无障碍树指纹稳定再继续。

### 一起：桌面多智能体

设置 → 智能体与协作 → 使用方式与身份，在多智能体里可选「按桌面分别调出」或「所有桌面一致」两种使用方式。第一次进入多智能体模式会为 15 只小猫各生成一个带独立工作区的默认对等身份（含小美、小工、小蜜；不会自动显示）；之后可以新建、复制、编辑身份，每个身份有自己的工作区、工具 / MCP / Skills、权限档案、模型和声音。菜单栏的智能体菜单只把知了、小美、小工、小蜜放在第一层，其余 12 只收在「更多智能体 · 12」二级菜单里。

把宠物请到桌面上：菜单栏知了入口 / 右键任意宠物 / `⌥⇧M`。

- **按桌面分别调出**：每个桌面可以同时显示多只宠物，也各有自己的当前宠物。
- **所有桌面一致**：显示 / 隐藏、当前宠物、宠物位置和浮层在所有桌面同步（每个身份只保留一组窗口）；新建桌面会继承，切换桌面不会残留上一桌面的宠物。

点开任意一只宠物，直接说人话就行：

> 你和小美说句话。
>
> 让小工修一下失败的测试，再把结果告诉我。
>
> 看看小美现在做到哪了。

普通聊天里只要叫得出对方的名字，或问「桌面上还有哪一个智能体」，就会自动交给 Agent Runtime 处理，不需要先点亮 ⚡。它们之间可以跨桌面发消息、委托任务、读取工作进度、共享你明确选中的内容；消息默认免确认，任务委托首次确认后记住信任，共享上下文每次确认。

每个身份只能用自己的工作区、工具和权限，协作不会把这些带走。按桌面分别调出时，隐藏宠物会停止它在这个桌面的工作；所有桌面一致模式下，隐藏会同时作用于所有桌面并停止它的全部工作。`⌥⇧Esc` 会停当前桌面的任务并结束所有运行中的脚本，其他桌面的任务不受影响；活动连线只画在同一个桌面里可见的宠物之间。对方会看到你的忙碌状态 / 活动协作，你不需要反复问「小美还在吗」。完整用法和排障见 [桌面多智能体使用指南](docs/desktop-agents-guide.zh-CN.md)。

![身份形象：知了和 15 只不同品种的小猫](docs/screenshots/avatars.png)

### 盯：主动智能体

**关注任务** = 自然语言目标 + 触发方式。触发方式支持定时 / 间隔 / 一次性 / 手动，也支持应用激活、文件变化、网页内容变化、只读 MCP 工具输出、原生日历与邮件、剪贴板、当前窗口标题和 IM 消息。可以在设置里创建，也可以在对话里让知了用 `manage_watch` 建。

自治级别有三种：

| 级别 | 能做什么 |
| --- | --- |
| 观察 | 只记录候选，不打扰你 |
| 通知 | 只读，并提醒你 |
| 执行 | 可以动手，但每个有副作用的动作都要逐次确认 |

**收件箱与提醒**：每条提醒带问题、依据、置信度与建议动作，支持「有用 / 没用」反馈、完成、忽略、稍后提醒，以及「让他去做」——带着原始证据和来源直接启动任务。提醒会去重，有每日预算、安静时段和摘要；连续 3 次被标为「没用」会自动暂停并提高提醒门槛。后台任务需要提问或确认时也进收件箱：回答或允许后原任务继续；原任务已经结束的，会带着问答重跑。

**目标、承诺与简报**：长期目标有进度、等待、放弃、复盘和承诺完成回写；对话里说下的承诺先生成待确认候选，确认后才生效。每日简报支持多个晨报 / 晚报窗口、按目标 / 任务 / 平铺分组、低打扰的安静摘要；错过窗口会补发当天最新一份。「今日」页保留历史，每条都能直接「让他去做 / 完成 / 稍后 / 忽略」，可从宠物徽标、面板、托盘、系统通知直达。

**规则、学习与跨设备**：`proactive-policy.json`（或 `manage_policy`）控制谁可触发、自动接受、可打扰时间与审批；设置里有主动指标面板（有用率、忽略率、每日打扰次数等）；反馈会学习时间窗、星期约束、置信度门槛和每日上限。跨设备接管会在休眠前把快照交给云端执行器（可同时 IM 通告），唤醒后回收结果；需要你自行部署实现 `takeover` / `reclaim` 的 HTTP 执行器。

**自动化与 IM**：自动化支持定时 / 间隔 / 手动目标，按 `allowTools` 限制权限，结果进收件箱并通知。Telegram（Bot API 长轮询）与飞书（官方 Node SDK 长连接）都有带步骤的连接向导和配对码流程，支持 `/new`、`/stop`、`/status`、`/continue` 等命令与按钮；Telegram 可以收发图片（也能用 `send_image` 把截图发回聊天），飞书目前仅文本。

设计细节见 [主动智能体方案](docs/archive/proactive-agent-plan.md)。

### 记住与扩展：Memory、资料、Skills、MCP、联网

- **Memory**：记住用户偏好、环境事实、任务经历；BM25 检索，跨会话生效；密码、密钥等敏感内容拒绝写入；设置里可搜索、删除、清空。失败任务会生成教训候选，可在「权限与数据 → 任务记录与回滚」里采纳为记忆。
- **资料**：设置 → 记忆与资料 → 资料，可导入 Markdown / TXT / JSON / CSV 或网页正文，按标题切块并本地 BM25 检索。智能体按需调用 `list_materials` / `search_materials` / `read_material`；资料可共享给所有身份或归属某个身份，只读，不会自动写进 Memory。资料按不可变快照保存，刷新生成新版本；回答里的 `[资料 M1]` 是可点击卡片，能回看引用当时的摘录、章节 / 字符定位与旧版本，资料更新后旧引用也不会漂移。任务能力计划会记录该身份可见知识快照与导入成果的来源、哈希和快照时间，正文仍按需读取。
- **Skills**：`SKILL.md` + `scripts/` + `references/` / `assets/`，内置 `browser-search` / `form-fill` / `git-commit` / `mac-settings` / `loop-script` / `macos-desktop-terms`；设置里可导入文件夹、启停、删除；参考文件按需读取，不必全部塞进上下文。
- **MCP**：兼容 `mcpServers` JSON，支持 stdio 与 Streamable HTTP；`mcp__<server>__<tool>` 统一注册，可按 Server 设 auto / direct / deferred，工具多时先用 `tool_search` 按需发现，支持 allow / deny / 确认与风险分级；远程 MCP 支持 OAuth（metadata 发现、动态注册、PKCE、浏览器授权、token 加密保存与刷新）。设置里可套模板、保存并测试，聊天里也可以直接说「帮我接入 GitHub MCP」。
- **联网搜索**：DeepSeek Search & Fetch API（`web_search` / `web_fetch`，复用现有 Key）；默认每任务最多 20 次 `web_search`，达到上限暂停询问；回答带 `[n]` 来源。
- **能力包**：本地导出 / 导入 Skills + MCP 服务器配置，方便换机或分享；不含 MCP 密钥和 OAuth token，导入的 MCP 默认停用。设置页还可把选中的 Skills + MCP 导出为符合 Agent Plugins 1.1.0 的标准包（`plugin.json` / `skills/` / `mcp.json`）：只写标准字段和可移植占位符，不导出宿主配置、凭证、hooks 或 hook 授权。
- **上下文与项目**：默认达到 200K tokens 自动压缩（保留目标、约束、来源、最近观察，阈值 / 比例可调）；项目根目录通过系统文件夹选择器选择，有项目指令与项目记忆作用域；Thinking 深度可选关闭 / 首轮规划 / 每轮，输入框的「深度」按钮还能只对本次任务开启首轮 thinking。

### 更多能力

| 能力 | 说明 |
| --- | --- |
| 文件与工作区 | 内置 `fs_list / fs_read / fs_search / fs_write / fs_append / fs_move / fs_delete`、`clipboard_*`、`get_context`；写 / 删前备份，任务卡上可回滚 |
| 子代理宠物网 | `spawn_subagent` 派生的子代理会变成桌面上透明舞台里的小猫（15 只不同品种），头顶有实时状态，父子 / 兄弟通信有连线；关掉舞台不影响子代理执行 |
| 可恢复任务 | 检查点与事件日志让同一个任务身份可恢复预算、计划与上下文；工具执行前先记意图，崩溃后不盲目重放 UI、写入、网络等副作用，先把结果标为未知再观察；重启后仍在等待回答 / 确认的交互会恢复成原来的界面 |
| 证据与完成验证 | 截图 / AX 观察和超长工具输出存进本地 evidence / artifact，可按需回看或分段读取；`finish` 可带文件、窗口、应用、界面文本等检查，通过才标为已验证；任务卡里能打开完整视觉历史浏览器逐帧回看；保留天数与清空入口在设置 → 权限与数据 → 证据 |
| 视觉增强 | `observe` 支持 Set-of-mark 控件编号、区域放大、AX 变化提示；AX 读不到时用系统 OCR 兜底 |
| 运行中的脚本 | `shell`、Skill 脚本、自定义工具、界面动作里的命令和 `start_script` 都进同一份运行列表；宠物徽标 / 输入框旁「脚本 N」/ 托盘里能看到并逐个停止 |
| 循环脚本 | 对知了说「写个循环脚本，每 10 分钟做一次…」即可。`start_script` 支持 `repeatEveryMs`（至少 1 秒）、`maxRuns`、`durationMs`；不设上限就一直运行到用户停止，每次循环是独立子进程 |
| 桌面术语 | 内置 macOS 术语表（菜单栏、菜单栏状态区、程序坞、空间、红绿灯等）和 `lookup_desktop_term`；口语有歧义时先对齐再操作，内置 Skill `macos-desktop-terms` 有完整对照 |
| 历史与花费 | 面板右上角时钟图标翻历史，点一条恢复上下文继续聊；设置 → 权限与数据 → 用量与花费看今天 / 本月 / 累计 |
| 软件更新 | 设置 → 权限与数据 → 软件更新检查 GitHub Releases，查看更新说明，点「下载并升级」下载 DMG、校验 SHA-256 后在 Finder 打开，拖进「应用程序」覆盖即可 |
| 行为评测 | `npm run eval` 跑脚本化的桌面智能体行为评测（控制、恢复、验证、证据、MCP 发现）；普通单测仍用 `npm test` |

## 随时叫停与可控

- **全局打断键**（默认 `⌥⇧Esc`，可在设置更换）：停止当前桌面任务、结束所有运行中的脚本和循环脚本、停止朗读并挂断语音。只重注册知了自己的快捷键，不影响自动化热键。
- **运行中的脚本**：知了启动的每一条命令都在同一份列表里。宠物左上角会出现数量徽标，面板输入框旁有「脚本 N」，托盘子菜单里也能逐个停止或全部停止。任务完成不会自动杀掉后台循环（你可能是故意让它继续），显式停止、运行列表或退出应用才会结束。
- **任务控制**：运行中可引导、排后续、暂停 / 继续、接管当前桌面、立即停止；停止时未处理的引导会退回输入框。
- **备份与确认**：文件写入 / 删除前有备份，任务卡可回滚；高风险操作要确认；`shell` 默认拦截 `sudo`、`rm -rf /` 这类危险命令。关注任务的「执行」级别目前对每个有副作用的动作逐次确认。
- **恢复时先观察**：暂停会释放 UI 执行权，恢复前重新观察界面；崩溃恢复不会伪造回答或重放不确定的副作用。

## 桌面交互与快捷键

桌面上的知了身体就是按钮：

| 部位 | 动作 |
| --- | --- |
| **头** | 展开 / 收起完整面板 |
| **左耳** | 框选屏幕；遮罩上还有「截取整个屏幕」按钮 |
| **右耳** | 打电话：连续语音对话 |
| **肚子** | 点一下进入 / 退出 Skydive（边做边说）；按住拖动换位置 |

全局快捷键：

| 快捷键 | 作用 |
| --- | --- |
| `⌥ Space` | 划词（或剪贴板）提问 |
| `⌥ ⇧ Space` | 框选屏幕 |
| `⌥ A` | 截取整个屏幕（挂到输入框） |
| `⌥ V` | 语音通话开关 |
| `⌥ Z` | 展开 / 收起面板 |
| `⌘ N` | 新对话 |
| `⌥ ⇧ Esc` | 打断当前桌面任务、结束所有运行中的脚本与语音（可在设置里更换） |
| `⌥ ⇧ M` | 在指针所在桌面打开智能体菜单 |
| `Esc` | 关闭 / 挂断 / 取消框选 |
| `Enter` | 发送 |
| `⇧ Enter` | 换行 |

## 模型与配置

供应商、模型、API Key、提示词、工具和运行参数都在本地配置里。模型 API 的基础连接（provider / endpoint / URL / params / api_key）由 **routerplus Connection Catalog** 管理：`~/.config/routerplus/config.json` 里一条 connection 一个 id，同一个模型多把 Key 就写多条不同 id；知了的 `config.json` 只保留模型清单、能力、价格、思考参数和 `models.roles` 选择（`<connection id>/<model>`）。`ROUTERPLUS_CONFIG_PATH` 可覆盖路径。

- 设置 → 模型与判断 → 模型与密钥，可以按引导添加供应商与模型：内置 [routerplus](https://github.com/eccstartup/routerplus) 的丰富目录（OpenAI、Claude、Gemini、DeepSeek、Kimi、GLM、千问、OpenRouter、xAI、Ollama 等），可选端点、填 URL 参数和常用模型，也能直接从接口拉取模型列表。
- 所有模型请求统一走 routerplus：聊天、Agent、判断、连通测试与模型列表都由它解析 URL、认证头与协议（Anthropic Messages / OpenAI Responses / OpenAI Chat Completions / Gemini / System One 等）。
- 分角色换模型：问答 / Agent / 规划 / 摘要 / 复核 / 判断（Jev 或任意 routerplus 模型）/ 语音 / 联网各自独立。
- 改人设和提示词：助手名、用户称呼、平台、Agent 身份提示、普通问答提示、各口径提示；换工具：按名字禁用、改描述 / 风险 / 超时，或用外部命令注册新工具、同名替换内置工具。
- 旧版 `baseUrl` / `paths` / `thinkingStyle` 会自动转换成 routerplus 内联预设，已有配置不用迁移；首次启动也会把旧的 Key 迁进 Connection Catalog。
- 兼容只开放 Responses API 的模型：旧配置可用 `protocol: "responses"` 和 `paths.responses`，或当 `/chat/completions` 返回 `unsupported_api_for_model` 时自动改用 `/responses` 重试（如 GitHub Copilot 本地代理中的 GPT-6 / Codex）。

完整字段和示例见 [docs/configuration.md](docs/configuration.md)。

设置页左侧是 7 个分类：外观与交互、模型与判断、智能体与协作、能力与连接、主动与自动化、记忆与资料、权限与数据。顶部的搜索支持「简报」「记忆」「Key」「MCP」等别名，旧入口会自动落到对应子页。

## 数据、权限与隐私

- **需要的权限**：屏幕录制、辅助功能、麦克风。改完权限要完全重启知了。授权掉了的话，去系统设置里把「知了」删掉再重新添加。
- **Key 与配置**：模型 Key 存在 routerplus Connection Catalog（或环境变量 / 兼容旧配置的引用）；它们不会被打包进能力包。应用配置、历史、记忆、资料、任务和证据都在本机。
- **本地数据**：任务轨迹在 `userData/runs/<taskId>.jsonl`（脱敏，可在设置里关闭）；任务事件在 `userData/events/<taskId>.jsonl`；观察与超长输出在 `userData/evidence/<taskId>/` 与 `artifacts/<taskId>/`。证据默认 7 天后清理，保留期可调，也可一键清空；不进入通用日志、不上传。
- **历史只存文字**：任务观察保存在本地证据库里，可按帧回看，不把大量原图写进会话文件；资料引用只保存结构化的快照标识、定位与摘录。
- **自检工具**（设置 → 权限与数据 → 权限）：「选词自检」看走的是辅助功能直读 / ⌘C / 剪贴板；「抓一张试试」验证抓屏；「自动化」测一下验证能否控制其他应用。

## 费用

按 0.12.0 时的官方价估算，实际以各家官方计价为准：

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

**点击 / 输入没生效？**
设置 → 权限 → 「自动化」测一下；再看计划卡里的「实际点击屏幕坐标」，和执行后它自己的复核结论。

**找不到退出入口？**
菜单栏当前宠物头像 →「退出知了」；或者设置 → 权限与数据 → 数据。

**权限老是掉？**
用 `npm run pack` 自带的稳定签名身份（`.signing/zhiliao-sign.keychain`，密码只在本机签名脚本里使用）签名后，同一台机器上的更新不再需要重复授权；只有首次授权或替换应用身份时才需要。

## 开发

知了使用 [zhiliao-core](vendor/zhiliao-core/README.md) 的源码快照（独立仓库版本 `aba4b14`）。更新时从独立仓库用 `git archive` 导出对应提交，替换 `vendor/zhiliao-core` 下的快照。桌面端从 `src/main/agent/desktop-pack.ts` 加载工具，再应用 MCP 和用户配置。主进程构建分别输出内核、桌面工具和内置技能。

```bash
npm install
npm run dev      # 开发（Vite HMR）
npm run build    # 产出 out/
npm run pack     # 打包 .app 到 dist/mac-arm64（使用 .signing 稳定身份，更新不丢权限）
npm run dist     # 打 DMG
npm run typecheck
npm test         # vitest 纯逻辑单测
npm run eval     # 脚本化桌面智能体行为评测
```

开源自构建不需要 Apple Developer ID：`npm run pack` / `npm run dist` 使用本地固定自签名，并会自动构建原生 Space helper 与逐 Space 窗口绑定 addon。

### 发布 macOS 版本

应用版本以 `package.json` 为准。运行 `npm version patch --no-git-tag-version` 可同时更新项目版本和锁文件。设置页、关于页、更新检查和安装包文件名会自动使用这个版本。

在 `docs/release-notes/release-notes-v<版本>.md` 写好本次发布说明，更新 CHANGELOG，提交并推送到 `main`。在 Apple Silicon Mac 上登录 GitHub CLI 后运行 `npm run release:mac`，脚本会构建并校验 DMG，再为该提交打标签并发布到 GitHub。

不花钱跑通全链路：

```bash
node scripts/dev/mock-server.cjs 8799
mkdir -p .cache/ud-demo && echo '{"baseUrl":"http://127.0.0.1:8799","showTray":false}' > .cache/ud-demo/settings.json
DEEPSEEK_API_KEY=sk-mock npx electron . --remote-debugging-port=9222 --user-data-dir=.cache/ud-demo
node scripts/dev/e2e-pet.mjs   # 热区 + 展开 + 流式回答
node scripts/dev/shots.mjs     # 重新生成 docs/screenshots
```

## 目录

```
src/main/         主进程：窗口、选区、截图、ASR/TTS、无障碍、输入合成、历史
  agent/          桌面任务调度、工具包、模型选择、策略 / 审计
  agents/         多身份、协作与对等消息
  memory/         适配知了数据目录和主身份
  materials/      资料库、快照与引用
  skills/         桌面技能、用户覆盖和脚本执行
  mcp/            MCP stdio / HTTP 客户端与管理器
  web/            DeepSeek Search / Fetch 适配与缓存
  automation/     定时 / 间隔自动化
  proactive/      关注任务、注意力收件箱、主动节奏与反馈
  channels/       Telegram / 飞书渠道与配对
  processes.ts    脚本进程、循环脚本调度与全局停止
  capabilities.ts 从当前配置生成用户可点的能力建议
src/preload/      contextBridge 暴露的最小 API
src/renderer/     React 界面：宠物、气泡、面板、遮罩、设置
src/shared/       共用类型、设置 registry、macOS 桌面术语表与能力建议
vendor/zhiliao-core/  会话、RouterPlus、工具注册表、上下文压缩、技能解析、长期记忆与 BM25 检索
scripts/          打包签名、安装、预览、mock、e2e
docs/             使用指南、架构、截图
```

## 已知限制

- 只在 Apple Silicon + macOS 26 上验证过
- 部分 Java / 游戏 / Canvas 应用不暴露无障碍树，只能退回坐标点击
- 多显示器时按「鼠标所在的那块屏」截图；双显示器 / 跨显示器 Space 的多智能体真机验收仍在继续（单显示器多 Space 已验证）
- 默认本地构建未做 Apple 公证，需要手动绕过 Gatekeeper；公开分发的签名 / 公证流程见 [桌面智能体 macOS 回归记录](docs/desktop-agents-macos-regression.md)
- 主动智能体的「执行」模式目前每个有副作用的动作都要确认；应用触发只识别前台应用变化，暂不区分首次启动；关注任务仍由主身份运行
- 脚本运行列表只在内存里；退出知了时会结束所有子进程组，下次启动不会恢复上次的循环脚本
- 原生日历 / 邮件来源依赖 macOS Calendar / Mail 与系统自动化授权（邮件来源需要 Mail 正在运行）；剪贴板 / 窗口标题来源按间隔轮询，窗口标题需要辅助功能权限
- 跨设备接管提供本地客户端与 HTTP 契约，需要用户自行部署实现 `takeover` / `reclaim` 接口的云端执行器；未配置时本地调度不受影响

## 文档

完整索引见 [docs/README.md](docs/README.md)；历史发布说明在 [docs/release-notes/](docs/release-notes/README.md)，已归档的方案在 [docs/archive/](docs/archive/README.md)。

- [使用指南](docs/usage.zh-CN.md)：每个功能怎么点、参数怎么调
- [桌面多智能体使用指南](docs/desktop-agents-guide.zh-CN.md)：怎么开启、让宠物互相说话、跨桌面协作和排障
- [模型与配置](docs/configuration.md)：config.json 全字段与示例
- [架构说明](docs/architecture.md)：模块、数据流、为什么这么选
- [人类控制与能力发现](docs/control-and-capabilities.md)：脚本 / 循环与打断、招呼卡、桌面术语与能力建议
- [能力包开发规范（给智能体）](docs/capability-authoring.md)：Agent Plugins / Agent Skills 的目录、字段、hooks、安装约束与验收清单
- [能力内核改造记录](docs/capability-kernel.md) · [特权能力宿主](docs/privileged-capability-host.md) · [边界与命名空间 ADR](docs/adr/0001-interoperable-context-boundaries.md)
- [更新日志](CHANGELOG.md) · [最新发布说明](https://github.com/eccstartup/desktop-ai/releases/latest)

## 许可证

本项目采用 [MIT License](LICENSE) 开源，Copyright © 2026 eccstartup。

你可以自由使用、复制、修改、合并、发布、分发、再授权或销售本软件的副本，只需保留版权声明和许可声明。
