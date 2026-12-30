# 自我感知、自演化与代码能力实现记录

> 对应 [自我感知、自演化与代码工作台计划](self-evolution-and-code-workspace-plan.md)。  
> 日期：2026-12-30。  
> 范围：内核契约与生命周期模块、无界面独立运行入口、桌面宿主的自我上下文 / 连续性 / 更新交接接线。  
> 尚未完成的部分在文末单列，不把计划中的目标当成已经实现的事实。

## 一、内核新增模块

新增代码全部位于 `vendor/zhiliao-core/src/`，不依赖 Electron、macOS 或用户凭据，由 `zhiliao-core` 主入口导出。

### 1. 统一手脚契约 — `self/contract.ts`

- `HandContract`（`HAND_CONTRACT_VERSION = 1`）统一描述：
  - **身份与来源**：命名空间 id、provider、packageId、origin、版本、说明；不同来源不得静默重名（`validateHandSet`）。
  - **观察 / 行动语义**：`observe / act / both`、只读、会改动的对象、外部副作用、可预览、可逆性、安全重试、效果追踪方式、输入输出含义。
  - **权限边界**：文件 / 命令 / 网络 / 界面 / 资源 / 凭据名称声明；凭据只记录名字，不允许携带值；声明不是沙箱。
  - **就绪与健康**：声明、安装、可用、已授权、已验证五种事实分开；降级 / 停用原因；安全探测声明。
  - **调用与结果**：超时、取消、并发、进度、部分结果；结构化错误码区分权限不足、依赖缺失、服务不可用、执行失败、参数错误、取消、超时、结果未知；写入调用带 `HandEffect`（生效 / 未生效 / 未知）。
  - **生命周期与版本**：能力版本与适配器接口版本分开；内核只接受兼容的接口版本。
  - **审计与隔离**：调用可追溯到任务、允许遮蔽字段；内核不加载或执行扩展源码。
- `validateHandContract` 拒绝只读却声明外部副作用、不可作为自动健康检查的探测（联网 / 敏感数据 / 费用 / 改变状态）以及越权字段。
- `handContractToDescriptor` / `handContractFromDescriptor` 与既有 `CapabilityDescriptor` 双向投影；旧能力按风险做保守推断，未验证的能力不会被当成已验证。
- `projectToolSpec` 把声明投影成模型参数表；`toHandResult`、`classifyHandError`、`effectFromOutcome`、`needsRecoveryCheck` 提供结果语义。
- `runHandConsistencyChecks` 供宿主测试环境做结构 / 安全一致性检查。

### 2. 自我模型 — `self/self-model.ts`

- `SelfModel` 包含身份、能力（带五种状态与最近失败 / 验证时间）、边界、环境、当前状态（承诺、演化目标、运行中任务、待审批 / 待回答、预算、上下文压力、记忆时效）、同伴、形态与身份镜像、运行健康、未知与观察问题。
- `buildSelfModel` 纯函数汇总，`applySelfActivity` 把真实调用结果并入（成功标记已验证；权限类失败收回授权认识）。
- `diffSelfModels` 输出能力新增 / 移除 / 状态变化、边界、环境、同伴、身份与健康变化，供感知与反思提供依据。
- `renderSelfContext` 自动生成系统提示里的“自我上下文”：我是谁、现在能做什么（不重复枚举工具参数表）、边界、环境、当前状态、同伴、形态、健康、不确定事项与来源说明。

### 3. 感知协议 — `self/perception.ts`

- 触发时机：首次接入、会话开始、能力 / 环境变化、工具失败、承诺停滞、更新前后、空闲与手动。
- `PerceptionProvider` 只读盘点；单个来源失败只记录 issue。`PerceptionProbe` 必须显式 `readOnly` 且不联网 / 不读敏感数据 / 不产生费用 / 不改变状态，否则跳过并记录。
- `PerceptionManager` 持有当前模型、新鲜度与变化历史；并发观察共享一次执行；`isFresh` / `shouldCheckOnIdle` 供空闲轻量复查。

### 4. 连续自我 — `self/continuity.ts`

- 每个身份独立目录保存：身份与变更理由 / 来源、承诺、意图、演化记录、已学技能、记忆引用、自我模型历史、最近完成位置与恢复位置。
- `SelfStateStore`：原子写入（临时文件 + fsync + rename）、校验、追加式 journal、快照。
- 状态格式版本化，支持迁移链；迁移前先保存旧格式完整快照，未知字段原样保留在 `extensions`。回退后的旧内核明确返回 `newer-format`，不会用损坏数据覆盖；迁移失败不写回、不删除原文件。
- `compareContinuity` 比较交接前后身份、未完成承诺、意图与演化记录是否连续。

### 5. 反思与演化 — `self/reflection.ts`

- `evaluateReflectionTriggers` / `evaluateReflectionFromState`：未知、反复失败、承诺停滞、能力缺口、环境变化、重要行动、更新前后、空闲都能基于事实触发；明确的事实变化标记为不需要模型。
- `ReflectionBudget` / `canStartReflection` / `recordReflectionUsage` 由宿主提供模型预算，内核限制频率；预算不足不调用模型。
- `runReflection` 接收结构化结果（更新认识、不改变、新意图、能力 / 软件改变、调整承诺、问用户）；没有形成改变是正常结果。
- 新意图必须有证据；演化目标必须有验收标准；`chooseEvolutionRung` / `preferLowestSufficientRung` 落实演化阶梯。
- `EvolutionManager` 保存意图与演化状态，支持尝试、失败原因、达到上限后的失败、放弃、承诺停滞计数；只保存目标与状态，不执行命令、构建或安装。

### 6. 声明式能力增长 — `self/growth.ts`

- `diffCapabilityPacks`、`validateCapabilityGrowth`、`validateSkillGrowth` 生成并校验技能 / 工具声明变更；拒绝未受支持的数据源、额外命令 / 权限字段、坏 Skill 结构与重名。
- `prepareHostGrowthApplication` 只输出声明式能力包差异，标记 `requiresHostApply` / `grantsPermissions: false`；不写宿主能力文件、不安装、不授权。
- `persistGrowthDraft` 把草稿保存为可审阅、可回退的记录。

### 7. 代码能力包 — `code/`

- `types.ts`：跨宿主的工作区信息、补丁、变更集、文件前像、命令与验证结果语义。
- `node-host.ts`：宿主的 Node 实现（**不依赖 Electron / macOS 路径**）：工作区内路径与符号链接越界保护、读写、搜索、带前像校验的补丁（dry-run、前像哈希、唯一匹配、原子替换、效果状态）、结构化命令运行（取消 / 超时 / 白名单 / 输出截断）、Git diff、验证命令顺序执行。该适配器不是沙箱。
- `readiness.ts`：`assessCodeReadiness` 区分环境确认与权限确认，支持准备中 / 可用 / 被阻塞 / 降级；自主演化模式要求受信任仓库与独立工作树；`CodeReadinessTracker` 持续刷新并在分支 / 权限 / 工具链变化时报告降级。
- `tools.ts`：`code_workspace`、`code_list`、`code_read`、`code_search`、`code_apply_patch`、`code_diff`、`code_verify`；仅宿主注入 `CodeWorkspaceHost` 后注册。补丁返回变更集 id、可逆性与效果状态，写入或执行结果带 effect / errorCode。

### 8. 更新交接与恢复 — `self/handoff.ts`

- `buildUpdateHandoff` / `HandoffStore`：原子写入完整连续自我、最近成功位置、运行中工作、未完成承诺与意图、演化目标、候选版本与预期改变、更新后检查项、结果未知的外部操作、上一稳定版本与回退位置，并带内容摘要校验。
- `recoverAfterUpdate` 按协议执行：读取交接 → 核对身份连续 → 迁移状态 → 只核对未知副作用（不重放）→ 重新感知并比较更新前后差异 → 检查预期改变 → 记录自我模型与恢复位置 → 恢复承诺并给出下一步 / 人工处理项；成功归档、失败保留现场。
- `runStartupSelfCheck` 分层判断进程 / 自我 / 运行 / 关键与可选能力 / 观察期；外部故障只降级，只有版本自身失败才建议回退。
- `UpdateSupervisor` 是被更新进程之外的版本状态机：当前 / 稳定 / 候选槽、启动握手、观察期、激活、候选回退、重复失败隔离、活动版本回退；`canWriteIdentity` 保证只有当前版本写身份。候选不能自己宣布激活成功。

### 9. 长期服务与单执行者 — `self/service.ts`

- `ExecutorLease`：带所有者、pid、主机、有效期与心跳；过期、进程消失或旧所有者主动释放后允许接管；活跃执行者存在时第二个进程被拒绝。损坏的旧锁归档后接管，不会永久阻塞。
- 释放时持久化停止原因，`ExecutorLease.stoppedReason` / `clearStopIntent` 让监督者区分用户主动停止与意外中断。
- `KernelService`：服务外壳，持有租约、写 `service-status.json`、心跳续租、记录降级 / 版本 / 候选 / 最近回退原因与停止原因，供窗口重连读取。

## 二、独立运行入口（无界面宿主）

`src/standalone.ts` 已接入：

- 每个 `ZHILIAO_HOME` 在 `self/` 下初始化连续自我，身份由 `soul.md` 与 `agentId` 提供一次。
- 任务开始通过 `PerceptionManager` 自动盘点（触发 `first-contact` / `session-start`），系统提示改为内核生成的自我上下文，不再拼接一段写死的“当前环境 JSON”。
- 每轮工具调用结果并入自我模型（成功 → 已验证；失败区分结构化错误码）；能力变更后重新感知。
- 任务结束写入最近完成位置与恢复提示，下一次运行保留“最近验证过”的真实认识。
- 仍不依赖桌面窗口或 Electron。

## 三、桌面宿主接线

- `src/main/self/desktop-self.ts`：
  - 把真实身份配置、同伴名册、能力目录、当前任务能力计划、权限档案、工作区 / Git / 工具链、待审批 / 待回答和运行中任务汇总为自我模型。
  - 由真实身份配置渲染带标签的 SVG 身份镜像（含同伴形态与隐藏状态），明确标注 `clickable: false`、`coordinates: 'none'`、用途是身份感知。
  - 首次 / 变化时写入连续自我历史；工具调用成功 / 失败写入活动认识；任务结束记录可继续的位置。
  - 每个身份使用独立目录 `data/self/<agentId>/`。
- `src/main/agent/runtime.ts` / `runtime-prompt.ts` / `runtime-types.ts`：任务启动、显式能力变更、运行中撤销、动态读取 AGENTS.md 后刷新自我模型；系统提示自动注入自我上下文；工具结果与任务结束更新自我认识。
- `src/main/self/update-handoff.ts`：打开安装包更新前为每个身份写交接（包含运行中任务与 `reconcileUnresolvedEffects` 核对出的未知副作用）；应用启动后执行恢复协议，未知副作用只查证、不重放；版本比对确认候选是否真的生效。
- `src/main/updater.ts` / `ipc.ts`：下载成功记录待安装版本；`update:install` 先写交接再打开安装包。
- `src/main/index.ts`：应用启动时启动 `KernelService` 并持有单执行者租约、心跳与启动自检结果；退出时释放租约。窗口关闭不会停止主进程；第二个 Electron 实例仍由单实例锁挡住。
- `src/main/self/startup-check.ts`：分层启动自检，状态文件损坏属于需要处理的版本 / 状态问题，持久化位置不可写等外部问题只降级。

## 四、验证

- 内核测试：`vendor/zhiliao-core/test/self-evolution.test.mjs`（13 项）覆盖契约校验与投影、自我模型四态、感知隔离与安全探测、状态迁移 / 快照 / 旧格式拒绝、反思触发与预算、演化生命周期、声明式增长校验、代码工具与 Node 宿主（路径越界、符号链接、前像哈希、预览、验证命令）、编码就绪、更新交接与恢复、未知副作用保留、分层健康、监督者观察期 / 回退 / 隔离、执行者租约与用户停止语义、独立运行自我上下文。
- 桌面测试：`test/self-evolution-desktop.test.ts`（3 项）覆盖系统提示自动注入自我上下文、任务结束后连续自我持久化、更新交接写入与重启恢复、分层启动自检。
- 既有测试按回归运行；`npm run typecheck` 通过。

## 五、桌面代码工作台、自动演化调度与更新安全（补充实现）

> 本轮把原先单列的六项接入完成；下面记录实际落地内容与仍然存在的限制，不把计划目标当成全部验证过的事实。

### 1. 桌面代码工作区服务、仓库信任与开工就绪

- `src/main/code/service.ts`：`DesktopCodeWorkspaceService` 是内核代码能力包的桌面宿主实现。文件树、读取、带前像校验的保存、diff、运行记录、代码会话都走同一份真实磁盘 / Git 状态；读取 / 保存 / 运行受 `assessCodeReadiness` 与权限档案约束。权限档案只读时即使调用方要求授权也不放行（返回 blocked）。
- `src/main/code/git.ts`：状态（已暂存 / 未暂存 / 未跟踪 / 冲突）、diff（工作区 / 暂存 / 全部）、提交历史、远端、逐文件暂存 / 取消暂存、提交、拉取、推送、丢弃；全部用参数数组调用 git，不经 shell；手动推送复用系统 Git 凭据。
- `src/main/code/trust.ts`：`code-trust.json` 保存用户明确登记的受信任仓库；`isRepoOrWorktreeTrusted` 让受信任仓库的 linked worktree 沿用同一信任决定；未信任仓库在就绪检查里被阻断。
- `src/main/code/worktree.ts`：在受信任仓库上创建独立 worktree 与新分支 `zhiliao/evolution-<时间>-<随机>`（放在应用数据目录 `evolution-worktrees/`），并只允许清理宿主创建的演化工作树。工作树只隔离文件，不是安全沙箱。
- 就绪检查要求仓库已受信任（用户模式同样要求）、工作区可读可写、权限档案允许写入与执行；自主演化模式还要求独立工作树与 Git。验证方式作为非必需检查：缺失时显示 degraded 而不是假装就绪。
- IPC / 预加载 / 共享类型：`src/main/code/ipc.ts`、`src/shared/code.ts`、`src/preload/index.ts`、`src/shared/api.ts` 暴露 `code:*` 接口与事件；`code:open`、`code:trust`、`code:prepare`、`code:save`、`code:diff`、`code:gitAction`、`code:run`、`code:ask`、`code:stopTask` 等。
- 代码就绪状态也写进内核自我模型（`SelfWorkspace.readiness`），自我上下文会显示“编码就绪：… / 不能编辑 / 原因”。

### 2. 桌面代码模式只暴露内核代码能力包

- 任务新增 `codeWorkspace: { root, mode: 'user' | 'evolution', authorized }` 绑定，持久化在任务里；恢复任务沿用原绑定，不因重启放宽。
- 任务开始前宿主再次检查就绪，未就绪直接拒绝启动；核对通过后在 Registry 注册内核代码能力包（`registerCodeCapability`），宿主实现即上面的桌面工作区服务。
- `src/main/code/mode.ts`：代码模式下从任务能力计划移除桌面的 `fs_read/fs_list/fs_search/fs_write/fs_append/fs_move/fs_delete/shell`，加入 `code_workspace/code_list/code_read/code_search/code_apply_patch/code_diff/code_verify`；只读任务、权限档案、`allowTools` / `denyTools` 仍按同一策略复核。系统提示追加“代码工作台模式”说明。
- 代码任务是新的任务来源 `code`：与普通对话共享单执行者前台位（不能同时开两个写入任务），事件只投给代码窗口，不会串进聊天浮层；`agent:start` / `agent:done` 等仍可在代码窗口聊天面板流式显示。
- `request_code_workspace` 工具（仅桌面对话可用）：模型提出结构化代码任务请求，宿主解析项目、登记意图、做就绪检查并打开代码工作台（阻断时窗口展示阻断项并聚焦提醒）；真正的写入从代码会话开始，不在当前聊天任务里并发生效。

### 3. 桌面代码工作台 UI

- `src/renderer/src/views/CodeApp.tsx` 与 `components/code/*`：顶部项目 / 分支 / 工作树 / 就绪状态 / 知了执行中 / 信任登记与项目管理；左侧带 Git 状态标记的文件树；中间多标签编辑器（保存前像校验、冲突提示、重新载入、行内红绿 diff 视图）与 Git 页（四组状态、暂存 / 取消暂存 / 丢弃、提交、历史、远端、拉取 / 推送）；底部“知了的命令”和用户终端分开；右侧可折叠聊天面板（流式文本、工具条目、停止任务）。
- 文件树改为真正的可折叠目录树：目录行可点击展开 / 折叠，默认全部折叠并记住每个项目的折叠状态；支持展开全部 / 折叠全部、按文件名或路径筛选、刷新、打开文件时自动展开祖先目录；目录聚合显示子孙变更数量。侧栏宽度可拖拽调整并记住，双击恢复默认。
- 编辑器换成 CodeMirror 6（`CodeEditorSurface.tsx`）：按扩展名提供 JavaScript / TypeScript / JSX / TSX、JSON、CSS、HTML / Vue / Svelte、Markdown、Python、Rust、Go、YAML、XML、SQL、C / C++、Java、PHP、Shell、Dockerfile、TOML 的语法高亮与基础缩进；带括号匹配、自动闭合、代码折叠、多光标、撤销历史、查找 / 替换、转到行；状态栏显示语言、行列、选区和保存状态。`⌘S` 保存、`⌘F` 查找、`⌘⌥G` 转到行。
- `⌘P` 快速打开文件（按文件名优先、路径兜底排序，上下键选择、Enter 打开），`⌘B` 显示 / 隐藏资源管理器，侧栏折叠状态持久化；工具栏提供查找 / 转到行入口。CRLF 文件的换行风格会保留。
- 文件树不再平铺被 Git 忽略的目录。Git 仓库用 `git ls-files --cached --others --exclude-standard` 生成可见文件集，`.cache`、`out` 等不再挤占 4000 个文件的上限；非 Git 目录使用常见忽略目录兜底。目录状态由子孙聚合（冲突优先）。
- 新增项目管理（`src/main/code/projects.ts` + `CodeProjectManager.tsx` + `code:projects / code:openProject / code:forgetProject / code:pinProject / code:revealProject`）：记录最近打开项目、当前项目与固定项目，显示信任 / 目录存在 / 当前状态；支持打开、固定、在 Finder 显示、信任 / 取消信任、从列表移除以及“打开其他文件夹”。移除只清理列表，不删除文件；当前项目不能直接移除。项目列表与信任登记分开，项目记忆不等于信任或编辑权限。
- `resolveRoot` 的优先级改为显式参数 → 代码工作台当前项目 → 设置里的项目根 → 主身份工作区；用户从代码窗口选目录、点“写代码”、发送代码目标时会更新当前项目与最近列表。
- 阻断卡片列出 checks / blockers / degradations；“窗口打开”与“允许编辑”分开：登记信任或点重新检查 / 发送目标后才授权，未授予权限档案的写入仍被阻断。
- “写代码”入口按用户补充要求移到聊天窗口**顶部图标栏**（截屏按钮之后、历史对话之前），点击打开代码工作台并指向当前项目根。
- 文件 tab 外部变化自动刷新；有未保存草稿的标签只标冲突不静默覆盖；运行记录通过事件与轮询刷新。

### 4. 空闲自动模型反思与自动演化调度

- `src/main/self/reflection-scheduler.ts`：宿主每 60 秒检查，满足“没有运行 / 等待 / 排队 / 暂停任务 + 距最近真实活动超过阈值”才评估；逐个身份读取连续自我、最近失败、承诺、未知、最近完成，交给内核 `evaluateReflectionTriggers` / `evaluateReflectionFromState`；只有 `requiresModel` 的触发才调用模型，纯事实变化不调用。
- 预算：每日调用上限按本地日期重置、最短尝试间隔（失败也计入，避免无界重试）、模型调用超时与 Abort；失败 / 非 JSON 只记录 `lastError`，不抛到主进程。
- 反思只依据真实事实 JSON，输出允许“不改变”；结果写入内核演化状态（意图、演化目标、承诺调整）与连续自我 `extensions.desktopReflections`，状态原子写到 `self/reflection-state.json`。
- 自动执行默认关闭。开启且反思给出第 4 层及以上演化目标时，默认执行器先检查受信任仓库与 Git，再**新建独立工作树与分支**，以 `codeWorkspace.mode: 'evolution'` 启动代码任务（`source: 'code'`）；未就绪、未信任或执行失败只记录原因并保留演化目标。第 1–3 层（认识 / 记忆 / 技能声明）只记录，不自动安装。
- 自动演化任务收尾（`settleEvolutionExecution`）：任务结束且运行时验收为 `verified` 时，宿主在独立工作树中提交改动（`zhiliao: 自主演化 <标题>`），记录候选分支 / 提交 / 工作树并调用 `completeEvolution` 标记成功；未验证、失败、停止或提交失败都记录原因、保留工作树现场，不自动提交。提交前会确认目录是 linked worktree 而不是用户主工作区；演化提示词要求 `finish` 附带可机检的 checks。自动推送候选分支仍未接入（需要独立的演化凭据与配置，不能用用户推送主分支的凭据代替）。
- 设置：`selfEvolution`（启用、空闲分钟、最短间隔、每日上限、自动执行），设置页新增“自动演化”分区。
- 用户全局停止快捷键会通知调度器停止当前反思；`agent:stopped` 也会刷新活动时间。
- 反思中需要用户回答的问题（`askUser`）通过 `publishQuestion` 投递到收件箱：标题「知了想问你一个问题」，摘要为问题、原因为依据，来源标记为自我反思，按身份 + 问题内容去重；`lastQuestion` 继续保存在调度状态。

### 5. 身份镜像作为独立图片消息进入多模态请求

- `src/main/self/identity-image.ts`：用 `@napi-rs/canvas` 把身份配置渲染的 SVG 栅格化为 PNG data URL，带缓存与摘要。
- `runtime.ts` 的 `ensureIdentityMirror`：把镜像作为**独立图片消息**（文字标签 + 用途说明 + 不可点击声明 + `image_url`）放进模型上下文；每个任务一次，恢复检查点中已有时不重复；栅格化失败只保留自我上下文里的文字说明，不阻断任务。图片仅用于认识自己与同伴，桌面截图仍隐藏知了窗口。

### 6. 外部进程监督者、版本槽安装器、独立更新器与启动握手

- `scripts/supervisor/`：独立 Node 入口，复用内核 `UpdateSupervisor` 状态机；`supervisor.ts` 负责外部常驻调度、进程守护、版本切换与回退；`installer.ts` 把 DMG / .app 安装到 `versions/<slot>/知了.app`，校验版本、codesign、spctl（策略可配，默认 warn）与 sha256；`updater.ts` 是独立更新器，核验来源 / 摘要 / 签名（可选 TeamIdentifier / 清单 CMS 签名）后登记候选并请求切换；`protocol.ts` 定义握手与请求；`process-host.ts`、`lock.ts` 管理子进程与单实例。
- 构建：`npm run build:supervisor`（`postbuild` 自动执行）产出 `out/supervisor/{supervisor,updater}.mjs`、manifest 与 SHA256SUMS；`electron-builder.yml` 随包附加；`scripts/supervisor/install-launchagent.sh` 可安装 LaunchAgent，使监督者不随被更新应用退出。
- 应用侧 `src/main/self/supervisor-bridge.ts`：只在由监督者启动（设置 `ZHILIAO_VERSION_SLOT`）时生效；写启动握手（starting → 启动自检后 healthy / degraded，带 `rollbackRecommended`、版本自身失败 / 外部降级分开）、15 秒心跳、退出时写 stopping 原因。`supervisorInfo()` / `supervisorStatus()` 供界面读取当前 / 稳定 / 候选 / 隔离 / 最近回退原因。
- 接线：`src/main/index.ts` 启动握手并退出时停止；`update:install` 先写连续自我交接，再在监督者已安装时委托给独立更新器（失败不回退到打开 DMG，避免误导），未安装时保留原手工 DMG 流程；更新设置页显示监督者状态。
- 自我更新（0.19.0）：`src/main/self/self-update.ts` 把第 5–6 层候选从「只提交到独立工作树」推进到可审查、可合并、可自签名构建并交给独立更新器；设置页「自主演化」提供候选差异 / 验证结果、合并 / 放弃与「允许知了完成自我更新」开关（默认关闭）。宿主只执行固定命令白名单，安全边界文件改动默认拒绝；保留本地固定自签名，不推送、不发布。
- 限制：当前发布仍是 adhoc / 自签 DMG，正式自动更新需要 Developer ID、公证与 `ZHILIAO_UPDATE_TEAM_ID` / `ZHILIAO_UPDATE_REQUIRE_TEAM_ID=1` / `ZHILIAO_UPDATE_SPCTL_POLICY=require`；LaunchAgent 需用户显式安装，不自动安装；版本槽与当前版本共用 userData，靠单执行者租约和“先停当前再起候选”保证单写者，没有每槽状态副本 / 凭据隔离；手工 DMG 覆盖 `/Applications` 会绕过监督者且不自动迁移 state；活动版本心跳变旧目前不会自动回退（只处理显式版本失败握手或进程退出）。详见 [监督者说明](../supervisor.md)。

### 7. 验证（本轮新增）

- `test/code-workspace-desktop.test.ts`（6 项）：信任登记与信任前 / 权限确认前阻断、前像校验保存与冲突、文件树状态 / diff / 暂存 / 用户与知了命令分开、代码模式工具收窄与只读档案、身份镜像 PNG 与模型请求中的独立图片消息、受信任仓库独立演化工作树的就绪与未信任拒绝。
- `test/self-reflection-scheduler.test.ts`（9 项）：忙碌不触发、空闲阈值、触发后持久化意图 / 演化 / 自我记录、每日预算与日期重置、模型失败隔离、开关关闭、纯事实不调用模型、自动执行只对第 4 层及以上生效。
- `test/update-supervisor.test.ts`（22 项）：版本槽安装与签名校验输入、候选登记、握手健康 / 观察期 / 激活、回退、连续失败隔离、稳定版本自身失败不假回退、握手缺失 / 超时回退、请求处理、单实例锁等（注入假进程 / 假命令 / 假网络）。
- `npm run typecheck` 通过；回归包括 `test/self-evolution-desktop.test.ts`、`test/updater.test.ts`、`test/capability-plan.test.ts`、`test/agents-runtime.test.ts`、`test/settings-registry.test.ts`、`test/settings-deeplink.test.ts` 等。

## 八、仍然存在的限制 / 后续

- 自动演化已能在任务验收通过后提交候选并 `completeEvolution`；还没有自动推送候选分支 / 触发外部流水线，也没有把用户在收件箱的回答自动带进下一次反思。
- 反思中的问题已冒泡到收件箱，但收件箱回答与演化上下文还没有自动关联；同一问题按内容去重，用户换一个表述重问会产生新条目。
- 代码工作台编辑器已是 CodeMirror 6，有语法高亮、折叠、多光标、查找替换与快速打开；但还没有完整 LSP / 类型检查 / 跳转定义 / 重构，也没有 minimap 与格式化器集成；用户终端仍是命令面板形态（无 PTY、颜色与全屏终端交互）；文件级暂存已实现，逐块暂存留待以后。
- 文件树默认隐藏 Git 忽略文件，暂未提供“显示已忽略文件”开关；非 Git 目录使用固定忽略名单。
- 代码工作台聊天面板的持久化消息与流式本地消息使用启发式去重；关闭 / 重启窗口后聊天上下文主要依赖代码会话记录。
- 监督者：见上一节的发布签名、LaunchAgent 安装、版本槽状态隔离与心跳老化回退限制。
- 没有桌面 UI 端到端自动化测试；界面行为通过 web 类型检查、渲染层构建与纯函数验证，主进程通过 vitest 覆盖。
