# 最小独立运行与能力自生长实现记录

> 对应 [zhiliao-core 最小独立运行与能力自生长计划](core-standalone-and-self-growth-plan.md)。  
> 日期：2026-12-30（0.19.0 补充权限粒度、待授权卸载与自我更新）。  
> 范围：内核扩展声明与获取计划、默认最小运行时的可执行扩展运行时 / 长驻服务 / 最小监督入口、反思到扩展获取的闭环、桌面宿主接线与设置界面。  
> 未完成或受环境限制的部分在文末单列，不把计划目标当成已经全部验证的事实。

## 一、内核侧：扩展声明沿用统一手脚契约

新增 [`vendor/zhiliao-core/src/extensions/types.ts`](../../vendor/zhiliao-core/src/extensions/types.ts)，内核主入口导出：

- `ExtensionManifest`（`formatVersion: 1`）：扩展包 id / 名称 / 语义化版本 / 入口 / 运行时（当前仅 `node`）/ 工具声明 / 扩展级权限 / 资源与调用上限 / 隔离验证用例。
- 每个工具声明直接包含**完整 `HandContract`** 与 `inputSchema`，通过 `validateHandContract`、`HAND_CONTRACT_VERSION`、`HAND_ADAPTER_INTERFACE_VERSIONS` 校验；没有第二套身份、权限、就绪、结果或版本语义。
- `validateExtensionManifest` / `assertExtensionManifest`：命名空间与 `packageId` 必须等于扩展 id、能力 id 必须以 `${id}:` 开头、来源只能是 `local` 或 `generated`、入口必须是扩展根目录内相对路径、重复工具名拒绝、凭据值拒绝。工具契约里的必需权限没有列进扩展级权限时给出警告。
- `collectExtensionPermissions` / `requiredExtensionPermissions` / `missingExtensionPermissions`：权限覆盖语义；`filesystem:write` 覆盖 `write` 所需范围、`path:/repo` 覆盖 `path:/repo/sub`，`execute / connect / use` 不互相推导。
- `contractsWithHostFacts`：宿主用真实安装 / 可用 / 授权 / 验证事实覆盖契约里的 `readiness` / `health`，声明对象本身不被修改。
- `buildExtensionAcquisitionPlan`（[`self/extension-growth.ts`](../../vendor/zhiliao-core/src/self/extension-growth.ts)）：从能力缺口或第 4 层（`new-extension-code`）演化记录生成获取计划；低于第 4 层、已结束、缺依据或缺验收标准的计划被拒绝。计划强制 `preferDeclarativeFirst`、`isolatedVerification`、`requireUserApprovalForNewPermissions`。
- `EvolutionManager.get(id)` 让宿主在不改状态的情况下读取演化目标当前状态。
- `EvolutionManager.waitForApproval`：扩展已安装但缺权限 / 凭据时，把演化目标退回 `accepted` 并记录 `pendingApproval`（扩展 id、缺失范围、原因），不把未完成状态留成 `executing`，也不计作失败尝试；对应意图同步退回 `accepted`。
- `reconcileExtensionGrowthApproval`（[`runtime/growth.ts`](../../vendor/zhiliao-core/src/runtime/growth.ts)）：只在运行时里扩展真为 `active` 时，把等待中的演化目标结算为 `succeeded`；用户批准动作本身不直接记成功。

## 二、默认最小运行时

新增 `vendor/zhiliao-core/src/runtime/`，作为**独立入口** `./runtime` 发布（`dist/runtime/index.js`），不进入内核主入口，内核库本身仍不导入操作系统执行器。

### 1. 扩展子进程协议与沙箱

- `extension-runner-source.ts`：受信任的子进程入口源码，运行时写到扩展状态目录后由宿主启动。子进程与内核 / 宿主不同进程；扩展自己的 `console` / `stdout` 输出转成日志消息，不能破坏 JSON 行协议。入口导出 `createExtension(context)` 返回 `{ tools: { 工具名: async (args, ctx) => result } }` 或 `{ invoke }`。
- `sandbox.ts`：构造 Node 权限模型参数（`--permission`、`--allow-fs-read/write`、`--allow-net`、`--allow-child-process`、`--max-old-space-size`）、最小环境变量（`HOME` / `TMPDIR` 指向扩展自己的数据目录）、独立 cwd。路径规范化为真实路径，兼容 macOS `/var`、`/tmp` 符号链接。
- 当前 Node 无法强制某项已授权权限时，默认拒绝启用（`unsupported_permission`），除非宿主显式配置 `allowUnenforcedPermissions`。
- UI 范围当前没有执行器；`command` 范围映射为允许子进程（没有逐命令白名单，见限制）。

### 2. 扩展运行时

[`runtime/extension-runtime.ts`](../../vendor/zhiliao-core/src/runtime/extension-runtime.ts) 的 `ExtensionRuntime`：

- **安装**：读取并校验清单 → 安全遍历（拒绝符号链接、越界、超过 2000 文件 / 50MB / 8 层）→ 复制到受管临时目录 → 隔离验证 → 版本目录原子换入。版本不可变：同 id 同版本不同内容拒绝覆盖。
- **隔离验证** `verifyDirectory`：每个工具跑 `runHandConsistencyChecks`；验证用例只能针对只读、无外部副作用的工具；在临时数据目录与临时工作区里启动子进程实际调用，不授予网络、命令、凭据和真实用户路径；写一份验证记录到 `verifications/`。
- **权限**：`ExtensionPermissionPolicy` 区分预授权范围与用户显式批准。`missingExtensionPermissions` 有缺失时返回 `needs_approval` 和缺少的范围；只有 `approve: true` 才写入授权记录。凭据只声明名字，实际值由宿主在调用时通过 `credentialValues` 提供；没有值时不启用（`missing_credential`）。
- **生命周期**：`activate` / `disable` / `uninstall` / `rollback` / `restart`。名称冲突不会静默覆盖；停用与崩溃都会把工具从已挂载的 ToolRegistry 移除，但能力描述仍显示为停用 / 不可用。回滚失败会尝试恢复原活动版本。
- **进程与故障隔离**：每个扩展独立进程；调用有超时、`AbortSignal` 取消、并发由协议串行处理、输出截断由 ToolRegistry 处理；进程崩溃标记 `failed` / `health: error`，拒绝等待中的调用，内核不退出。可显式 `restart` 恢复。
- **持久化**：`state.json` 版本化；未知格式版本拒绝启动并保留原文件。每个扩展有独立数据目录；默认卸载保留数据。`initialize()` 清理崩溃遗留的 staging 目录，并重新挂载记录里标记启用的扩展。
- **工具投影**：通过 `projectToolSpec` 把契约投影成普通工具；`describe()` 把真实状态投影成 `CapabilityDescriptor`，内核看到的是正常能力。
- **状态映射**：扩展 id 在磁盘上使用 `ext__name` 安全目录名；记录保留历史（安装 / 启用 / 停用 / 失败 / 回滚）。

### 3. 最小长驻服务与进程监督

- `StandaloneRuntime`（[`runtime/service.ts`](../../vendor/zhiliao-core/src/runtime/service.ts)）：
  - 通过 `KernelService` 持有单执行者租约，写 `kernel-service/service-status.json` 并定时心跳；第二个实例只能读状态，`start()` 返回拒绝原因。
  - 按间隔调用内核 `run()`，任务开始时把当前启用的扩展接入普通工具表，任务结束释放；每次 tick 清理已退出进程遗留的 `.running` 锁。
  - 默认向任务提供内核代码能力包（`code_workspace` / `code_read` / `code_apply_patch` / `code_verify` 等）：受控在工作区内读写与打补丁，命令按白名单（默认 `node` / `npm` / `npx` / `git` / `python3`）执行，默认不联网；可用 `codeExecution` 选项收窄或关闭。
  - 写 `runtime/status.json` 与 `runtime/events.jsonl`（start / tick / idle / reflection / growth / error / stop），供无窗口客户端重连读取。
  - 关闭时停止全部扩展子进程、释放租约并记录停止原因（user / update / shutdown / error）。
- `runtime/reflection.ts`：默认模型反思适配器，把反思事实与结构化结果约定翻译成一次有界模型调用；触发、预算、意图 / 演化记录仍由内核决定。`parseReflectionOutcome` 支持 noChange / updateSelfModel / newIntent / capabilityChange / askUser / adjustCommitment，非法 need / 缺验收标准被拒绝。
- 服务空闲 tick 后可选（默认 CLI 开启，可由环境变量关闭）：
  1. `reflectOnce()`：`evaluateReflectionFromState` 发现有模型触发条件 → 每日预算 + 最小间隔 → `runReflection` → `EvolutionManager.recordReflection`；
  2. `processPendingEvolutions()`：读取第 4 层 pending 演化 → `buildExtensionAcquisitionPlan` → `runExtensionGrowth` → 成功后演化记为 succeeded；
  3. 下一轮 `run()` 的感知看到新工具，模型自然可用。
- `runStandaloneSupervisor`（[`runtime/supervisor.ts`](../../vendor/zhiliao-core/src/runtime/supervisor.ts)）：在内核服务进程之外启动、保活、识别崩溃与重启子进程；子进程退出后读取执行者租约的停止原因，`user` / `update` 不再拉起；连续重启超过上限后放弃。它与桌面版本槽监督者职责不同（不负责软件升级）。
- `processPendingEvolutions` 会先检查等待授权的演化：用户在外部批准并启用扩展后，下一 tick 用真实 `active` 状态结算；重启后也会接续上次中断的 `executing` 第 4 层目标（仍受获取计划的尝试上限约束）。
- 权限边界文件 [`runtime/policy.ts`](../../vendor/zhiliao-core/src/runtime/policy.ts)：`<ZHILIAO_HOME>/extension-policy.json`；首次读取写默认配置（工作区读写 + 扩展数据目录），未知格式版本拒绝覆盖；`autoActivate` / `autoGrow` / `credentialValues` / `allowUnenforcedPermissions` 都由宿主配置。

### 4. CLI

`zhiliao-core` 新增（同时 `run` 也加载已启用扩展）：

```sh
zhiliao-core service [间隔毫秒]   # 无窗口长驻最小运行时
zhiliao-core supervise            # 在服务进程之外守护并重启它
zhiliao-core status               # 读取 runtime 与 kernel-service 状态
zhiliao-core ext list
zhiliao-core ext describe
zhiliao-core ext verify <目录>
zhiliao-core ext install <目录> [--no-activate] [--approve]
zhiliao-core ext enable <扩展id> [--approve]
zhiliao-core ext disable <扩展id>
zhiliao-core ext uninstall <扩展id> [--remove-data]
zhiliao-core ext rollback <扩展id> [版本]
zhiliao-core ext restart <扩展id>
```

环境变量：`ZHILIAO_HOME`、`ROUTERPLUS_*`（模型连接）、`ZHILIAO_SERVICE_INTERVAL_MS`、`ZHILIAO_EXTENSION_GROWTH=0`（关闭自动反思 / 获取）、`ZHILIAO_REFLECTION_MIN_INTERVAL_MS`、`ZHILIAO_REFLECTION_MAX_PER_DAY`。

## 三、自我生长闭环

[`runtime/growth.ts`](../../vendor/zhiliao-core/src/runtime/growth.ts) 的 `runExtensionGrowth`：

1. 获取计划来自能力缺口 / 第 4 层演化；
2. 作者（模型或测试注入）返回候选文件；文件先按路径 / 大小 / 重复校验，再通过宿主 `CodeWorkspaceHost.applyPatch` 写入**全新候选目录**，内核不直接写盘；
3. `verifyDirectory` 在临时权限 / 临时环境做结构、一致性与只读声明用例；
4. 失败把真实原因带进下一次作者请求，达到计划尝试上限后停止并记录失败；
5. 安装后按策略启用：预授权范围内自动完成（即使宿主 `autoActivate: false` 也显式尝试启用）；超出范围返回 `needs-approval` 与缺少的权限，不自行授予，并把演化目标置为等待授权的 `accepted`；
6. 成功调用可选 `refresh` 回调刷新自我模型 / 感知，并写入演化记录（`completeEvolution` 成功、候选安装位置、验证说明）。

`createModelExtensionAuthor` 生成受限 JSON 输出约定（manifest + 入口文件），不调用工具；`buildExtensionAuthorPrompt` 把预授权范围、现有工具、验收标准、上次真实失败带入提示。

测试覆盖：从停滞承诺触发反思 → 形成第 4 层演化 → 获取计划 → 作者写出 → 隔离验证 → 安装启用 → 下一任务调用成功。

## 四、桌面宿主接线

- [`src/main/extensions/service.ts`](../../src/main/extensions/service.ts)：
  - 每个身份独立扩展状态目录 `data/extensions/<agentId>/`、独立扩展进程；
  - 权限策略来自该身份的权限档案与工作区：默认只预授权工作区读写与扩展数据目录；网络 / 命令 / 界面 / 其他路径与凭据需要用户明确同意；桌面策略 `autoActivate: false`，安装后默认停用；
  - 任务开始时 `attachDesktopExtensions` 把扩展工具并入任务的普通 `ToolRegistry`，任务结束时在 `finalize` 中解绑；
  - `initializeDesktopExtensions` 启动时恢复，`closeDesktopExtensions` 退出时回收子进程；
  - `desktopExtensionDescriptors` / `desktopExtensionToolNames` 供能力目录使用，避免与 `registry-tools` 重复登记；停用 / 崩溃 / 待授权状态也进入能力目录与自我模型；
  - `previewDesktopExtension` 安装前只读预览清单、工具、必需权限、凭据名与验证用例。
- 桌面扩展工具仍经过身份工具范围、权限档案、风险确认、任务能力计划与运行中撤销；没有绕过审批的新执行入口。
- IPC / preload / 共享类型：`extensions:list|preview|install|enable|disable|rollback|uninstall`，变更广播 `extensions:changed` 并触发 `agentRuntime.notifyCapabilityChanged`；扩展工具风险等级来自其手脚契约。
- 桌面自生长（[`src/main/extensions/growth.ts`](../../src/main/extensions/growth.ts)）：复用内核 `runExtensionGrowth`，把桌面权限策略与当前总结模型接入作者、隔离验证、安装和启用；每次获取计划、尝试次数、验证用例、缺权限原因写入 `data/extensions/<agentId>/growth-history.json`。
  - 反思确认第 4 层演化且用户开启「自动执行代码类演化」时，调度器直接走自生长闭环；第 5–6 层仍走受信任仓库的独立工作树任务。
  - 桌面策略保持不自动授予新增权限：预授权范围内自动启用，网络 / 命令 / 凭据等停在 `needs-approval`；用户在设置页启用并批准后，IPC 调用 `reconcileDesktopGrowth` 用运行时真实状态结算演化目标。
- IPC / preload / 共享类型新增 `extensions:growth`（读取最近获取记录与待获取的第 4 层目标）和 `extensions:grow`（手动触发一次获取，不新开绕过权限的执行入口）；变更广播 `extensions:changed` 并触发 `agentRuntime.notifyCapabilityChanged`。
- 设置页「能力包」新增「可执行扩展」区（[`ExtensionsSection.tsx`](../../src/renderer/src/components/settings/ExtensionsSection.tsx)）：按身份查看真实状态 / 版本 / 工具 / 权限，安装目录前预览确认，启用时对新增权限二次确认，支持停用 / 启用 / 回滚 / 卸载；还提供「让它自己补一项能力」（输入能力目标）、待获取的第 4 层演化目标列表和最近的自我生长记录，展示阶段、隔离验证通过数、缺权限与失败原因。

## 五、验证

- 内核：`vendor/zhiliao-core/test/extensions.test.mjs`（26 项）覆盖清单与契约校验、权限覆盖语义、宿主事实覆盖就绪、获取计划、安装 / 验证 / 调用 / 停用 / 启用 / 卸载、重启重新挂载、崩溃隔离与重启、超时、权限越界沙箱拒绝、联网与凭据审批、不可强制权限拒绝、版本不可变与回滚、自生长成功 / 重试 / 权限停下与批准后结算 / 重启中断恢复、宿主关闭自动启用时仍按预授权显式启用、模型作者提示与解析、最小服务 tick / 租约 / 事件 / 状态、第二实例被拒、监督者崩溃重启与用户停止、状态格式版本拒绝、反思解析、反思驱动的完整闭环。
- 内核原有测试全部回归通过：`cd vendor/zhiliao-core && npm test`（64 项通过）。
- 桌面：`test/executable-extensions-desktop.test.ts`（2 项）覆盖安装 → 任务中作为普通工具调用 → 能力目录 / 自我模型可见 → 停用 / 卸载，以及超出桌面预授权范围时安装默认停用、启用需用户决定。
- 桌面自生长：`test/executable-extensions-growth-desktop.test.ts`（3 项）覆盖第 4 层演化自动获取并在预授权内启用、从用户描述目标创建第 4 层演化并获取、缺权限时停下且批准后才结算演化目标。
- 桌面回归：`test/agents-runtime.test.ts`、`test/self-evolution-desktop.test.ts`、`test/capability-plan.test.ts`、`test/code-workspace-desktop.test.ts` 通过。
- `npm run typecheck` 通过。

## 六、0.19.0 补充：权限粒度、放弃路径与自我更新

### 1. 扩展命令白名单与网络域名 / 代理策略

- 内核 `runtime/extension-guard-source.ts` 生成扩展子进程策略守卫，`buildExtensionSandbox` 在扩展授予了 `command` / `network` 范围且宿主配置了更细策略时，用 Node 的 `--import` 在扩展模块加载前预加载；策略经环境变量传入并保存在闭包中。
- `commandAllowlist` 只允许匹配的命令名或前缀（如 `node`、`npm test`、`bash scripts/package.sh`；空数组拒绝全部）；`networkPolicy.domains` 支持精确主机 / IP、`*.example.com` 与 `.example.com`，空数组拒绝全部；`networkPolicy.proxy` 只允许直连指定代理并设置标准代理环境变量。未配置这些字段时沿用已授权的整个范围。
- 守卫包住 `child_process` 的公开入口与 `net.Socket.prototype.connect`，越界分别以 `ERR_ZHILIAO_COMMAND_NOT_ALLOWED` / `ERR_ZHILIAO_NETWORK_NOT_ALLOWED` 失败。它是进程内策略层，不是操作系统沙箱；真正的边界仍是 Node 权限模型。
- `extension-policy.json` 与桌面 `data/extension-policy.json` 都支持这些字段。桌面文件还可 `preauthorize: { command, network }` 显式预授权，但安装后仍默认停用，需用户启用；文件损坏或格式未知会被忽略，不会扩大授权。
- 内核测试新增沙箱守卫注入、策略文件校验与真实子进程命令 / 域名拦截；桌面新增权限策略文件测试。Node 基线提升为 26+。

### 2. 等待授权扩展的卸载 / 放弃

- 卸载扩展时，`abandonPendingExtensionGrowth` 把仍挂在该扩展上的第 4 层 `pendingApproval` 演化目标标记为 `abandoned`，并把对应获取记录从等待授权改为失败并写明原因，界面不再出现无法操作的「等待授权」目标；其他扩展的待授权目标不受影响。

### 3. 第 5–6 层候选审查与自我更新

- 新增 `self/self-update.ts` 与 IPC `evolution:candidates|candidate|merge|abandon|selfUpdate`：设置页「自主演化」列出验证通过的代码候选，提供差异、验证结果、改动文件、是否已合并与安全边界文件提示；用户可合并到受信任仓库主工作区或放弃（清理宿主创建的工作树和分支并标记演化目标放弃）。已合并候选不能从放弃入口回退。
- 合并前要求主工作区干净，冲突会中止并保留候选现场；只接受宿主创建、受信任仓库内且 HEAD 与记录一致的候选工作树。
- 用户开启「允许知了完成自我更新」（`selfEvolution.autoUpdate`，默认关闭）后，验证通过的候选会在宿主侧继续：合并 → 必要时提升 patch 版本并提交 → `npm run typecheck` → `npm run dist`（本地固定自签名）→ 写更新交接 → 交给独立更新器 / 版本监督者。命令是宿主固定白名单，模型不能追加；不推送、不发布。
- 改动 `.signing`、`build`、打包 / 监督者脚本、`package.json`、权限与策略等安全边界文件时，自动更新默认拒绝；界面人工确认后才能继续。没有安装外部监督者时停在安装阶段并明确返回安装包位置，不会假装完成更新。
- 新增桌面测试 `test/self-update-desktop.test.ts`（候选列表 / 差异 / 合并 / 放弃、保护路径拦截、固定命令白名单与自签名构建后交接、版本提升与监督者缺失）与 `test/extension-pending-uninstall.test.ts`。

## 七、仍然存在的限制 / 后续

> 注：本节部分 0.19.0 限制已在后续轮次解决（凭据录入 / 加密存储、协作取消与进度、独立服务认证客户端 API、事件源唤醒、内核版本槽自更新等），以 [kernel-self-update.md](kernel-self-update.md) 与 [remaining-todos.md](../remaining-todos.md) 为准。

- **Node 权限模型依赖**：网络 / 子进程 / 文件范围强制依赖 Node 26+ 的权限模型（`--permission`、`--allow-net`、`--allow-child-process`）。旧版 Node 上，需要这些权限的扩展默认拒绝启用；宿主显式允许“未强制权限”时必须自行说明风险。
- **命令 / 网络粒度**：0.19.0 已提供宿主配置的命令白名单与网络域名 / 代理策略，但守卫是进程内策略层，不提供操作系统级过滤；`ui` 范围当前仍无法在默认最小运行时执行，继续默认拒绝启用。
- **隔离验证范围**：安装前自动验证只运行清单声明的只读、无外部副作用用例；需要写入、联网或凭据的集成行为在批准 / 启用后由 `verifyActiveExtension` 在真实环境验证并记录（未自动验证的行为会明确记入获取历史）。安装前不会为了测试而给候选授予这些权限。
- **桌面自动生长的开关与范围**：桌面第 4 层自动获取仍受「启用空闲自动反思」+「自动执行代码类演化」两个开关约束，默认不自动执行；第 5–6 层验证通过后会留下候选供审查，只有再开启「允许知了完成自我更新」才由宿主合并、提升版本、自签名构建并交给独立更新器。获取过程中的新增权限 / 凭据仍须用户批准，桌面 IPC 不开放自动授权参数。
- **凭据**：桌面设置页已支持按扩展录入 / 轮换 / 清除凭据，值用 Electron safeStorage 加密保存（0600），按扩展 id 注入；缺失时扩展保持停用并标记 `needs-config`。默认最小运行时仍可通过 `extension-policy.json` 的 `credentialValues` / `credentialValuesByExtension` 提供。
- **协作取消与进度**：扩展协议已支持 `cancel` 消息、`context.signal`、`context.progress()` 与 `partial` 结果；宿主先发协作取消，经有界宽限后仍强制回收子进程，进度按每次调用有界转发。
- **扩展管理界面**：已提供身份选择、安装预览、启用 / 停用 / 回滚 / 卸载；还没有扩展图标、按工具开关、自动更新源或发布签名校验（安装只信任用户选择的本地目录）。可执行扩展与软件版本槽升级是两条路径，后者仍由外部监督者 / 更新器负责。
- **服务调度**：最小服务支持宿主配置的文件 / 目录事件源（`eventSources.watchPaths`，CLI 用 `ZHILIAO_WATCH_PATHS`）防抖唤醒正常 tick；`zhiliao-core service` 提供只绑定 127.0.0.1、bearer token 认证的客户端 API（状态 / 分页事件 / 受控 stop），窗口客户端尚未改为使用该 API。
- **自我更新的外部条件**：完整桌面应用仍走自签名 DMG + 外部监督者 / 独立更新器（没有监督者时停在安装阶段）；内核与插件现在由应用自身携带源码 / 工具链 / 测试 / 本地签名，可在应用内切换版本槽并回滚，详见 [kernel-self-update.md](kernel-self-update.md)。
