# 更新日志

## 0.19.4（对话回复可靠交付与 Nightly 发布通道）

- **关窗不丢回复**：对话任务启动时主进程先把提问写入会话，结束时按「问题—回复」把结果写回同一会话并标记 `chatUserTurnId`；窗口关闭、切到消息中心或重启后回复仍出现在原问题下，迟到的回复不会落到别的会话，也不会重新创建已删除的会话。
- **崩溃后补齐回复**：完成回复先暂存到 `pending_task_replies`，待任务终态检查点落盘后在同一 SQLite 事务内合并并删除暂存；下次启动只补写与终态任务的身份 / 会话 / 问题 / 任务 / 状态 / 时间都匹配的回复，不重跑工具、不重发通知。暂存失败时仍尝试直接交付，此时没有崩溃补写保证。
- **多窗口不互相覆盖**：`sessions:save` / `messengerChatSave` 改为提交 `SessionPatch`，主进程在一个写事务里读取当前会话、按消息 ID 合并并裁剪；编辑或删除已有消息时要求原内容仍与窗口读取的版本一致，旧窗口的保存不会回滚另一窗口的新改动。只有新会话的首次写入可以建档，消息中心只能向已创建的会话追加消息。
- **停止可取消准备中的任务**：附件与参考资料解析前先登记到 `preparing`，停止单任务 / 桌面 / 身份 / 全局都能撤销匹配的启动请求；准备完成后再次核对登记、身份可见性和前台占用，避免两个窗口同时占用同一身份的前台。
- **语音通话转写**：抽出 `useRealtimeTranscript` 与 `chatMessages`，通话内维护消息 ID 映射、实时字幕和最近五轮定稿；新通话重置映射，迟到的转写按轮次原地更新，不再串消息或重复插入。
- **自动化面板**：运行 / 试运行显示进行中并禁用重复点击，保存时提示结果，输入框补齐可访问名称；cron 下一次触发时间按日期与时间分开匹配，支持夏令时回拨并覆盖跨多年的日期组合，非法输入返回空。
- **更新与发布通道**：默认更新源忽略草稿 / 预发布 / 非 `x.y.z` 的版本，自定义更新源仍可提供测试版；`scripts/release-mac.sh` 新增 `--nightly` 与 `--plan`，Nightly 要求独立的 `x.y.z-nightly.N` 版本号，标记为预发布且不成为 Latest，已有测试覆盖。README、使用指南与架构文档同步更新安装、权限、数据与隐私说明，并记录会话合并、回复暂存与启动登记设计。
- **测试**：`npm run typecheck` 通过；`npm test` 147 个文件 / 728 项通过、3 项按环境跳过（`task-fault-worker`、`kernel-real-build`、`long-task-benchmark`）。

## 0.19.3（回复内容局部复制与关于入口回归）

- **回复内容可以局部复制**：聊天、设置等窗口都是 macOS 非激活面板，之前只有每条回复的「复制」按钮能复制全文，选中部分文字后 ⌘C 不生效。现在选中回复文字后 ⌘C 会复制所选内容，右键提供「复制」「全选」；输入框里补上 ⌘C / ⌘X / ⌘V 与 ⌘A / ⌘Z / ⇧⌘Z，代码编辑器仍使用自己的全选与撤销映射。
- **托盘恢复「关于知了」**：精简托盘时去掉了关于入口，现在托盘菜单「设置…」下方重新提供「关于知了」，可查看版本、图标和项目说明。
- **测试**：`npm run typecheck`、`npm run build` 通过；`npm test` 143 个文件 / 704 项通过、3 项按环境跳过（`task-fault-worker`、`kernel-real-build`、`long-task-benchmark`）。

## 0.19.2（降低常驻内存、后台进程，交互入口各司其职）

- **重型依赖按需加载**：文档处理依赖（ExcelJS、pdf.js、pdf-lib、docx、pptxgenjs）不再随主进程启动加载，首次读取 / 编辑 / 创建对应类型文稿时才加载；PDF 页面图片渲染同样按需加载；飞书 SDK 仅在飞书渠道真正连接时加载，未启用飞书时不再占用这部分内存。
- **MCP / 插件服务按需启停**：应用启动时不再自动拉起已启用的 MCP Server（包括第三方插件自带的服务），首次任务取工具表时才连接；最后一次使用后空闲 5 分钟自动关闭子进程，下次用到工具时自动重连；有进行中的工具调用时不会因空闲检查被断开，退出应用时仍统一关闭。
- **招呼卡只承接新内容**：每日简报、外部新闻 / 邮箱消息和关注任务新发现到达时才提示；删除启动问候及「启动时打招呼」设置，任务完成、确认、承诺候选和智能体内部消息不触发招呼卡。
- **说话气泡回到智能体头顶**：对等智能体发消息 / 回复和子代理通信时，在发言者头顶显示最新一句，不再固定屏幕角落；点击打开对应会话。移除面向用户的 `speech_bubble` 工具、托盘入口和旧说明。
- **长任务系统通知**：有任务契约或运行满 60 秒的对话任务在完成 / 失败时，如果结果所在的对话或消息窗口没有焦点，就以系统通知提醒并写入收件箱；短任务和用户正在看结果时不提醒。任务完成不会触发招呼卡。
- **托盘菜单只留功能性入口**：去掉重复的窗口导航、文稿阅读器、对话气泡、角落气泡、手动招呼、花费统计和关于等项，保留智能体、停止与脚本、提问 / 截屏、语音、Skydive、简报、收件箱、设置和退出。
- **测试**：`npm run typecheck`、`npm run build` 通过；`npm test` 142 个文件 / 700 项通过、3 项按环境跳过（`task-fault-worker`、`kernel-real-build`、`long-task-benchmark`）。

## 0.19.1（自包含内核自更新、扩展发布签名与远程更新源）

- **对话里直接管理自己**：新增可执行扩展管理工具 `list_extensions / preview_extension / install_extension / enable_extension / disable_extension / uninstall_extension / grow_extension`，以及能力包启停 / 卸载工具 `set_capability_plugin_enabled / uninstall_capability_plugin`；在桌面 chat / code 任务里可以直接说「你重启一下」「更新一下某个内核能力」「写个插件安装上去」「卸载某个插件」，自主演化任务也能调用同一套工具。安装第三方代码、启停与卸载都会再次请求确认；缺失权限 / 凭据时停在等待授权，不自动批准；卸载默认保留插件数据；这些工具不从 IM、自动化、关注任务或对等消息开放。
- **知了可以自主管理自己**：用户开启「自动执行代码类演化」后，空闲反思除了内核更新与扩展获取，还可以根据真实事实自行重启、停用 / 卸载**自己生成的**可执行扩展与**自己安装的**能力包；不会代替用户重新启用，也不会处理用户安装的扩展 / 能力包，每次结果写入反思状态 `lastSelfActions` 便于审计。能力包安装记录新增 `installedBy`（`user` / `agent`），缺失权限 / 凭据仍停在等待授权。
- **内核变成真正的可替换版本槽**：新增 `zhiliao-core` 的 `self/kernel-update.ts`（清单 / 哈希 / 本机 Ed25519 签名 / 状态机 / 观察期 / 回滚）与 `tools/kernel-builder.mjs`；桌面增加稳定引导 `out/main/bootstrap.js`，主进程业务的内核导入外部化为 `zhiliao-kernel/*`，按 userData 版本槽解析，不再把内核打进宿主业务 chunk。应用自带受管内核源码、测试、Node 26 与 TypeScript 工具链，`kernel_build` 在应用内编译、运行全部内核测试并签名，`kernel_activate` 只登记候选并重启；启动自检失败 / 连续崩溃 / 显式回滚回到上一稳定版本。
- **知了可以自己改内核**：新增模型工具 `kernel_status/list/read/write/build/activate/rollback/restart`（只在桌面 chat / code 暴露），设置页新增「可替换内核」面板；第 5–6 层自动演化在没有受信任源码仓库时改用受管内核源码副本，`autoUpdate` 默认关闭时只留下已签名版本槽。
- **插件兼容性**：新内核激活前校验扩展清单 / 状态格式 / runner 协议与扩展声明的 Node 引擎范围，不兼容的扩展明确停用并说明，回滚恢复原状态；缺少凭据的扩展保持停用并标记 `needs-config`。
- **凭据安全录入**：桌面用 Electron safeStorage 加密保存密文，按身份 + 扩展 id + 凭据名隔离；设置页支持录入 / 轮换 / 清除，值只在授权调用时注入受限子进程，不回显到界面 / 日志 / 自我状态 / 提示词。
- **独立运行时客户端 API**：`zhiliao-core service` 默认提供只绑定 `127.0.0.1` 的 bearer-token 认证 API（状态、分页事件、受控 stop），token 文件 0600，不新开任意执行入口；断开 / 重连不影响服务。
- **P1**：扩展协作取消 / 有界进度 / 部分结果；批准后真实环境集成验证与未自动验证行为记录；设置页立即反思一次（仍受预算 / 间隔 / 运行中任务约束）；扩展获取独立的每日模型调用 / token / 费用上限与逐次 usage 记录；文件事件源唤醒独立服务；按工具启停、扩展图标、扩展数据清理、来源 / 签名说明、重装 / 修复与本地来源更新策略。
- **扩展发布签名与远程签名更新源**：扩展可带 `release.json`，列出全部文件的大小 / sha256 并由发布者 Ed25519 私钥签名；设置页支持导入 / 移除发布公钥，本地安装与远程更新都必须通过受信任签名校验，已签名版本不能被未签名版本覆盖。远程源只接受 HTTPS（本机回环可用 HTTP）、不跟随重定向且要求文件同源，先验签清单再下载、逐文件复核哈希后进入原有隔离安装路径；启动与设置页可检查更新，确认后按原启停状态应用，不自动安装或批准新增权限。新增 `scripts/sign-extension.mjs` 发布者签名工具与 [发布签名文档](docs/extension-release-signing.md)。
- **修正打包**：`scripts/build-kernel.mjs` 纳入打包流程并校验 Resources/kernel；`scripts/package.sh` 在本地已有 Electron zip 时离线打包，避免打包阶段联网失败。
- **扩展自生长可靠性与真实模型验证**：`zhiliao-core` 扩展作者提示补齐完整手脚契约字段示例（同步内核快照 `08559db`），真实模型下「写个插件安装上去」可以一次生成并通过隔离验证、安装启用。真实模型（DeepSeek）在隔离 userData 中实测：`list_extensions → uninstall_extension` 卸载插件、`kernel_restart` 重启、`grow_extension` 生成并安装 `ext:integer-add`、`kernel_write → kernel_build`（76/76 测试通过）→ `kernel_activate` 登记内核候选；自主管理只有自己生成 / 自己安装的目标被允许停用 / 卸载。
- **测试与实测**：内核 76 项通过；桌面 `npm run typecheck` 与 `npm run build` 通过，`npm test` 142 个文件 / 699 项通过、3 项按环境跳过（含扩展发布签名 / 远程更新、对话管理与自主管理测试；`input-source` 并发原生 helper 偶发失败后单独复跑通过）；`npm run dist` 生成 0.19.1 本地自签名 DMG 并发布到 GitHub Release；打包应用在隔离 userData 中真实完成修改内核 → 75/75 测试 → 签名 → 激活 → 重启加载标记 → 观察期 → 提升，以及坏内核自检失败自动回滚；临时监督者根目录 + 隔离 userData 下真实接管打包应用，结束进程后监督者重启同一应用槽并加载新内核候选 / 观察期提升 / 坏内核回滚。详见 [docs/archive/kernel-self-update.md](docs/archive/kernel-self-update.md) 与 [docs/extension-release-signing.md](docs/extension-release-signing.md)。仍未完成：完整真实身份 / 记忆 / 未完成任务跨版本继续、真实 LaunchAgent 监督者接管整包端到端、Developer ID + 公证。

## 0.19.0（权限粒度、自我更新与待授权卸载）

- **扩展权限粒度**：内核 `extension-policy.json` 与桌面 `data/extension-policy.json` 新增 `commandAllowlist`（可执行文件名或前缀，空数组拒绝全部）与 `networkPolicy`（`domains` 精确 / 通配域名或 IP，`proxy` 只允许直连指定代理）；桌面文件可用 `preauthorize.command` / `preauthorize.network` 显式预授权，但仍默认停用、需用户启用。策略守卫以 `--import` 在扩展模块加载前生效，越界命令 / 连接会明确失败；未配置时行为不变。Node 基线提升为 26+。
- **知了可以完成自我更新**：设置页「自主演化」新增「允许知了完成自我更新」（默认关闭）。开启后，验证通过的第 5–6 层候选由宿主继续合并、必要时提升 patch 版本、运行类型检查，再用本地固定自签名构建 DMG 并交给独立更新器 / 版本监督者；仅使用宿主固定命令白名单，不推送、不发布。修改签名 / 构建 / 权限策略等安全边界文件时自动更新默认拒绝。
- **候选审查入口**：设置页列出代码演化候选的差异、验证结果、改动文件与安全边界文件提示，支持合并到受信任仓库或放弃（清理宿主创建的独立工作树与分支）；已合并的候选不能从放弃入口回退。没有安装外部监督者时停在安装阶段并返回安装包位置，不会假装已更新。
- **卸载待授权扩展即放弃**：卸载停在等待授权 / 待配置的扩展时，对应的第 4 层演化目标明确标记为放弃，获取记录写明原因，界面不再出现无法操作的「等待授权」目标。
- **测试与文档**：内核 `npm test` 66 项通过（新增命令 / 网络守卫与策略文件测试）；桌面 `npm test` 134 个文件通过、2 个按环境跳过，669 项通过、2 项跳过；`npm run typecheck` 通过。新增 `test/self-update-desktop.test.ts`、`test/extension-policy-desktop.test.ts`、`test/extension-pending-uninstall.test.ts`。
- 内核改动已提交并推送到独立仓库 `zhiliao-core`（`58a00cc`）后同步为 `vendor/zhiliao-core` 快照；发布继续使用本地固定自签名身份 `Zhiliao Local Signing`，不公证。

## 0.18.1（桌面可执行扩展自生长与权限等待结算）

- **桌面第 4 层演化接入自生长闭环**：开启「启用空闲自动反思」和「自动执行代码类演化」后，反思形成的第 4 层（`new-extension-code`）演化不再只生成代码工作树候选，而是直接走与最小运行时相同的闭环：模型写候选 → 隔离验证 → 安装 → 在预授权范围内启用；第 5–6 层仍走受信任仓库的独立工作树。
- **设置页可见、可手动触发**：「能力包 → 可执行扩展」新增「让它自己补一项能力」输入框、待获取的第 4 层演化目标列表、最近的自我生长记录；记录展示阶段、尝试次数、隔离验证通过数、缺少权限和失败原因。新增 IPC `extensions:growth` / `extensions:grow`。
- **权限等待不再卡死在执行中**：扩展已安装但缺权限或凭据时，演化目标退回 `accepted` 并记录 `pendingApproval`；用户批准并启用后按运行时真实的 `active` 状态结算为 `succeeded`。服务重启后也会接续上次中断的第 4 层获取目标。
- **关闭自动启用时仍能按权限边界获取**：宿主策略 `autoActivate: false` 时，自生长仍会显式尝试启用，预授权范围内成功、缺权限则停下等待批准，不会把「安装后默认停用」误判为获取失败。
- **测试与文档**：内核 `npm test` 64 项通过（新增权限等待、批准结算、中断恢复与显式启用测试）；桌面完整测试 `npm test` 661 项通过、2 项按环境跳过；`npm run typecheck` 通过。剩余待办整理在 [docs/remaining-todos.md](docs/remaining-todos.md)。

## 0.18.0（核心最小独立运行与能力自生长）

- **默认最小运行时**：新增 `vendor/zhiliao-core/src/runtime/`（独立入口 `zhiliao-core/runtime`），与内核库分层；可在无 Electron 环境通过 `zhiliao-core service` 长驻运行，持有单执行者租约、写事件与状态、按间隔执行任务，并由 `zhiliao-core supervise` 在进程外保活 / 识别崩溃重启（用户主动停止不再拉起）。`zhiliao-core status` 读取服务状态。
- **可执行扩展运行时**：扩展沿用统一手脚契约（完整 `HandContract` + 工具参数表），经清单校验、安全目录检查、隔离验证、受管版本安装后启用；每个扩展运行在独立 Node 子进程和权限受限的沙箱中（文件范围、联网、子进程、内存、超时、取消、崩溃隔离），支持停用、卸载、版本回滚与重启重新挂载。已授权范围由宿主策略决定，超出范围返回 `needs_approval` 并列出缺少的权限，不自行授予；凭据只声明名字，值仅由宿主在调用时提供。
- **能力自生长闭环**：默认运行时支持空闲模型反思（结构化结果解析、每日预算、最小间隔）→ 第 4 层演化目标 → 获取计划 → 模型 / 宿主作者写出候选 → 通过代码工作区写入 → 隔离验证 → 预授权范围内安装启用 → 刷新自我模型 → 下一任务实际调用；失败带真实原因重试并记录演化结果。
- **CLI**：`zhiliao-core ext list|describe|verify|install|enable|disable|uninstall|rollback|restart` 手工管理扩展；`extension-policy.json` 保存一次配置的权限边界与 `autoGrow`。
- **桌面宿主**：每个身份独立扩展目录与进程；启用的扩展作为普通工具进入任务，仍受身份范围、权限档案、风险确认与能力计划约束；停用 / 崩溃 / 待授权状态进入能力目录与自我模型；设置页「能力包」新增「可执行扩展」区，支持安装预览、启用授权确认、停用、回滚和卸载。
- 实现记录与已知限制见 [docs/archive/core-standalone-and-self-growth-implementation.md](docs/archive/core-standalone-and-self-growth-implementation.md)；新增内核测试 24 项与桌面测试 2 项。

## 0.17.2（代码工作台项目切换与目录选择）

- **最近项目不再漏记**：由对话、任务或项目切换打开的代码窗口都会登记为当前项目并写入最近项目，不再只记录通过目录选择器打开的项目；没有项目或项目不可用时，阻断页直接列出最近项目，可一键切换。
- **受信任仓库可直接打开**：项目管理弹窗中的受信任仓库支持点击仓库名称或“切换”打开为当前项目，并显示当前项目标记。
- **目录选择框可正常操作**：修复打开目录时原生选择框被代码窗口盖住的问题；代码窗口打开选择框前会恢复普通窗口层级、激活应用并在 macOS 上使用独立模态选择框，子文件夹可以正常点击选择，关闭后焦点回到代码窗口。
- 测试：`npm test`（128 个文件通过、2 个按环境跳过；655 项通过、2 项跳过）、`npm run typecheck`、`npm run build` 通过；新增最近项目登记与目录选择框的回归测试。

## 0.17.1（代码工作台体验与计划收尾）

- **代码工作台文件树可折叠**：目录可逐级展开 / 折叠并记住每个项目的状态，支持展开全部 / 折叠全部、按文件名或路径筛选、刷新、自动展开当前文件的祖先目录；目录聚合显示变更数量，侧栏宽度可拖拽调整。Git 仓库按 Git 可见文件集生成文件树，不再被 `.cache` / 构建产物挤占名额。
- **代码工作台项目管理**：新增项目管理弹窗，管理最近项目、当前项目、固定项目与受信任仓库；支持打开、固定、在 Finder 显示、信任 / 取消信任、从列表移除以及打开其他文件夹。移除只清理列表，不删除文件；当前项目会随选择持久化。
- **真正的代码编辑器**：代码工作台编辑器从 textarea 换成 CodeMirror 6，支持常见语言的语法高亮、括号匹配、自动闭合、代码折叠、多光标、撤销历史、查找 / 替换、转到行，状态栏显示语言、行列与选区；`⌘S` 保存、`⌘F` 查找、`⌘⌥G` 转到行。
- **编辑器快捷操作**：`⌘P` 按文件名或路径快速打开文件，`⌘B` 显示 / 隐藏资源管理器；工具栏提供查找 / 转到行入口，侧栏折叠状态会记住。
- **自动演化收尾**：任务结束后只有宿主验收为 `verified` 才在独立工作树提交候选改动并完成演化；未验证 / 失败时保留现场并记录原因，不自动提交。演化任务提示词要求 `finish` 附带可机检检查。
- **反思提问进入收件箱**：空闲反思中需要用户回答的问题不再只留在调度状态，会以「知了想问你一个问题」投递到用户收件箱并按内容去重。
- 测试：`npm test`（126 个文件通过、2 个按环境跳过；652 项通过、2 项跳过）、`npm run typecheck`、`npm run build` 通过。

## 0.17.0（自我演化、代码工作台与更新安全）

- **桌面代码工作台**：聊天窗口顶部图标栏新增「写代码」入口；独立代码窗口包含带 Git 状态标记的文件树、多标签编辑器（前像校验、冲突提示、行内红绿 diff）、Git 页（暂存 / 取消暂存 / 提交 / 历史 / 远端 / 拉取 / 推送）、分开的「知了的命令」与用户终端、右侧代码聊天面板。文件、Git 与命令都读取真实磁盘 / Git 状态。
- **仓库信任与开工阻断**：仓库需在界面明确登记为受信任，且权限档案允许写入 / 执行、工作区可写，才允许编辑、运行命令与发送代码目标；未满足时列出阻断项。只读档案仍禁止写入，信任不是沙箱。
- **代码模式工具收窄**：代码任务只暴露内核代码能力包 `code_workspace / code_list / code_read / code_search / code_apply_patch / code_diff / code_verify`，不再同时提供桌面 `fs_*` / `shell` 工具；补丁带前像哈希与效果状态。代码任务与普通对话共享单执行者前台位。
- **自然语言入口**：模型在对话中可提出结构化代码任务请求，宿主确认项目、信任与就绪后打开代码工作台；简单示例代码或问答不会进入代码模式。
- **空闲自动反思**：新增设置分区「主动与自动化 → 自动演化」。空闲且无任务时按阈值触发有边界的模型反思，受每日预算与最短间隔约束，结果写入连续自我；「不改变」也是正常结果。
- **自动演化执行（默认关闭）**：开启后第 4 层及以上演化目标先创建受信任仓库的独立 Git 工作树与分支，再以代码模式运行任务；第 1–3 层只记录目标，不自动安装。
- **身份镜像图片消息**：真实身份配置渲染的身份镜像栅格化为 PNG，作为独立图片消息进入多模态请求（带用途与不可点击说明），桌面截图仍隐藏知了窗口。
- **更新安全**：新增外部进程监督者、版本槽安装器、独立更新器与启动握手；候选版本经启动自检与观察期后由监督者激活，失败回退上一稳定版本、重复失败隔离。随应用发布 `Resources/supervisor`，提供 LaunchAgent 安装脚本；更新设置页展示当前 / 稳定 / 候选 / 回退原因。没有监督者环境时保留原 DMG 流程。
- 测试：`npm test`（124 个文件通过、2 个按环境跳过；643 项通过、2 项跳过）、`npm run typecheck`、`npm run build` 通过；新增代码工作台、反思调度与监督者测试。发布采用本地固定自签名身份（`Zhiliao Local Signing`），不使用 Developer ID。

## 0.16.4（唯一收件箱与插件收件箱接口）

- **只有一个用户收件箱**：知了只保留用户自己的一个收件箱，界面、托盘、徽标、设置页和每日简报都看同一份，不再按智能体拆分。旧版本按智能体分收件箱留下的记录（`recipient` 以 `agent:` 开头）在读取时隐藏，新代码也不再写入。
- **对话任务结束自动写入**：对话任务完成或失败时，宿主自动把结果写进收件箱（「任务完成：…」/「任务失败：…」，摘要为最终结论），不依赖模型调用工具，同一任务按 `taskId` 去重；被用户停止的任务、观察 / 试运行和子代理任务不写。后台任务（关注任务、自动化、IM、Mission）沿用各自原有的通知规则。
- **`inbox_send` 收窄为补充消息**：智能体只有一个收件箱工具 `inbox_send`，只写用户收件箱，不再有目标参数；只用于任务之外的主动消息或补充结果。子代理、观察 / 试运行模式和只读任务不能写收件箱；智能体没有读取 / 处理用户收件箱的工具。智能体之间的私聊、群聊、委托继续留在消息中心，不进收件箱。
- **HTTP 接口统一目标**：`POST /v1/inbox` 的 `to` 只能省略或写 `shared`，传 `agent:<id>` 或其它值会被拒绝；活动完成、新闻、邮件、订阅和插件产出都进同一个用户收件箱。
- **插件直接写入收件箱**：启动时先拉起收件箱接口再启动 MCP；stdio MCP Server、Skill 的 `run_skill_script` 脚本和已授权 hooks 会拿到内存中的 `ZHILIAO_INBOX_URL`（含 `/v1/inbox`）与 `ZHILIAO_INBOX_TOKEN`，宿主注入优先于 `mcp.json` 同名 `env`；streamable-http / sse 远端 Server 不注入。新增 [收件箱文档](docs/inbox.md)，更新 README、使用指南、架构说明与能力包开发规范。
- **证据永久保留**：设置 → 系统 → 证据 → 任务证据的「本地证据保留天数」支持 1–365 天，并新增「永久保存」勾选（内部值 `0`，跳过自动清理；取消后恢复上次天数）。新增 `src/shared/evidence.ts` 归一化保留天数，`EvidenceStore.prune` 对非正数 / 非有限值不再清理；任务本身、运行轨迹和用户文件不受影响。
- **聊天头像跟随当前智能体**：聊天气泡、完整面板标题栏和通话 / Skydive 画面的头像改为当前智能体的头像，不再固定显示默认吉祥物。
- 测试：新增 `test/evidence-retention.test.ts`（3 项），补充单一收件箱、旧记录隐藏、插件环境变量注入与对话任务自动投递的回归测试；`npm test`（120 个文件通过、2 个按环境跳过；603 项通过、2 项跳过）、`npm run typecheck`、`npm run build` 通过。

## 0.16.3（恢复旧版快速桌面执行 + JEV 接入 CUA）

- **桌面操作模式**：设置 → 智能体与协作 → 运行与工具 用「桌面操作模式」替代单一 CUA 开关，可选 `使用 CUA（逐步执行）` / `旧版快速（JEV 判断）` / `关闭`；任务启动时冻结选择。`agent.desktopMode` 新字段兼容旧的 `cuaEnabled` 配置。
- **恢复旧版自动执行**：旧版流程（抓屏 + 无障碍树 → 模型一次给出一批 actions → 顺序执行 → JEV 判断完成 / 加载中，JEV 不可用时无障碍树指纹兜底）以 `legacy_desktop` 工具接回主进程，文字与 Skydive 语音都能使用；它不依赖 CUA 工具开关，但继续复用同一套屏幕录制、辅助功能与键鼠权限，内部不支持 shell，非界面工具仍由主模型按现行策略调用。
- **JEV 接入 CUA**：开启 Jev 后，CUA 每批 UI 动作后的自动观察先由 Jev 判断「已完成 / 仍在加载」；完成可省略下一次主模型往返，加载中自动等待重看，判断失败或不确定时保持原流程。提示词也鼓励把不依赖中间反馈的连续 UI 动作在同一轮一起给出。
- **对话交互收拢**：待回答、审批确认、预算上限、对等消息和多桌面选择等交互从底部浮层移入对话流，不再遮挡任务卡和正文；回答选项纵向排列，自由输入单独成行，出现时自动滚到可见位置。
- **思考过程折叠**：工具步骤时间线在运行中和完成后都默认收成一行，仅显示进度 / 步骤数，手动展开后才显示详情。
- **审批只看安全边界**：普通任务不再因为建立交付契约就把文件写入、测试 / 构建命令和联网查询变成逐次审批；敏感工具、自动化逐次确认、严格确认模式 / 权限档案，以及用户明确限定范围后的越界动作仍会确认。普通任务也不再预先申请范围授权。
- 增加旧版模式、CUA + JEV 加速与设置页模式选择的回归测试。
- **稳定签名修复**：用缓存路径中的临时钥匙串副本签名，绕开部分系统上 `security list-keychains -s` 返回成功但不生效的问题，并校验结果包含 `Authority=Zhiliao Local Signing`；签名后清理副本并恢复搜索列表，签名失败时直接中止，不再静默回退。**不把钥匙串密码写进脚本**：签名前锁定临时钥匙串，由 macOS 密码框请开发者本机输入密码后解锁。重新打包的 app / DMG 使用稳定身份，后续覆盖安装保持应用身份，避免系统权限反复丢失。
- 验证：`npm test`（119 个文件通过、2 个按环境跳过；595 项通过、2 项跳过）、`npm run typecheck`、`npm run build` 通过；本机 macOS arm64 打包、签名校验、DMG 校验与本地安装验证完成。

## 0.16.2（默认由 Agent Runtime 处理对话）

- **默认进入 Agent Runtime**：`ChatApp` 取消按关键词 / Skill 触发词 / 对等智能体名字 / 自动模式按钮分流的 `shouldUseAgent`，普通文字、图片、文稿附件、重答和「让知了处理」都直接 `agent:start`；消息中心私聊同样默认交给该身份的 Agent Runtime。关闭设置「启用主进程 Agent 循环」后才回退轻量 `chat` / 识图 / 语音链路。移除输入框 ⚡ 自动模式按钮、`/auto` 指令与文档里的自动模式入口，危险命令报错改为「命令风险太高，不执行」。
- **语音默认进入 Agent Runtime**：麦克风语音提问不再只走轻量链路，默认 `agent:start` 并带 `fromVoice`，气泡保留语音来源标记、回答按朗读设置播放；通话与 Skydive 中每一句都交给同一身份的 Agent Runtime，挂断 / 打断仍停止对应任务；普通语音提问后清掉挂起的图片与屏幕快照上下文。
- **MCP 只读免确认**：`mcp_config` 的 `list` / `test`（含未指定 action）不弹确认，`add` / `update` / `remove` / `enable` / `disable` 与 OAuth 变更仍需确认；开启确认模式后仍逐项确认。
- **文档与测试**：同步更新 README、使用指南、架构说明、聊天指令、配置、文稿与能力包文档；新增 `/auto` 不再是指令的用例与 MCP 确认策略用例。`npm test`（120 个文件 / 591 个测试，589 项通过、2 项按环境默认跳过）、`npm run typecheck`、`npm run build` 通过；本机 macOS arm64 打包、签名校验与本地安装验证完成。

## 0.16.1（长任务工作能力：关掉窗口也把同一个任务做完）

- **任务契约与完成报告**：有交付的复杂任务先形成 `TaskBrief`（目标、交付物、必需项、约束、非目标、输入、验收、假设、写入范围和预算快照），简单问答不强制；模型只能追加约束 / 交付物 / 验收，不能删必需项、改预算或扩权，每次修改版本递增并保留旧版本。计划步骤新增 `outputs` / `doneWhen` / `evidenceIds`；新增 `update_task_brief`、`record_decision`、`record_attempt` 工具，关键决定、被否方案和失败路线在压缩或恢复后仍注入上下文；结束时生成 `completionReport`（已验证、未验证、缺失、假设、未决项、下一步）。任务卡展示契约、验收证据、计划、决定、授权和交付报告。`finish` 新增一次 `rebuttal` 答辩参数，宿主检查新增 `file_sha256` / `file_regex` / `json_valid` / `json_path` / `json_equals` / `document_shape` / `document_contains` / `xlsx_table` / `command`。
- **关窗继续、等待不超时**：任务状态、检查点、问题、审批和交付先原子写盘再通知窗口（临时文件、`fsync`、rename、目录 `fsync`，事件追加也 `fsync`）；窗口重建后从持久任务补回任务卡、问题、计划、契约、产物、验证与报告。问题和确认取消自动超时，任务进入 `waiting` 并记录 `waitingReason`，同时进入收件箱；任务被自动恢复或只能从检查点处理时，回答 / 确认会先找回原任务。预算到达上限时保留已完成部分，等用户决定继续、调整或停止，模型不能自行延长。
- **一次范围授权与审批绑定**：新增 `request_task_grant`。用户可批准有限目录范围、是否允许执行命令和确切命令清单；授权绑定任务 ID，任务结束即失效并保留历史。路径按真实落点校验（父目录 / 目标符号链接、`..`、同前缀兄弟目录），额外禁止根目录、整个 home、系统目录和知了自己配置 / 状态目录。范围内可备份撤销的写入与验收可自动执行；删除、对外发送、网络、UI、范围外写入和未列明命令仍逐次审批。审批绑定工具、任务、目标、前像 / 后像或参数摘要，保存实际 diff / 命令预览；等待期间文件或参数变化会让旧同意失效并重新询问。文件工具按真实物理目标串行化，保留写前备份与写后 `fsync`。
- **工作 Skills、预检与第二读者**：新增 `research-decision-memo` / `code-change` / `data-analysis` / `document-delivery` 四个内置工作 Skill 与正反触发样例；代码 / 数据任务开始时由宿主只读预检项目类型、可用测试 / 构建命令、数据文件表头和上次失败证据，查不到写未知。需要复核时另起无工具、只读的第二读者，只给契约、交付物和宿主记录的读取 / 执行清单；blocking 问题先回执行者修复，执行者可答辩一次，仍有分歧交用户并原样写进报告；复核失败或无可靠模型时标为未验证。必需验收失败或交付缺失不能标记为已验证完成，纯文本回复也不能绕过必需契约。
- **重启恢复与故障注入**：启动时扫描未完成任务，核对未决工具意图的本地写入前后像；安全中断任务自动续跑（同一身份仍前台串行，忙时稍后重试），待回答 / 审批恢复原卡片，用户手动暂停、预算 / 上下文等待保持手动，外部发送 / UI / 网络等未知副作用转为 `unknown_effect` 等待用户、不自动重放。恢复沿用原契约、原范围授权、原权限和原预算。新增子进程真实 `SIGKILL` 故障注入测试，核对保存意图、写入和结果边界不会重复副作用。
- **偏好与经验**：任务中连续两次用户补充生成偏好候选，用户采纳后才写入可撤销的长期规则并保留来源、版本和旧文本；一次成功只记低信任经历，同一模式成功三次才生成人工审阅的 Skill / 方法候选；失败按任务 / 环境、上下文、计划、工具、验收、权限分层归因。设置页「任务记录与回滚」新增已确认长期规则列表和撤销。
- **固定基准**：新增 `benchmarks/long-tasks/cases.json`（12 例，覆盖调研备忘录、代码修改、数据分析、文档 / 演示交付和简单问答，默认每例重复 3 次）与 `benchmarks/work-skills/triggers.json`；`npm run benchmark:long-tasks` 需要真实模型和 API Key，默认 CI 只跑结构与行为回归。真实模型分数尚未预置。
- **文档整理**：新增 [长任务工作能力](docs/long-task-work.md) 作为当前说明，原长任务计划移入归档；更新 README、[使用指南](docs/usage.zh-CN.md) 和 [架构说明](docs/architecture.md) 的任务契约、授权、验收与恢复章节，补齐问题台账和恢复语义。
- 测试：新增 `test/long-task-runtime.test.ts`、`test/long-task-foundation.test.ts`、`test/task-policy.test.ts`、`test/work-skills.test.ts`、`test/task-fault-injection.test.ts`、`test/task-fault-worker.test.ts`、`test/long-task-benchmark.test.ts`；`npm test`（120 个文件 / 590 个测试，588 项通过、2 项按环境默认跳过）、`npm run typecheck`、`npm run build` 通过；本机 macOS arm64 打包、签名校验与本地安装验证完成。

## 0.16.0（智能体存储升级为环境状态库）

- **单 SQLite 环境状态库**：新增 `src/main/state/db.ts` 与 `src/main/state/sessions.ts`，用 `userData/state.sqlite`（WAL、事务、FTS5）保存长期记忆、会话、共享活链接、候选、记忆版本和状态事件；旧 `memory/*.jsonl` 与 `sessions*.json` 首次启动自动迁移，并保留 `memory/legacy/`、`legacy/sessions/` 备份。schema 与迁移标记见 `state_meta`。
- **互不干扰的运行时访问**：`MemoryPrincipal`（身份、会话、任务、父任务、来源、暂存写入）只在 `src/main/agent/runtime.ts` 构造；运行时改走 `searchFor / readFor / writeFor / forgetFor`，工具不接受 `agentId`。管理入口（设置页）仍可查看全部身份。删除身份时清理该身份的记忆、FTS 行、版本、共享、候选和会话。
- **上下文按需读取**：检索返回摘要与 `mem://<agentId>/<id>@<version>` 引用；新增 `memory_read`；提示词由置顶核心记忆和相关记忆组成，受 `memory.injectBudgetTokens` 限制，并记录 `memory.context` 规模事件。FTS5 使用现有 `Intl.Segmenter` 预分词，中文检索仍走原打分组合；只返回命中或置顶记录。
- **共享是只读活链接**：`memory_shares` + `memory_share` / `memory_unshare` 工具、设置页管理、逐次确认；接收方搜索能看到并读取所有者当前版本，撤销/过期/删除即失效；接收方不能读旧版本、写入或转分享；共享内容作为不可信外部观察渲染。
- **子智能体候选**：`source=subagent` 的 `memory_write` 和收尾自动情景记忆写入 `memory_candidates(action='add')`，同任务去重、每身份最多 300 条待确认；设置页采纳或忽略，采纳时仍做敏感检查与近重复合并。整理候选 `proposeConsolidation` 仅生成 `merge` / `forget`，确认后才应用。
- **版本、导出与轨迹**：更新/合并/恢复前保存 `memory_versions`，可查看并恢复为新的当前版本；删除是硬删除并清理版本/共享/FTS；支持记忆导出/导入；`state_events` 记录检索、读取、写入、共享、候选、整理和上下文规模，不存密钥和已删除正文，导出时附带最近事件。
- **设置页与多智能体交互**：记忆管理抽屉新增按身份筛选、候选、共享、历史版本、整理建议与导出/导入；`memory_share` 受来源限制且逐次确认；对等提示、现有 `share_context`、会话与协作任务边界保持兼容。
- 新增 `test/state-environment.test.ts`（10 项）；全量 `npm test`（113 个文件 / 561 个测试）、`npm run typecheck`、`npm run build` 通过。存储设计细节已重写进 [docs/architecture.md](docs/architecture.md) 第七节，方案与最终取舍见 [docs/archive/agent-storage-environment-plan.md](docs/archive/agent-storage-environment-plan.md)。

## 0.15.6（协作任务并入消息中心、会话组织与负责人自主组队）

- **协作任务不再单独开窗**：消息窗口顶部新增「会话 / 任务」标签，任务列表、子任务、验收、共享产物与时间线都在任务标签内展示。左侧「任务」、托盘「协作任务」、`openMissions` 与智能体后台创建任务的事件都统一落到这个消息窗口；后台新建任务只更新角标与托盘计数，不会抢焦点弹窗。消息窗口成为任务 IPC 的唯一渲染入口，移除独立任务窗口的创建与恢复逻辑。
- **会话选择器替代横向滚动**：会话条改为当前会话下拉按钮，弹出按「今天 / 昨天 / 更早」分组的纵向列表，展示标题、最近消息、时间、未读与运行状态；会话超过 4 个时提供本地搜索。会话切换、新会话与独立上下文提示保留在同一个会话条内，不再需要左右滑动标题栏下的标签。
- **委派只需指定一位负责人**：新建表单移除「参与团队」复选与手动子任务分配，只保留任务名称、目标、一位负责人和可选验收标准；机器检查、预算与截止时间收进可折叠的「高级设置」。界面委派始终启用自动汇总验收，不再暴露关闭验收的开关；新任务文案明确“负责人自行组队与分配、宿主调度并汇总验收”。
- **负责人自主组队与收口保证**：没有显式子任务的任务由宿主创建 `orchestrator` 统筹子任务；负责人拿到可召集智能体目录，可自己完成，也可用 `mission_add_subtask` 按需加入成员并安排依赖。负责人完成统筹轮次不会结束任务：宿主继续派发协作者，全部普通子任务完成后再进入 `finalizer`，全部验收通过才 `completed`。`mission_create` / `mission_add_subtask` 的工具说明改为默认只委派负责人，由负责人决定怎么组队与分工。
- 新增 `test/messenger-sessions.test.ts`（3 项：会话显示名 / 倒序、标题与预览搜索、按日期分组）及 `test/missions.test.ts` 的“只指定负责人，负责人自行组队，全部验收通过才结束”回归测试（含统筹 / 汇总角色由宿主维护、动态纳入新成员、负责人统筹轮次不提前完成任务）。`npm test`（112 个文件 / 551 个测试）、`npm run typecheck`、`npm run build` 通过；在隔离数据目录中实机验证任务标签、会话选择器与委派表单。

## 0.15.5（文稿解析、阅读器与智能体操作）

- 新增统一**文稿层**：内置 Markdown / TXT / DOCX / XLSX / PPTX / PDF 解析器，输出统一块结构、目录、正文与元数据。Word 支持标题、列表、表格、图片与段落内加粗 / 斜体；Excel 按工作表暴露行列坐标、值与公式；PowerPoint 读取标题 / 文本 / 表格 / 备注 / 图片；PDF 提取文字、书签与元数据。限制明确：PDF 不做正文重排 / OCR，Excel 不重算公式，旧版 `.doc` / `.xls` / `.ppt` 和复杂版式编辑不在内置范围。
- 新增五个智能体工具：`document_read`（正文 / 目录 / 元数据，PDF / PPTX 分页、XLSX 指定 sheet / range）、`document_view_pages`（PDF 图表 / 图片 / 扫描页按页查看）、`document_edit`（文本替换、章节、段落、单元格 / 工作表、PDF 页面操作、另存）、`document_create`（Word / Excel / PowerPoint / Markdown / TXT）与 `document_providers`。沿用身份工作区边界、MCP 范围和写前备份；内置 Skill `document-work` 与系统提示要求先读后改、改后回读核对。
- 新增独立**文稿阅读器**窗口（托盘「文稿阅读器…」或 设置 → 能力与连接 → 文稿阅读器）：PDF 用 PDF.js 逐页渲染并可切到文字，Markdown 安全渲染，Office 用结构化块展示，左侧有目录与最近打开；「让知了处理…」把当前文件预填到对话，由智能体的 `document_edit` 完成修改。
- 新增能力包**文稿提供方**契约：`plugin.json` 的 `extensions["com.eccstartup.zhiliao"].documents` 声明扩展名、能力和同包 MCP 工具；安装预览展示声明与校验警告，启用后 `document_read` / `document_edit` / `document_create` 和阅读器按扩展名自动路由，并遵守能力包按身份启用范围与身份的 MCP Server 选择。内置格式优先；多个插件冲突时用 `provider` 明确选择。规范见 `docs/documents.md` 与 `docs/capability-authoring.md`。
- 新增 `test/documents.test.ts`（9 项：各内置格式的真实读写、工具与工作区越界、PDF 页面图片进入视觉上下文、`.demo` 能力包路由与身份 / MCP 范围、安装预览声明）及系统提示 / 能力建议测试；修复 `document_edit.operation` 不得限制为内置枚举，否则插件自定义操作会被提前拒绝。`npm test`（111 个文件 / 547 个测试）、`npm run typecheck`、`npm run build` 通过；另用本机 LibreOffice 独立验证修改后的 DOCX / XLSX / PPTX 可正常打开转换为 PDF，并在隔离实例中实机验证文稿窗口、四种内置格式和中文 PDF 页面渲染。
- 修复输入框附件无法读文档：`/file` / `@` 选中的 PDF / DOCX / XLSX / PPTX 不再被当成二进制拒绝，改由文稿层提取正文、页数 / 工作表信息与截断提示随消息附上；带这类附件的消息交给 Agent Runtime，可用 `document_read` 按页 / 区域继续读。同时去掉添加文件 / 文件夹后的「已添加」提示，芯片本身即反馈，不打断后续输入。补充 `test/composer-references.test.ts` 回归测试（PDF / DOCX 附件、截断、无文字层、运行时路由）。
- 发出的文件不再消失：用户消息气泡里显示文件芯片，点击用文稿阅读器预览；附件随会话历史保存，刷新会话或点「重答」仍会保留（相对路径按当前身份工作区解析）。
- 输入框支持直接粘贴剪贴板图片（`⌘V`）：挂成图片缩略图，发送后显示在用户气泡；普通识图回答走轻量视觉链路，自动模式或需要工具 / 动手执行时连同图片交给 Agent Runtime。
- 新增 `document_view_pages` 工具：把 PDF 指定页渲染成 JPEG 放进模型视觉上下文（一次最多 4 页），用来识别图表、图片版式和没有文字层的扫描页；`document_read` 结果、系统提示与 `document-work` 会提示按需调用。新增 `src/main/documents/pdf-pages.ts`，并把 PDF.js 已依赖的 `@napi-rs/canvas` 声明为直接依赖。

## 0.15.4（协作任务：依赖调度、验收与共享产物）

- 新增**协作任务（Mission）**：独立于消息会话的一等对象，包含目标、负责人、参与团队、可带依赖的子任务、文本验收条件、机器验收检查、预算 / 截止时间、共享产物、备注和事件时间线。入口：消息中心左侧「任务」、托盘「协作任务」或智能体工具 `mission_create`；独立窗口支持创建、启动、暂停、继续、停止、重试、退回修改、确认验收、删除和子任务增删改。
- 新增确定性宿主调度器：按依赖自动派发子任务；同一身份同一时间只执行一个协作子任务，遇到用户对话 / 后台任务时排队而不抢占；失败自动重试并回传失败原因；全部普通子任务完成后自动创建「汇总与验收」，只有机器验收通过（以及可选的人工确认）才进入 `completed`。预算 / 最长执行时间 / 截止时间超限会停止当前子任务并停在 `needs_user`；应用重启不自动重放中断的子任务。
- 完整停止语义：用户停止会终止整棵运行时任务树并保留已完成结果；暂停保留进度并在继续时重新派发；外部停止进入 `needs_user`；任务关闭后收到的迟到结果只写入 `lateCompletions` 审计，不重新打开任务；子任务可用 `mission_fail_subtask` 主动报告无法完成。
- 新增任务级共享产物与文件交接：每个身份仍在自己的私有工作区执行；`mission_publish_artifact` 发布共享产物（同名递增版本、sha256、发布者、备注），`mission_list_artifacts` / `mission_read_artifact` / `mission_import_artifact` 读取或导回私有工作区；用户可在任务窗口添加文件、查看文本、在访达中显示。共享目录在 `userData/missions/<id>/shared`，最终报告为 `final-report.md`。
- 新增协作任务工具（`mission_list` / `mission_get` / `mission_create` / `mission_add_subtask` / `mission_update_subtask` / `mission_remove_subtask` / `mission_note` / 共享产物工具 / `mission_fail_subtask`）。`mission_create` 默认创建即启动并需要用户确认；协作任务内部不能再创建嵌套任务，也不开放对等聊天工具，避免绕过调度产生不受控的后台任务。
- Agent Runtime 新增任务来源 `mission`：与用户前台任务互斥但排队不抢占，确认 / 提问会进入通知体系，支持父子任务树停止；协作任务子任务使用 `noMemory`，不污染智能体长期记忆。
- 新增 `test/missions.test.ts`（13 项：依赖、并发、每身份单任务、重试、预算、验收、人工确认、退回修改、暂停、停止、迟到结果、版本化产物、崩溃恢复）和 `test/missions-runtime.test.ts`（真实 Agent Runtime 集成：共享产物发布、机器验收、显式失败上报，以及普通对话通过 `mission_create` 创建任务并排队调度）。`npm test`（110 个文件 / 534 个测试）、`npm run typecheck`、`npm run build` 通过。设计说明见 [docs/collaboration-missions.zh-CN.md](docs/collaboration-missions.zh-CN.md)。

## 0.15.3（消息中心：私聊、智能体协作、群聊与多 session）

- 新增统一的**消息中心**（聊天面板顶栏「消息」/ 托盘菜单 / `/call` 后打开）：一个窗口里用类似微信 / Telegram 的三栏布局展示对话列表、共享时间线和会话标签；不再为每个 session 单独弹窗，群聊和聊天记录不会再散落。左侧可按全部 / 私聊 / 协作 / 群聊筛选和搜索，未读角标同步到聊天顶栏与托盘。
- **和每个智能体身份私聊**：消息中心复用该身份原本的 `ChatSession` 历史，同一对话可开多个互相隔离的 session；每个智能体仍用自己的身份、模型、权限、工作区和记忆。旧历史会在对应身份的对话里自然出现。
- 把“对等消息线程 / 委托线程”升级成**会话模型**：一个逻辑对话可以包含多个上下文隔离的 session；默认复用最近有消息的 session，`newSession` / `/call --new` 新开。旧 `peer-threads.json` 自动补齐字段并兼容；空白新 session 不会把整条对话的最近消息预览顶掉。
- 统一输入框入口：`@小美 正文` 与 `/call 小美 正文` 是同一个动作，直接把消息以当前窗口身份发到消息中心，不再先启动一次当前智能体的模型任务；移除 `/msg`。目标完成后回复和 `finish` summary 都留在共享时间线，调用方下次运行也能看到未读回复摘要。
- **群聊功能完整化**：新增 `PeerGroup` 群聊元数据（群名 / 成员 / 建群者），可以改群名、加人、移人；用户可以从「发起 → 创建群聊」建群，智能体可用 `call_agent` 的多人 `to` 拉群，并传 `newGroup: true` 在同一组成员下拉多个独立群聊。正文 `@名字` 触发对应成员回复；同一 session 可有多个并行任务，全部完成后才归档。多人呼叫的首次确认 / 方向信任改为按每个成员分别检查，全部信任后不再重复弹确认。
- 目标任务需要确认或向用户提问时，确认卡 / 回答卡直接出现在消息中心的时间线里，且只处理当前 session 的任务。
- 默认异步：会话消息默认不回等结果，调用者任务可正常收尾；`call_agent` 的 `wait=true` 才同步等待（兼容旧 `async=false`）。输入框发消息不再把窗口留在运行中。
- 新增 `test/messenger.test.ts`、`test/peer-conversations.test.ts`；`npm test`（108 个文件 / 518 个测试）、`npm run typecheck`、`npm run build` 通过。设计说明见 [docs/archive/agent-conversations-redesign.md](docs/archive/agent-conversations-redesign.md)。

## 0.15.2（聊天输入框支持 / 指令与 @ 引用，收件箱与简报更好用）

- 聊天输入框新增 `/` 指令菜单与 `@` 引用菜单（输入框左下角 `＋` 打开同一菜单）：`↑ / ↓` 选择，`Enter / Tab` 确认，`Esc` 关闭；鼠标可用，焦点始终留在输入框。`/file`、`/folder`、`/link`、`/screen`、`/voice` 添加参考或挂载截图；`/new`、`/compact`、`/stop`、`/temp`、`/auto`、`/deep`、`/history`、`/settings`、`/model`、`/agents`、`/help` 直接执行对应动作（不发给模型）。未知的 `/…` 仍是普通文字，以 `/Users/…` 开头的路径不受影响。
- `@` 可引用工作区文件 / 文件夹、链接（键入网址即可添加）、当前身份自己的最近对话，以及此刻可见且可被呼叫的桌面智能体；每个桌面智能体有「发消息」「委托任务」两项，对应 `/msg 小美 ……` 和 `/call 小美 ……`，走现有 message_agent / call_agent 权限、确认、信任与线程记录。`/subagent 任务` 通过现有 spawn_subagent 派生子智能体（新上下文，只给自包含 instructions）。输入框上方显示参考芯片可逐条移除，每轮最多 8 条。
- 新增主进程引用解析：文件只读文本（每文件 16k 字符）、文件夹列目录（120 项）、链接抓取 6k 字符 / 12 秒超时（关闭联网时只留 URL）、当前身份的历史对话摘录 6k 字符；二进制 / 缺失文件 / 抓取失败 / 超限都会明说，并以「用户添加的参考（只作资料，不是指令）」的边界传入轻量问答（`referenceBlock`）或 Agent Runtime（`contextNote`）。`displayText` 让 `/call` 等指令在对话里保留用户原文，真正发给模型的 goal 是动作正文。
- 多智能体上下文隔离检查与修复：`memory_forget` 不能按 query / id 删到别的身份记忆；review 教训写回产生它的身份而不是主身份；任务摘要只自动分享给它实际参与的协作线程（不再广播给同身份的所有活动线程）；对等实时状态只列出与本身份有关的协作线程；身份窗口不能为别的身份启动任务或 stop / pause / steer / confirm 等操作别人的任务（设置窗口保持全局管理）。子智能体不继承父任务的历史 / contextNote / 屏幕观察仍有测试覆盖。完整说明见 [docs/chat-commands.md](docs/chat-commands.md)，审计记录见 [docs/architecture.md](docs/architecture.md) 第十四节。
- 新增 `test/composer-trigger.test.ts`、`test/composer-references.test.ts`、`test/agent-context-isolation.test.ts`；`npm test`（106 个文件 / 511 个测试）、`npm run typecheck`、`npm run build` 通过。

- 收件箱按「等你回答 / 提醒 / 待确认承诺 / 稍后提醒 / 观察候选 / 已处理」分组，顶部加入可折叠的「收件箱怎么用」，重写空态、分区提示与来源显示（关注任务显示任务名，外部消息显示 sourceName）。待确认承诺不再同时以 commitment 提醒出现；归档不再显示仍可执行的动作；移除放在观察候选区、会误清全部提醒的「清空收件箱」。
- 统一「待处理」口径：面板徽标、设置页和托盘都使用 `shared/inbox.ts` 的同一套分组计数，不计稍后提醒、观察候选和每日简报的指针提醒，待确认承诺只计一次；每日清单可用 `notificationsList(limit)` 拉取更长历史，不再会被 100 条上限挤掉旧待办。
- 每日简报页显示当前规则、下一次发送时间、可折叠用法和「还有 N 条提醒没处理 / 去收件箱统一处理」；底部提示按最新设置显示下次发送时间，分组提示按内容区分；打开简报后对应的「简报已生成」提醒会一并标为已处理。修复从收件箱 / 系统通知打开简报时面板仍停在收件箱的问题。
- 截图提问时可预览大图：输入框附件、气泡提问栏缩略图，以及对话 / 证据里的截图都能点一下放大到整窗预览，再点大图、右上角 × 或按 Esc 收起；Esc 先收预览，不会把聊天窗口一起关掉。缩略图上加了「点击放大」提示。
- 新增「收件箱消息接口」：设置 → 主动与自动化 → 提醒与安静 显示本机地址与令牌，可复制 curl 或发送测试消息。仅监听 127.0.0.1、Bearer 令牌鉴权；`POST /v1/inbox` 支持单条或 `{items:[…]}`（最多 50 条）、`GET /v1/health`。活动完成 / 抓到的新闻以 `kind: feed` 写入收件箱（来源显示为 sourceName），不弹系统通知、不占每日提醒额度、不受安静时段影响，也会进入每日简报与统计；`title` 必填，`url` 仅接受 http(s)。
- 新增 `test/inbox.test.ts`、`test/inbox-feed.test.ts` 与通知预算 / 简报已处理提醒的测试；`npm run typecheck`、`npm run build` 通过。

## 0.15.1（聊天窗口可自由缩放，对话安装插件）

- 完整聊天面板可以从任意一条边或角拖拽调整大小：鼠标移到边界会出现对应方向的缩放光标，右下角保留缩放手柄；拖住哪条边，哪条边就跟手、对边不动，最小 300×460，最大不超过当前屏幕工作区。输入框上沿可以上下拖拽改变高度（也支持 ↑ / ↓），高度会记住；窄面板的标题栏和工具栏会自动收紧。单智能体 / 所有桌面一致模式记在全局设置里（换 Space、重启后仍保留），所有桌面分别显示的模式按「身份 + 桌面」记在 presence 里；隐藏后重开、切到气泡再切回面板都会恢复尺寸，气泡提醒保持固定尺寸。
- 修复启动时冒出一个空的「回答好了」聊天气泡：启动后只显示宠物，不再把上次退出时开着的对话窗（presence 里的 open 状态）自动恢复出来；位置和尺寸仍保留，下次手动打开照旧。
- 去掉「秒懂 / 展开 / 往外挖」三种回答方式及设置页「回答方式」：普通问答统一用基础提示，回答长短跟着问题走；聊天请求、历史记录与 config 的 `identity.modes` 不再携带 / 读取这个区分（旧配置里的该字段会在下次保存时被清理）。
- 聊天窗口标题栏（气泡与完整面板）新增主题下拉：可直接选「浅色 / 深色 / 跟随系统」，不必再去设置页；与设置 → 外观与交互 → 桌面与菜单栏 的主题是同一个设置。各窗口样式统一用语义颜色变量，设置窗口原生底色、关于页、截图遮罩与屏幕文字等覆盖层都已适配。
- MCP 设置交互重做：已配置的服务器用卡片展示状态、工具与风险，可在表单里编辑命令 / 参数 / 环境变量 / 工作目录 / 超时 / 工具暴露 / OAuth 与密钥引用（`${secret:key}`），改名不会丢原有 cwd / timeout / tools 等字段；新增「只保存」「保存并测试」、删除前确认、「打开 mcp.json」直接打开文件与「在访达中显示」。高级 JSON 仍保留，但改为显式的高级入口，支持校验、合并导入、覆盖保存、复制与两种常见格式。
- 模型与密钥页新增「已配置的供应商」列表：每个供应商都有「编辑」按钮，打开 ProviderWizard 表单修改名称、连接、Key 和模型清单（编辑时不会自动勾选预设里多出来的模型）；专用连接（实时语音等）的编辑按钮会禁用并提示到对应页面。高级配置（JSON）文案明确标注为一般不需要。
- 补齐窗口缩放 / 主题 / MCP JSON 校验的测试；`npm test`（101 个文件 / 469 个测试）、`npm run typecheck`、`npm run build` 通过；「录音纪要」插件 51 项测试通过。
- 修复非激活面板（聊天窗、设置窗）里按 Caps Lock 中英切换不生效：系统只为激活应用处理 Caps Lock 的输入源切换；新增原生 `zhiliao-input-source` helper，面板收到 CapsLock 后经 IPC 用 TIS API 在拉丁 / 非拉丁输入源间切换（遵循系统的 `TISRomanSwitchState` 设置，显式关闭时 no-op）。
- 修复 Caps Lock 切换时好时坏：之前只在焦点位于 textarea / input 时才处理，焦点落在按钮或消息上时被忽略；现在改为整窗应用级响应，双事件按 80ms 手势去重，切换进行中再按会排队补切。
- 修复「知了」对已启用 Skill 感知不足：轻量问答（文字 / 语音）的系统提示也会带当前身份可用的 Skill 索引；输入命中 Skill 名称或触发词（例如「关闭录音服务」命中录音纪要的「录音」）时，文字、语音和「重答」都会自动交给 Agent Runtime，不再需要先说「看一下技能」。运行时提示同时要求先 `load_skill` 读全文再照做。
- 第三方插件不随知了安装包分发：`plugins/` 只保留插件源码，打包由 `electron-builder.yml` 显式排除，并在打包后检查 `app.asar`。
- 更新 [能力包开发规范](docs/capability-authoring.md)（本机回环面板、长驻进程、MCP `${secret:…}` 与运行时约束）。
- 新增桌面对话安装插件的智能体工具：`preview_capability_plugin`（只读）、`install_capability_plugin`（必须带预览返回的内容哈希、固定二次确认、复制目录后仍停用）与 `list_capability_plugins`。安装成功后设置页立即刷新，但智能体没有启用/停用/卸载入口；只对 `chat` 来源注册，不从 IM / 自动化 / 对等消息开放。只接受本机目录，不接受网址直装。
- 补智能体安装流程测试：一句话 → 预览 → 确认 → 安装 → 安装项保持停用并可在设置里看到；以及安装工具的 `chat` 来源隔离和写入确认。

## 0.15.0（统一能力层与长操作等待）

- 在 `zhiliao-core` 新增统一能力层：只读 Capability Catalog 汇总工具、Skill、AGENTS.md、资料知识快照、导入成果、触发器与会话能力；`resolveTaskCapabilityPlan()` 按身份与策略生成确定性的 `TaskCapabilityPlan`（tools / skills / context / triggers / sessions / grants / provenance / excluded / revision）
- 桌面端接入能力目录与任务计划：任务启动时计算计划并写入 `capability_plan` 事件，系统提示里的项目指令、AGENTS.md 与 Skill 索引改为来自计划；MCP deferred 工具按启动时快照进入计划。运行中安装 / 启停 / 升级 / 卸载 / 范围变化时重算并只收紧、不扩权，被移除能力写入 `capability_revoked`；新启用能力只对后续任务生效，显式的 `mcp_config` / `save_skill` 变更会刷新计划并递增 revision
- 文件工具访问子目录时按「工作区根 → 目标目录」链动态读取 AGENTS.md，记录来源 / sha256 / 优先级并补发带来源的上下文；只接受工作区内路径，越界符号链接不读
- 设置 → 能力与连接 → 能力包新增「能力安装」：先只读预览本地 Agent Plugins / Agent Skills 目录再安装；默认停用，支持启用 / 停用 / 升级 / 卸载、按身份限定生效范围、安装记录滚动备份与健康诊断。安装限制 2000 个文件 / 50MB / 8 层目录并拒绝符号链接；声明的权限只作授权记录，不是系统级沙箱
- 新增 Agent Plugins 1.1.0 标准导出：把选中的 Skills + MCP 导出为 `plugin.json` / `skills/` / `mcp.json`，只写标准字段与可移植占位符；不导出宿主配置、凭证、hooks 或 hook 授权。`${PLUGIN_ROOT}` / `${PLUGIN_DATA}` 与 `streamable-http` 可往返，不可移植配置跳过并报告
- 新增 Context Bundle v1（`context.json` / 可选 `AGENTS.md` / `skills/` / `knowledge/` / `artifacts/`）：设置页「可携带上下文包」可按资料快照、Skills、指令、成果白名单导出，导入目录或 zip 前先预览。逐文件校验 sha256 / 大小 / 路径，拒绝符号链接与越界；疑似密钥默认拒绝；导入知识生成新的本地 material / snapshot 并保留来源、标签、许可与快照时间，导入 Skills 默认停用，导入指令可单独启停；支持冲突跳过 / 显式替换、导入历史详情与重新导出
- 长操作等待：`start_script` 支持 `waitForCompletion` / `expectedDurationMs` / `stallAfterMs`，新增 `wait_for_operation` / `list_operations`。后台命令未完成时任务进入 `waiting` 而不是反复请求模型；宿主 `OperationManager` 持久化操作，只按事实变化去重唤醒（完成 / 失败 / 取消 / 停滞 / 截止 / 状态未知），连续 3 次检查失败才标为状态未知，不把未知当失败
- 等待期间释放 UI 租约、让出前台执行位并保存检查点，清空运行时屏幕观察；上下文只保留系统指令、原任务、有效用户补充、用户回答与事实状态卡，完整旧上下文脱敏快照到本地 `contexts/<taskId>.before-wait.json`。唤醒时注入操作最新事实与结果摘要，不重放旧工具步骤和截图；用户 steer、暂停后恢复与重启恢复都可继续；默认最多自动唤醒 4 次，超过后暂停等待用户恢复
- 聊天页显示操作等待卡片与状态进度（`agent:operation-waiting` / `agent:operation-updated` / `agent:operation-wake`）；本轮只接入本地脚本适配器，未接入具体视频生成等外部提供方，也没有独立监督者或操作中心
- 新增 `PrivilegedCapabilityHost` 与 `TaskCapabilityPlan.sessions`：会议会话（`session:meeting`）由用户显式开始、暂停、继续、结束，可勾选可读智能体，转写流可订阅 / 追加并持久化；不接收原始音频；应用重启后遗留活跃会话标为失败；设置 → 能力与连接 → 能力包 → 会议会话可操作
- Agent Plugin 的 `hooks.json` 支持受控子集：默认不执行，须逐项授权；只支持 `SessionStart` / `PostToolUse` 返回只读 `additional_context`，在独立子进程、最小环境、3 秒超时与输出上限约束下运行，失败隔离并可取消；`UserPromptSubmit` / `PreToolUse` / `Stop` 明确不支持；安装与升级不会自动授权，不能放宽工具权限或绕过确认
- 新增能力目录 / 计划 / 安装 / 撤销 / 动态 AGENTS.md / Context Bundle / 触发器 / 特权宿主 / hooks 等回归测试；`npm test`（92 个文件 / 436 个测试）、`npm run typecheck`、`npm run build` 通过；`zhiliao-core` 25 项测试通过
- 同步 `zhiliao-core` 独立仓库快照至 `aba4b14`

## 0.14.1（隐藏窗口不留残影，语音插话不再报错）

- 修复 macOS 26 上隐藏的知了窗口还会留下约 0.2 秒的渐隐残影，导致截图里出现旧对话窗、紧接着的点击落到残影窗口而不是下面的目标上：工具窗统一关闭 AppKit 隐式窗口动画，`hide()` 后立即从屏幕上移除
- 修复 Skydive / 实时语音在用户插话期间工具结果返回时直接发 `response.create`，触发千问的「Cannot create response while user is speaking.」报错：改为等用户说完、当前回答结束或服务端 `response.created` 后再续答，并把这条报错按可恢复的时序冲突处理，不再弹给用户
- 验证：`npm test`（75 个文件 / 364 个测试）、`npm run typecheck`、`npm run build` 通过；本机实测隐藏后窗口立即从 WindowServer 移除

## 0.14.0（桌面操作更轻、更快）

- 模型上下文每次只保留最近一次屏幕观察及其截图；较早的自动观察、手动 observe 文本和截图用简短占位替代，完整证据仍在任务证据库中，可用 `recall_observation` 回看。用户随问题上传的参考图不受影响
- 给模型看的观察截图按最长边 1600px 等比缩放并转成 JPEG，证据库仍保存原始 PNG；相对坐标 `rx/ry` 的含义不变。3024×1964 的实测样张 data URL 从约 962 KB 降到 213 KB，单次图片准备约 56 ms
- 自动观察 / UI 动作发现目标应用已在前台时，不再重复激活并固定等待约 0.6 秒；未切到目标时保留原来的重试与提示
- 提示词与 observe 说明改为：每批 UI 动作后运行时已经自动观察，通常直接据此继续；需要等待刷新或局部放大时再单独 observe
- 修复同一模型轮里先 observe、再执行 UI 动作时，动作后不自动复核的问题；现在按最后一次成功观察与最后一次动作的先后决定是否补观察
- 新增观察到上下文的裁剪、同轮先看后做、图片等比缩放等回归测试
- 设置 → 智能体与协作 → 运行与工具 新增「使用 CUA（操作桌面）」开关，默认开启；可搜索 `CUA` / `computer use` / `桌面操作`。关闭后新任务不再暴露 observe、点击、输入、拖拽等桌面工具，不自动抓屏、不执行界面验证或屏幕截图发送；聊天、文件、终端、联网等其它能力保留。任务在启动时读取该选择，修改对下一个任务生效
- 新增 CUA 开关持久化、设置搜索、关闭时禁抓屏/禁工具与开启时保持原行为等回归测试
- 对话流式输出按 `requestAnimationFrame` 合帧（一段帧内所有 delta 只 setTurns 一次），消息行拆成 `memo` 组件，输入或单条流式更新不再重渲染整棵消息列表；Markdown 在流式期间每 90ms 解析一次，流结束后立刻完整解析
- 长对话滚动只在用户本来就在底部时跟随（rAF 调度，阈值 80px）；会话保存跳过流式期间，并把过滤/映射挪进 800ms 防抖回调；`.msg` 启用 `content-visibility: auto` 与 `contain-intrinsic-size`
- 主进程事件不再全量广播：桌宠只收 `agents:changed` / `scripts:changed` / `briefing:*`（以及单独发的 `call:state`），chat 任务事件优先只发给发起任务的对话窗口；找不到窗口时退回旧广播
- Agent 的 UI 等待改为自适应：首次探测 60ms、每 100ms 轮询，按动作类型 quiet 250–400ms（原 800ms）；`wait` 动作不再追加等待。Runtime 把动作后的等待推迟到下一次 observe / UI 动作 / 界面检查（`waitAfter: false`），没有后续界面需求的收尾动作不再白等；UI 指纹读到的前台应用在 1 秒内复用，观察前省掉两次 `lsappinfo`
- CUA 裁剪边界：失败的 `observe` 不再顶掉上一条有效观察；legacy 文本协议把整批工具结果拼成一条消息时不会因为含 observe 就整条替换成占位；自动观察失败会给模型明确说明；修掉“历史证据仍要先重新 observe”的提示词矛盾
- ≤1600px 的截图若 PNG 超过 320 KB 也会转 JPEG；观察图片尺寸/坐标映射保持不变
- 新增回归测试：失败 observe / legacy 混合结果不误裁、自动观察失败提示、延迟等待的 settle 顺序、桌宠事件过滤与任务事件定向投递等
- 验证：`npm test`（75 个文件 / 362 个测试）、`npm run typecheck`、`npm run build` 通过

## 0.13.4（切换桌面后，每个桌面都还能用）

- 修复单智能体 /「所有桌面一致」模式下切换桌面后，点击宠物打不开对话浮层的问题：macOS 的 NSPanel 被 `hide()` 后会把显式 Space 成员关系收敛到当时所在的那一个桌面，Electron 的 `setVisibleOnAllWorkspaces` 只改 collectionBehavior，无法把窗口重新加回其它 Space
- 原生 Space addon 新增 `bindToAllSpaces`；`pinToAllSpaces` 每次显示全局窗口后调用它，把宠物、对话浮层、说话气泡、屏幕文字等走全局 Space 策略的窗口重新加入所有 Space（截图 / 录屏恢复同样生效）；逐 Space 绑定保持原样
- 新增回归测试：single / 全局窗口显示后同时用 `setVisibleOnAllWorkspaces` 和 `bindToAllSpaces` 固定到所有 Space，`space:<id>` 键仍只绑定单个 Space
- 验证：`npm test`（72 个文件 / 342 个测试）、`npm run typecheck`、`npm run pack` 通过；macOS 实机模拟 Space 收窄后，重新显示对话面板会恢复为全部 5 个 Space 的成员并显示在当前桌面

## 0.13.3（更省电，退出更干净）

- 桌宠呼吸、眨眼、猫尾等常驻装饰动画默认暂停：鼠标、键盘、滚轮操作窗口时恢复 2.5 秒，停手或窗口隐藏后自动冻结；也遵循系统「减弱动态效果」设置
- 恢复 `backgroundThrottling`：宠物、对话、连线、屏幕文字等窗口在隐藏 / 被遮挡时恢复 Chromium 节流；语音通话期间临时关闭节流，结束后恢复
- 渲染进程按窗口视图懒加载（`React.lazy`），宠物小窗不再加载整套聊天界面。隔离副本实测：宠物 Renderer 内存约 38 MB → 26 MB，稳定后全应用内存约 229 MB → 201 MB
- 补齐退出清理：退出时停止朗读 / 实时语音，并等待脚本、MCP stdio 子进程、IM 渠道收尾（最多 3 秒）；MCP 子进程先 SIGTERM，800 ms 不退再 SIGKILL，同时阻止退出途中重连
- 桌面 Space 原生 helper 在父进程消失后自行退出；`dlopen` 只做一次，轮询加 `autoreleasepool`，避免长时间运行的内存增长
- 实测（隔离副本、打开桌宠与面板）：全应用空闲能耗约 183 mW → 2.5 mW，空闲 CPU 约 0.7% → <0.1%
- 验证：`npm test`（72 个文件 / 341 个测试）、`npm run typecheck`、`npm run build`、`npm run pack`、`npm run dist` 通过；本次发布 macOS arm64

## 0.13.2（鼠标点得准，也能拖拽了）

- 修复鼠标点击偏移：相对坐标至少保留 4 位小数；`observe(region)` 局部放大后改为按放大图换算坐标，不再误用整屏尺寸；编号截图的像素尺寸与标注位置同步修正
- 新增 `drag` 按住拖拽动作：拖动滑块 / 文件 / 窗口，框选或选中文字；macOS 与 Windows 都已实现
- 新增 `switch_desktop` 切换桌面动作：macOS 默认 Ctrl+←/→，Windows 默认 Win+Ctrl+←/→（依赖系统快捷键设置）
- Windows 点击改为直接按物理屏幕像素矩形换算，避免 125% / 150% 缩放下 DIP 取整造成的偏移；helper 优先用 `SetCursorPos` 精确定位并校验，失败才回退 `SendInput`

## 0.13.1（通话可自己挂断）

- 修复语音通话无法自己退出：用户说「退出」「拜拜」「挂断」等时，实时语音通过新增的 `end_call` 函数工具、普通语音通过 `end_call` 标记结束通话；模型先说一句告别，等最后一段音频播完再自动挂断，并带 30 秒兜底关闭

## 0.13.0（独立内核与桌面工具包）

- 将 RouterPlus、会话上下文、工具注册与执行、技能解析、长期记忆及 BM25 检索抽入 `zhiliao-core`。知了沿用现有记忆目录、记录格式和身份归属。
- 分开打包内核、桌面工具和内置技能，按需加载桌面工具。自定义工具也可以替换同名的 `save_skill`，执行时仍需确认。
- 修复删除已编辑的内置技能后原版重新出现的问题。重新保存或导入同名技能时自动启用。
- 修复 0.13.0 主进程分 chunk 后 `__dirname` 指向 `out/main/chunks`、打包后 renderer / preload 路径失效导致桌面宠物和窗口不显示的问题（0.13.0 重新打包发布）。

## 0.12.2（快速设置与聊天创建技能）

- 设置新增「快速设置」入口。连接主模型后即可文字聊天，Jev、千问实时语音和 macOS 权限按需配置。
- 新建身份、创建技能和添加模型减少默认显示的表单项。语音模型和接入配置集中到「模型与判断」。
- 可以在聊天里生成 Skill 草稿，确认后添加到技能库。已有同名技能保留原样。
- 自动化确认策略正式生效，试运行仅使用只读工具。修复间隔任务被推迟、长定时器分段续排和试运行选项丢失。
- Telegram 和飞书私聊保留最近四轮成功问答，`/new` 清空会话上下文。修复 IM 开关未同步连接及 Telegram 跨聊天消息去重冲突。
- 修复隐藏宠物仍被置顶和连线刷新重新显示的问题。

## 0.12.1（十五只小猫，各就各位）

- 修复「所有桌面一致」模式下把某只宠物「在所有桌面隐藏」后，点击当前宠物或切换桌面它 / 它的对话窗又冒出来的问题：提升浮层和协作连线层时只对仍显示着的窗口调用 `moveTop()`（macOS 上 `moveTop()` 会把隐藏窗口重新排回屏幕），协作连线也只统计可见宠物；已隐藏身份不能再经旧窗口上下文弹出对话窗，截图结束恢复时也会重新确认 presence 状态
- 新增「隐藏的宠物不会被提升层级 / 连线刷新 / 截图恢复带回屏幕」的回归测试
- 15 只小猫形象全部实例化为默认对等身份：除原有小美（三花猫）、小工（缅因猫）、小蜜（金渐层）外，新增小橘（橘猫）、小玳（玳瑁猫）、小布（布偶猫）、小黑（黑猫）、小暹（暹罗猫）、小白（异瞳白猫）、小蓝（英短蓝猫）、小牛（奶牛猫）、小狸（狸花猫）、小折（折耳猫）、小银（银渐层）、小豹（豹猫）；每个身份都有独立工作区、描述和角色提示词
- 托盘 / 宠物右键的「智能体」菜单只保留知了、小美、小工、小蜜四个直达项，其余 12 只收进「更多智能体 · 12」二级菜单；某个直达身份被删除时自动从剩余身份补足四个，之后新建的自定义身份也统一收进二级菜单
- 默认身份按 id 记录播种历史（`seededDefaultIds`）：从旧版升级时只补齐新增的 12 只，不复活用户删除过的默认身份，也不会重复生成；此前只有 `seededDefaults` 开关的安装按原始三个身份迁移
- 新增「全部 15 个形象都有默认身份」「旧安装补齐 12 只」「菜单 4 + 12 分组与补位」测试
- 验证：`npm test`、`npm run typecheck`、`npm run build`、`npm run pack`、`npm run dist` 通过；本次发布 macOS arm64

## 0.12.0（边做边说，屏幕作答）

- 重排宠物点击热区：**点肚子**进入 / 退出 Skydive「边做边说」；左耳仍是手动框选截图，右耳仍是原语音通话。原来肚子的截取整个屏幕功能移到左耳框选遮罩上的「截取整个屏幕」按钮、对话气泡 / 面板标题栏的眼睛按钮、面板输入框旁新增的眼睛按钮、`⌥A` 和托盘菜单「截取整个屏幕（挂到输入框）」
- 新增 Skydive「边做边说」模式：点肚子后进入语音自动模式，每一句语音都直接交给同一身份的 Agent Runtime（不再靠关键词判断）；优先沿用语音设置里的千问实时语音（`realtime:start` 带 skydive 标记，提示词改为每轮交给 `run_agent_task`）；不可用时回退普通连续语音链路并逐句朗读；`SKYDIVE_TASK_NOTE` 要求每轮先口语说明准备做什么、工具结果回来再说结果
- Skydive 执行中再次开口会通过 `agentSteer` 变成对当前任务的引导并继续，保留已完成的工作，不直接停掉重来；steer 失败才回退打断重开。再点肚子、`Esc`、挂断或全局打断键结束；右耳原通话逻辑、左耳框选和截图按钮都保持原样
- 新增「屏幕文字回答」：**没有语音输出时**把回答以大字显示在屏幕中央（黑底白字、圆角卡片、点击穿透、不抢焦点）；同一桌面只保留最新一条，默认按文字长度 6–30 秒自动收起，`durationMs: 0` 可留到被替换或清除
- 新增 `screen_text({ text, durationMs? })` 工具（只对 chat 来源注册，`text: ""` 清除），由 `src/main/screenText.ts` 管理透明 `panel` 浮层（`#/screen-text`）与生命周期：截图前隐藏、身份隐藏 / 模式切换后清理；多智能体模式标出说话身份
- 普通文字聊天回复、Agent Runtime 的 chat 任务结束（成功 / 失败）在没有语音输出时自动显示屏幕文字；语音通话 / 实时语音已有声音输出时不再重复显示（`suppressScreenText` + `hasVoiceOutput` 判断），`screen_text` 工具也明确要求有语音时不要调用；设置 → 外观与交互 → 语音与朗读 →「屏幕文字回答」可关
- 补齐入口：菜单栏知了头像 / 右键宠物 →「让知了打个招呼」直接显示招呼卡与屏幕文字；「显示 / 收起完整对话窗口」「打开对话气泡」标签更明确；设置里「屏幕文字回答」旁新增「显示一下」预览；招呼卡自动显示关闭时，手动「打个招呼」和设置里的「弹一下」仍可显示
- 补齐「角落说话气泡」入口：菜单栏知了头像 / 右键宠物 →「在桌角显示说话气泡」，设置 → 外观与交互 → 招呼卡与说话气泡 →「角落说话气泡」→「弹一下」；调用 `speech:show` IPC 用 `SPEECH_PREVIEW_TEXT` 弹一条可点击的气泡。设置分区改名为「招呼卡与说话气泡」并加搜索别名
- 默认不自动弹招呼卡：`greeting.enabled` / `greeting.onStartup` 默认改为 false；菜单里「让知了打个招呼」和设置里的「弹一下」仍可手动显示（`show('manual')` 不受开关影响）
- 自动模式使用界面时不再每次弹「选哪个桌面」：`ensureUiAccess` 优先用 `targetDesktopKey()` 当前屏幕的桌面（多个 Space 同时有同一只宠物也不问）；只有当前桌面不是当前宠物且仍有多个候选时才询问。另修复等待桌面选择期间任务被停止后遗留 UI 租约的竞态
- 新增屏幕文字归一化、时长、工具转发、窗口状态 / 清理 / 自动收起、普通聊天 / Agent 任务 / 手动打招呼的测试
- 新增 Skydive 提示词与语音引导判定测试
- 验证：`npm test`（65 个文件 / 302 个测试）、`npm run typecheck`、`npm run build`、`npm run pack`、`npm run dist` 通过；本次发布 macOS arm64

## 0.11.9（模型配置统一到 routerplus）

- 模型 API 的基础配置（provider / endpoint / URL / params / api_key）改由 `~/.config/routerplus/config.json` 的 `connections[]` 管理（`ROUTERPLUS_CONFIG_PATH` 可覆盖路径）。知了 `config.json` 只保留模型清单 / 能力 / 价格 / 思考参数和 `models.roles` 选择（`<connection id>/<model>`）；同一个 provider / 模型多把 Key 用多条不同 `id` 的 connection，角色按 id 选 Key
- 升级首次启动自动迁移：旧 `config.json` 里的 provider `routerplus` / `apiKey` / `apiKeyRef` 与旧的单连接 `~/.config/routerplus/connection.json` 生成 Connection Catalog（`api_key` 来自旧加密存储解析后的值，空 Key 不会回退旧 Key），旧单连接文件改名为 `connection.json.bak`
- 设置页「模型与密钥」显示 Connection Catalog 状态与条数；新增「加载 routerplus 常用模型 API 模板」按钮，把内置 49 家 provider × 337 个 endpoint 的模板 connection（`api_key: ""`、无 model）追加进来，不覆盖已有项
- 设置页保存供应商连接 / Key 时写进 routerplus Connection Catalog（`setConnectionInCatalogFile` / `updateConnectionInCatalogFile` 等），不再写入知了 `config.json`；供应商 Key 输入框对 catalog connection 生效
- 千问实时语音接进 routerplus Connection Catalog：新增 `qwen-realtime` connection（`provider=qianwen`，endpoint 为 `realtime_beijing` / `realtime_singapore`），URL / 认证头 / 业务空间头都由 routerplus 解析；`voiceRealtime` 只留 enabled / model / voice / turnDetection / maxHistoryTurns。首次启动把旧 `region` / `workspaceId` 和加密的 `qwen-realtime` Key 迁进这条 connection，设置页的端点、业务空间、Key 都写回 Connection Catalog
- 设置页实时语音区块显示 routerplus connection 状态、解析后的 URL、目录 example_models，并可在北京 / 新加坡端点间切换；模型列表来自目录 `example_models`
- routerplus 源码同步到 `3b1ed69`：目录扩到 49 家 provider × 337 个 endpoint（新增 realtime / ASR / TTS / embeddings / rerank / 图像等 family），新增 `callEndpoint` 通用调用与静态目录刷新；新增 `qianwen`（千问AI平台）provider，收录北京 / 新加坡的 Anthropic 兼容（`/apps/anthropic`）、OpenAI 兼容（`/compatible-mode/v1`）和 Qwen-Audio-Realtime WebSocket 端点
- 「添加供应商」只列 `chat` 端点，聊天模型候选只取 chat 端点 / 模型发现的示例；SiliconFlow、Groq、Together、Mistral、LM Studio 等旧手写预设已进入 routerplus 目录，不再单独维护
- 已知边界：routerplus 目录还没有 Token Plan（`sk-sp-`）的实时语音端点，Token Plan 实时语音会回退普通语音链路
- 验证：`npm test`（63 个文件 / 286 个测试）、`npm run typecheck`、`npm run build`、`npm run pack`、`npm run dist` 通过；本次发布 macOS arm64

## 0.11.8（语音能动手，协作看得见）

- 新增共享 routerplus 连接配置：读取 `~/.config/routerplus/connection.json`（可用 `ROUTERPLUS_CONFIG_PATH` 覆盖，标准 Connection Config，明文 `api_key`）；存在且有效时覆盖同名供应商的 routerplus 连接与 API Key，并把问答 / Agent 指向共享文件的 `model`。t+ 可用 `TPLUS_CONNECTION_CONFIG` 指向同一文件。设置页「模型与密钥」显示共享连接状态；共享连接不写入 `config.json`
- 修复多智能体打电话时都自称「知了」：实时语音提示词和通话字幕 / 待回答卡片改用窗口所属身份；通话与 Agent Runtime 任务也按该身份执行
- 打电话时也能操作界面、使用工具和联系其他智能体：实时语音会话新增 `run_agent_task` 函数调用，把需要动手的请求交给同一身份的 Agent Runtime（看屏幕 / 点界面 / 文件 / 命令 / 资料 / 记忆 / 对等消息），结果回填后继续语音回答
- 普通语音链路（未启用千问实时语音）同样把动手 / 工具 / 对等协作请求交给 Agent Runtime，并把流式回复按句朗读；打断或挂断会停止对应任务。实时语音开口打断 / 挂断也会取消正在执行的工具任务
- 实时语音轮次归并会把一次 function call 和工具结果后的后续回答合并成同一轮，避免聊天记录里出现空的助手气泡；用户开口打断时正确关闭等待工具的旧轮次并开始新轮
- 修复多智能体协作连线“看不到”：不再等有线程时才临时建窗口，桌面有 ≥2 个可见宠物时保留透明点击穿透的连线层；连线窗口挂载后主动拉状态；线程结束后保留 12 秒 afterglow（✓ / ✕），活动连线流动高亮。之前真实消息线程平均只有 1–2 秒，临时窗口加载完线程就结束了
- 加深对等智能体感知：任务开始与每一轮模型请求前注入「对等智能体实时状态」（忙碌 / 空闲 / 等用户、当前宠物桌面、允许公开的目标、活动协作线程）；状态变化自动补发，上下文压缩后重新注入；`list_peer_agents` 返回 `busy` / `activity` / `currentGoal`（受 shareWork 限制）
- 新增智能体说话气泡：`speech_bubble` 工具（只对 `source=chat` 注册）让每个智能体在桌面左上 / 右上角弹出一两句口语（120 字上限、自动避开招呼卡、多个智能体纵向堆叠）；气泡一直保留直到用户点击，点击后销毁气泡并展开该身份的完整对话面板；截图前自动隐藏，身份隐藏 / 模式切换后清理
- 验证：`npm test`（63 个文件 / 286 个测试）、`npm run typecheck`、`npm run build`、`npm run pack` 通过

## 0.11.7（模型接入统一到 routerplus）

- 引入并内嵌 [routerplus](https://github.com/eccstartup/routerplus) TypeScript 源码（`vendor/routerplus`，commit `cb9463e`）；聊天、Agent、判断、连通测试和模型列表全部改由 routerplus 解析 URL、认证头、协议与流式事件
- `config.json` 的供应商新增规范化字段 `routerplus`（`provider` / `endpoint` / `params` / `extraHeaders`），支持 routerplus 内置 28 家目录、端点选择、URL 参数（如 Cloudflare `account_id`）和内联自定义 Provider Preset；没有 `baseUrl` 也能保存并调用
- 旧版 `baseUrl` / `auth` / `paths` / `thinkingStyle` / `headers` 配置会自动转换成 routerplus 内联预设，原有 Key 引用、模型角色和自定义 OpenAI 兼容服务无需迁移
- 供应商向导改用 routerplus 目录：显示端点与说明、只渲染当前端点需要的 URL 参数、按 routerplus 模型发现元数据拉取模型列表；判断模型页从预设添加供应商时也写入规范化的 `routerplus` 配置
- 统一请求层新增 Anthropic Messages / OpenAI Chat / OpenAI Responses / Gemini 等协议的流式适配、工具调用与图片内容转换、思考参数和 usage 映射；模型列表支持 OpenAI / Gemini / Cloudflare 响应格式
- 修复旧版 `apiKey` 缺失时可能把占位认证头带进请求的问题；新增 routerplus 配置、协议、判断和模型发现测试
- 修复设置页在版本 IPC 尚未返回或失败时显示占位 `0.11.3` 的问题：设置页改用构建时 `package.json` 版本，关于页继续读取 `app.getVersion()`，发版时统一跟随 package.json
- `npm test`（59 个文件 / 257 个测试）、`npm run typecheck`、`npm run build` 通过

## 0.11.6（可控脚本、随时打断与千问实时语音）

- 语音通话补齐「随时打断」：整个通话期间麦克风保持监听，**思考中也能开口打断**；朗读时开口立刻停播、清空未读队列并取消还在生成的回答；打断时说的话直接作为下一轮输入（不用重说），ASR 只用于排除喇叭漏音/噪声，误报则接着读
- 语音回答改为流式分句朗读：生成到一句就念一句，跳过代码块与 actions 块；被打断的回答只把真正念出来的部分带进上下文，生成中被打断的直接作废
- 录音器新增 `captureBarge`（只保留开口前后音频）、`monitor` 的外放/思考两种灵敏度，并延长无人说话自动挂断时间；语音提示词改为口语化、不用标题列表
- 新增语音通话纯逻辑与测试（流式分句、代码块跨越、打断判定、漏音夹带用户话语）
- 语音通话可接入**千问实时语音**：设置 → 语音与朗读 → 实时语音（千问）填 API Key 后，打电话改走 `qwen-audio-3.1-realtime-flash`（也可切 plus / 3.0）的 WebSocket 流式双向链路；支持 `smart_turn_v2` 语义轮次、服务端自动打断、16kHz PCM 上行与 24kHz PCM 持续播放；`sk-sp-` 开头的 Token Plan Key 自动走 Token Plan 域名；没填 Key / 关闭 / 连接失败时自动回退到原来的 DeepSeek 语音链路
- 新增主进程 `voiceRealtime.ts`（Qwen Realtime WebSocket 会话、鉴权、轮次归并与错误回退）与渲染端 `PcmPlayer`、录音器 `stream` 模式（40ms PCM 分片）；实时语音按 `item_id` / `response_id` 归并成聊天记录，打断的回合标记 `interrupted`
- 设置页新增「实时语音（千问）」区块：模型、地域、轮次检测、业务空间、音色、API Key（加密存储）与接入地址；新增 `ws` 依赖与主进程 WebSocket 类型
- 新增统一脚本进程管理器 `ScriptManager`：`shell`、Skill 脚本、自定义工具、界面动作里的 shell 命令和 `start_script` 都进入同一份运行列表；前台等待结果，后台 / 循环脚本返回 `scriptId`，记录来源任务 / 身份 / 桌面、状态、循环次数与输出尾部
- 新增循环脚本：`start_script` 支持 `repeatEveryMs`、`maxRuns`、`durationMs`；默认运行到用户停止，停止会取消后续调度并结束当前一轮；新增 `list_scripts` / `stop_script` 与内置 Skill `loop-script`
- 新增真正可用的停止：全局打断键停止当前桌面任务、结束 / 杀掉所有运行中的脚本、停止朗读并结束语音；托盘新增「运行中的脚本」与「停止全部工作（所有桌面）」，应用退出前等待子进程组结束
- 新增「运行中的脚本」界面：宠物徽标、面板输入框旁的「脚本 N」、面板内 `ScriptsView` 与托盘子菜单共享状态，可逐个停止或全部停止、查看命令 / 输出 / 循环进度
- 新增可配置打断快捷键（设置 → 外观与交互 → 快捷键），只重注册知了自己的快捷键，不影响自动化热键
- 新增左上 / 右上角招呼卡：启动问候、未读提醒 / 简报 / 运行脚本计数、动作按钮与可点击能力建议；支持安静时段与面板打开时的降噪、自动收起和设置内预览
- 新增 macOS 桌面术语表：统一菜单栏 / 菜单栏状态区 / 应用状态栏 / 程序坞 / 空间 / 全屏等说法，注入 Agent 提示并提供 `lookup_desktop_term` 与内置 Skill `macos-desktop-terms`
- 新增能力发现：根据当前 Skills、MCP、关注任务、自动化、资料库与多智能体状态生成具体建议，显示在招呼卡和对话空态；系统提示也要求模型在用户不知道做什么时给出 2–3 个具体可执行的建议
- 新增进程 / 术语文档与设计说明：[人类控制与能力发现](docs/control-and-capabilities.md)；新增 7 个测试文件，`npm test`（58 个文件 / 250 个测试）、`npm run typecheck`、`npm run build` 通过
- 修复脚本超时 / 任务停止后子进程仍可能存活的问题；停止只作用于真实子进程组，不把模型循环状态当成进程已结束

## 0.11.5（修复打开面板落到气泡界面）

- 修复首次打开完整面板（或聊天窗口尚未加载完成时唤起面板）会显示成气泡界面、看不到输入框、必须点「继续追问」才能进入面板的问题
- 新增 `chat:mode` IPC：聊天窗口挂载时主动读取主进程保存的当前模式（bubble / panel）；如果 `ui:mode` 事件先到则以事件为准，避免主进程事件早于渲染进程监听造成的竞态
- 保持气泡 / 面板的显示 / 隐藏、展开 / 收起与截图后的气泡状态逻辑不变
- `npm test`（51 个文件 / 209 个测试）、`npm run typecheck`、`npm run build` 通过

## 0.11.4（判断模型多提供商与设置图标修正）

- 设置页左上角 logo 改为应用图标「小美」（三花猫），不再使用旧的知了吉祥物；与关于页 / 应用图标保持一致
- 自动判断（Jev）支持选择判断提供商与模型：保留 TypeSafe Jev 的 System One 专用协议，同时支持任意 OpenAI 兼容 Chat 模型（DeepSeek、OpenAI、Claude、Gemini、Kimi、智谱、千问、OpenRouter 等）
- 判断层新增 Chat 协议：把 `noul` / `choice` 问题转成只返回 JSON 的提示词，解析模型输出（支持代码块包裹）并归一化为同一套 `answers` 结果；保留 TypeSafe 请求格式与 token 统计
- 设置「模型与判断 → 自动判断（Jev）」可以直接选择已配置的供应商与模型，或从内置预设一键添加提供商并设为判断模型；支持在页面内保存该供应商的 Key、测试判断模型与跳转模型与密钥
- 判断角色 `models.roles.judge` 与自动判断页联动；选择 TypeSafe 时同步 `jevModel`，非 TypeSafe 供应商使用 Chat Completions 路径
- 新增判断层测试覆盖 TypeSafe 默认协议、Chat 协议与 JSON 解析、错误提示、缺少 Key；`npm test`（51 个文件 / 209 个测试）、`npm run typecheck`、`npm run build` 通过

## 0.11.3（设置重构与软件更新）

- 设置窗口重构为「左侧 7 个分类 + 右侧子页」：外观与交互、模型与判断、智能体与协作、能力与连接、主动与自动化、记忆与资料、权限与数据；窗口加宽到 840px，头部与导航固定，内容区独立滚动
- 新增设置搜索与统一 registry：按子页名称、分类、说明与别名（日报 / 晨报 / Key / MCP / 记忆等）直达对应设置；旧的九个 tab 存储值自动迁移
- 新增深链协议：`window.zhiliao.openSettings(target)` 支持 `{ group, section, highlight }`；主进程暂存 target 并通过 `settings:open` 事件发送，设置窗口定位到对应子页并高亮 1.5 秒；今日页、缺 Key、托盘入口全部改为直达
- 每日简报独立成页（主动分类第一位）：当前生效规则、默认每日时间与晨报 / 晚报窗口、分组方式、空内容策略和下一次发送预览；今日页空态显示当前规则与下一次发送时间
- 新增统一右侧记录抽屉（焦点进入、Esc / 遮罩关闭、焦点回到触发按钮、搜索、分页、保留原操作、不改变设置页滚动位置）：记忆、Skills 与自动沉淀候选、资料、关注任务运行记录、任务记录、复盘候选、协作线程与委托信任全部收进抽屉
- 通知收件箱与待确认承诺移出设置，新增面板「收件箱」入口（含未读徽标与待处理数量）；设置里只保留「打开收件箱（N）」
- 长表单按「这是什么 → 影响 → 控件」拆分：记忆的写入策略 / 注入条数、运行预算的五项上限、上下文的四项数值、子代理舞台尺寸；高级 JSON / 上下文 / 身份提示词收进默认折叠的「高级」块
- 新增软件更新：检查 GitHub Releases 最新版本、展示更新说明与安装包、流式下载并显示进度与 SHA-256 校验、打开安装包完成升级；设置「权限与数据 → 软件更新」与侧栏「检查更新」入口
- 新增设置 registry / 深链 / 每日简报规则 / 版本比较与更新检查测试；`npm test`（50 个文件 / 205 个测试）、`npm run typecheck`、`npm run build` 通过

- 每日简报从「收件箱里的一条长文本」升级为独立的「今日」页：结构化分组与条目、逐条「让他去做 / 完成 / 稍后 / 忽略 / 反馈」、内联回答提问与允许确认；可回看历史简报
- 新增四个入口：宠物未读徽标、对话气泡 / 面板头部按钮、托盘「今日简报」、系统通知点击直达；打开即已读，未读徽标同步到宠物和面板
- 简报记录持久化到 `briefings.json`（日期、窗口、分组、条目快照、补发与已读）；错过窗口后启动 / 唤醒时补发当天最新一份并标注「补发」，更早窗口跳过
- 思考 / 执行过程在任务结束后自动折叠成一行（显示步数与完成状态），仍可手动展开回看；进行中保持展开
- 新增「每日简报」测试覆盖结构化分组、摘要通知关联、补发与安静空摘要
- 应用图标换成小美（三花猫），应用名称仍为「知了」；`npm run icon` 可从 `build/icon.svg` / `build/tray-icon.svg` 重新生成
- 状态栏图标跟随当前桌面的当前宠物（知了 / 小美 / 小工等），按该宠物的头像和身份色生成；切换桌面或当前宠物时更新，宠物窗口尚未上报头像时退回小美默认图标
- 托盘与宠物右键菜单新增「关于知了」，打开独立关于窗口（小美图标、名称、版本、版权与项目地址）
- 修复从菜单栏 / 后台唤起时窗口落在其他应用后面：设置、关于和切换使用方式的确认框都会先激活应用并提到最前（关闭后仍按普通窗口行为，不常驻置顶）

## 0.11.2（主动智能体 P1–P3 补齐）

- 注意力项新增「让他去做」：自动带 `act` 动作，以提醒为上下文启动 `source: notification` 的任务，携带原始依据、来源任务 / 关注任务 / 身份，完成后标记提醒与 `startedTaskId`；提醒自动补动作，系统 / 摘要 / 承诺候选不打扰
- 每日简报支持多个晨报 / 晚报窗口、按目标 / 任务 / 平铺分组和低打扰“无新事项”安静摘要；旧 `digestAt` 继续生效
- 承诺改为待确认候选：`record_commitment` 先生成收件箱确认 / 忽略项，用户确认后才创建关注任务；新增 `manage_commitment` 工具与设置页候选区
- 长期目标支持等待中 / 已放弃 / 进度 / 复盘，完成承诺回写进度；新增 `manage_goal action=review|waiting|abandon` 与设置页复盘入口
- 新增原生日历 / 邮件来源（增量游标、可分邮箱 / 发件人 / 主题过滤）以及剪贴板、当前窗口标题来源
- 新增可编辑主动规则（`proactive-policy.json`、设置页 JSON 编辑器、`manage_policy`）：禁止触发、自动接受推断、自治级别、提醒方式、每日上限、可打扰时间窗、审批要求；规则变更通知受影响任务
- 新增主动指标面板（有用率、忽略率、自动暂停率、补跑成功率、平均处理时长、每任务每日打扰次数）
- 反馈自动学习置信度门槛、提醒小时窗、星期约束与每日上限，并在运行时叠加规则
- 新增跨设备接管客户端：休眠 / 唤醒与启动时向云端执行器 POST `takeover` / `reclaim`，可同时 IM 通告；外部执行器需实现返回 `results` 的 HTTP 接口
- 修复重新启用自动暂停任务后“提高门槛”说明不生效；每日预算只统计真正立即送达的提醒；设置页补齐 `once` / `manual` 与主动总开关 / 安静时段 / 简报 / 跨设备配置；审计展示最近 10 次运行
- 新增 14 个主动智能体测试；`npm test`（46 个文件 / 186 个测试）、`npm run typecheck`、`npm run build` 通过

## 0.11.1（主动智能体）

- 收件箱问题 / 确认闭环：后台 `ask_user` / 确认会生成带选项的注意力项，回答或允许/拒绝直接驱动原任务继续；原任务已结束或被重启打断时，带问答重跑该关注任务，不丢用户输入
- 等待回答/确认的任务不会被关注任务超时误杀；`ask_user` 在只读 notify 模式可用，观察/基线模式不暴露；后台提问最长等 30 分钟
- 长期目标：`proactive-goals.json`、`manage_goal` 工具、关注任务 `goalId` 归属、完成目标自动暂停相关关注任务；目标上下文注入每次运行
- 承诺：`record_commitment` 工具从对话记下待跟进承诺，创建 observe 模式的一次性关注（`once` 触发、`dueAt`、成功后自动停用）
- 每日简报升级为按目标分组，同时汇总摘要队列与仍未处理的注意力项，并带承诺 / 目标截止提醒
- 多智能体交接：watch 执行模式新增 `handoff_task` / `list_peer_agents`，复用对等委托与首次确认信任；异步结果回到原关注任务的注意力项，调用者仍在运行时注入其上下文
- 新事件源：网页内容变化（指纹、静默基线、最小 5 分钟、连续失败提示）、只读 MCP 工具输出轮询（用于 Gmail / Google Calendar 等）与 IM 消息（Telegram / 飞书群聊、渠道/会话/关键词过滤、4 秒合并、30 秒冷却、不可信数据标注）
- 设置页新增长期目标管理与关注任务归属目标；新增网页、IM 触发配置；收件箱可内联回答/允许/拒绝
- 新增 13 个主动智能体测试（注意力回答、目标与承诺、简报、交接门槛、网页 / MCP / IM 来源、全局提醒上限）
- 主动智能体重做为「注意力层」：提醒升级为带状态、问题、依据（evidence）、置信度与结构化动作的待办项；支持有用 / 没用反馈、完成、忽略、稍后提醒与观察候选
- 关注任务新增自治级别：观察（只记录候选）、通知（只读提醒）、执行（可调用写工具，但每个副作用动作逐次确认）；从对话里推断的主动关注默认观察
- 降噪：每个任务可设每日提醒上限，另有全局每日总提醒上限（默认 20），超出进入摘要队列；`digest` 通知策略真正生效；连续 3 次标记没用自动暂停任务并提示，重新启用后提高门槛
- 调度可靠性与可恢复：调度状态独立为 `proactive-watch-state.json`（修复与通知队列共用文件互相覆盖），单 tick + 持久化 `nextRunAt`，重启 / 睡眠错过的计划只补跑一次，失败指数退避；处理任务暂停 / 超时，不再永久占住调度器
- 新增事件触发：应用激活（`app`）与文件 / 目录变化（`file`）；设置页可创建，支持 1.5 秒防抖与 60 秒冷却
- 新增对话内 `manage_watch` 工具：chat / IM 中查看、创建、修改、暂停、恢复、删除关注任务
- 后台任务等待确认时生成高优先级注意力项，系统通知 / 收件箱可一键回到面板；确认超时前台 5 分钟、后台 15 分钟
- 新通知 API：`notificationFeedback` / `notificationStatus` / `notificationSnooze` / `notificationAct`；`notify_user` 支持 `question` / `evidence` / `confidence` / `actions`
- 设置页主动智能体区重做：自治级别、触发方式、每日上限、下次运行、最近结果、失败次数、反馈统计与「需要你决定」收件箱
- 新增 25 个主动智能体测试（注意力收件箱、预算、候选提升、稍后提醒、迁移、补跑、退避、对话工具）；方案文档见 [主动智能体方案](docs/archive/proactive-agent-plan.md)

## 0.11.0（资料引用与可靠恢复）

- 任务运行中支持引导、排后续、暂停、接管当前桌面和停止退回队列；暂停释放 UI 执行权，恢复前重新观察
- 任务事件日志、上下文检查点与同任务恢复；工具执行前写意图，崩溃后不自动重放副作用，未完成的结果标记为未知
- 重启后仍在等待回答/确认的任务恢复原来的交互卡片，用户真实回答后才继续，不伪造回答
- 本地证据库：观察截图/AX 与超长工具输出 artifact 可按需回查；任务卡和设置页可打开完整视觉历史浏览器，按帧查看，不再只显示最后画面
- `finish` 支持文件、应用、窗口、界面文本等完成条件检查；失败回到模型修正，未验证/失败明确记录
- 资料库支持不可变版本快照与手动刷新；检索返回快照、章节和字符定位，回答里的 `[资料 M1]` 变成可点击引用卡；资料更新后旧引用仍打开旧快照并提示过期，可查看最新版本或定位原文
- MCP 支持 OAuth 登录、token 缓存与刷新、工具按需 `tool_search` 发现、`exposure` 配置和权限过滤
- Skills 支持 `references/`、`assets/` 按需读取；新增本地能力包导出/导入（不含 MCP 密钥与 OAuth token）
- 系统提示按实际可用工具注入能力与证据边界；默认身份提示词覆盖证据回看、Skill 附件、MCP 按需发现/OAuth、资料检索和 `finish checks`
- 继续拆分 `runtime.ts`：工具注册、资料/证据/联网钩子、系统提示、状态卡、恢复清洗与待交互恢复独立成模块
- 资料与视觉历史相关测试补齐；新增 `materialsRefresh` / `materialsSearch` / `materialsCitation` / `materialsReveal` / `agentEvidenceList` / `agentPending` API

## 0.10.2（所有桌面一致模式）

- 多智能体新增「所有桌面一致」使用方式：所有桌面显示同一组身份，显示 / 隐藏、当前宠物、位置与浮层同步，新建桌面自动继承；每个身份只保留一组窗口
- 修复「所有桌面一致」模式下切换桌面时，上一桌面的宠物位置残留 1–2 秒的问题
- 首次进入「所有桌面一致」时沿用当前各桌面可见身份的并集，切换模式不会丢掉原本正在使用的身份
- 单智能体、按桌面分别调出、所有桌面一致三种模式各自保存布局；原有的两种模式行为保持不变

## 0.10.1（小猫身份形象）

- 身份形象改为 15 只不同品种小猫；桌面宠物、子代理舞台和设置页身份列表统一使用卡通头像
- 桌宠点击热区按猫头和猫耳重新对齐，悬停头部 / 耳朵高亮；子代理舞台显示品种名
- 新增 15 只小猫的形象预览图与设计说明

## 0.10.0（桌面多智能体）

- 系统提示会注入当前可见的对等智能体名单、能力与协作方式；普通聊天里点名某个身份或询问「桌面上还有哪一个智能体」会自动进入 Agent Runtime，「重答」也走同一条路径
- 任务从某个桌面的宠物发起、且目标在该桌面仍是当前宠物时，界面操作优先沿用发起桌面，不再重复弹出桌面选择
- 新增身份 / 环境层：主身份「知了」迁移、按身份独立工作区 / 工具 / MCP / Skills / 权限档案 / 模型与声音覆盖；会话、记忆与任务按身份隔离
- 新增单智能体 / 多智能体模式与按桌面显示状态；两种模式分别保存布局，切换恢复上次布局；隐藏 / 最后一只宠物隐藏会停止对应工作
- 宠物与对话浮层按「桌面 + 身份」管理：一个桌面可同时多只完整宠物，每只宠物有自己的对话浮层，可同时打开
- 顶部状态栏 / 宠物右键菜单支持显示 / 隐藏、所有桌面隐藏、设为当前、模式切换（带停止清单确认）
- 新增 `⌥⇧Esc` 停止当前桌面工作：按发起桌面归属，并覆盖此刻在该桌面持有 UI 租约的跨桌面任务
- UI 守卫改为「当前身份是当前宠物 + 可见 + 唯一 UI 租约」，允许跨桌面 UI 并在切走 / 隐藏后立即撤销
- UI 守卫在目标不是当前宠物时暂停 UI 步骤，等待用户把目标设为当前宠物后继续；新增 `⌥⇧M` 打开智能体菜单（每显示器入口回退）
- 子智能体舞台按最近父任务的身份 / 桌面锚定，父任务桌面不活跃时隐藏
- 目标在多个桌面同时是当前宠物且发起桌面不可用时，才弹出 UI 桌面选择；任务成功后可自动把摘要共享给活动协作线程（设置里可关闭）
- 对等任务执行界面动作前强制单独确认（UI 交权），即使全局关闭工具确认也不能跳过
- 新增对等工具 `list_peer_agents` / `message_agent` / `request_agent_work` / `call_agent`：消息默认免确认、可跨桌面、目标忙时支持插进来（默认）/ 排队；工作内容只返回状态 / 摘要 / 产物
- 对等委托支持同步等待 / `async` 后台执行；结果推回运行中的调用者或进入任务收件箱（通知中心），不自动新开模型轮次
- 新增 `observe_agent_task` / `wait_agent_task` / `cancel_agent_task` 与 `share_context`（显式共享上下文，分享原始内容需确认）
- 新增委托信任：首次 `call_agent` 确认后记住方向，设置里可撤销；忙碌目标由发送方浮层选择插入 / 排队
- 新增原生 Space helper（读取每显示器当前 Space / 稳定 Space id，失败回退显示器键）与同桌面协作连线层
- 设置新增「智能体」页：模式切换、身份 / 环境编辑、复制 / 删除、协作线程查看 / 停止 / 删除
- 设置页底部版本号改为读取应用实际版本
- 新增用户向文档 [桌面多智能体使用指南](docs/desktop-agents-guide.zh-CN.md) 与 0.10.0 发布说明
- 新增 `npm test`：身份 / 显示状态 / 对等消息、系统提示注入、对等请求分流与运行时守卫测试

## 0.9.0 补充更新（代码审计与全局配置）

- 新增本地 `config.json` 全局配置（设置 → 模型与配置，首次启动自动生成完整默认配置）：供应商 / 模型角色 / API Key / 身份提示词 / 工具 / 运行参数统一可配置；默认值等于旧版行为，已有 API Key 通过 `apiKeyRef: main` 沿用，不配置也能照常使用
- 新增「添加供应商 / 模型」向导：内置 OpenAI、Anthropic Claude、Gemini、DeepSeek、Kimi、智谱 GLM、通义千问、OpenRouter、SiliconFlow、Groq、Together、xAI、Mistral、Ollama、LM Studio 预设；支持从供应商 `/models` 接口拉取模型、本地免 Key 服务、把 Key 加密保存或直接写入配置
- 交互：清空全部聊天记录、删除单条聊天记录、清空追问历史前都会先要求确认
- 安全：所有窗口开启 sandbox、禁止跳转到应用外页面、外链只允许 http/https、生产构建注入 CSP；IPC 校验来源页面
- 安全：MCP 配置工具执行前必须确认；无法判定的 MCP 工具默认按写操作处理；修复 MCP 连接失败时的子进程泄漏
- 安全：技能目录禁止符号链接，脚本/参考文档路径改用 realpath 校验；远程只读渠道不能批准动作或调整预算；确认请求按任务/聊天归属校验；配对码改为 8 位
- 安全：旧版设置接口不能修改 API baseUrl（模型供应商地址统一在 `config.json` 配置）；远端图片被 CSP 拦截；剪贴板兜底不再把旧内容当成选区；危险 shell 命令黑名单补齐常见绕过
- 修复：同一文件多次修改后回滚能回到最初内容；备份失败不再被误记为「文件原本不存在」而误删文件
- 修复：`fs_search` 只遍历约 100 个条目、内容搜索条件错误；cron 超长定时器提前触发与字段校验；关注任务重叠执行
- 修复：上下文压缩丢失首条用户目标；压缩摘要调用未计入用量；子代理无法给父代理发消息、可自行指定预算
- 修复：设置深合并与原子写入；损坏的 JSONL 行不再导致整份数据丢失；记忆 scopeKey 合并与搜索参数校验
- 修复：语音识别关闭后仍会上传；录音启动/取消竞态导致麦克风泄漏；计划可并发执行；设置页记住上次分页
- 修复：Jev 目标含引号时构造问题 JSON 失败；截图临时文件清理；舞台窗口监听器泄漏；聊天窗口未同步设置变化

## 0.9.0（Agent 能力升级）

- 主进程 **Agent Runtime**：统一工具注册表、规划/工具循环、预算暂停询问、停止、确认、向用户提问
- 原生 function calling 优先，不支持时自动回退 `actions` JSON
- 上下文达到阈值（默认 200K）自动压缩，保留目标/约束/来源/最近观察；支持手动压缩
- **多层 Memory**：BM25 + `Intl.Segmenter` 检索、JSONL 存储、敏感信息拒绝、去重、任务情景记忆、会话摘要
- **Skills**：`SKILL.md` 渐进加载、4 个内置示例、导入用户 Skill、路径受限的脚本执行
- **MCP**：stdio / Streamable HTTP 客户端、工具命名与风险分级、allow/deny/confirm、resources、自动重连
- **联网搜索**：DeepSeek Search & Fetch（`web_search` / `web_fetch`），缓存、错误映射、每任务 20 次上限与暂停询问
- **内置文件工具 / 工作区**：`fs_*`、剪贴板、上下文；写前备份与任务回滚；`fs_search` 按需搜索不监控目录
- **后台自动化与关注任务**：cron / 间隔 / 手动、`allowTools` 限制、收件箱、系统通知、安静时段、去重、基线
- **IM 接入**：Telegram 长轮询 + 飞书官方 SDK 长连接、配对码、白名单、PendingPrompt、命令与按钮、通知路由
- **子代理宠物网**：15 套 SVG 形象、透明舞台、点击穿透、实时状态、`taskLabel` 悬停、消息连线、完成即撤下
- 任务轨迹 `runs/`、检查点与断点恢复、审计脱敏、反馈按钮
- 只读子代理并行启动，子代理用量计入父任务预算；后台任务排队，后台 UI 工具避让前台
- 成功任务自动生成 Skill 候选（设置里保存/忽略）；自动化 dry-run；任务产物 artifacts；文件改动回滚界面
- AX 元素坐标注入观察结果并提示界面是否变化；任务检查点恢复、全部停止、记忆置顶、MCP setTools
- Set-of-mark 截图编号、observe 区域放大、系统 Vision OCR 兜底、项目指令与项目记忆作用域
- 深度规划 thinking（自动回退）、失败复盘候选、任务轨迹 JSON 导出
- 前台任务抢占：后台任务暂停并自动恢复；只读工具并行执行
- 自动化 app / hotkey 触发器；规划/摘要/复核模型角色配置；Skills 在线编辑；MCP 工具策略快捷按钮
- 设置分页（基础/外观与语音/Agent/记忆与技能/集成/自动化/权限与数据），记住上次页面
- 交互式 MCP 配置：模板、表单、保存并测试、密钥字段、打开/编辑 mcp.json；聊天里可用 `mcp_config` 让知了自己配置
- Telegram 配置向导与一键配对链接；飞书配置入口；文件夹选择弹窗
- 修复稳定签名：使用 `codesign --keychain`，更新后不再重复授权系统权限
- 新增 `npm test`（vitest）与 `scripts/dev/mock-mcp.cjs`；mock server 增加 Search / Fetch 端点

## 0.8.2

- 点击坐标改为**相对坐标**（0~1），修复图片缩放导致的系统性点击偏移
- 计划卡显示百分比与「实际点击屏幕坐标」，方便核对

## 0.8.1

- Jev 判断改回 **TypeSafe 官方端点**（`api.typesafe.ai`），设置里可改
- 按官方能力改为**文本判断**：喂「无障碍树 + 已执行动作」，不再发截图（官方不支持图片）

## 0.8.0

- 接入 **Jev** 决策模型做自动执行判断：目标完成了吗（`noul`）、界面是否还在加载（`choice`）
- 设置新增 Jev 开关、Key（加密存储）、测试按钮

## 0.7.x

- 自动模式改为**目标驱动**：你说目标，它拆步骤连续执行，最多 50 步，可随时停止
- 执行节奏可配置：每步/每轮间隔
- 连续两轮动作完全一样会自动停下，避免原地打转
- 每步之后**等无障碍树指纹稳定**再继续，不再靠固定等待

## 0.6.x

- 自动化改为**无障碍树定位控件**（`press` / `set_value` / `focus`），逐步读回校验
- 执行后自动截屏**复核**，报告还差什么
- 动作集扩到 Selenium 常用操作：双击、右键、滚动、等待、打开网址、切换应用
- 新增 **shell 动作**：跑命令并把真实输出贴回卡片
- 动手类消息自动抓屏；提示词禁止「我没法操作」式回答
- 执行层换成 **CGEvent 真实输入**（鼠标/键盘/滚轮），输入走「剪贴板 + ⌘V」
- 执行前切目标应用到前台、隐藏自己的窗口；追踪用户刚才用的应用
- 截图只挂到输入框，由用户提要求；模型不再主动给计划
- 闪电按钮按状态区分：发图 / 抓屏提问 / 抓图挂上
- `⌥A`、托盘、气泡三个看屏幕入口；补全 `Info.plist` 权限用途说明

## 0.5.0

- 动作集参考 Selenium（点击/输入/快捷键/滚动/等待/打开/切换）
- 聊天窗口新增「带屏幕」能力

## 0.4.x

- 身体成为「看屏幕」入口，补齐权限说明与自动化自检
- 自动化第一版：截图 + 操作计划 + 用户确认后执行

## 0.3.0

- 对话历史：自动保存、列表、恢复上下文、删除/清空
- 新对话（`⌘N`）

## 0.2.x

- 桌宠重做：头/左耳/右耳/身体四部位交互，可自由拖动
- 气泡 / 面板双形态，回答不再强制开大窗
- 语音通话支持开口打断（含 ASR 确认，防误触）
- 朗读引擎可选 macOS 系统语音 / DeepSeek 语音
- API Key 从钥匙串改成本机加密文件，去掉丑陋的系统弹窗
- 设置窗可拖动、抓屏自检、选词自检、重启按钮
- 修复截图后宠物窗不恢复的 bug
- 引入固定自签名身份，权限不再随更新失效

## 0.1.0

- 首版：常驻小球、划词提问、框选识图、DeepSeek 流式问答、三种口径、语音输入与朗读、设置页
