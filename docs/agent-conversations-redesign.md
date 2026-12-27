# 智能体交流重新设计：消息中心、会话与群聊

> 状态：已落地（2026-12-27，第二版）。
> 第一版把“消息线程 / 委托线程”统一成了多 session 会话，但仍为每个 session 单独弹窗，
> 对话、群聊和历史难以找到。这一版把入口收敛成一个类似微信 / Telegram 的**消息中心**。

## 1. 为什么要再改一次

第一版解决的是“发出去说不清”：

- `message_agent` 和 `call_agent` 曾经是两种对等线程，目标回复只在设置里的协作记录中；
- 输入框的 `@小美` 会先生成引用，再让模型决定调用哪个工具，可能出现“模型只回了你好，消息没发出去”；
- 后来虽然有了逻辑对话与多个 context 隔离的 session，但**每个 session 一个独立窗口**：
  群聊、智能体协作、历史记录散落在多个弹窗里，关闭后也不知道从哪里找回来。

这一版的结论是：**数据模型可以按 session 切分，界面入口不能按 session 切分。**
所有对话、群聊、session 和聊天记录都收进同一个长期存在的消息中心。

## 2. 信息架构

### 2.1 一个窗口、三栏布局

消息中心 `MessengerApp`（视图 `/messages`）只有一个窗口，不再按 session 创建窗口：

```text
┌────────┬──────────────────┬──────────────────────────────────┐
│ 导航栏 │ 对话列表          │ 当前对话                          │
│ 全部   │ 头像 / 标题       │ 标题 · 参与者 · 群管理 / 新会话    │
│ 私聊   │ 最近一条消息      │ 会话 1 · 会话 2 · 空白会话 · ＋    │
│ 协作   │ 未读 / 进行中标   │ 共享时间线（气泡 / 系统消息）      │
│ 群聊   │ 搜索              │ 确认 / 提问卡片                    │
│ ＋发起 │                  │ 输入区（群聊可选回复人 / 全部成员）│
└────────┴──────────────────┴──────────────────────────────────┘
```

- **全部 / 私聊 / 协作 / 群聊**四个筛选：分别对应用户与智能体、智能体之间、群聊，以及全部；
- 搜索匹配对话标题、成员名、session 标题和最近消息；
- 一个对话下可以展开多个 **session 标签**，新建空白 session 不会覆盖整条对话的最近消息预览；
- 对话行显示未读角标、谁正在处理、最近一条消息和时间；空 session 不会把历史“顶掉”。

### 2.2 三种对话，同一套入口

| 类型 | 数据来源 | 参与者 | 说明 |
| --- | --- | --- | --- |
| 用户 ↔ 智能体 | 现有 `ChatSession`（每个身份独立存储） | 你 + 某个智能体身份 | 与原来的日常对话共享历史；消息用该智能体自己的身份、模型、权限与记忆。 |
| 智能体 ↔ 智能体 | `PeerThread`（`conversationKind: direct`） | 若干智能体 | 用户可旁观、以自己身份插话。 |
| 群聊 | `PeerGroup` + 该群下的 `PeerThread` | 两个及以上智能体 + 你 | 用户可建群；智能体也可以拉群，且同一组成员可以拉多个独立群聊。 |

每个智能体始终只使用自己的身份和上下文。A ↔ B 的对话、A 的日常对话、A 所在的不同群聊和各自的
session 都是分开的；用户能在一个窗口切换，但不把 A 的私有上下文带给 B。

### 2.3 session 仍然是隔离单位

- 一个逻辑对话可以有多个 session（`PeerThread.sessionIndex` 或 `ChatSession` 记录）；
- 默认继续最近有消息的 session，`newSession` / `/call --new` 新建空白 session；
- 目标智能体收到的 `contextNote` 只带**当前 session** 的参与者消息；
- 群聊一个 session 可以同时有多个任务（`activeTaskIds`），全部完成才归档；
- 消息中心顶部显示当前对话的所有 session，新开 / 切换都不离开当前窗口。

## 3. 群聊

### 3.1 群聊是独立对象

`peer-groups.json` 保存逻辑群聊 `PeerGroup`：`id`、`title`、`participantAgentIds`、`createdBy`、
创建 / 更新时间。一个群聊下可以有多个 `PeerThread` session，历史消息仍在线程里。

- **用户建群**：消息中心「发起 → 创建群聊」，至少选择两位智能体，可填群名；
- **智能体拉群**：`call_agent` / `message_agent` 的 `to` 传数组；
- **同一组成员可以拉多个群**：多人调用时传 `newGroup: true`，会创建一个新的独立群聊，
  不会被“按参与者集合自动合并”到一个群；
- 群管理可以改群名、加人、移人；修改会同步到该群所有 session，历史消息不丢；
- 群聊不点名也能看到消息，但只会为被点名 / 被选择的成员创建任务。

### 3.2 旧数据兼容

- 旧 `peer-threads.json` 中标记为 `group` 的线程，会在第一次读取时自动补一条 `PeerGroup`；
- 旧 `conversationId` 保留；同一参与者集合下已有群聊继续作为默认复用目标；
- `message_agent` 保留为兼容别名，和 `call_agent` 共用同一套会话引擎；
- 旧 `async=false` 仍等价于 `wait=true`。

## 4. 消息怎么流转

### 4.1 `/call` 与 `@智能体`

```
输入 /call 或 @智能体
  -> peer:call：以当前窗口的智能体身份发送
  -> sendPeerConversationInternal：写共享时间线 -> 触发目标身份自己的任务
  -> 任务完成后把 finish summary 追加回同一个 session
  -> 打开唯一的消息中心并定位到该 session
```

- 默认异步，调用方不会被目标挂住；
- 目标忙时默认排队；
- `/call --new` 新建 session；`/call 小美,小工 …` 建群；`newGroup` 另建同成员新群；
- 正文 `@名字` 会触发对应活跃成员。

### 4.2 用户在消息中心里直接聊天

- **私聊**：消息中心以 `agentId` 指定的身份发送；普通的问答沿用现有轻量 `chat` 路径，
  明确要求动手 / 能力配置 / 呼叫其他智能体时进入该身份自己的 Agent Runtime（和 ChatApp 的分流一致），
  任务事件用 `originSurface: 'messages'` 只投回消息中心，不串到身份浮层。
  主进程只在 `role = messages` 的窗口里接受上述身份选择，而且消息中心上下文不绑定任何默认身份，
  普通智能体窗口仍不能冒充其他身份；消息与回复写入该智能体原有的 `ChatSession`，旧对话自然出现在这里。
- **智能体协作 / 群聊**：以 `'user'` 为发件人追加到共享时间线，
  可选择默认回复人 / 全部成员，也可以在正文里 `@成员`。

## 5. 未读、入口与反馈

- 已读状态保存在 `messenger-state.json`（按 `session key` 记录最后已读时间）；
  第一次升级会先把已有历史记为已读，不会一打开就“满屏未读”；
- 未读只统计真正的用户可见的新消息；窗口不在前台时不会自动吞掉未读；
- 入口：
  - 聊天面板顶栏的「消息」图标 + 未读角标；
  - 托盘菜单「消息 · N 条未读」；
  - `/call` 发送成功后自动打开并定位到对应 session；
  - 设置 → 智能体 → 智能体会话里点「在消息中心打开」；
- 新出现一个 session（包括智能体新拉的群聊）会在后台打开消息中心并定位，
  新消息本身不再反复弹窗；需要确认 / 回答时也会把消息中心带到面前。

## 6. 安全与身份边界（没有放宽）

- 每个身份仍然只使用自己的身份、工作区、工具、模型、权限档案与记忆；
- `call_agent` 首次呼叫仍确认并记住“调用方 → 目标”方向信任；
- 显式共享上下文仍需逐次确认；工作内容读取仍受 `shareWork` / 全局开关限制；
- 对等任务执行 UI 动作仍需单独确认 UI 交权；
- 用户从消息中心读任意智能体的日常对话，是用户自己的本地数据；
  窗口本身没有智能体身份，不能借“消息中心”获得发送方权限；
- 群聊的删除 / 改名 / 成员管理只改 `PeerGroup` 与该对话线程，不清理其他群聊或私有对话。

## 7. 关键实现位置

- 数据聚合：`src/main/agents/messenger.ts`
  - `buildMessengerSnapshot()` 合并 ChatSession 与 PeerThread，生成对话 / session 元数据；
  - `markMessengerRead()` / `messengerUnreadCount()` 维护已读与入口角标。
- 群聊：`src/main/agents/peer.ts` 的 `PeerGroup`、`createPeerGroup`、`updatePeerGroup`、
  `syncPeerGroupParticipants`；`runtime.createUserGroupConversation()` / `updateUserGroupConversation()`。
- 窗口：`src/main/windows.ts` 的 `showMessagesWindow()` 只创建一个窗口（`/messages`）；
  `showPeerConversationWindow()` 仅作为旧调用的兼容别名。
- 界面：`src/renderer/src/views/MessengerApp.tsx`，样式在 `styles.css` 的「消息中心」段。
- IPC / preload：`messenger*`、`peerUserSend`、`peerNewSession`、`openMessages` 等。

## 8. 验证

- `test/messenger.test.ts`：聊天与协作会话聚合、未读基线 / 清除、用户建群 / 改名 / 加人、
  新 session 不串消息、智能体用 `newGroup` 拉多个同成员群聊、空 session 仍可找回；
- `test/peer-conversations.test.ts`：session 复用与隔离、群聊 `@`、异步调用兼容；
- 原有 composer / prompt / delegation 测试继续通过。

## 9. 后续可继续做

1. 消息全文检索（当前搜索覆盖标题、成员、session 标题和最近一条消息）、搜索跳转高亮；
2. 置顶、免打扰、按对话分组折叠、跨会话全局消息搜索；
3. 群聊公告 / 群头像自定义、已读回执与 @ 自动补全；
4. 会话导出与跨设备同步（当前只在本机）。
