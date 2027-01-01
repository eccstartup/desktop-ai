# 架构说明

写给要改代码的人。记录「为什么是这么做的」，避免以后把踩过的坑再踩一遍。

---

## 代码导航

| 层 | 入口 | 职责 |
| --- | --- | --- |
| Electron 主进程 | [main/index.ts](../src/main/index.ts)、[windows.ts](../src/main/windows.ts) | 应用生命周期、窗口和托盘、全局快捷键、后台服务 |
| 界面与 IPC | [renderer/src/main.tsx](../src/renderer/src/main.tsx)、[preload/index.ts](../src/preload/index.ts)、[main/ipc.ts](../src/main/ipc.ts) | React 按 URL hash 选视图，界面经 `window.zhiliao` 调用主进程，主进程校验请求来源并推送事件 |
| 智能体身份与桌面 | [agents/coordinator.ts](../src/main/agents/coordinator.ts)、[agents/presence.ts](../src/main/agents/presence.ts)、[native/](../native/) | 管理身份、桌面可见性、窗口归属与桌面切换 |
| 智能体执行 | [agent/runtime.ts](../src/main/agent/runtime.ts)、[agent/tools/](../src/main/agent/tools/)、[agent/environment.ts](../src/main/agent/environment.ts) | 任务排队、工具策略与确认、桌面操作资格、执行验证与恢复 |
| 长任务工作 | [agent/work-brief.ts](../src/main/agent/work-brief.ts)、[agent/task-policy.ts](../src/main/agent/task-policy.ts)、[agent/task-preflight.ts](../src/main/agent/task-preflight.ts)、[agent/task-review.ts](../src/main/agent/task-review.ts)、[agent/task-recovery.ts](../src/main/agent/task-recovery.ts)、[TaskCard.tsx](../src/renderer/src/components/TaskCard.tsx) | 任务契约、真实路径与范围授权、审批效果绑定、只读预检与第二读者、完成报告、重启恢复和任务卡 |
| 模型与语音 | [config/](../src/main/config/)、[routerplusClient.ts](../src/main/routerplusClient.ts)、[voiceRealtime.ts](../src/main/voiceRealtime.ts) | 解析角色配置，用 RouterPlus 接入供应商，桥接流式模型和实时语音 |
| 后台能力 | [automation/](../src/main/automation/)、[proactive/](../src/main/proactive/)、[channels/](../src/main/channels/)、[mcp/](../src/main/mcp/) | 定时触发、关注与通知、Telegram 和飞书、MCP 工具接入 |
| 协作任务 | [missions/](../src/main/missions/)、[mission-tools.ts](../src/main/agent/mission-tools.ts)、[MissionsApp.tsx](../src/renderer/src/views/MissionsApp.tsx) | 消息中心「任务」标签里的 Mission / 负责人自主组队 / 子任务依赖 / 验收 / 共享产物 / 确定性调度与停止 |
| 状态与契约 | [store.ts](../src/main/store.ts)、[agent/tasklog.ts](../src/main/agent/tasklog.ts)、[shared/](../src/shared/) | 本地设置和会话、任务检查点与事件日志、跨进程接口和数据类型 |

普通对话默认从 `ChatApp` 经 preload 调用 `agent:start` 进入主进程 Agent Runtime；设置里关闭「启用主进程 Agent 循环」后，才回退到 `chat` IPC 的轻量问答，由主进程解析模型配置并把流式回复送回对应窗口。语音通话、自动化和 IM 也启动 Agent Runtime 任务。运行时统一处理工具权限、任务状态和完成事件，再由窗口、通知或渠道模块交付结果。

轻量问答（Agent 运行时关闭时的文字 / 语音）的系统提示也会注入当前身份可用的 Skill 索引（`listAvailableSkillMetas` 按全局开关、身份白名单与能力包安装范围过滤），让它知道「自己有什么」。默认对话直接进入 Agent Runtime，由模型自己决定是否加载 Skill、调用工具或操作电脑，不再靠关键词分流。

自动化确认策略在工具白名单与全局权限之上生效。`preapproved` 沿用现有授权和强制确认，`notify` 对写入、执行、界面操作和联网逐次发出确认请求，`block` 只允许标为 `safe` 的工具。策略随任务检查点和子任务传递，试运行使用 `block`。

Telegram 和飞书私聊按渠道和聊天保存最近四轮成功问答。下一条消息会将这些文本以原有角色交给模型。`/new` 清空该聊天的对话上下文，旧任务随后完成时也不会写入新会话。

## 一、进程与窗口

```
Electron 主进程
├─ pet 窗        132×132 透明、无边框、置顶、跨桌面
├─ chat 窗       380–460 宽，气泡/面板两种尺寸，同一个 renderer
├─ settings 窗   普通窗口，hiddenInset 标题栏
├─ greeting 窗   348×236 的招呼卡；非激活面板，停在左上 / 右上角
└─ overlay 窗    框选时临时创建，全屏覆盖光标所在显示器
```

常驻窗口共用一份 preload 和 renderer 代码，靠 URL hash 区分：`#/pet`、`#/chat`、`#/settings`、`#/greeting`、`#/overlay`。

**为什么宠物和对话拆成两个窗口**：早期是一个窗口从 96px 动画拉成 690px，透明窗口缩放非常卡；拆开后宠物窗永远不缩放，对话窗直接出现。拖动也不再依赖 `-webkit-app-region`（透明窗口上不可靠），改成自己算屏幕坐标移动窗口。

**macOS 多桌面（Space）**：pet / chat / settings / overlay / 子智能体舞台都建成 `type: 'panel'` 的非激活面板，而不是普通窗口。普通 `NSWindow` 的 `show()`/`focus()` 会激活应用，macOS 会切回窗口最初创建时所在的桌面；非激活面板可以成为 key window 接收输入，但不会激活应用，所以从任意桌面唤出都不会跳回。改这几类窗口时不要退回普通窗口。

**非激活面板里的 Caps Lock 中英切换**：macOS 的 Caps Lock 切换输入源由系统的 TextInputMenuAgent 处理，只对当前激活的应用生效，知了的 `type: 'panel'` 面板里按 Caps Lock 时菜单栏的输入法图标不会动。面板里的 Chromium 仍会收到 CapsLock 的 keydown / keyup，所以 `src/renderer/src/main.tsx` 在整窗监听这个按键（不限于 textarea / input 的焦点：Caps Lock 切换是应用级行为，焦点在按钮或消息上时也要生效），经 `input:toggleSource` IPC 交给主进程，调用 `native/input-source.swift`（打包为 `zhiliao-input-source`）：它用 TIS API 在最近使用的拉丁 / 非拉丁输入源之间切换，先用 `TISRomanSwitchState` 判断系统里的「用大写锁定键切换 ABC」是否开着（这个偏好没被改过时 macOS 默认是开，不存在按开处理），显式关闭或没有另一类输入源时 no-op。Chromium 同一次按下会连发两三条相邻的 CapsLock 事件，renderer 用 80ms 手势去重只处理一次；上次切换还没返回时的新按键排队补切，不要用长防抖把用户快速连按吃掉。不要为了修这个问题把窗口改回普通激活窗口（会重新引入切 Space）。

按桌面分别调出的多智能体模式下，每个宠物 / 浮层属于具体 Space，不能一直呆在所有 Space：`native/space-window.mm` 作为 N-API addon 加载进主进程，用 `CGSAddWindowsToSpaces` / `CGSRemoveWindowsFromSpaces` 把窗口的 Space 成员关系收窄到目标 Space（跨进程调用私有窗口 API 会被忽略，所以不能放在独立 helper 里）。`type: 'panel'` 的窗口默认加入所有 Space，而且每次 `show()` 后可能重新加入所有 Space；宠物、对话浮层、连线层、舞台和截图恢复都在显示后再次调用 `applyWindowSpacePolicy`。单智能体模式、「所有桌面一致」多智能体模式、`display:<id>` 回退键或 addon 不可用时，仍用 `setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true, skipTransformProcessType: true })` 固定到所有 Space。**注意**：macOS 的 NSPanel 被 `hide()` 后，WindowServer 会把它的显式 Space 成员关系收敛到当时所在的 Space；Electron 的 `setVisibleOnAllWorkspaces` 只改 collectionBehavior，无法把窗口加回其它 Space。因此 addon 还提供 `bindToAllSpaces`，`pinToAllSpaces` 在每次显示后调用它把全局窗口重新加入所有 Space（否则切换桌面后点击宠物，对话浮层会开在别的桌面、当前桌面看不到）。所有桌面一致模式每个身份只有一组全局窗口，位置和浮层也全局共享，所以切换 Space 不依赖逐 Space 绑定、不会出现上一桌面的宠物残影。私有符号全部用 `dlsym` 隔离在 `/native/space-window.mm`，由 `scripts/build-desktop-helper.sh` 构建。

macOS 26 上直接调用 `win.hide()` 会留约 0.2 秒的渐隐残影：`isVisible()` 已经返回 false，但 WindowServer 里窗口仍在。截图会把这层残影拍进去，紧接着合成的点击也会被残影接住。因此 addon 还给所有会隐藏的工具窗（宠物、对话、招呼卡、说话气泡、屏幕文字、舞台、连线）调用 `disableAnimations` 把 `NSWindowAnimationBehavior` 设为 `none`，让 `hide()` / `showInactive()` 立即生效；新增可隐藏窗口时也必须调用 `disableWindowAnimations`。

**对话窗口的流式渲染**：`chat:delta` / `agent:message-delta` 先累到 `pendingDeltasRef`，用 `requestAnimationFrame` 每帧合并一次 `setTurns`；`TurnRow` 是 `memo` 组件，回调用稳定引用，未变化的消息对象直接跳过。`Markdown` 在 `streaming` 时每 90ms 才用最新文本解析一次，流结束立刻用最终文本解析。滚动只在用户本来在底部（80px 内）时跟随，并放在 rAF 里；浮层在流式期间跳过保存，回合结束或等待外部操作时提交变化的消息。`.msg` 用 `content-visibility: auto` + `contain-intrinsic-size` 把屏外消息的排版/绘制跳掉。

**事件投递**：`emitAll` 给桌宠的只留 PetApp 监听的事件（`agents:changed`、`scripts:changed`、`briefing:*`；`call:state` 走单独的 `emitPet`）；带 `taskId` 的 chat 任务事件优先通过 `emitChatToTaskOwner` 只投给 `agentId + originDesktopKey` 对应的发起窗口，窗口不在时才退回同身份广播。完成事件之后 30 秒清掉 owner 映射（`live` 在发 `agent:done` 前已经删除）。

---

## 二、取词（读选中文字）

三级降级，前两级都只需要「辅助功能」：

```
1. JXA + AXUIElement 直接读 AXSelectedText      ← 不动剪贴板，最快
2. JXA + CGEvent 合成 ⌘C，读剪贴板后还原        ← 兼容老应用
3. System Events keystroke ⌘C                   ← 需要「自动化」权限，最后兜底
4. 什么都没有：用剪贴板里已有的内容
```

设置里的「选词自检」会告诉你实际走了哪条。

---

## 三、截图

```
抓图：desktopCapturer → 失败则 /usr/sbin/screencapture -x -D <n>
     （不再用 getMediaAccessStatus 当开关——那个状态在 macOS 上经常是错的）
裁剪：在 overlay 的 canvas 里按像素裁，可缩放、可画红点
```

抓图前会**隐藏宠物窗和对话窗**，抓完再显示；否则截图里有它自己，模型会看串。

坐标一律用**相对值**（0~1，至少保留 4 位小数）在模型与执行层之间传递。发给模型的运行时观察图在 `prepareModelImage` 中等比缩到最长边 1600px 并重编码为 JPEG（证据库继续保存原始 PNG），所以不能按原始像素换算。`observe(region)` 局部放大后，模型看到的是裁剪并放大的那张图，`state.screen.map` 会同步换成这张视图的映射（原点、屏幕点尺寸、像素尺寸），所以后续点击 / 拖拽的 `rx/ry` 依然按「最新观察图」换算，而不会误用整屏尺寸。

---

## 四、模型调用

- 所有模型请求（聊天 / Agent / 判断 / 连通测试 / 模型列表）统一交给 routerplus：供应商、端点、认证头、协议与 URL 由它解析，应用只负责统一消息与流式事件。旧版 `baseUrl` / `paths` 会被适配成内联供应商预设，默认 `deepseek-flash` 仍走 OpenAI 兼容 `/chat/completions` 并保持 `thinking: disabled`（要快）
- 模型、端点、提示词、工具与部分参数由 `src/main/config/` 统一解析：默认值等于旧版写死的行为，`config.json` 只做覆盖。调用方按角色（chat / agent / plan / summary / review / judge / asr / tts / search / fetch）取生效模型，不再直接读 `settings.baseUrl` / `settings.model`；`asr` / `tts` / `search` / `fetch` 仍是知了自己的工具服务
- 提示词按「基础问答」和「意图」分层：
  - 普通问答：统一的 `basePrompt`，回答长短跟着问题走，不再区分固定口径
  - 意图：selection / image / ocr / translate / table / screen（决定是否允许给 actions）
- 截图请求会把无障碍树文本一起作为 user 消息发过去，模型优先用 `id` 定位控件
- `pruneScreenObservationContext` 在每次 Agent 模型请求前，把较早的运行时屏幕观察（截图和 AX 文本）换成占位，只留下最近一次完整观察。原始截图仍在证据库，可用 `recall_observation` 取回；用户随问题上传的参考图不会被裁剪

---

## 五、自动化执行

```
快照 = 截图 + 无障碍树（AXUIElement，JXA 桥，节点 ≤ 240，深度 ≤ 6）
       每个节点带「从窗口根开始的子节点索引路径」
       快照存进 Map<token, {pid, targetPid, paths}>
       ↓
模型输出 actions（press/set_value/focus 用 id；click / drag 用 rx/ry）
       ↓
执行：藏起自己的窗口 → 目标已在前台则不重复激活，否则切到目标应用并校验 → 逐步执行
       ↓
每步之后等「无障碍树指纹」稳定（首次探测 60ms、每 100ms 轮询；按动作 quiet 250–400ms），再下一步；`wait` 动作不额外等待
Runtime 的 act 传 waitAfter=false，把最后一步之后的等待推迟给下一次 observe / UI 动作 / 界面检查（settle）；结束时没有后续界面需求就不等
uiFingerprint 同时返回前台 pid，1 秒内 captureForAgent 直接复用，省掉每次观察的两次 lsappinfo
每批 UI 动作后自动观察（含截图）；目标已在前台时观察不再重复激活并等待
同一轮先 observe 再动作时，原观察已过期，动作后仍补一次自动观察
```

**桌面操作模式**：`agent.desktopMode` 有 `cua` / `legacy` / `off`；旧配置缺省时按 `cuaEnabled` 推导（兼容关闭 CUA 的历史配置）。任务启动时解析为 `LiveTask.cuaEnabled` 与 `LiveTask.legacyDesktopEnabled`：

- `cua`：`toolAllowed` 放出 `ACTIONS_UI` 和 `observe`，初始观察、每批 UI 动作后的自动观察照旧。开启 Jev 时，自动观察之后先调用 Jev 判断完成 / 加载中；完成则直接收尾，加载中等待重看，判断失败不影响正常流程。
- `legacy`：`ACTIONS_UI` 不直接提供给模型，改为注册 `legacy_desktop` 工具。主模型把界面目标交给它，它在主进程运行旧版循环“抓屏 + 无障碍树 → 模型返回一批 actions → 执行 → Jev 判断”。内部动作仍经过同一套 `captureForAgent` / `runAgentSteps`、UI 资格、动作稳定等待和证据记录；`shell` 等非界面工具不在这条循环内执行，仍由主模型按现行工具策略处理。Jev 未启用或失败时，由无障碍树指纹等待兜底。
- `off`：与原来关闭 CUA 一致，不放出桌面工具、不自动观察，`finish` 的界面 checks、`send_image(screen: true)` 与直接 `observe` / `runAction` 调用拒绝。

旧版模式也支持文字和 Skydive / 语音任务，因为它们最终都走同一个身份、同一个 Agent Runtime。系统提示会按任务实际拿到的工具说明当前是 CUA、旧版快速还是关闭状态，避免已经切换到旧版后还错误地说没有桌面能力。

**为什么用路径而不是直接持有 AXUIElement**：`osascript` 每次都是新进程，元素引用跨不过去。路径在界面没变时稳定；界面变了就返回「元素找不到」，不乱点。

**输入合成**：

| 操作 | 实现 | 需要的权限 |
| --- | --- | --- |
| 鼠标点击/双击/右键 | CGEvent 合成（移动 + 按下 + 抬起） | 辅助功能 |
| 按住拖拽 | CGEvent 合成（按下 → 连续 mouseDragged → 抬起） | 辅助功能 |
| 切换桌面 | 系统默认 Ctrl+←/→（macOS Space） | 辅助功能 |
| 键盘快捷键 | CGEvent 键盘事件 + flags | 辅助功能 |
| 输入文字 | 剪贴板 + ⌘V + 还原剪贴板 | 辅助功能 |
| 滚动 | CGEvent 滚轮（像素单位） | 辅助功能 |
| 打开网址 / 切换应用 | `open location` / `tell app to activate` | 可能需要自动化 |

早期用 `System Events click at`，但它不是鼠标事件而是「对坐标上的 AX 元素按一下」，网页/Canvas 上直接无效，且需要自动化权限。已弃用。

**危险动作拦截**：`sudo`、`rm -rf /`、`mkfs`、`dd if=`、`git push --force`、fork bomb 等在 Agent 工具执行时直接拒绝。

---

## 六、语音

```
录音：getUserMedia → ScriptProcessor 采样 → 16k 单声道 WAV（前端拼头）
识别：POST /v1/tools/asr（multipart，返回全文）
朗读：/usr/bin/say（系统语音）或 DeepSeek TTS（wav → 临时文件 → afplay）
     回答边生成边分句（SentenceStream，跳过代码/actions 块），一句合成完就读，不等全文
监听：整个通话期间麦克风都开着
     思考/等回答：monitor，门槛接近正常说话（此时没有外放）
     朗读中：monitor，门槛随喇叭漏音动态抬高，避免自己打断自己
打断：开口 → 立刻 stopSpeaking、清空未读队列、取消仍在生成的 chat
     → captureBarge 只保留开口前几百毫秒 + 后面的话，切回收音；静音后整段提交 ASR
     → ASR 确认是用户（不是漏音）→ 这段直接作为下一轮输入，不用重说
     → 误报（漏音/噪声）→ 接着读下一句
上下文：被打断的回答只把真正念出来的部分带进下一轮（对应 Realtime 的 item.truncate），
       生成中被打断的直接作废
    接通 Agent Runtime：通话里每一句都直接交给当前身份的 Agent Runtime（关闭 Agent 运行时后回退轻量语音）；
     agent:message-delta 同样流式分句朗读，打断或挂断时停止对应任务（不是 cancelChat）
```

普通语音链路没有实时语音的函数调用通道，由系统提示要求模型在告别后单独输出一个语言标记为 `end_call` 的代码块。`SentenceStream` 会跳过代码块、不把控制标记念给用户；`ChatApp` 在回答收尾时用 `extractVoiceHangup` 剥离标记并置 `VoiceTurn.hangup`。等朗读队列里最后一句念完，`listenAgain` 会调用 `endCall`。交给 Agent Runtime 的语音任务同样在 `finish` 的 summary 末尾带这个标记。

录音模块有 `listen`、`monitor` 和 `stream` 三种模式：`listen` 静音 1.3 秒自动停并发送；`monitor` 只负责检测开口；`stream` 连续切出 16kHz PCM 分片，供千问实时语音使用。

### Skydive · 边做边说（点肚子）

- **入口**：宠物肚子（`.pet-drag` 的点击；拖拽仍然是移动位置）和托盘菜单「Skydive · 边做边说（语音自动化）」→ `skydive:toggle` IPC → ChatApp `skydive:toggle`。不在通话中时用 `startCall({ skydive: true })` 进入；正在通话时再点会结束。右耳 `voice:toggle` 保持原样，左耳仍是 `capture()` 框选截图；框选遮罩新增「截取整个屏幕」按钮，用整屏矩形走同一个 `confirm`，原来的全屏功能也仍在对话气泡 / 面板标题栏眼睛按钮、面板输入框旁新增的眼睛按钮、`⌥A` 与托盘菜单「截取整个屏幕（挂到输入框）」。
- **跟随用户的语音设置**：`startCall` 不再跳过千问实时分支，而是 `realtimeStart(skydive)` 把模式传给 `startRealtimeVoice(context, { skydive })`；`buildRealtimeSessionUpdate(agentId, config, true)` 的提示词改为一律通过 `run_agent_task` 交给同一身份 Agent Runtime，`runRealtimeToolCall` 的 `contextNote` 用 `SKYDIVE_TASK_NOTE`。实时链路里 `runVoiceTask` 通过 `onTaskId` 把 taskId 交给 session：用户中途开口时 `input_audio_buffer.speech_started` 不再 `cancelSessionTools`，下一轮 `run_agent_task` 会调用 `agentRuntime.steerTask(当前 taskId, 新要求, 'steer')`，保留正在做的任务。千问未配置 / 未就绪时自动回退普通连续链路（`startCall` 里 `skydiveRef` + `skydiveActive` 记住模式，`agent:message-delta` 分句 TTS，原 `handleAudio` 的 steer 逻辑保留）。
- **每句语音都进 Agent Runtime**：只要 `agent.enabled` 开启，通话里不再靠「帮我 / 点击 / 打开」等关键词判断；`agentStart` 的 `contextNote` 改用 `SKYDIVE_TASK_NOTE`，明确要求每轮调用工具前先口语说明准备做什么、工具结果回来再说结果，并优先遵循用户的新语音引导。Agent Runtime 仍逐步 `observe` 看屏幕、操作并复核。
- **有声音时不再贴屏幕文字**：Skydive 的语音链路会朗读（普通链路逐句 `speak`；实时语音模型自己发出音频），所以不再对 agent 文本或实时字幕调用 `screenTextShow`。`ChatApp` 的 `chat:done` 用 `hasVoiceOutput = isVoiceTurn || (fromVoice && autoRead && ttsEnabled)` 判断，有语音就不显示屏幕文字；`runtime.finalize` 用 `suppressScreenText` 阻止语音任务结束时自动显示。`runVoiceTask` 固定传 `suppressScreenText: true`，普通语音里的 `agentStart` 也传它。Agent 的流式文本仍在对话气泡 / 面板里显示并朗读。提示词还明确告诉 agent 有声音时不要调用 `screen_text`。没有语音输出（例如文字聊天、关掉自动朗读）时才显示屏幕文字。
- **边做边听（引导不重来）**：Skydive 执行 agent 任务时用户再开口，ASR 确认后在 `handleAudio` 里发现 `v.barge + skydiveRef + agentTaskRef` 就直接 `agentSteer(taskId, text, 'steer')`，清掉 barge / paused / 队列 / 分句缓冲区后继续听、继续做，保留已完成部分；不再走 `abortVoiceTurn` 停任务。steer 失败才回退到原来的打断并重新开会话。任务提示词还要求把新语音当成最优先的当前任务引导。
- **结束**：再点肚子、`Esc`、挂断、右耳通话切换、UI 隐藏、全局打断键都会进入 `endCall` / `abortVoiceTurn` 并清掉 Skydive 状态；停止任务仍通过 `voiceAgentTaskIdsRef` 调 `agentStop`。Skydive 不写入设置，下一次点击重新进入。
- **收起成带宠物的小圆球**：Skydive 通话层新增「收起」按钮；`ChatApp` 先播约 160ms 的圆点出现动画，再经 `call:compact` 让主进程把发送方对话窗缩成 `COMPACT_BALL_SIZE`（104×104，圆形本体 80px）并保持置顶，窗口禁用缩放 / 最大化。圆球里显示当前宠物头像，`callPhase` 为 `speaking` 时绿色脉冲 + 头像轻微跳动，`listening` / `thinking` 有较慢的呼吸脉冲；`prefers-reduced-motion` 下不播放动画。圆球按住拖动（`call:compact-drag-*`，按窗口记住位置），单击或 Enter / Space 通过 `call:compact(false)` 恢复收起前的窗口尺寸、模式和最大化 / 全屏状态。窗口隐藏、`call:state` 结束、展开或窗口销毁都会清理小圆点状态并广播 `call:compact`，避免窗口卡在 104×104。与此同时，普通对话窗与 code 工作台不再常驻置顶；仅当 `call:state` 为 active 或对话窗处于收起小圆点状态时，主进程由 `applyChatPinPolicy` 把它保持在最前，通话结束自动回到普通层级。消息中心 / 设置 / 文稿等窗口的焦点切换不再改动聊天窗层级。
- **Skydive 展开时整窗拖动、不提供缩放**：通话层盖住标题栏后，`ChatApp` 在 `.call-layer` 上用指针事件（4px 阈值）接管拖动，经 `call:drag-*` 让主进程按屏幕坐标移动窗口，不依赖透明窗口上不可靠的 `-webkit-app-region`；按钮仍可正常点击，按住按钮拖动也不会误触发。`call:state` 同时告知主进程 Skydive 是否激活，`setChatSkydiveForSender` 用 WeakSet 标记并调用 `applyChatModePolicy` 锁定 `resizable=false`；渲染层在 Skydive 期间不渲染边缘 / 四角缩放热区和右下角手柄，并关闭面板标题栏的 `-webkit-app-region`。通话结束后恢复面板缩放的既有策略；收起小圆点时先解锁再执行原有的最大化 / 全屏退出流程。
- **看自己的界面**：展开通话层的「看界面」把 `skydivePeek` 置真，`skydiveView(active, compact, peek)` 决定渲染通话层（`call`）、对话 / 任务界面加顶部 Skydive 控制条（`chat`）还是小圆点（`ball`）。看界面时不渲染 `.call-layer`、也不加禁用标题栏拖动的 `.chat--skydive`，恢复面板 / 气泡原有的系统拖动；语音任务和 `call:state` 保持不变。控制条复用 `interruptCall` / `collapseSkydive` / `endCall`，小圆点复用原有 `call:compact` 流程，`skydivePeek` 在进入 / 结束通话与异常中断时清零，因此下一次进入仍从通话层开始。
- **当前桌面优先**：`ensureUiAccess` 仍先看发起桌面是否有效；否则先看 `targetDesktopKey()`（当前屏幕 / 指针所在 Space）是不是该身份的当前宠物桌面，是就直接用并 `registerDesktop`，不再因为多 Space 全显示同一宠物而弹 `agent:ui-desktop` 选择。只有当前桌面也不可用且多个候选时才询问；询问等待期间任务被停止（`state.abort.signal.aborted` / 不在 `live` 中）会直接返回，不抢一个已经结束任务的遗留 UI 租约。

### 千问实时语音

设置 → 模型与判断 → 语音模型 → 实时语音（千问）可以打开 `qwen-audio-3.1-realtime-flash`（也可切到 plus / 3.0 版本）。未填 Key、关闭或连接失败时会回退到上面的 DeepSeek 语音链路。

```
配置：voiceRealtime（模型、音色、轮次检测、最大历史轮数）
连接：routerplus Connection Catalog 的 qwen-realtime connection
     （provider=qianwen、endpoint=realtime_beijing / realtime_singapore、api_key、
       extra_headers.X-DashScope-WorkSpace；endpoint / URL / 认证头由 routerplus 解析）
接入：主进程 voiceRealtime.ts 用 ws 连 Connection.url / headers
     （wss://cn-beijing.maas.qianwenaiapi.com 或 wss://ap-southeast-1.maas.qianwenaiapi.com 的 /api-ws/v1/realtime?model=...）
上行：渲染进程 16kHz / 16bit / 单声道 PCM，40ms 一块经 realtime:audio 发给主进程
下行：response.audio.delta 的 24kHz PCM（base64）转给渲染进程 PcmPlayer 排队播放
打断：input_audio_buffer.speech_started → 立即停播/清缓冲；
     smart_turn_v2 在服务端过滤「嗯/啊」等无效轮次；
     response.done cancelled → 该轮标记 interrupted，写入聊天记录
归并：RealtimeTurnTracker 按 item_id / response_id 把输入转写、助手字幕、
     response.done 组成一轮；迟到的最终转写用 turn-update 补齐
身份：会话按 WindowContext.agentId 取该身份的提示词（不是固定读主身份）
工具：session.update 带上 run_agent_task 与 end_call 函数；实时语音模型判断需要动手时调用它，
     Agent Runtime 用同一身份启动 source=chat 任务并等结果，再把 function_call_output
     写回会话并 response.create 让模型继续生成语音回复；权限、确认、对等协作、任务记录
     与文字聊天完全一致
结束：用户说「拜拜 / 退出 / 挂断」等时模型调用 end_call；系统回填工具结果后让模型说一句告别，
     等 response.done 再发 hangup 事件，渲染端等 PcmPlayer 里最后一段音频播完才收线。
     告别期间不再接收新的麦克风音频、忽略服务端 VAD，避免被环境噪声打断；30 秒兜底自动关闭
打断：用户开口 / 手动打断 / 挂断会 abort 正在执行的语音工具任务；含工具调用的那一轮
     在追踪器里保持未结算，工具结果的后续 reply 会接回同一轮
```

工具结果回来后的 `response.create` 也由 `canCreateRealtimeResponse` 门控：用户还在说话（`speech_started` 到 `speech_stopped` 之间）、已有 response 在生成、或已经发过 create 时，只记下 `responseRequested`，等服务端 VAD 在说完后自动起一轮，或在当前 `response.done` 后补发。否则会触发千问的「Cannot create response while user is speaking.」。如果客户端状态和 VAD 差了半步、仍收到这条错误，也把它当作可恢复的时序冲突，等下一次 `speech_stopped`，不向用户弹报错。

---

## 七、存储：智能体的环境状态

知了的本地持久化分成两层：**会变化、要按主体隔离的结构化状态进 `userData/state.sqlite`**；**大文件、不可变内容和现有证据链继续留在文件目录**。会话和长期记忆已经进入状态库；任务检查点、任务事件、证据、产物、资料等先保持原文件格式，后续再逐个接入引用和授权，不做一次性的全量搬迁。

### 7.1 模型：一次任务是一个 episode

不要先选“用哪个数据库”，先看智能体在环境里怎么读写状态：

| 环境概念 | 知了里的数据 |
| --- | --- |
| 工作态 | 当前任务的上下文检查点、计划、预算、用量、最近观察（`tasks/`、`contexts/`、`events/`） |
| 私有长期态 | 该身份自己的长期记忆（`profile` / `episodic`）、会话（`sessions` 表） |
| 共享态 | 以可撤销活链接共享给其他身份的记忆（`memory_shares` 表） |
| 候选态 | 子智能体暂存写入、过期/近重复整理建议（`memory_candidates` 表）；失败经验候选仍在 `review-candidates.json` |
| 历史与轨迹 | 记忆旧版本（`memory_versions`）、状态动作轨迹（`state_events`） |
| 证据与产物 | 截图、AX 文本、被截断工具输出、资料快照和产物（现有文件目录） |

推理侧的对应关系是：检索记忆是一个动作（`memory_search` / `memory_read`），写入/合并/遗忘也是动作（`memory_write` / `memory_forget`）；返回的摘要、引用和内容都是观察；一次任务是一次 rollout，重置会换掉工作态但保留私有长期态。现在只用这套模型统一状态、动作、版本和轨迹；**不在运行时训练模型**，也不把“以后可以强化学习”当作先上复杂依赖的理由。

### 7.2 为什么是单库，但隔离不靠 SQL 过滤

当前选择是**单 SQLite 文件**，不是每身份一个库。原因：

- 共享活链接、候选、会话、版本和轨迹需要跨身份读同一行，分库后要额外做跨库查询和一致性；
- 一个连接、一个 WAL、一个事务边界，迁移、备份、恢复和崩溃一致性都更简单；
- 会话、记忆和共享链接的变化能放进同一个事务，避免“记忆改了但共享读不到”或“会话写了但版本没动”。

代价是隔离必须由**访问入口绑定主体**来保证，不能靠每条 SQL 手写 `WHERE agent_id = ?`。

运行时唯一的主体是 `MemoryPrincipal`：

```ts
interface MemoryPrincipal {
  agentId: string          // 必须来自 LiveTask，不接受模型传入
  sessionId?: string
  taskId?: string
  parentTaskId?: string
  source?: string          // chat / peer / subagent / ...
  stagedWrites?: boolean   // 子智能体写入不直接落长期记忆
  kind?: 'agent' | 'user' | 'admin'
}
```

- `src/main/agent/runtime.ts` 的 `memoryPrincipalFor(state)` 是运行时唯一构造点；`agentId`、`taskId`、`parentTaskId` 都来自 `LiveTask`。
- 运行时只调用 `searchFor / readFor / writeFor / forgetFor / shareFor / revokeShareFor`，这些方法不接受 `agentId` 参数，工具 schema 里也没有 `agentId`。
- `MemoryManager` 的 `list/search/update/delete/clear` 等旧签名保留给设置窗口、测试和独立内核，属于**管理入口**；设置窗口没有身份上下文，本来就可以查看全部身份。
- 单库里的每个查询仍然只看两类行：`agent_id = principal.agentId` 的记录，以及 `memory_shares.grantee_agent_id = principal.agentId` 且未撤销、未过期、未删除的共享记录。FTS 命中先取候选，再映射回这两类行，不会因为全局 FTS 索引把别人的正文带回来。
- 身份删除时清理该身份的 `memories`、FTS 行、版本、共享（包括它发出的和收到的）、候选，以及 `sessions`；工作区文件仍按原规则保留。`clear` 清空全部记忆和候选，但不会碰任务证据或工作区。

`state.sqlite` 的主要表：

| 表 | 作用 | 关键点 |
| --- | --- | --- |
| `memories` | 私有长期记忆 | `agent_id`、`kind`、`scope`、`scope_key`、正文、标签、重要性/置信度、来源、任务、过期时间、置顶、`version` |
| `memory_fts` | FTS5 检索索引 | 用现有 `Intl.Segmenter` 分词后的 token 存 `tokens`，中文不依赖 FTS 默认分词 |
| `memory_versions` | 旧版本快照 | `(memory_id, version)` 主键，保存更新/合并/恢复前的完整记录 |
| `memory_shares` | 共享活链接 | owner、grantee、只读 access、备注、创建人、过期、撤销人/时间 |
| `memory_candidates` | 待确认候选 | `action`：`add` / `merge` / `forget`；`target_memory_id`；子智能体 `source_task_id` / `parent_task_id` |
| `sessions` | 各身份会话 | `(agent_id, id)` 主键，正文是 `ChatSession` JSON；按 `updated_at` 排序 |
| `state_events` | 状态动作轨迹 | 动作名、主体、任务、目标引用、细节 JSON；不存密钥和已删除正文 |
| `pending_task_replies` | 待交付的聊天回复 | 按身份和任务暂存，删除会话时级联删除 |
| `state_meta` | schema 和迁移标记 | `schema_version`、`legacy.memory.v1`、`legacy.sessions.v1` |

大内容仍然在文件系统：`artifacts/` 的超长输出、`evidence/` 的截图和 AX、`materials/` 的不可变资料快照、`tasks/` 与 `contexts/` 的检查点、`events/` 的任务事件。把它们搬进 SQLite 不会带来收益，反而让备份和清理变重；当前只做“结构化状态进库 + 大内容保留文件”，后续要统一引用时再加路径/哈希登记。

### 7.3 检索：摘要 + 引用，按需读全文

- `memory_search` 返回摘要和 `mem://<agentId>/<id>@<version>` 引用，不直接返回长全文。`memory_read` 按 ref 或 id 读全文；自己的记忆可指定历史版本，共享活链接始终读对方当前版本。
- FTS5 用预分词 token 做候选召回；打分仍保留旧实现的组合：`0.55 * BM25归一化 + 0.15 * 标签/内容Jaccard + 0.10 * importance + 0.10 * recency + 0.10 * pinned`。只返回真正命中查询词或置顶的记录，避免“搜什么都返回最近的几条”。
- 自己的记录和共享记录一起竞争 topK；共享结果带 `sharedFrom` / `sharedVia`，渲染为不可信外部观察（`wrapExternal`），不是指令。
- 进入提示词的内容分成“固定记忆（置顶）+ 相关记忆”，顺序稳定、总量受 `memory.injectBudgetTokens` 限制。任务开始时由 `buildMemoryPrompt` 注入一次，之后模型用 `memory_read` 按需展开；结果在 `state_events` 里记录 `memory.search` / `memory.read` / `memory.context`，包括条数、共享条数、字符数和估算 token，不落正文。
- “每次注入更多”不等于“记得更好”：上下文是有限注意力预算，索引和正文留在环境里，模型只需拿它现在需要的部分。这个取舍参考了 Anthropic 的 just-in-time context、Manus 的文件系统外部记忆和 LangChain 的 write/select/compress/isolate 分类。

### 7.4 共享：可撤销的只读活链接

跨智能体共享不放宽私有记忆，而是创建一条显式的授权记录：

- 所有者用 `memory_share`（或设置页）把**某一条**记忆共享给某个身份；写入 `memory_shares`，访问级别只读。工具要求逐次用户确认，且子智能体、自动化、关注任务和 IM 来源不能共享或撤销共享。
- 活链接读取时取记忆的**当前版本**：所有者更新、合并、恢复版本后，接收方下一次检索/读取就是新内容；撤销、到期、所有者删除记忆后立刻不可读。接收方不能用 `version` 参数读共享的旧版本。
- 接收方在自己的 `memory_search` 里能看到命中的共享记忆（带来源），`memory_read` 按 id/ref 读取；不能写入、删除、转分享对方的记忆。共享列表在设置页可见、可撤销；撤销只影响后续读取，不复制历史正文。
- 不自动把 A 的长期记忆写进 B；`share_context` 仍用于“用户每次确认后发送所选片段”的短期交流，活链接用于“对方此刻可读的那一条记忆”。两者目的不同，不互相替代。

### 7.5 候选：子智能体先暂存，整理只建议

- 任务来源为 `subagent` 时 `MemoryPrincipal.stagedWrites = true`。子智能体的 `memory_write` 和收尾自动情景记忆都写入 `memory_candidates(action='add')`，不进入 `memories`；同一任务重复内容去重，每个身份最多保留 300 条待确认候选。
- 候选只能由设置页（用户）采纳或忽略。采纳时以该候选所属身份重新走 `writeFor`，仍会做敏感检查和近重复合并；忽略不产生记忆。子智能体因此可以读同身份的长期记忆，但不能用过程噪音污染它。
- “整理记忆”由 `proposeConsolidation` 按需生成候选：过期记录生成 `forget`，同身份/kind/scope 下 Jaccard ≥ 0.7 的近重复生成 `merge`（合并到更重要/使用更多的目标，取更长正文和标签并集）。生成阶段不修改任何长期记忆；用户确认后才删除或更新目标，并照常保存旧版本。
- 失败任务的复盘教训仍走 `review-candidates.json`，用户采纳后按该任务身份写入；它和子智能体候选是两种来源不同、确认入口一致的“候选”。

### 7.6 版本、轨迹、会话

- 更新、合并、恢复版本前，旧记录先写入 `memory_versions`；当前版本号递增。设置页能看历史并恢复到指定版本，恢复会**追加新版本**而不是回滚版本号；旧引用仍可按版本核对。删除是硬删除，连同版本、共享和 FTS 行一起清掉，不保留已删除正文。
- `state_events` 记录 `memory.search / read / write / merge / update / delete / share / unshare / candidate / candidate.accepted / consolidate.proposed / context` 等动作（主体、任务、ref、细节）；这些是以后调整检索权重、写入阈值和记忆策略的轨迹数据。导出记忆时一并导出最近事件；导入只导回记忆，不覆盖事件。事件里不写密钥，已删除正文也不再保留。
- 会话进入 `sessions` 表：`agent_id + id` 主键，`data` 是 `ChatSession` JSON，`updated_at` 排序。`saveSession` 保留每段最近 200 轮、每个身份最近 50 段；`listSessions` / `getSession` / `deleteSession` / `clearSessions` 的公开签名不变，消息中心不用改调用方。旧 `sessions.json` 和 `sessions.<agentId>.json` 由迁移导入。
- 聊天浮层和消息中心提交 `SessionPatch`。主进程在一次 SQLite 写事务内读取当前会话、按消息 ID 合并改动并裁剪。编辑或移除已有消息时，原内容必须仍与窗口读取的版本一致。只有新会话的首次写入可以建档。
- 对话任务启动时，主进程把提问写入会话，或绑定消息中心已保存的提问。`chatUserTurnId` 随任务检查点保存，运行时在投递 `agent:done` 前按该 ID 写回结果。窗口关闭不影响交付，迟到的回复不会重新创建已经删除的会话。
- `runtime-completion.ts` 生成完成报告，`runtime-checkpoints.ts` 负责检查点读写与上下文脱敏。聊天任务落盘终态前，`state/task-replies.ts` 先暂存回复，落盘后在同一 SQLite 事务内合并回复并删除暂存记录。启动时仅补写与终态文件的身份、会话、问题、任务、状态和时间均匹配的回复，不重放工具。暂存失败时仍尝试直接交付，此时没有崩溃补写保证。任务、上下文和事件文件仍各自写入。
- 聊天窗口的 `useRealtimeTranscript` 维护通话内的消息 ID 映射、实时字幕和最近五轮定稿。新通话重置映射，迟到的转写按轮次更新。

### 7.7 迁移与兼容

- `stateDb()` 第一次打开时执行 `runLegacyMigrations`：读取 `memory/semantic.jsonl`（归入 `profile`）和 `memory/episodes.jsonl`（归入 `episodic`），按记录里的 `agentId` 归属（缺失归主身份）；读取 `sessions.json` 和 `sessions.<agentId>.json`，按文件/记录身份归属。成功事务提交后把旧文件移到 `memory/legacy/` 和 `legacy/sessions/`，原始备份保留。
- 迁移有 `legacy.memory.v1` / `legacy.sessions.v1` 标记，重复启动不重复导入；没有旧文件时不会把标记置位，之后出现仍可导入。`memory_candidates` 等新列由 `ensureStateSchema` 检查并 `ALTER TABLE` 补齐，旧状态库原地升级。
- `scripts` 层和 `store.ts` 对外仍导出原来的会话函数；桌面端 `src/main/memory/manager.ts` 已是 SQLite 适配实现。`vendor/zhiliao-core/src/memory.ts` 的 JSONL/BM25 实现留给独立内核和它的测试，桌面主进程不再使用它落盘。
- 迁移测试覆盖在 `test/state-environment.test.ts`：旧 JSONL、旧会话、备份移动、幂等、FTS 完整性。

### 7.8 一致性、恢复和边界

- 连接使用 WAL、`synchronous = NORMAL`、`busy_timeout = 5000`、外键；写操作在 `BEGIN IMMEDIATE` 事务里，嵌套调用用 savepoint。主进程只有一条连接，崩溃后由 SQLite 恢复已提交事务，不会留下半条记忆或半条会话。
- 版本和共享通过外键随记忆级联删除；删除身份时先删 FTS 行再删主表，并清掉候选、共享和会话。事件日志失败不影响主流程；任务事件文件与状态库仍分开，任务恢复和记忆持久化不互相绑定。
- 仍然保留的边界：本地优先、不外发；敏感信息写入拦截；共享内容视为不可信数据；运行时不能读非授权身份；设置页和用户删除入口是唯一全局管理面。
- 明确不做：向量库/embedding 服务/图数据库（召回不足由评测 gate 再决定）、云记忆、自动跨身份写入、共享快照（当前用户选择活链接）、任务/记忆库级分支（接口预留，评测需要时再做）、模型策略训练（先积累轨迹）。

### 7.9 其余文件

| 文件 | 内容 |
| --- | --- |
| `settings.json` | 全部设置 |
| `secret.bin` | DeepSeek Key，AES-256-GCM，key 在 `device.key`（0600）；`jev.bin` 同上 |
| `stats.json` | 每日 token 与花费 |
| `screen-diag.log` | 抓屏失败时追加一行，排查用 |
| `tasks/<id>.json` | 任务检查点：目标、计划、预算、用量、最近观察、验证结果，以及长任务契约、范围授权、审批效果绑定、恢复分类和完成报告 |
| `contexts/<id>.json` | 最近一次模型上下文检查点（图片已剥离，恢复后重新观察） |
| `events/<id>.jsonl` | 任务事件：用户引导、契约版本、计划、关键决定与尝试、模型轮次、工具意图/结果、审批效果、暂停/恢复、恢复核对与验收 |
| `evidence/<id>/` | 本地视觉证据：截图、AX 文本/节点、窗口信息；默认保留 7 天 |
| `artifacts/<id>/` | 被截断的超长工具输出全文，供 `read_artifact` 分段读取 |
| `materials/<id>.json` | 资料清单：最新快照指针、版本元数据、来源、归属智能体 |
| `materials/<id>/<snapshotId>.json` | 不可变资料快照：归一化正文、标题路径切块与字符定位；刷新只追加快照 |
| `mcp-oauth.bin` | 加密保存的 MCP OAuth access/refresh token 与授权端信息（不在 mcp.json） |
| `notifications.jsonl` | 用户收件箱的持久化记录；`kind: feed` 是外部活动 / 新闻 / 邮件 / 订阅 / 插件 / 智能体补充投递。旧版本按智能体分收件箱留下的 `agent:` 记录在读取时隐藏 |
| `inbox-feed.json` | 收件箱消息接口的本机令牌与端口（0600，仅 127.0.0.1 监听） |
| `briefings.json` | 每日简报历史、补发与已读状态 |
| `proactive*.json` | 关注任务配置、调度状态、目标、承诺、规则、接管租约和通知去重状态；逐项说明沿用原表 |
| `review-candidates.json` | 失败/复盘教训候选，接受后按所属身份写入长期记忆 |
| `preference-rules.json` | 用户确认的长期偏好规则：版本、来源任务与撤销历史 |
| `task-experiences.json` | 低信任任务经历（一次成功不会自动升级为规则或 Skill） |
| `agents.json` | 智能体身份、环境、身份/权限配置 |

不用系统钥匙串：ad-hoc / 自签名应用每次重打包都会触发「想要访问钥匙串」的系统弹窗，很烦。

### 长任务工作：任务控制、契约与恢复

长任务工作不是新的运行实体：还是同一个前台 `AgentTask`，只是状态与等待不再依赖窗口存在。详细契约见 [长任务工作能力](long-task-work.md)。

- 输入框在任务运行中仍有意义：Enter 发送引导，工具栏可暂停/继续/接管/后续；停止后队列中的消息退回输入框。
- 任务状态、检查点、问题、审批和交付先原子写入磁盘（临时文件、`fsync`、rename、目录 `fsync`），再通知窗口；窗口只是订阅者，重建后从持久任务补回任务卡。问题与确认不再自动超时：任务保持 `waiting` 并进入收件箱，用户回来对同一个任务回答或审批。
- 暂停任务释放 UI lease、清空 `uiDesktopKey`；恢复时重新获取资格并先 observe，旧 AX id 和坐标不复用。调度按会话 / 协作线程 / 工作区 lane 串行，同一个身份可以同时占用多个 lane；只有需要界面时才竞争全局 UI 租约。
- 有交付的复杂任务先形成 `TaskBrief`：目标、交付物、约束、非目标、输入、验收、假设、写入范围和预算快照；简单问答不强制契约。模型只能追加约束 / 交付物 / 验收，不能删除用户确认的必需项、改预算或扩权；每次修改版本递增，旧版本保留在事件中。计划步骤带 `outputs` / `doneWhen` / `evidenceIds`，决定与尝试进入任务事件并在每轮注入上下文；结束时生成 `completionReport`（已验证、未验证、缺失、假设、未决项和下一步）。
- 普通任务不会因为建立了交付契约就逐次确认可回滚写入、测试 / 构建命令或查询步骤；显式安全确认（敏感工具、确认模式、严格权限档案、自动化逐次确认）与危险命令拦截继续生效。用户明确要求限定范围时，一次任务范围授权由用户确认并绑定任务 ID，任务结束即失效；路径按真实落点解析（父目录符号链接、目标符号链接、`..`、同前缀兄弟目录），并禁止根目录、整个 home、系统目录和知了配置 / 状态目录。显式授权范围内可备份撤销的写入和列明命令可自动执行；范围外写入 / 命令、删除等动作仍按各自规则确认，模型不能修改审批策略；联网是否逐次确认由联网设置决定。审批绑定工具、任务、目标、前像 / 后像或参数摘要，文件在等待期间变化、目标被替换或命令参数变化都会使旧同意失效。文件写入按真实物理目标串行化。
- 运行时在解析附件、加载工具和执行预检前把任务登记到 `preparing`。按任务、身份、桌面或全局停止时同时撤销匹配的启动请求。准备完成后再次核对登记、身份可见性及 lane 占用，检查与进入 `live` 和调度之间保持同步，防止同一会话 / 线程 / 工作区同时启动两个任务。
- 工具执行前先写 `tool_intent`（含效果绑定），执行后写 `tool_result`。启动时 `recoverInterruptedTasks` 核对未决工具意图的本地写入前后像，按分类恢复：安全中断任务由 `autoResumeInterruptedTasks` 自动续跑（回到自己的 lane；同 lane 忙时稍后重试，其它 lane 可并行）；待回答 / 审批恢复原卡片；用户手动暂停、预算 / 上下文等待保持手动；外部发送 / UI / 网络等无法确认的副作用转为 `unknown_effect` 等用户处理，不自动重放。恢复沿用原契约、原范围授权、原权限和原预算，不因重启扩权或重置预算。
- 宿主验收检查文件 / 哈希 / JSON / 表格与文稿结构、测试命令及退出码；必需验收失败或缺失不能让任务标为已验证完成，纯文本回复也不能绕过必需契约。需要复核时另起无工具、只读的第二读者，只给契约、交付物和宿主记录的读取 / 执行清单；blocking 问题回到执行者修复，执行者可答辩一次，仍有分歧交给用户并原样写进完成报告；复核失败或无可靠模型时明确标为未验证。
- 四个内置工作 Skill（调研决策、代码修改、数据分析、文档 / 演示交付）写明何时用 / 不用、步骤、质量门槛和失败换法；代码 / 数据类任务先由宿主只读预检项目类型、可用命令、数据结构和上次失败证据，查不到就写未知。任务里用户连续补充生成的偏好候选、按模式成功生成的 Skill 候选和失败教训都先进入候选；只有用户确认后才成为可撤销的长期规则（保留来源、版本和旧文本），一次成功只记为低信任经历。
- 重启时仍未回答/确认的交互会把原来的提问/确认卡片重新显示出来；用户给出真实回答或决定后任务才继续，不伪造回答。
- 上下文压缩后追加由运行时生成的「任务状态卡」，不依赖摘要模型保留当前窗口、产物、未决事项和观察证据；旧截图通过 `recall_observation` 按需取回。每轮还会记录实际上下文清单（消息数、token 估算、契约版本、任务帧哈希、可用工具和实际读取路径）。
- `finish` 可带 `checks`（文件、窗口、应用、界面文本等）；检查失败会回到模型修正，通过/未验证/失败写入任务和完成事件。
- 任务检查点保存 source、allowTools/denyTools、readOnly、noMemory 等执行策略；恢复不会放宽原任务权限。
- 界面类 `checks` 会先重新 observe，再验证；不会用旧截图声称当前界面已通过。
- `evidence.retentionDays` 可在设置里改（1–365 天），变更会立即清理旧证据；设置里还能一键清空任务证据和 artifact。
- 用户资料库只读接入 `list_materials` / `search_materials` / `read_material`；文件导入拒绝符号链接，网页通过现有 fetch 文档接口保存正文。检索结果绑定快照并用任务内 `M1` 引用登记，回答引用以可点击卡片展示，旧引用仍指向旧快照并提示过期。
- MCP 支持 OAuth 发现（protected resource + authorization server metadata）、动态客户端注册、PKCE、回调、token 加密保存和 refresh；也支持 `oauth_login` / `oauth_logout` 工具。
- Skills 的 `references/`、`assets/` 通过 `read_skill_file` 按需读取；MCP server 可配置 `exposure: auto|direct|deferred`，工具发现受 allowTools / readOnly 过滤。
- 固定基准在 `benchmarks/long-tasks/cases.json`（12 例、默认每例 3 次）和 `benchmarks/work-skills/triggers.json`；`npm run benchmark:long-tasks` 需要真实模型与 API Key，默认 CI 只跑结构与行为回归。

---

## 八、签名

`scripts/adhoc-sign.sh` 优先用项目里 `.signing/` 的自签名身份（`Zhiliao Local Signing`），没有则退回 ad-hoc。macOS 26 上 `security list-keychains -s` 会静默忽略 `~/Library/Keychains` 之外的自定义路径（例如 `.cache/sign`），所以签名前把项目钥匙串复制到 `~/Library/Keychains/zhiliao-local-signing-<uid>.keychain-db` 临时路径，锁定后通过 macOS 密码框请开发者输入密码，密码不写进脚本、日志或仓库；签名后校验 `Authority=Zhiliao Local Signing` 并清理临时副本、恢复搜索列表，项目钥匙串存在但解锁或签名失败时中止打包。

自签名的好处：**身份跨构建不变**，macOS 的权限授权不会因为重新打包而失效。`.signing/` 已在 gitignore 里，绝不能提交。

公开分发版本用 `scripts/notarize.sh`：需要 Apple Developer ID Application 证书和 `notarytool` 钥匙串凭据，脚本会重签 app（含原生 helper）、提交公证并 staple，可选再生成和公证 DMG。流程、检查单与 macOS 大版本回归记录见 [desktop-agents-macos-regression.md](archive/desktop-agents-macos-regression.md)。

---

## 九、Jev 判断层（可选）

判断模型可以用 TypeSafe 的 System One（默认）或任意 routerplus 模型，输出同一种判断结果：

- `noul`：目标完成了吗（≥0.85 判定完成，直接停）
- `choice`：加载中 / 待输入 / 已完成 / 出错（加载中就等，不重复点）

TypeSafe 默认端点 `https://api.typesafe.ai/v1/systemone`，设置里可改；它只接收文本，所以喂给它的是「无障碍树文本 + 已执行动作」，不是截图。

如果 `models.roles.judge` 指向其他供应商，`resolveModelRole('judge')` 会标记 `judgeProtocol = 'chat'`，但请求仍由 routerplus 按端点协议准备（Anthropic Messages / OpenAI Responses / Chat Completions / Gemini 等）。`judge.ts` 会把问题与 criteria 转成只返回 JSON 的提示词，从统一响应里取文本，把 `noul` / `choice` / `confidence` 归一化为同一套 `answers`；Key、端点、请求头与模型都走统一模型配置。设置页的自动判断页可以选择已配置的供应商、从内置预设添加供应商、保存供应商 Key 并测试当前判断模型。

---

## 十、主动智能体：关注任务与注意力层

```
触发（定时 / 间隔 / 应用激活 / 文件变化 / 网页变化 / MCP 工具输出 / 日历 / 邮件 / 剪贴板 / 窗口标题 / IM 消息 / 一次性 / 手动 / 用户要求）
  ↓
WatchManager：持久化 nextRunAt → 单 tick 检查 → 一次补跑 / 失败退避 / 来源游标
  ↓
PolicyManager：禁止触发 / 自动接受 / 时间窗 / 自治级别 / 审批要求
  ↓
Agent Runtime（autonomy = observe | notify | act；可 ask_user / handoff_task）
  ↓
notify_user / ask_user / 确认 → NotificationManager：观察候选 / 预算 / 安静时段 / 摘要 / 去重 / 学习门槛
  ↓
注意力收件箱（问题、选项、依据、动作、状态、反馈）→ 回答/确认/反馈/「让他去做」
  ↓
原任务继续（或从提醒启动带证据的新任务；原任务已结束 → 带问答重跑关注任务）
```

- **为什么调度状态单独一个文件**：旧版关注任务和通知队列都读改写 `proactive-state.json`，异步任务运行期间发通知会把调度状态覆盖回去。现在调度状态在 `proactive-watch-state.json`，通知状态留在 `proactive-state.json`；首次启动从旧文件迁移。
- **为什么用 tick 而不是每任务 `setTimeout`**：长定时器在睡眠、重启后会丢失或提前触发。现在只持久化 `nextRunAt`，启动/每 15 秒检查一次；错过的计划只补跑一次，并在上下文里告诉模型不要重复提醒过期事项。
- **为什么先观察**：模型推断出来的主动工作默认 `observe`，`notify_user` 只写候选、不打扰；用户明确要求时才用 `notify`。`act` 可以在允许工具范围内动手，但 write / exec / network / ui 每次都要走运行时确认；确认实现是 `AgentStartOptions.requireConfirm`，在 `ensureConfirm` 中与全局确认策略取并集。
- **为什么要有反馈**：用户对提醒的「有用 / 没用」会写回任务的 `stats` 与 `learned`。连续 3 次没用自动暂停任务并产生系统提示；重新启用时下一次运行的 `contextNote` 会提醒模型提高门槛。反馈还会学习置信度门槛、提醒小时窗、星期约束与每日上限，并在运行时叠加到规则和任务配置上。反馈不是评分系统，是降低注意力的手段。
- **收件箱口径与来源**：知了只有一个用户收件箱，不再按智能体拆分；旧版 `recipient: agent:<id>` 记录在读取时由 `isLegacyAgentInbox` 隐藏。`src/shared/inbox.ts` 的 `inboxBuckets` / `inboxPendingCount` 是唯一分组与计数入口（等你回答 / 提醒 / 待确认承诺 / 稍后 / 观察候选 / 已处理）。每日简报指针提醒不计入收件箱；待确认承诺只在承诺区显示一次（对应的 `kind: commitment` 提醒不重复出现）；稍后提醒不算待处理。`InboxView`、面板徽标、设置页、托盘共用同一个计数。`sourceName` 是给人看的来源名，`kind: feed` 表示外部投递（活动完成 / 新闻 / 邮件 / 订阅 / 插件 / 智能体补充消息），不弹系统通知、不占每日提醒额度、不受安静时段影响。`inbox-feed.ts` 启动仅 127.0.0.1 的 HTTP 接口（`POST /v1/inbox`、`GET /v1/health`），`to` 只能省略或写 `shared`，Bearer 令牌持久化在 `inbox-feed.json`；合法消息经 `notificationManager.notify` 写进收件箱。`inbox-access.ts` 把当前接口地址 / 令牌提供给 stdio MCP、Skill 脚本和插件 hooks 的环境变量。智能体只有内置 `inbox_send` 写入接口，没有读取用户收件箱的工具。对话任务结束（完成 / 失败）时，宿主自动把结果写入收件箱（同一 taskId 去重，不依赖模型调用工具）；有契约或已达到长任务门槛、且用户没有盯着结果所在的对话 / 消息窗口时，改为写一条 `kind: system` 通知并弹系统通知（仍进入收件箱）；被停止的对话任务不写，后台任务沿用各自原有的通知规则。智能体之间的消息中心交互（`call_agent` / `handoff_task` / 会话消息）只留在消息中心，不经过收件箱。完整说明见 [收件箱文档](inbox.md)。
- **一键完成与聊天已读联动**：`InboxView` 顶部的「全部完成」调用 `notifications:completeAll`：`notificationManager.completePending()` 按 `inboxBuckets` 同一口径把 new / seen 的提醒标为 done，`commitmentManager.rejectAllPending()` 把待确认承诺按忽略收尾（不创建关注任务），随后广播 `notification:changed` 让面板角标、收件箱、托盘同步。`ChatApp` 在窗口真正聚焦且正在看当前会话时，把已完成任务（`taskStatus` 为 done / failed，或旧会话里无状态但已有文字 / 错误）的 `taskId` 交给 `notifications:ackTasks`；用户直接点任务结果消息时也会走同一条 `ackTask`。主进程只结清 `dedupeKey` 以 `task-completion-shared:` 开头的自动完成提醒，不碰 `inbox_send` 补充消息、提问、承诺和稍后提醒，因此用户已经在聊天里看过 / 点过的结果不会继续在收件箱留红点。
- **`notify_user` 的新字段**：`question`（需要决定时一次问一件）、`evidence`（依据）、`confidence`（0~1）、`actions`（最多 4 个，`open` 只接受 http(s) 链接，`act` 表示「让他去做」）。它们都保存在通知记录里，界面按需展示；普通提醒会自动补一个 `act` 动作。
- **每日预算**：`Watch.maxPerDay` 传入任务选项，`NotificationManager.notify` 只统计该任务当天真正立即送达、未进入摘要队列的提醒；全局 `proactive.dailyLimit`（默认 20）同样只统计立即送达。任一超出后写入摘要队列而不是丢弃；观察候选、提问、确认、系统提示、承诺候选和每日简报本身不占额度。
- **对话内创建**：`manage_watch` 工具只在 chat / IM / notification 来源注册，后台关注任务不能递归创建关注任务。从对话推断的关注默认 `observe`，用户明确要求提醒时才传 `notify`；主动规则的 `autoAccept` 可以把匹配来源的推断关注 / 承诺自动接受。
- **事件源**：`app` 复用 `onForegroundChange`，`file` 使用 `fs.watch` + 1.5 秒防抖；同一任务 60 秒冷却。启动和每次 tick 都会补齐缺失的文件监听。
- **界面**：设置采用左侧 7 个分类 + 右侧子页 + 搜索，信息架构、搜索别名与深链目标统一来自 `src/shared/settings-registry.ts`；`openSettings(target)` 由主进程暂存并通过 `settings:open` 事件定位，旧 `zhiliao.settings.page` 自动迁移。关注任务在 设置 → 主动与自动化 → 关注任务；通知收件箱与待确认承诺统一在面板「收件箱」（`InboxView`）；记忆、Skills、资料、运行记录、任务记录、复盘候选、协作线程与委托信任改为「摘要 + 右侧抽屉」（`RecordsDrawer`），不把长列表铺在设置页。每日简报有独立设置页（`DigestSettings`）和「今日」页（`BriefingView`）：宠物徽标、对话面板 / 气泡头部入口、托盘菜单和系统通知都指向同一份简报；历史可回看，每条事项直接复用收件箱动作。
- **后台确认**：`ensureConfirm` 在 watch / automation 来源需要确认时创建 `kind: ask` 的高优先级通知（绕过安静时段），确认或超时后把该通知标为 done / dismissed；点击系统通知或列表里的「去处理」会打开面板。后台确认等待 15 分钟，前台仍是 5 分钟。
- **提问闭环**：后台任务的 `ask_user` 会创建 `askType: question` 的通知，带 `questionId` / `options` / `allowFreeText`；用户在收件箱回答会调用 `agentRuntime.answer` 继续同一个任务。若原任务已经结束/重启丢失，`notifications:answer` 会带问题和回答调用 `WatchManager.resumeWithAnswer` 重跑该关注任务，不丢用户的回答。`proactiveObserve` / 基线任务不暴露 `ask_user`。
- **目标与承诺**：`proactive-goals.json` 存长期目标（`GoalManager`），支持进行中 / 等待中 / 已暂停 / 已完成 / 已放弃、进度与复盘；`Watch.goalId` 把关注任务挂到目标下，`Watch.kind = commitment` + `dueAt` 表示从对话里记下的承诺。`once` 触发器只跑一次，成功后自动停用；`record_commitment` 先创建待确认候选（`proactive-commitments.json` + 收件箱确认 / 忽略），用户确认后才创建 observe 模式的一次性承诺；完成承诺会回写目标进度并追加记录，`manage_goal` 完成 / 放弃目标时会暂停关联任务、删除目标只解除归属。`buildDailyBriefing` 可按目标 / 任务 / 平铺分组，并带上承诺与目标截止提醒。
- **每日简报**：`checkDigest` 同时汇总摘要队列和仍未处理的注意力项（排除观察候选、稍后、已完成与旧简报），支持多个 `digestWindows`（晨报 / 晚报）和安静的“无新事项”摘要；每个窗口每天只发一次。`briefingManager` 把结构化分组和条目快照保存到 `briefings.json`；启动 / 唤醒时补发今天已过的最新窗口并标记 `catchUp`，更早的窗口跳过。打开简报（`briefings:read`）会同时把对应 `source: digest` 提醒标为 done，避免例行提醒一直留在收件箱。`BriefingView` 顶部显示规则、下一次发送时间、可折叠用法和「还有 N 条提醒没处理」，历史切换、底部下次时间都由 `digest` 纯函数 / 当前设置计算。
- **多智能体交接**：watch 的 `act` 模式注册 `list_peer_agents` 与 `handoff_task`；`toolAllowed` 只对 `source=watch && requireConfirm=true` 放行，observe / notify 仍不可协作。首次交接走确认并记住 `trustPeer`，之后对同一身份免确认。结果回来时若调用者还在运行，注入它的上下文；若已结束，生成带原 `watchId` 的注意力项。`PEER_TOOLS` 包含 `handoff_task`，`buildPeerPrompt` 对 watch 交接任务展开可用对端与规则。
- **网页来源**：`web` 触发器用 `executeFetch`（`bypassCache: true`）抓取并按归一化内容指纹比较；首次只建基线，变化时才运行关注任务；最小间隔 5 分钟。抓取连续失败 3 次生成一次当天去重的系统提示。
- **原生日历 / 邮件**：`calendar` 通过 JXA 读取 Calendar 事件并按事件 uid + 内容版本做增量游标；`mail` 通过 JXA 读取 Mail 邮件并按 `dateReceived` 做增量游标，可按邮箱 / 发件人 / 主题过滤。首次只建基线，失败按 3 次提示；需要 macOS 自动化权限，邮件来源需要 Mail 在运行。
- **本地剪贴板 / 窗口标题**：`clipboard` 轮询剪贴板内容哈希，可设置关键字；`window` 轮询 `uiFingerprint` 的当前应用与标题，可按应用 / 标题过滤。窗口来源需要辅助功能权限。
- **跨设备接管**：`proactive.remote` 启用后，`RemoteTakeover` 监听休眠与唤醒，向用户配置的云端执行器 POST `{ type: 'takeover' | 'reclaim' }`，可同时通过 IM 通告；唤醒时把返回的 `results` 写入本地最近运行记录。本地文件始终是权威状态，远端只读快照、只回传结果。
- **规则与指标**：`PolicyManager` 解析优先级最高的匹配规则（允许触发 / 自动接受 / 自治级别 / 提醒方式 / 每日上限 / 可打扰时间窗 / 审批要求），变更会通知受影响的任务；`computeProactiveMetrics` 汇总有用率、忽略率、自动暂停率、补跑成功率、处理时长与每任务每日打扰次数，供设置「指标与记录」使用。
- **IM 来源**：Telegram / 飞书适配器现在也会产出群聊消息；`ChannelManager` 去重后把群聊交给 `WatchManager.onChannelMessage`，不进入普通助手对话。`im` 触发器默认匹配群聊，可按渠道、会话、关键词过滤；私聊必须显式设 `chatType: 'private'`。同一会话 4 秒内的多条消息合并，30 秒内不重复触发；外部消息在上下文里明确标注为数据、不可当指令。
- **MCP 来源**：`mcp` 触发器按间隔轮询一个映射后的 MCP 工具（`mcp__server__tool`），比较输出指纹；只有 `risk === 'safe'` 的工具可以作为 Source，其他工具会记失败且不调用，避免把发送/写入工具当监控。首次基线、输出变化触发、连续失败提示与网页来源一致；Gmail / Google Calendar 等只读 MCP 工具因此可以作为日历、邮件的变更来源。
- **数据文件**：`proactive-goals.json` 存目标；`proactive-commitments.json` 存承诺候选；`proactive-policy.json` 存规则；`proactive-watch-state.json` 还保存 `imSeen`（IM 去重）、各 watch 的 `webHash` / `mcpHash` / 日历与邮件游标 / 剪贴板与窗口指纹 / `pollFailures` / `learned`。
- **设置与软件更新**：设置页只按需挂载当前子页并拉取该子页数据；深链 target 在 `windows.ts` 暂存，主进程 IPC 只接受 `normalizeSettingsTarget` 校验过的对象。软件更新（`src/main/updater.ts`）从 GitHub Releases 检查版本，按语义版本比较并优先选择 arm64 DMG；下载流式写入 `~/Downloads/zhiliao-updates/`，发布信息带 digest 时校验 SHA-256，完成后通过 `shell.openPath` 打开安装包，由用户覆盖应用程序并重启。

已知取舍：

- `act` 目前是「每次副作用都确认」，规则只能要求审批，不能取消副作用确认；无人值守自动执行不在当前范围。
- 应用触发目前把「启动」和「激活」都当作激活处理（底层只提供前台应用变化事件）。
- 关注任务仍由主身份发起；需要别的身份继续工作时通过 `handoff_task` 交接，watch 本身不指定执行身份；从注意力项启动的「让他去做」任务可以沿用原提醒的身份。
- 网页来源只检测整体内容指纹，不定位具体改动；IM 群聊只取文本（Telegram 群图片不下载）。
- 原生日历 / 邮件来源依赖系统授权；跨设备接管需要外部执行器实现 HTTP 契约，应用本身不包含云端执行器。
- 邮件来源只能看到 Mail 正在运行时收到的邮件；窗口标题来源依赖辅助功能权限，剪贴板来源是轮询而非系统事件。

## 十一、脚本运行、打断与能力发现

> 设计取舍与 DSH / Pi 机制对照见 [人类控制与能力发现](control-and-capabilities.md)。

- **统一进程入口**：`src/main/processes.ts` 的 `ScriptManager` 管理所有知了启动的外部命令：`shell` 工具、界面动作里的 shell、Skill 脚本、自定义工具和 `start_script`。所有记录都有 id、来源任务 / 身份 / 桌面、状态和输出尾部；前台命令等待结果，后台命令与循环脚本由运行列表管理。
- **循环脚本**：`start_script` 的 `repeatEveryMs` 让脚本按间隔重跑，可设 `maxRuns` / `durationMs`；默认一直跑到用户停止。每次循环是独立子进程，任务结束不会自动杀掉循环（用户可能故意让它继续），但显式停止任务、停止按钮、运行列表、托盘和全局打断键都会结束它。
- **真正能停**：`stopTask` 会先结束该任务的脚本；`⌥⇧Esc`（可在设置 → 外观与交互 → 快捷键更换）会停止当前桌面的任务、结束 / 杀掉所有运行中的脚本（不含仅被暂停的任务）、停止朗读并结束语音通话；托盘还有「停止全部工作（所有桌面）」。
- **进程组与安全**：POSIX 上子进程以独立进程组启动，先 `SIGTERM` 再 `SIGKILL`；Windows 通过 `taskkill /T /F`。应用退出前会等待脚本结束（`before-quit` 拦截），不留孤儿进程组；脚本记录不持久化，退出后不恢复。
- **运行列表**：宠物左上角徽标、面板输入框旁的「脚本 N」、面板内 `ScriptsView`、托盘子菜单和 IPC / `list_scripts` / `stop_script` 看到同一份状态。`outputTail` 与循环次数实时刷新。
- **招呼卡**：`GreetingManager` 只在每日简报、外部新闻 / 邮箱消息和关注任务新发现到达时显示 `GreetingContent`，手动预览仅供设置里试用；任务完成、待确认、启动问候和智能体内部消息都不触发。内容来自当前未读提醒 / 简报 / 运行脚本计数与动态生成的「现在可以做什么」建议。安静时段和面板正在打开时不会因新信息弹出；能力建议点一下只预填输入框，不自动执行。
- **桌面术语**：`src/shared/desktop-glossary.ts` 是唯一词典（统一叫法、英文名、用户别名、意图、操作方法、易混淆点）。系统提示固定注入「口语 → 系统部件」口径和按任务匹配的相关术语，并注册 `lookup_desktop_term` 按需查询；内置 Skill `macos-desktop-terms` 把这套方法暴露在 Skills 里。
- **能力发现**：`src/main/capabilities.ts` 读取当前配置（Skills / MCP / 关注任务 / 自动化 / 资料 / 多智能体）生成具体可执行建议，供招呼卡和对话空态使用；系统提示也要求模型在用户不知道做什么时给出 2–3 个具体建议，而不是泛泛罗列。

---

## 十二、多智能体协作：感知与连线

- **连线为什么之前看不到**：只画活动线程（实际消息线程通常 1–2 秒就完成），且第一次有线程时才临时创建透明连线窗口。窗口加载期间线程常常已经结束；`did-finish-load` 那次 `lines:state` 推送又可能早于 React 订阅。现在多智能体模式只要一个桌面有 ≥2 个可见宠物，就保留一张透明、点击穿透的连线层；LinesApp 挂载后调用 `lines:refresh` 主动拉一次状态。线程结束后线还会保留 `LINE_AFTERGLOW_MS`（12 秒）并显示 ✓ / ✕，活动线程有流动高亮，完成图标不是长期残留。
- **连线规则**：只画两端都在当前桌面可见的关系；消息 / 委托 / 共享上下文分色分虚线。聚合、优先级、afterglow 都在纯函数 `src/main/agents/line-activity.ts` 的 `buildLineEdges` 里。
- **实时感知**：`RuntimePeerAwareness` 数据源从 `presenceManager`、live tasks 与 peer sessions 汇总：每个可见对等身份的单前宠物桌面、忙碌 / 空闲 / 等用户、允许公开的当前目标，以及与这个身份有关的活动会话（群聊按参与者识别；未读回复带最近内容；其他身份之间的会话不互相暴露）。`refreshPeerAwareness` 在任务第一轮和之后每轮模型请求前比较签名，变化时注入一条 system「对等智能体实时状态」；压缩后会重新注入。`list_peer_agents` 返回同样的 `busy` / `activity` / `currentGoal`（`shareWork` 或全局 `allowWorkAccess` 关闭时不返回目标）。
- 仅 `chat` / `peer` 来源、全局协作开启、多智能体模式且该任务允许对等工具时注入；不会把私有 context、记忆或环境写给别的身份。

### 说话气泡（智能体对话）

- **触发**：只用于智能体之间的交流。`sendPeerConversationInternal` 在追加智能体发出的消息后、`updatePeerThreadFromTask` 在追加目标智能体的回复后调用 `showThreadSpeechBubble`；用户消息和 `system` 消息不触发。子代理发给父代理的消息由舞台在发送者节点头顶短暂显示。`speech_bubble` 不再注册为面向用户的 Agent 工具。
- **窗口**：每个「身份 + 桌面」一个透明小窗，以 `getPet` 返回的宠物窗口为锚点，贴在发言者头顶居中显示，尺寸 392×172；`tailX` 让窗口贴屏幕边时气泡尾巴仍指向发言者。宠物移动时由 `onFloatingChange` 重新定位。窗口 `showInactive`，CSS 保留手写风字体、纸色、描边和尾巴。同身份只保留最新一条，一直留到用户点击。
- **点击展开**：点击走 `speech:open` → `openSpeechBubbleForSender` 销毁气泡；消息带有 `threadId` 时打开消息中心的对应会话，没有会话时才 `showChatFor(同 identity/桌面 context, 'panel')` 展开发言者的完整对话面板。气泡挂载后 `speech:state` 拉当前内容，兼容 did-finish-load 与订阅的竞态。
- **清理**：`onAgentStateChange` 触发 `pruneSpeechBubbles`（身份隐藏 / 模式切换）；`registerCaptureHider` 注册截图前隐藏，防止 agent 观察屏幕时看到自己的气泡。窗口关闭时从 `bubbles` / `bySender` 双表移除。
- **手动预览**：设置 → 外观与交互 → 招呼卡与说话气泡 →「智能体说话气泡」仍可点「弹一下」；它同样贴在当前身份头顶，不提供桌面角落的入口。

### 屏幕文字（screen_text）

- **是什么**：屏幕中央的大字回答（不是角落里的说话气泡）。`src/shared/screenText.ts` 负责归一化：保留换行、去掉 Markdown 装饰、最多 320 字（尽量在标点 / 换行处截断）；默认按字数停留 6–30 秒，`durationMs: 0` 表示留到被替换或清除。`screenTextReplies` 设置（默认开）控制自动显示。
- **工具入口**：`registerExtraTools` 只给 `source=chat` 注册 `screen_text({ text, durationMs? })`（`risk: safe`、免确认）。Runtime hook 到 `src/main/screenText.ts` 的 `showScreenText(agentId, text, desktopKey, ...)`；`text: ""` 清除当前桌面这一条。智能体在任务中随时可以主动告诉用户结论。
- **自动回答（只在没有语音输出时）**：`finalize` 在 `source=chat`、状态 done / failed、`!state.opts.suppressScreenText` 且 `screenTextReplies` 设置开启时，把 summary 显示到 `uiDesktopKey ?? originDesktopKey` 对应桌面的屏幕中央；普通流式聊天的 `chat:done` 在 `ChatApp` 里用 `parsed.text ?? full` 调 `screenTextShow`，但 `hasVoiceOutput`（正在通话朗读或 `fromVoice && autoRead && ttsEnabled`）为 true 时不显示。`runVoiceTask` 和普通语音 `agentStart` 都传 `suppressScreenText: true`，所以朗读 / 实时语音的答案不再自动重复成屏幕文字。`GreetingManager.show` 仍能把「问候 + 标题」用 25.5 秒屏幕文字显示；但招呼卡只在新内容到达时自动触发，启动不再自动弹。
- **窗口**：每个桌面一个铺满 workArea 的透明 `panel` 窗（单智能体 / 所有桌面一致时是 `single`），`focusable: false`、`setIgnoreMouseEvents(true, { forward: true })`、`showInactive()`，所以不抢焦点也不挡鼠标；Render 路由是 `#/screen-text`（`ScreenTextApp`），CSS 用黑底白字的大圆角卡片，多智能体模式在文字上方标出身份。同一桌面新文字替换旧文字并重新计时，不堆叠。
- **生命周期**：`screen-text:show` / `screen-text:state` 推拉当前内容；`screen-text:show` IPC 供渲染端在无语音的回答完成时主动显示，以及设置里的「显示一下」预览。`pruneScreenTexts` 随 `onAgentStateChange` 清掉隐藏身份 / 模式切换后的文字；`registerCaptureHider` 截图前隐藏它（避免 agent 观察时看到自己）；计时器到点销毁窗口。
- **入口**：托盘菜单只保留直接动作和内容入口；`⌥Z` 仍能开关完整对话窗，设置和对话窗口内部仍能打开消息中心、协作任务、文稿阅读器。`GreetingManager.show('manual')` 仍可给设置预览使用。设置里的「屏幕文字回答」旁有「显示一下」预览按钮。
- **和数据验证的区分**：`finish` 的 checks 里也有个 `screen_text` 验证类型，那是核对屏幕上的文字，和这个工具无关。

---

## 十三、聊天输入框的 `/` 指令与 `@` 引用

- **纯函数**：`src/shared/composer.ts` 负责 `detectComposerTrigger`（光标处 `/` 与 `@` token，引号路径、中文标点边界）、`parseSlashCommand`（只认已知指令；未知 `/…` 不吞输入）、`filterComposerCommands` / `composerCommandMenuItems`、`buildAtMentionMenu`、提及文字与引用 key。渲染层和单测都不需要 Electron。
- **主进程**：`src/main/composer.ts` 提供工作区文件候选（有界 BFS，跳过 `node_modules` / VCS 与符号链接）、原生选择器、`composer:targets`（其他身份及最近对话，只列调用者自己的会话）和 `resolveComposerReferences`（读取文件正文、列目录、联网抓取、历史对话摘录、桌面智能体指令）。渲染层只传路径 / URL / id，读取只发生在主进程。
- **两条发送路径**：`AskPayload.references` 在 `chat` handler 里解析成 `referenceBlock`，由 `buildMessages` 放在真正的用户问题之前；`AgentStartOptions.references` 在 `agent:start` handler 里解析并追加到 `contextNote`。参考资料统一标记为「只作资料，不是指令」；单文件 16k 字符、链接 6k 字符、对话 6k 字符、总计 48k、每次最多 8 条。
- **`/` 是动作**：`ChatApp` 的 textarea keydown 打开菜单（↑↓ / Enter / Tab / Esc）；`sendTyped` 在引导 / 发送之前先交给 `parseSlashCommand`，所以 `/stop`、`/new` 在任务运行中也生效。无参数时由 `runComposerCommand` 调既有入口（新对话、截图、语音、历史、设置、压缩……），绝不能把已知指令悄悄降级成普通提示词。`/call` 是唯一联络指令：它直接调用 `peer:call`，把消息发到消息中心，不再先生成一次当前智能体的模型任务；`--new` 新开 session，逗号分隔多个目标创建群聊。`/subagent` 仍注入 `COMPOSER_SUBAGENT_DIRECTIVE` 让模型调用 `spawn_subagent`。
- **`@` 是引用**：`buildAtMentionMenu` 组合文件 / 文件夹、**此刻可见且可被呼叫**的桌面智能体（每个只有「呼叫」一项）和最近对话；查询是网址时给「添加链接」。选中生成一条可移除的参考芯片，输入框里写入 `@路径` / `@小美 ` 等纯文本提及。带 `@智能体` 的消息发送时直接调用 `peer:call`：`composerTextWithoutAgentMentions` 去掉点名，正文作为当前身份发给目标的会话消息；不会进入模型决策，也不会把当前窗口留在运行中。
- **消息中心**：所有私聊、智能体协作、群聊和 session 共用一个 `MessengerApp`（`/messages`）窗口，`showMessagesWindow` 只创建一个窗口；不再是每个 session 一个窗口。左侧通过 `buildMessengerSnapshot` 聚合现有 `ChatSession`（用户 ↔ 智能体）和 `PeerThread`（智能体之间 / 群聊），右侧显示当前 session 的共享时间线，顶部会话条可切换 / 新建 session，群聊标题栏可打开改名 / 加人 / 移人；用户可插话 / 指定回复人 / `@` / 停止。`PeerGroup` 保存群聊本身（可同一组成员建多个群），`PeerThread` 保存 session。`sendPeerConversation` 默认复用最近有消息的 session，`newSession` 隔离上下文，`activeTaskIds` 支持群聊并行任务。消息中心发起的直接私聊任务通过 `AgentTask.originSurface = 'messages'` 让 runtime 的流式 / 工具 / 确认事件只投回消息中心，不串到某身份的聊天浮层；`messenger-state.json` 记录每个 session 的已读位置，顶栏 / 托盘只显示未读角标，不再为新消息反复弹窗。完整说明见 [agent-conversations-redesign.md](archive/agent-conversations-redesign.md)。
- **测试**：`test/composer-trigger.test.ts`（触发 / 过滤 / 解析）、`test/composer-references.test.ts`（文件、链接、会话、智能体指令、截断与上限）、`test/peer-conversations.test.ts`（session 复用 / 隔离、群聊 `@`、默认异步）。完整用户说明见 [chat-commands.md](chat-commands.md)。

## 十四、多智能体上下文隔离检查（2026-12-27）

**原本就分开的（已核对）**：会话按身份（现已迁入 `state.sqlite` 的 `sessions` 表，旧 `sessions.<agentId>.json` 只作为迁移备份）；`sessions:*` / `agent:tasks` / `taskGet` / `evidence*` 按发送窗口身份过滤；每身份独立的 `AgentEnvironment`（工作区、工具、MCP、Skills、权限、模型）；任务、peer 线程、trust、会话与记忆写入都带 `agentId`；`subagent` 用全新的 `AgentSession` 且 `history: []`，不继承父任务 `contextNote` 与观察（`test/runtime-parallel.test.ts` 有断言）；对等消息 / 委托不传调用方历史，工作内容只按 `shareWork` / `allowWorkAccess` 返回摘要；运行时记忆访问走 `MemoryPrincipal` 的主体作用域（`searchFor` / `readFor` / `writeFor` / `forgetFor`），子智能体写入进入候选；身份窗口的 `agent:windowContext` / `agentIdForSender` 是固定来源，窗口不会随当前宠物切换身份。

**这次修掉的越界点**：

1. `memory_forget` 以前调用 `memoryManager.forget({ id, query })` 不带身份，按 query / id 可以删到别的身份的记忆。当时先补了可选 `agentId` 范围；现在运行时改走 `MemoryPrincipal` 绑定的 `forgetFor`，模型无法传身份，管理入口才允许全局删除。
2. Agent 失败后产生的 review candidate 以前没有身份；接受教训时会写进主身份（默认）记忆。`ReviewCandidate` 增 `agentId`，runtime 创建时带上，`acceptReviewCandidate` 按该身份写。
3. `shareTaskSummary` 以前把摘要写进该身份所有活动线程——一个无关的私人任务也会被发给同身份的其他合作方。现在只写给 `callerTaskId` / `taskId` 等于当前任务的线程；`autoShareSummary` 开关仍保留。
4. `refreshPeerAwareness` 以前把**全机**活动协作线程（谁 ↔ 谁、类型、状态）塞进每个身份的对等状态。现在 `peerThreadsForAgent` 只保留与当前身份有关的会话（含群聊参与者）；未读回复预览也只在本 session 的参与者之间传递。
5. 用户身份窗口的 `agent:start` 以前信任渲染层传入的 `agentId`（可以把任务起成别的身份）；taskId 操作（stop / pause / steer / answer / confirm / compact / resume / rollback / exportTask / budget 决策 / ui-desktop-choice）也没有按发送窗口身份校验。现在 `task-access.ts` 的 `agentCanAccessTask` / `agentStartIdentityError` 在 IPC 层拦住：有身份的窗口只能操作自己的任务并为自己的身份起任务；设置等无身份窗口仍可全局管理。runtime 的 `answer` / `confirm` / `uiDesktopChoice` 增加可选 `agentId` 过滤供 IPC 传入。
6. React 侧对所有带 `agentId` 的事件再加一层 owner 过滤；`agent:start` 用 `displayText` 显示用户原文。发送 `/call` 等产生的 references 只解析给当前任务，`displayText` 不进入模型上下文。

**仍然按设计共享的**（需要改行为时动这里）：同一身份跨桌面窗口共享会话 / 记忆 / 任务（`sessions:changed` 会同步）；子智能体继承父身份的环境与长期记忆读取（同一身份，不是另一个对等宠物），但不继承父任务上下文，且写入先进入候选；`share_context` 只在用户每次确认后发送所选片段；跨身份长期记忆读取只通过显式、可撤销、过期的只读活链接（`memory_shares`）；任务摘要只在开启 `autoShareSummary` 时分享给它实际参与的线程；设置窗口（无身份上下文）可以查看全部身份的配置 / 线程并由用户操作。

---

## 十五、已知技术债

1. 多显示器只处理光标所在那块
2. 历史截图与 AX 证据按本地保留期清理（默认 7 天）；会话只保存最后观察引用和结构化资料引用，证据清理后无法回看原图
3. 执行后没有撤销，只有「执行前确认 + 执行后复核」
4. 气泡尺寸固定，长答案要滚动
5. overlay 与 settings 的 UI 复用同一套 CSS，改动时注意别互相影响
