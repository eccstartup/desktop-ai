# 协作任务（Mission）

> 状态：已落地。入口：消息中心左侧「任务」/ 托盘「协作任务」/ 智能体工具 `mission_create`。
>
> 核心取舍：**聊天是协作的一部分，但不是调度器和结束条件**。协作任务由宿主按依赖派发子任务，按验收结果关闭。

## 1. 为什么要有协作任务

消息中心解决的是“怎么把话说到”。但一次复杂协作还需要回答：

- 谁在什么条件下开始哪一步？
- 谁在等谁？失败之后要不要重试？
- 哪些文件已经交接给对方了？
- 所有子任务都结束了，目标真的完成了吗？
- 用户说停、预算耗尽或应用重启时，停在哪里？迟到的结果会不会把任务重新打开？

现有对等消息默认异步、单次回复完成就结束，不会自动唤醒发送方。因此“互相发消息”不能保证复杂任务持续推进。协作任务把目标、子任务、依赖、验收、产物和停止语义持久化下来，消息 / 备注只作为过程记录。

## 2. 对象模型

- **Mission**：一个独立于 `PeerThread` 的协作任务，包含目标、负责人、参与者、子任务、文本验收条件、机器验收检查、预算、用量、产物、备注、事件时间线。
- **MissionSubtask**：一个可独立派发的子任务，包含负责人、说明、依赖、状态、尝试次数、运行时 taskId、摘要、错误、反馈、产物引用。
- **finalizer 子任务**：全部普通子任务完成后，宿主自动创建「汇总与验收」，默认派给负责人。它可以被重试、暂停、退回修改，但不能被用户手工改名。
- **MissionArtifact**：任务共享产物的版本记录（逻辑名、版本、路径、发布者、大小、sha256、说明）。同名再次发布产生新版本，不覆盖旧版本。
- **MissionNote**：协作备注。写入任务时间线，后续子任务 / 汇总者可在上下文中看到；不会触发新的执行。

持久化：

- 任务状态在 `userData/missions.json`。
- 任务共享目录在 `userData/missions/<missionId>/shared/`；报告固定为 `final-report.md`，共享产物在 `shared/artifacts/<name>/v<版本>/`。
- 每个智能体仍然使用自己的私有工作区；协作任务不会把共享目录变成它的普通工作区根。

## 3. 生命周期与状态机

```
pending ──start──▶ running ──全部普通子任务完成──▶ verifying
                     │                              │
                     ├─pause──▶ paused ──resume─────┤
                     ├─预算/时间/外部停止──▶ needs_user ──resume──▶ running/verifying
                     ├─失败 ──▶ failed ──retry──▶ running
                     └─用户停止──▶ stopped（终态）

verifying ──机器检查通过且不要求确认──▶ completed（终态）
verifying ──机器检查通过但要求确认──▶ awaiting_approval
awaiting_approval ──approve──▶ completed（终态）
awaiting_approval ──退回修改──▶ 新增修订子任务并重新 running
```

- `completed` 只会在验收通过后出现，不会仅因为“所有任务都结束了”而出现。
- `failed` / `needs_user` 都可以由用户重试 / 继续；`stopped`、`completed` 不会被迟到结果改写。
- `pausedAccumMs` 记录暂停时长；暂停期间不计入最长执行时间。

## 4. 调度规则

1. **依赖优先**：只有 `dependencyIds` 全部为 done 的子任务才会被派发；创建时可用 key / dependsOn 一次写好依赖图，循环依赖会被拒绝。
2. **并发上限**：`budget.maxParallel` 限制同时执行的子任务数。
3. **每身份单任务**：同一智能体同一时间只拿一个协作子任务；其余留在待执行。运行时若该身份正在处理用户对话、后台任务或队列，协作任务会排到这些之后；不会抢占用户输入。
4. **自动重试**：子任务失败或验收检查失败时，按 `maxAttempts` 反馈原因后重试；耗尽后标记失败。失败汇总不再重试时会关闭为 `failed`，等待用户决定。
5. **自动汇总**：`autoFinalize` 开启时，全部普通子任务完成后创建 finalizer；关闭时直接进入验收。
6. **机器验收**：支持 `file_exists`、`file_not_exists`、`file_contains`、`file_not_contains`、`artifact_exists`、`artifact_contains`，限定在共享目录 / 共享产物，不能用绝对路径或 `..` 穿越。
7. **文本验收**：由汇总智能体对照验收条件给出结论，并在 `final-report.md` 中说明证据和未通过项。需要更严格的人工关口时开启 `requireUserApproval`；能机器化的条件尽量写成 checks。
8. **预算 / 截止时间**：派发前检查处理，最长执行时间 / 截止时间由宿主定时检查；超限会停止正在执行的子任务并进入 `needs_user`，不会自动继续烧预算，也不会假装完成。
9. **崩溃恢复**：应用重启后不会自动重放之前 running / verifying 的任务；它们会进入 `needs_user`，对应执行子任务回到 pending，等用户确认后继续。

## 5. 停止、失败与迟到结果

- **用户停止**：停止整棵运行时任务树（含子任务派生的后代任务），把未完成子任务标记为 stopped，任务进入终态 stopped；已完成的输出和共享文件保留。
- **用户暂停**：同样停止当前的运行时任务，但子任务回到 pending；继续后重新派发。暂停不记失败次数。
- **用户重试**：只允许 failed / needs_user；重置失败子任务（或指定子任务），清空阻塞原因并重新调度。
- **外部停止**：用户在别处停掉某个协作子任务时，任务进入 `needs_user`，不悄悄自动重试。
- **迟到结果**：任务关闭后收到对等 / 运行时的完成事件，只写进 `lateCompletions` 和事件时间线，不会重新打开任务，也不会改写验收结论；运行时任务 id 的历史映射用于记录这种结果。
- **显式失败**：子任务执行者确认无法完成时调用 `mission_fail_subtask(reason)`，会立即停止当前任务，按最大尝试次数重试或关闭为失败。

## 6. 文件交接

每个智能体有自己的私有工作区，不能默认读取别人的工作区。协作任务提供显式文件交接：

| 工具 | 作用 |
| --- | --- |
| `mission_publish_artifact` | 把私有工作区文件复制为任务的共享产物，生成版本、sha256、发布者 |
| `mission_list_artifacts` | 列出全部共享产物版本 |
| `mission_read_artifact` | 读取共享产物的文本（二进制 / 大文件返回元数据） |
| `mission_import_artifact` | 把共享产物复制到自己的私有工作区 |

用户也可以在任务窗口的「共享产物」里添加文件、查看文本、在访达中显示。任务级共享目录和私有工作区互不替代。

## 7. 智能体工具

协作任务来源（运行时的 `source: 'mission'`）和普通对话 / 对等会话都可以使用：

- `mission_list` / `mission_get`：查看自己参与或创建的任务。
- `mission_add_subtask` / `mission_update_subtask` / `mission_remove_subtask`：拆分与调整尚未执行的子任务。负责人可以改 / 删；参与者可以追加。
- `mission_note`：写协作备注。
- `mission_publish_artifact` / `mission_list_artifacts` / `mission_read_artifact` / `mission_import_artifact`：共享文件交接。
- `mission_fail_subtask`：仅协作子任务；主动上报无法完成。

`mission_create` 只对普通对话 / 对等会话开放，默认创建后立即启动；创建是会产生后续模型调用的动作，需要用户确认（`mission_create` 的确认策略为 always）。协作任务内部不能再创建嵌套任务，避免递归失控；内部需要拆分时用 `mission_add_subtask`。

协作子任务不会获得 `call_agent` 等对等消息工具：它们用备注、依赖和共享产物协作，避免聊天链路绕过任务调度、在任务结束后继续产生后台任务。日常智能体之间的消息 / 群聊仍在消息中心使用，互不冲突。

## 8. 在界面上使用

1. 打开消息中心，左侧点「任务」；或从托盘打开「协作任务」。
2. 「新建」填写名称、目标、负责人、参与团队、验收条件 / 机器检查、预算和截止时间。可以先「仅创建」，在详情里逐个添加子任务和依赖，再点「启动任务」；也可以「创建并启动」。
3. 详情页的「子任务」可以增删改尚未执行的子任务；「共享产物」可查看、添加文件、在访达中显示；「最终报告」展示 `final-report.md`；「时间线」可写协作备注并查看事件。
4. 任务状态变化后列表和详情会自动刷新；托盘显示未结束 / 待处理任务数量。

## 9. 与消息中心的关系

- 消息中心的私聊 / 群聊用于日常交流；协作任务窗口用于目标、依赖、验收和产物。
- 每个协作任务的上下文与普通私聊、其他 session 隔离。任务结束后，聊天记录不会被删除，但不会影响任务终态。
- 必须由用户明确触发的入口（给智能体发消息 / 工具创建）才会产生任务；任务完成后不会因为一条普通回复自动重启。

## 10. 实现位置

- 共享类型与状态机：`src/shared/mission.ts`
- 持久化与事件：`src/main/missions/store.ts`
- 共享目录 / 产物 / 机器验收：`src/main/missions/artifacts.ts`
- 确定性调度器：`src/main/missions/manager.ts`
- 专属窗口：`src/renderer/src/views/MissionsApp.tsx`，窗口与 IPC 链在 `windows.ts` / `ipc.ts` / `preload`
- 运行时来源与工具：`src/main/agent/runtime.ts`、`src/main/agent/mission-tools.ts`、`src/main/agent/hooks.ts`

测试见 `test/missions.test.ts`（状态机与调度，含失败、预算、暂停、迟到、验收、版本化产物）和 `test/missions-runtime.test.ts`（真实 Agent Runtime 集成）。
