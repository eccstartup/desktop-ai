# 特权能力宿主（阶段 5）

> 对应 [interoperable-context-plan.md](./archive/interoperable-context-plan.md) 阶段 5；决策口径见 [ADR 0001](./adr/0001-interoperable-context-boundaries.md)。  
> 日期：2026-12-26。  
> 首个验证者：会议会话（`session:meeting`）。

## 1. 为什么单独有这一层

会议录音、实时字幕、长会话和流式数据不是普通 Skill / MCP 工具：它们持有真实系统资源（麦克风、系统音频、长连接），生命周期长于一次工具调用，失败和取消的语义也和 ToolRegistry 不同。把它们伪装成工具会绕过身份范围、审批与取消，也会让 `RuntimeHooks` 再长出一批业务字段。

因此阶段 5 新增一个独立的领域服务层：

```text
领域服务（会议会话、将来的实时字幕 …）
        │ 注册 descriptor + 驱动 start()
        ▼
PrivilegedCapabilityHost          ← 通用长会话 / 事件源 / 流式数据 / 所有权 / 授权 / 取消
        │ descriptors() 只进 Capability Catalog
        ▼
Capability Resolver → TaskCapabilityPlan.sessions（只是“可见 / 可请求”的绑定）
```

- **领域服务**：持有真实资源与业务状态（`src/main/host/meeting.ts` 是第一个）。
- **宿主**：持有会话记录、AbortController、事件流缓冲、订阅者、超时与授权判定。
- **Runtime**：不因为会议 / 字幕 / 长会话加分支；`TaskCapabilityPlan.sessions` 只说明这个任务**可以看见 / 请求**哪个特权会话，真正启动仍走宿主。
- **普通插件 / 一般智能体**：拿不到宿主对象；只能经用户显式授权后读取队列里声明为 `agentAccess` 的文本事件。

## 2. 契约（`src/main/host/privileged-host.ts`）

| 对象 | 职责 |
| --- | --- |
| `PrivilegedCapabilityProvider` | 领域服务注册：`descriptor`（kind=`session`）、`streams`、`maxDurationMs`、`allowAgentStart`、`start(input)` |
| `HostSessionDriver` | 领域服务返回的驱动：可选 `pause` / `resume` / `stop(reason)` / `snapshot()`；`start` 收到的 `AbortSignal` 由宿主触发 |
| `HostSessionRecord` | 纯数据：`id`、`capabilityId`、`title`、`owner`、`state`、`allowedAgentIds`、`reason`、`error`、时间戳、metadata |
| `HostStreamSpec` | 领域服务声明的事件流：`name`、`mediaType: text \| json`、`description`、`agentAccess` |
| `HostStreamFrame` | `{ seq, ts, kind: delta \| final \| status, data }`；宿主分配单调 `seq`，按 `maxFramesPerStream` 做环形缓冲并记录 `dropped` |

宿主对外只暴露：`register` / `descriptors` / `open` / `pause` / `resume` / `stop` / `fail` / `publish` / `readStream` / `subscribeStream` / `getSession` / `getSessionMetadata` / `listSessions` / `onChange` / `disposeAll`。没有通用“调用任意方法”的入口。

## 3. 谁能调用、谁持有资源

| 动作 | user | system（领域服务 / 定时器） | 智能体（agent） | 普通插件 / 外部进程 |
| --- | --- | --- | --- | --- |
| 开始会话 `open` | ✅ | ✅ | 仅 `allowAgentStart=true` 的领域服务；会议会话为 **false** | ❌ 拿不到宿主对象 |
| 暂停 / 继续 / 结束 | ✅ | ✅ | 仅会话 owner 是同一个 agent 时 | ❌ |
| 写入事件流 `publish` | 由领域服务内部调用 | ✅ | ❌ | ❌ 没有主进程入口 |
| 读取 / 订阅事件流 | ✅ | ✅ | 需要在 `allowedAgentIds` 里，且该流 `agentAccess !== false` | ❌ |
| 看见会话 descriptor | 目录 / 计划 | 目录 / 计划 | 目录 / 计划（`sessions`） | 只能通过界面看到安装的声明；拿不到流 |

- **资源归属**：领域服务实现 `start()` 并在内部持有真实句柄（音频采集、HTTP 流等）；宿主只持有“会话生命周期 + 事件流”。`stop / pause / resume / fail / 超时 / abort` 都会调用 driver 对应方法，driver 负责释放自己的资源。
- **调用者身份**：`HostCaller = {kind:'user'} | {kind:'agent', agentId, taskId?} | {kind:'system', id?}`。控制权限与读取权限分别校验（`assertControl` / `assertRead`）。
- **会议会话**：`allowAgentStart=false`，必须由用户在设置页 / IPC 显式开始。启动时可以显式勾选允许读取这次转写事件的智能体；不勾 = 只有用户 / 系统能读。原始系统音频不进入宿主事件流；`transcript` 是唯一声明的流，`publish` 还会拒绝 Buffer / Uint8Array / ArrayBuffer 等二进制数据。

## 4. 失败与取消

| 场景 | 宿主行为 |
| --- | --- |
| `provider.start()` 抛错 | 会话进入 `failed`，写入 `error`、`reason='provider-error'`、`endedAt`；`open()` reject（错误原样给调用者）；已注册的流订阅清空；不影响其他会话 / 其他能力 |
| driver 的 `pause` / `resume` 抛错 | 会话进入 `failed`（同上），错误抛出；不会假装成功 |
| 领域服务调用 `fail(sessionId, error)` | 立即 `abort`、清理定时器与订阅、`failed` 并记录 error |
| 用户 `stop(reason)` | 幂等；先终止状态、`abort`、清空订阅，再调用 `driver.stop(reason)`；driver 抛错只写 `error`，状态仍是 `ended` |
| 启动期间用户 `stop` | 状态已终态；`start()` 返回后宿主立即调用 driver.stop 释放刚拿到的资源 |
| 超时 `maxDurationMs` | 定时器自动 `stop('timeout')`（unref，不阻止进程退出） |
| `AbortSignal` | `start` 收到宿主的 signal；stop / fail / 超时都会触发；hook 子进程同样监听 signal 并在取消时 kill |
| 会话进入终态后 `publish` | 直接拒绝；不会再接受事件 |
| 单个订阅者抛错 | 被隔离，不影响其他订阅者 / 会话 |
| 未声明的流、二进制数据 | 直接抛错拒绝；`maxFramesPerStream` 超限时丢最旧帧并累加 `dropped`，`subscribeStream(afterSeq)` 可发现缺口并重放之后的帧 |

## 5. 会议会话验证（`src/main/host/meeting.ts`）

- Descriptor：`session:meeting`（kind `session`，`provides: ['meeting']`，`requires: ['audio-capture']`）。它进入 Capability Catalog，并让 `TaskCapabilityPlan.sessions` 包含 `meeting`、`grants['session:meeting'] = ['session:use']`；**不会**出现在 `tools` 里。
- 长会话状态机：`starting → live ⇄ paused → ended/failed`。`start(title, {allowedAgentIds})`、`pause`、`resume`、`stop` 走宿主。
- 流式数据：唯一事件流 `transcript`（`mediaType: 'text'`，`agentAccess: true`）。`appendTranscript(sessionId, {text, speaker?, at?})` 经宿主 `publish`，返回带 `seq` 的 `MeetingTranscriptLine`；`subscribeTranscript(sessionId, caller, onLine, {afterSeq})` 回放 + 实时订阅。
- 限制：单段 ≤ 4000 字；最多保留 5000 段 / 50 万字（超过时丢最旧的段）；会话最长 6 小时超时；`agentAccess=true` 也仍要用户在开始时把该 agent 放进 `allowedAgentIds`。
- 持久化：`dataPath('meetings/sessions.json')`；每次状态 / 转写变化同步写入（临时文件 → rename，0600）。应用重启后遗留的 `starting/live/paused` 会话标为 `failed`（`reason='app-restarted'`，错误说明“应用重启，会议会话已中断”），不假装还在运行；已结束会话与转写仍可读。
- 接线：`meeting:*` IPC（`list/get/start/pause/resume/stop/appendTranscript`）+ preload；设置页「能力包」下的「会议会话（特权能力宿主）」区可以开始 / 暂停 / 继续 / 结束、勾选可读智能体、查看转写、追加转写文本。`appendTranscript` 只接受文本，不接受音频。
- 说明：本阶段验证的是宿主接口与会话生命周期；真实音频采集 / ASR 是另一个领域服务，它未来只需把转写文本交给 `appendTranscript`，不需要碰 Runtime 或 `RuntimeHooks`。

## 6. Hooks 受控子集（ADR D5）

`vendor/zhiliao-core/src/capability/agent-plugin-hooks.ts` 只做本地校验：

- 固定 `$schema = https://agent-plugins.org/schemas/1.1.0/hooks.schema.json`；顶层只允许 `$schema` / `hooks`；handler 只允许 `command` / `args` / `extensions`；`command` 必须是裸命令名或以 `./` 开头且不能越出插件根；`args` 只能展开 `${PLUGIN_ROOT}` / `${PLUGIN_DATA}`。
- **支持**：`SessionStart`、`PostToolUse` 的 `additional_context`。
- **不支持并明确报告**：`UserPromptSubmit`、`PreToolUse`、`Stop`（想改变控制流或绕开确认的事件）。`listCapabilityHookViews` 里 `supported: false` 且带 `reason`，不能授权。

`src/main/capability/hook-runtime.ts` 负责执行：

- 安装记录 `CapabilityInstallRecord.approvedHooks` 保存用户**逐项**授权的 handler id（`event:hash(command,args)`）；缺省 / 空 = 不执行。`setCapabilityHookApproval` / `capability:hooks` / `capability:setHookApproval` 是唯一授权入口；安装、升级都不会自动授权（升级会清空，需要重新确认）。
- 只有 `enabled` 的 `agent-plugin` 安装（并在 `enabledAgentIds` 范围里）的已授权 handler 才会运行。
- 每次调用：独立子进程，`shell: false`，cwd=插件根，环境只给 `PATH` / `PLUGIN_ROOT` / `PLUGIN_DATA`，stdin 一个 JSON 事件，stdout 必须为空或 `{ "additional_context": "..." }`；`{}` / 其他字段 / 非 JSON / 非零退出码都算失败。
- 超时 3 秒、stdout 64KB、`additional_context` ≤ 4000 字；超时 / 输出超限 kill；取消由 `AbortSignal` 触发 kill。单个 handler 失败只记一条 failure，不影响其他 handler、当前工具结果或任务。
- 事件只来自宿主适配层：
  - `SessionStart`：任务首次准备消息时（root 任务，非 subagent）运行；贡献的文本以带来源铭牌的系统消息加入首个模型请求。
  - `PostToolUse`：工具结果写入对话后运行；`tool_input` 用已有的 `redactArgs` 遮蔽，`tool_result` 截断到 4000 字；返回的 `additional_context` 作为带来源的系统上下文补进对话。
- 任务事件：`plugin_hooks_session_start` / `plugin_hooks_post_tool_use` 记录 plugin 名、hookId 与 failures，便于审计。
- 不碰 `RuntimeHooks`、不暴露内部管理器；不能修改工具参数 / 替换结果 / 放宽工具白名单 / 绕过确认。

## 7. 不变量与测试

1. 新增特权能力 = 注册一个 `PrivilegedCapabilityProvider` + 在 Catalog 里出现；不改 Runtime 主循环。
2. `TaskCapabilityPlan.sessions` 只是计划绑定；宿主仍按会话所有权与 `allowedAgentIds` 二次校验。
3. 原始音频 / 截图 / AX / 凭证不进入事件流；`publish` 拒绝二进制；`transcript` 是会议唯一声明的流。
4. hooks 默认不执行；未授权 / 不支持事件 / 已停用安装 / 超出身份范围都不运行；失败隔离且可取消。
5. 重启后遗留会话标为 `failed`（`app-restarted`）；已结束记录可读。

测试：

- `test/privileged-host.test.ts`：宿主生命周期、所有权 / 授权、流缓冲丢弃与 `afterSeq` 回放、二进制 / 未声明流拒绝、start 失败隔离、超时；会议会话的开始 / 转写 / 订阅 / 暂停 / 继续 / 结束 / 持久化 / 重启中断 / Catalog + 计划。
- `test/plugin-hooks.test.ts`：hooks.json 校验（schema / 越界 command / 不支持事件）、默认不执行、逐项授权、子进程输出校验、超时与坏输出隔离、撤销 / 停用、任务内 SessionStart / PostToolUse 注入与任务事件。
- `vendor/zhiliao-core/test/capability.test.mjs`：Resolver 把 session 纳入计划并授予 `session:use`；`surface` 仍为 `kind_not_in_plan`。
