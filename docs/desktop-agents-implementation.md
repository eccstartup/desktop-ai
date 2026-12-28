# 知了 · 多智能体架构实现记录

> 对应计划：[desktop-agents-plan.md](archive/desktop-agents-plan.md)
> 状态：0.10.0（桌面多智能体）与 0.10.2（所有桌面一致模式）已发布：基础架构 + 对等委托 / 异步 / 共享上下文 + 系统提示名单与入口分流 + 逐桌面子智能体舞台 + 协作记录检索 / 清理 + 逐 Space 原生窗口绑定 + 默认身份与宠物窗口预热 + 所有桌面一致模式与全局宠物窗口已落地（2026-12-16）；跨显示器真机验收与可选公证仍需继续，不阻塞自构建使用。

本次先把计划里决定整体结构的部分写进代码，并保证现有单智能体行为、测试与构建不回归。下面记录「已经怎么落地」和「还差什么」，方便后续按阶段继续。

## 已完成

### 1. 身份、context 与环境（P1）

- 新增身份注册表 `src/main/agents/identity-registry.ts`：
  - 主身份「知了」首次启动从当前 `config.json` / `settings.json` 迁移，不可删除。
  - 新身份从空白 context 开始，默认获得完整环境与自己的工作区路径；复制身份只复制人设 / 环境，不复制会话、记忆、任务。
  - 每个身份有独立的 `AgentEnvironment`：工作区根、启用工具集合、MCP / Skills 过滤、权限档案、可选模型 / 声音覆盖。
  - 主身份的人设继续以 `config.json` 的 `identity` 为准；修改主身份人设会写回全局配置。
  - 删除身份会清理它的会话、记忆、任务记录，不删除工作区里的实际文件。
  - 首次进入多智能体模式（启动时已是 multi，或从 single 切换时）自动生成默认对等身份：小美（文档 / 资料）、小工（代码 / 测试）、小蜜（待办 / 日程），各自有独立工作区和默认环境，不自动显示在任何桌面。`agents.json` 记录 `seededDefaults`，只播种一次；用户删除后不会再生成，已有同名 / 同 id 身份时跳过对应默认项。
- 新增权限档案 `src/main/agents/permission-profiles.ts`：
  - `default` / `readonly` / `strict`，只能收紧，不能绕过全局危险命令拦截与受保护路径。
  - `strict` 对界面、写入、执行、联网逐次确认；`readonly` 直接拒绝界面 / 写入 / 执行风险工具。
- 会话按身份隔离（`state.sqlite` 的 `sessions` 表，`(agent_id, id)` 主键；旧 `sessions.<agentId>.json` / `sessions.json` 首启迁移）；记忆通过 `MemoryPrincipal` 绑定身份，运行时只读自己身份的记录和有效的共享活链接；子代理继承父身份环境、可读同身份长期记忆，但写入先进入候选；任务带 `agentId`。
- Agent Runtime 每次任务按身份解析环境：提示词、工作区、文件工具根、工具白名单、MCP servers、Skills、权限档案、模型覆盖。
- Agent 身份设置页 `src/renderer/src/components/AgentSettings.tsx`：使用方式、身份列表、人设 / 环境 / 协作开关编辑、复制 / 删除、协作线程查看 / 停止 / 删除。

### 2. 单 / 多智能体模式与显示状态（P2）

- 新增显示状态管理 `src/main/agents/presence.ts`：
  - 单智能体模式只有知了，可见性是全局开关；多智能体模式按桌面分别记录 `visibleAgentIds` / `currentAgentId` / 位置 / 浮层 / 最近使用顺序。
  - 新增「多智能体（所有桌面一致）」模式：`synced.visibleAgentIds` / `currentAgentId` / `recentAgentIds` 全局共享，`synced.petPositions` / `synced.panels` 保存所有桌面共享的位置与浮层；新桌面直接继承。按桌面分别调出模式的布局保存在 `desktops`，两种多智能体布局互不覆盖。
  - 首次进入所有桌面一致模式时，把当前各桌面正在显示的身份取并集，位置 / 浮层取最近聚焦桌面的一份，避免模式切换立刻停掉正在工作的身份。
  - 所有桌面一致模式窗口使用全局 `single|agentId` 键并固定到所有 Space（不再按 Space 复制宠物窗口），因此切换 Space 不会残留上一桌面的宠物位置。
  - 显式空桌面保持为空，不会因为「默认值」把知了重新填回来；新桌面默认显示知了。
  - 隐藏当前宠物后从最近使用的可见宠物回退；没有则当前为空。
  - 三种模式分别保存布局；切换模式只是切换哪套布局生效，人设 / context / 环境 / 各模式布局都不丢。
  - 切换模式前可预览哪些身份会变成不可用 / 停止工作。
  - 模式切换时浮层的 `open` 状态保留并随布局恢复（产品已确认）；不强制关闭，也不在恢复时额外重开别的浮层。
- 显示状态持久化到 `presence.json`，模式切换与隐藏逻辑有单元测试。

### 3. 多宠物、浮层、托盘与停止（P3 / P4）

- `src/main/windows.ts` 改为按「桌面 + 身份」管理宠物窗口和对话浮层：
  - 一个桌面可以同时显示多只宠物；每只宠物有独立的对话浮层窗口，可以同时打开。
  - 每个窗口有自己的输入状态；关闭浮层不等于隐藏宠物 / 停止工作。
  - 同一身份跨桌面的窗口通过 `sessions:changed` 事件同步当前会话内容；新开浮层会恢复该身份上次使用的会话。
- 修复窗口 `closed` 后访问已销毁 `webContents.id` 导致主进程 `TypeError: Object has been destroyed` 的问题：窗口上下文在创建时缓存 `webContents.id`，销毁后不再从 `win.webContents` 取 id。
- 新增 `src/main/agents/coordinator.ts` 统一处理显示 / 隐藏 / 切换模式 / 删除 / 停止，并把 UI 操作接到工作停止：
  - 隐藏某桌面宠物：停止该身份从该桌面发起的任务，以及此刻在该桌面持有 UI 租约的跨桌面任务；若它在其他桌面仍可见，那些桌面的工作继续。
  - 在所有桌面隐藏 / 最后一只宠物隐藏：停止该身份全部工作，拒绝新任务 / 消息 / 工作内容请求。
  - 隐藏会关闭该宠物自己的浮层；重新显示不自动恢复被停止的工作。
- 顶部状态栏加入智能体菜单：按当前桌面显示 / 隐藏、设为当前、在所有桌面隐藏、模式切换（列出会停止的身份）、身份管理、停止当前桌面工作。
- 宠物右键接入同一组菜单。
- 新增全局菜单快捷键 `⌥⇧M`：在指针所在桌面打开同一组智能体菜单，作为每块显示器顶部入口的系统回退。
- 新增全局快捷键 `⌥⇧Esc`：只停当前指针所在桌面发起的任务，以及此刻在该桌面持有 UI 租约的跨桌面任务；无工作给提示；不隐藏宠物、不清空 context。
- Runtime 的 UI 守卫：任务所属身份在某个桌面是当前宠物 + 可见 + 持有唯一 UI 租约；UI 桌面可以不同于发起桌面，并记录到 `task.uiDesktopKey`。用户切走 / 隐藏 / 切换当前宠物后租约立即撤销；下一次 UI 调用会在安全边界暂停任务，等待用户把目标设为当前宠物，而不是直接失败（权限 / 隐藏等不可恢复情况仍 fail-closed）。
- 目标同时在多个桌面是当前宠物时，优先沿用任务发起桌面（只要目标在该桌面仍是当前宠物）；只有发起桌面不可用时，第一次 UI 才弹出桌面选择（20 秒不选默认最近聚焦的桌面）；对等 / 自动化任务无用户在场时直接按默认桌面处理。
- 对等任务执行 UI 动作时强制单独确认（UI 交权），不因全局关闭工具确认而跳过。
- 角色 / 模型覆盖、提示词、工具等按身份解析；协作与共享内容不传递环境。

### 4. 对等消息、委托与工作内容（P5 基础）

> 2026-12-27 起，这一节的“消息线程 / 委托线程”已升级为 **会话 + 多 session + 独立窗口**，详见第 10 节和
> [智能体交流重新设计](agent-conversations-redesign.md)。以下保留当年落地记录。

- 新增线程存储 `src/main/agents/peer.ts`，记录 `PeerThread`：调用方、目标、发起桌面、投递方式、消息、状态、UI 桌面、结果。
- Runtime 新增对等工具面：
  - `list_peer_agents`：列出活跃对等身份及 `callable` / `shareWork`。
  - `message_agent`：发起或继续消息线程；默认免确认；可跨桌面。
  - `request_agent_work`：读取目标当前 / 最近任务的状态、目标、计划摘要、产物、结论；只按 `shareWork` / 全局开关返回，不含私有 context 或环境。
  - `call_agent`：任务委托；首次需要确认并记住委托信任；默认同步等待结果，`async: true` 时后台执行。
  - `observe_agent_task` / `wait_agent_task` / `cancel_agent_task`：观察、等待、取消自己发起的对等任务；只返回状态 / 计划 / 摘要 / 产物 / 用量。
  - `share_context`：显式选择文本 / 记忆片段 / 文件引用共享给目标；分享原始内容需要用户确认；不携带环境，不写长期记忆。
- 对等任务目标忙时，`message_agent` / `call_agent` / `share_context` 支持 `insert`（默认）或 `queue`；发送方为 chat 任务时会在浮层弹出「插进来 / 排队」选择，20 秒不选按插入；对等 / 自动化任务无用户在场时直接按插入。Runtime 按身份调度：
  - 插进来：当前前台任务在安全边界暂停，先处理对等任务，结束后恢复原任务（测试覆盖 paused → resumed）。
  - 排队：排到当前工作之后；后台任务也参与忙碌判断。
- 对等消息 / 委托任务继承调用方发起桌面与身份、记录父子关系、继承预算 / 深度限制；目标回复写回线程并出现在协作线程 UI。
- 异步委托结果：调用者任务仍在运行时把只读结果推进它的上下文并发出 `agent:peer-result`；调用者已结束时进入现有任务收件箱（通知中心）并带不可重复的 dedupe key；不会自动新开模型轮次，也不会重试。
- 委托信任按「调用方 → 目标」方向保存在 `peer-trust.json`；首次 `call_agent` 被用户允许后自动记住，设置里可撤销；删除身份会清理相关线程和信任。
- 显式共享上下文用 `shared` 类型参与同桌面连线；线程记录保留共享内容与会话状态，目标任务以 `noMemory` 运行，不写长期记忆。
- 任务成功后可按全局开关把摘要自动共享给「这条任务实际参与」的活动协作线程（`thread.callerTaskId === task.id`；默认开启）；只共享摘要，不含私有 context / 环境；设置 → 智能体可关闭。2026-12-27 收紧：以前会给该身份的全部活动线程都写一份摘要，会泄漏无关私人任务的结论。
- 线程有消息数 / 线程数 / 深度上限；子智能体、自动化、关注任务、IM 不能发起对等线程。
- 协作线程 UI 位于设置 → 智能体；可查看消息、停止、删除已结束线程。

### 5. 多显示器 / Space 与连线（P0 部分）

- 新增原生 helper `native/desktop-spaces.swift`：通过 CoreGraphics / SkyLight 私有 API 读取每个显示器的当前 Space、稳定 ManagedSpaceID 与 Space ↔ 显示器映射；失败回退到 Electron 显示器键。
  - `scripts/build-desktop-helper.sh` 编译；`npm run dev` / `build` / 打包前自动构建；bundle 打包到资源目录。
  - helper 以 watch 模式只在拓扑变化时输出 JSON；主进程 `src/main/agents/desktop-space.ts` 管理子进程、解析和变化通知。
- 桌面键优先使用稳定的 `space:<ManagedSpaceID>`；跨显示器 Space 共享同一个桌面键。当前没有 helper 时退回 `display:<id>`。
- 多宠物 / 多浮层按桌面调和：只展示当前活动 Space 的窗口；Space 切换、显示器增删、重排后自动调和；不存在的桌面窗口会被清理，避免孤儿窗口。多智能体模式下窗口还会被真正绑定到对应 Space（见第 8 节）。
- 同桌面活动协作关系用透明、点击穿透的连线层展示：`src/main/lines.ts` + `src/renderer/src/views/LinesApp.tsx`；只有两端在当前桌面同时可见才画，关系结束或端点隐藏时消失；子智能体舞台仍独立。
- 子智能体舞台会取最近一个子代理的父任务身份 / 桌面作为锚点，只在该桌面处于活动状态时显示；桌面切换或父任务隐藏时隐藏。
- 截图 / 自动化前会同时隐藏宠物、浮层、连线层与子智能体舞台。
- 已隐藏的窗口只能由 presence 状态重新显示：`raisePetWindows()` / `raiseFloatingWindows()` 与舞台的 `raiseAnchorPet()` 只对 `isVisible()` 的窗口调用 `moveTop()`（macOS 上 `moveTop()` 底层会 orderWindow，把隐藏窗口重新排回屏幕）；`listPetWindowBounds()` 只统计可见宠物；截图结束恢复窗口、`showChatForContext()` 弹出对话窗前都重新核对 presence。

### 6. 协作记录历史检索与清理（2026-12-16 增强）

- `src/main/agents/peer.ts` 增加按时间清理：
  - 设置 `collaboration.finishedRetentionDays`（默认 30，0 = 不自动清理）只作用于已结束（`done` / `failed` / `stopped`）线程，按 `archivedAt`（缺失时回退 `updatedAt`）计算。
  - 启动时、之后每小时最多一次、创建新线程前自动检查；`pruneFinishedPeerThreads` 支持显式传天数 / 毫秒窗口，活动线程永不被时间清理。
  - 线程总数上限仍为 200，但超限时只淘汰已结束线程，不再可能挤掉活动线程。
- IPC / preload 增加 `peerPruneFinished(days?)`，对应 `peer:prune`。
- 设置 → 智能体 → 协作线程：
  - 可搜索调用方 / 目标身份名、消息正文、类型、状态、投递方式和来源 / UI 桌面；可筛选全部 / 进行中 / 已结束；显示匹配数与截断提示（最多显示前 50 条）。
  - 可设置自动保留天数，也可手动清理「已结束且超过 N 天」的记录；删除记录不删除已完成工作 / 产物。
- 单测覆盖：清理保留活动线程、按保留天数删除旧已结束线程、显式清理窗口不影响活动线程。

### 7. 逐桌面子智能体舞台（2026-12-16 增强）

- `src/main/stage.ts` 从单个全局舞台改为按分组管理多个舞台窗口：
  - 多智能体模式按父任务所在桌面分组，每个桌面一个舞台窗口；单智能体模式仍只有一个全局舞台。
  - 锚点优先选该组当前可见的父身份；父任务被隐藏时可在同一桌面回退到另一只可见父任务；没有可见锚点时隐藏该组。多智能体模式下父任务来自 `system`（自动化等无桌面）时没有可锚定的宠物，舞台不显示。
  - 舞台窗口的初始状态 / 鼠标交互 IPC 按发送方 webContents 归属到对应分组；`stage:state` 会带上当前锚定父身份，渲染层中心节点不再固定显示知了。
  - 同一桌面上有多个可见父身份时共用该桌面舞台，中心节点取最近可见父身份，不拆成互相重叠的多个舞台。
  - 模式切换时把正在运行的子智能体按新模式重新分组；截图 / 自动化前隐藏全部分组，恢复时重新显示所有有活动锚点的分组。
- 分组键 / 重新分组逻辑抽到 `src/main/agents/stage-groups.ts`，有单测覆盖 single / multi 和模式切换后的分组。

### 8. 逐 Space 真正的 NSWindow 绑定（2026-12-16 再增强）

- 新增原生 addon `native/space-window.mm`（N-API，构建为 `native/bin/zhiliao-space-window.node`）：
  - 实测跨进程调用 `CGSMoveWindowsToManagedSpace` / `CGSAddWindowsToSpaces` 会被 WindowServer 忽略，只有窗口所属进程能改自己的 Space 成员关系，所以必须把私有 API 作为 addon 加载进 Electron 主进程，而不是继续放在独立 helper 进程里。
  - 从 `BrowserWindow.getNativeWindowHandle()` 的 `NSView*` 取 `windowNumber`，用 `CGSAddWindowsToSpaces` + `CGSRemoveWindowsFromSpaces` 把成员关系收窄到目标 Space；`CGSMoveWindowsToManagedSpace` 作为缺少 add/remove 时的回退。
  - 私有符号仍全部用 `dlsym` 隔离在原生文件里；缺失时 `available()` 返回 false，JS 回退到现有「固定所有 Space + 按活动 Space 显示 / 隐藏」。
- 加载与策略：`src/main/agents/space-window.ts` 在资源目录 / app 路径 / 环境变量 `ZHILIAO_SPACE_WINDOW_ADDON` 中查找 addon；`src/main/windows.ts` 的 `applyWindowSpacePolicy` 对多智能体模式的 `space:<id>` 窗口做绑定，对单智能体模式、`display:<id>` 回退键或没有 addon 的情况继续固定到所有 Space。
- **NSPanel 的关键行为**：`type: 'panel'` 的宠物 / 浮层窗口默认加入所有 Space，且每次 `show()` 后可能重新加入所有 Space。因此宠物、对话浮层、连线层、舞台窗口以及截图后的恢复，都在显示后再次调用 `applyWindowSpacePolicy`；单测与 smoke 都覆盖了这个顺序。
- 按桌面分别调出的多智能体模式下，只要原生绑定可用且桌面键都是 `space:<id>`，宠物窗口会为所有已知 Space 预先创建并保持显示，由系统按 Space 决定可见性；切换 Space 时不再依赖 helper 轮询后重新 show / hide，避免出现「先在旧桌面位置、再跳到新桌面位置」。没有绑定能力或使用 `display:<id>` 回退键时，仍只按活动桌面创建 / 显示。所有桌面一致模式不走这条路径，改用固定到所有 Space 的全局窗口，见第 2 节。
- 宠物窗口的 `ready-to-show` 还会确认所在桌面当前活跃，避免已切走后迟到的 ready 事件把旧桌面窗口重新显示。
- `scripts/build-desktop-helper.sh` 同时构建 Swift helper 和 N-API addon；Node-API 头文件随仓库放在 `native/include/node/`，不依赖本机是否单独安装了 Node 头文件。打包时两个二进制都进入 `Contents/Resources/`。
- `ZHILIAO_SPACE_DEBUG=1` 会打印绑定策略和绑定结果，便于在真机上排查。

### 9. 让智能体“看得见”对等身份（2026-12-16 补强）

- Runtime 的 `buildSystem` 新增 `peerPrompt`：只有多智能体模式、全局协作开启、当前身份工具集中有对等工具、且存在至少一个可见对等身份时，才把名单注入系统提示。
  - 名单包含名字、id、描述、是否可被呼叫、是否允许读取工作内容；只列出此刻至少在一个桌面可见的身份。
  - 同时写明 `message_agent` / `call_agent` / `request_agent_work` / `observe_agent_task` / `share_context` 的用途与确认规则，并明确要求用户点名时直接发起协作，不要声称「无法联系其他智能体」。
  - 实时状态里的活动线程只保留与当前身份有关的（`peerThreadsForAgent`）；其他身份之间的线程不互相暴露。
  - 输入框的 `@` 可选此刻可见且可被呼叫的桌面智能体，每个身份只有「呼叫」；`/call` 是唯一联络指令。
  - 单智能体模式、无可见对等身份或当前身份没有对等工具时不注入，避免诱导模型尝试不存在的协作。
- `src/shared/peer-intent.ts` 负责识别用户是否在说对等智能体：优先匹配动态读取的身份名字（支持用户自定义名字），也识别「其他智能体」「桌面上还有哪一个智能」等问法。
- ChatApp 的普通输入和「重答」默认交给 Agent Runtime，因此能看到屏幕、看到对等名单并调用协作工具；关闭「启用主进程 Agent 循环」后才回退到轻量问答。消息中心私聊采用同一规则。
- 任务发起桌面优先：`ensureUiAccess` 在目标于多个桌面都是当前宠物时，优先使用 `task.originDesktopKey`（只要目标在该桌面仍是当前宠物）；只有发起桌面不适用时才弹出桌面选择。详见第 3 节。
- 设置页版本号改为通过 IPC 读取 `app.getVersion()`，不再写死版本。

### 10. 消息中心、多 session 与群聊（2026-12-27，第二版）

- `PeerThread` 从一个“一次性消息 / 委托线程”升级为 **session**：新增 `conversationId`（逻辑对话，稳定复用）、`conversationKind`（direct / group）、`participantAgentIds`、`title`、`sessionIndex`、`activeTaskIds`、`unreadForAgentIds`；旧 `peer-threads.json` 读入时自动补齐并由稳定双人 id 归并。
- 统一入口：
  - `AgentRuntime.sendPeerConversation()`：当前窗口身份直接发送消息，默认复用同一逻辑对话的最近 session，`newSession: true` 新建上下文隔离 session；`targetAgentIds` 多个即群聊；
  - `sendPeerThreadUserMessage()`：用户在消息中心插话，支持按所选回复人、`targetAgentIds`（群聊「全部成员」）或正文 `@名字` 路由；
  - `newPeerSession()`：同参与者新建空白 session；
  - 旧 `dispatchPeer` / `message_agent` / `call_agent` 工具改为同一会话引擎的薄封装。
- 异步默认：`call_agent` 默认不等结果，调用者任务可以正常收尾；`wait: true` 才同步等待（兼容旧 `async: false`）。目标任务完成后 `finish` summary 自动作为回复追加到共享时间线，并给原发送方写未读提醒。
- 群聊与多个群聊：新增 `peer-groups.json` 里的 `PeerGroup`（`id` / `title` / `participantAgentIds` / `createdBy`），与 session 分离；一个 session 可并行多个目标任务的 `activeTaskIds`，全部完成才归档；正文 `@名字` 触发对应成员，支持把活跃新成员加入当前会话并转为群聊。多个 `to` 目标默认创建 / 复用群聊，`newGroup: true` 允许同一组成员再拉一个独立群聊；用户可以从消息中心创建群聊，`updateUserGroupConversation` 支持改名 / 加人 / 移人并同步到该群所有 session。
- **统一的 `MessengerApp` 消息中心**（`/messages`，`showMessagesWindow` 只创建一个窗口）：左侧导航 / 对话列表，右侧共享时间线；聚合现有 `ChatSession`（用户 ↔ 某身份，复用原本历史）和 `PeerThread`（智能体协作 / 群聊）。顶部 session 条可切换 / 新开多个上下文隔离 session；群管理、搜索、未读、确认 / 提问卡片都在这里。旧的每 session 一个 `PeerChatApp` 窗口与 `/peer-chat` 视图已删除；`showPeerConversationWindow` 只保留为打开消息中心并定位的兼容别名。
- 未读与打开策略：`agents/messenger.ts` 的 `buildMessengerSnapshot()` / `markMessengerRead()` / `messengerUnreadCount()` 维护 `messenger-state.json`；主进程不再为新消息反复弹窗，只在 `/call`、显式打开、新 session 首次出现以及任务等待确认 / 回答时展示消息中心。聊天顶栏「消息」图标与托盘菜单同步未读角标。
- 上下文隔离：Peer 任务的 `contextNote` 只读本 session 的消息 transcript；新 session 不包含旧 session 内容，也不会读取用户与该身份的日常会话。
- 输入框只剩 `/call`（`--new`、逗号分隔多目标群聊）；`@` 菜单每个智能体只有「呼叫」一项；`/msg` 移除。`@` / `/call` 直接调用 `peer:call`，不再先启动一次模型任务；发完不会把当前窗口留在运行中状态。
- 设置 → 智能体 → 智能体会话显示对话标题、参与者、session 序号，按钮改为「在消息中心打开」。
- 新增 `test/messenger.test.ts`（聚合 / 未读基线 / 用户建群与群管理 / 多群 / 多 session 隔离）和 `test/peer-conversations.test.ts`；`npm test` 与 `npm run typecheck` 通过。

## 验证

- `npm run typecheck` 通过。
- `npm test`：24 个测试文件 / 100 个测试通过，其中：
  - `test/agents.test.ts`：身份 / 环境 / 复制 / 删除清理 / 模式与显示状态 / 对等权限与线程预算 / 工作区文件边界 / 默认身份一次性播种。
  - `test/agents-runtime.test.ts`：按身份提示词与工作内容边界；对等消息工具与线程回复；忙碌插入暂停与恢复；非当前宠物的 UI 工具暂停且不执行；多个桌面同时是当前宠物时优先发起桌面、发起桌面不可用时才弹出选择；按发起桌面停止且不影响另一桌面任务。
  - `test/agents-delegation.test.ts`：同步委托与首次信任；异步结果推回运行中调用者 / 收件箱；观察、等待、取消工具；忙碌投递选择；显式共享上下文确认；自动摘要共享开关；对等 UI 交权单独确认。
  - `test/stage-groups.test.ts`：单 / 多模式舞台分组键、按桌面拆分、模式切换后的重新分组。
  - `test/stage.test.ts`：子智能体出现 / 离开时舞台显示 / 隐藏；父宠物隐藏后舞台隐藏、重新显示后恢复。
  - `test/space-window.test.ts`：Space 键绑定、display / single 键不绑定、绑定成功时不固定所有 Space、addon 缺失或抛错时回退固定所有 Space。
  - `test/runtime-prompt.test.ts`：系统提示只在对等工具可见时注入联网 / 并行委派指导；多智能体且有可见对等身份时注入名单，无对等工具或身份隐藏时不注入。
  - `test/peer-intent.test.ts`：动态身份名、泛指其他智能体 / 桌面宠物的问法能识别；普通问答不被误判。
- `npm run build` 通过（包含 helper 构建）。
- `npm run pack` 通过：本地稳定身份签名（`codesign --verify --deep --strict` 通过），打包后的 app 在隔离 user-data-dir 下做过启动 smoke：宠物窗口和设置窗口出现，智能体设置页加载新的协作搜索 / 清理 UI，`peerPruneFinished` IPC 可用，退出时主进程无未捕获异常。
- 逐 Space 绑定 smoke（单显示器、5 个 Space）：多智能体模式下给 `space:3` 显示知了，宠物窗口的 Space 成员关系是 `[3]`；把当前 Space 切到 2970 后出现绑定到 `[2970]` 的宠物窗口，旧窗口仍是 `[3]` 且不再位于当前 Space；切回 3 后恢复。App 没有自动切换 Space。
- 默认身份与预热 smoke：空桌面布局的 multi profile 启动后自动生成小美 / 小工 / 小蜜（`seededDefaults: true`），并为全部 5 个已知 Space 预创建宠物窗口；每个宠物窗口只属于对应 Space。

## 仍需继续的事项

1. **对话浮层 / 连线层 / 舞台的跨桌面预热**：宠物窗口已经在绑定时为所有已知 Space 预创建；对话浮层、连线层和子智能体舞台仍只对活动 Space 创建 / 显示，切换到已有面板 / 舞台的桌面可能有一次创建延迟，后续可以复用同样的预热策略。
2. **跨显示器共享 Space 的宠物摆放**：Space 跨显示器时目前每只宠物在其中一个显示器上；拖动跨显示器后位置会保存，但没有完整的跨显示器拖动 / 连线统一坐标系验收。
3. **P0 其余原生项**：每显示器原生顶部入口（已有 `⌥⇧M` 全局菜单回退）、休眠 / 唤醒 / 显示器热插拔后的长时间稳定性；双显示器 / 跨显示器 Space、全屏 Space 下的宠物 / 浮层 / 连线 / 舞台还需在真机上按 [macos 回归记录](desktop-agents-macos-regression.md) 验收。
4. **macOS 升级回归**：`native/desktop-spaces.swift` 和 `native/space-window.mm` 依赖未文档化 Space API；升级 macOS 后按回归记录重新验证，addon 不可用时必须确认能回退到按活动 Space 显示 / 隐藏。当前 SIP 开启环境已验证自拥有窗口可以绑定，不需要用户关闭 SIP。
5. **分发签名（可选）**：当前按「开源、自构建分发」处理，不依赖 Developer ID；`scripts/notarize.sh` 仅保留给需要 Apple 公证的发布者，未实际执行也不阻塞本地 / 自构建使用。
