# 能力内核改造记录（Interoperable Context · 第一批）

> 对应 [interoperable-context-plan.md](./interoperable-context-plan.md) 的阶段 0–5，全部已落地。
> 日期：2026-12-26。决策见 [ADR 0001](../adr/0001-interoperable-context-boundaries.md)；阶段 5 细节见 [特权能力宿主](../privileged-capability-host.md)。

## 已落地

### 1. zhiliao-core 里的统一能力层

新增内核模块 [`vendor/zhiliao-core/src/capability/`](../../vendor/zhiliao-core/src/capability/)：

| 文件 | 职责 |
| --- | --- |
| `types.ts` | `CapabilityDescriptor`、`TaskCapabilityContext`、`TaskCapabilityPlan` 等纯数据契约 |
| `catalog.ts` | `CapabilityProvider`、只读 `CapabilityCatalog`、`collectCapabilityCatalog`（单 Provider 失败隔离、按 id 去重） |
| `descriptors.ts` | `ToolRegistry` / `Skill` 的通用适配器，生成带命名空间的 descriptor id 与 packageId |
| `resolver.ts` | 纯函数 `resolveTaskCapabilityPlan`：Catalog + Selector → 确定性计划（revision、grants、provenance、excluded） |
| `agents-md.ts` | 按「工作区根 → 目标目录」链读取 `AGENTS.md`，限制大小、拒绝越界符号链接、保留 sha256 与层级 |
| `context.ts` | AGENTS.md / `settings.project.instructions` → context descriptor |
| `agent-skills.ts` | Agent Skills 规范校验（标准字段、宿主扩展字段分离、目录一致、目录越界保护） |
| `agent-plugins.ts` | Agent Plugins 1.1.0 只读预览：`plugin.json`、`skills/`、`mcp.json`；hooks 明确报告不支持、不执行；MCP 逐 Server 校验与失败隔离 |

`vendor/zhiliao-core/src/index.ts` 导出上述全部 API。

### 2. 内核运行时只消费确定的计划

- `AgentSession.setCapabilityPlan(plan)` 之后，`request()` 默认只把 `plan.tools` 里的工具交给模型；没有计划时保持旧行为。
- standalone `run()` 在任务开始时构建目录并解析一次计划；`adapt` 显式改变能力后重新解析（新 revision）。
- standalone 的系统提示从 `plan.context` 渲染 AGENTS.md，从 `plan.skills` 过滤 Skill 文本。

### 3. 桌面端只读装配

- [`src/main/capability/inventory.ts`](../../src/main/capability/inventory.ts)：把 `ToolRegistry`、`SkillManager`（新增 `listAll()`）、`McpManager`、自定义工具配置、项目设置和 AGENTS.md 接成 Provider。
- [`src/main/capability/resolver.ts`](../../src/main/capability/resolver.ts)：身份 / 权限 / 任务策略层，接到内核 Resolver。
- [`src/main/capability/tool-policy.ts`](../../src/main/capability/tool-policy.ts)：原来的 `Runtime.toolAllowed` 抽成纯函数，Resolver 与 Runtime 共用一份规则。
- `TaskCapabilityPlan` 在任务开始时计算，写入 `capability_plan` 任务事件；`agentRuntime.getCapabilityPlan(taskId)` 可随时读取（运行中读内存，结束后读事件）。
- 系统提示里的项目指令 / AGENTS.md / Skill 索引改为从 `state.capabilityPlan` 渲染；来源标签保留在 Skill 索引与指令小节。
- Runtime 的即时检查只做「在计划内 + 仍然满足当前策略」的收紧，不会在任务中扩大授权。`mcp_config` / `save_skill` 这类显式能力变更会刷新计划并产生新 revision。
- MCP 的 deferred 工具通过 `availableTools()` 快照进入计划，因此 `tool_search` 发现后仍可直接调用，权限没有放宽。

### 4. Agent Plugins / Agent Skills 安装生命周期（阶段 2 收尾）

- [`src/main/capability/records.ts`](../../src/main/capability/records.ts)：安装记录持久化（`capability/installations.json`）与受管目录约定。
- [`src/main/capability/installations.ts`](../../src/main/capability/installations.ts)：
  - `previewCapabilityInstall()` 只读预览（Skills / MCP / hooks 不支持项 / 冲突 / 要求的权限）；
  - `installCapability()` 复制到隔离 `.staging` 目录 → 重新校验并核对内容哈希 → 移入受管目录 → 写入启用状态为 false 的 MCP 配置与安装记录；任一步失败回滚，不留半成品；
  - `setCapabilityInstallEnabled()` / `upgradeCapability()` / `uninstallCapability()`；
  - 限制：最多 2000 个文件、50MB、8 层目录，拒绝任何符号链接；卸载默认保留 `${PLUGIN_DATA}`，升级保留数据目录与已启用状态。
- [`src/main/capability/installed-skills.ts`](../../src/main/capability/installed-skills.ts)：把已安装的 Agent Skills 按规范校验后翻译成 SkillManager 的 `Skill`；`SkillManager.listAll()` 合并它们，同名时内置 / 用户 Skill 优先。停用安装后 Skill 不再可加载，但仍在目录中并给出停用原因。
- `mcp.json` 映射：Server 名带插件命名空间（`<plugin>.<server>`）；`${PLUGIN_ROOT}` / `${PLUGIN_DATA}` 按受管目录展开；`cwd` 字段已纳入 MCP 配置与子进程启动；`streamable-http` 映射为 `http`，旧 `sse` 明确报告不支持并跳过；安装后 `enabled: false`。升级时保留宿主侧的 `tools` / `exposure` / `timeoutMs` / `oauth` 配置。
- 来源：已安装 Skill / MCP 的 descriptor `origin` 为 `agent-plugin` / `agent-skill`，`packageId` 为安装 id，`source` 标明安装包名；停用的安装进入目录的 `excluded`。
- 启用时把声明的 `requirements` 记入 `grantedPermissions`。这是授权记录，不是系统级沙箱。
- 设置页「能力包」下新增「能力安装」区：选择目录 → 预览确认 → 安装（默认停用）→ 启用 / 停用 / 重新安装 / 卸载。IPC 为 `capability:*`，变更后广播 `capability:changed` 并刷新 Skills。

### 5. Context Bundle v1 内核格式（阶段 3 的内核部分）

新增 [`vendor/zhiliao-core/src/capability/context-bundle.ts`](../../vendor/zhiliao-core/src/capability/context-bundle.ts)，只负责可携带包的格式，不接管资料库、Skills 或界面：

- 布局：`context.json`、可选 `AGENTS.md`、`skills/<name>/...`、`knowledge/<id>/source.md` + `meta.json`、`artifacts/<path>`；不导出 BM25 索引、切块、对话、Memory、截图 / AX 证据、任务日志或本机绝对路径。
- `readContextBundle(root)`：校验格式 / 版本；逐文件核对大小与 sha256；知识 `meta.json` 必须与 `context.json` 一致；拒绝符号链接、越界路径、未知版本；未声明文件只报告不导入；组件级无效（坏 Skill 等）记录到 `skipped` 并继续，完整性错误则整包 `ok=false`。
- `previewContextBundleExport(input)`：在系统临时目录构建一次并返回将写入的文件、大小、manifest 与敏感信息发现，不触碰用户目标目录。
- `writeContextBundle(target, input, options)`：同目录临时目录构建 → 校验 → 可选敏感扫描 → 原子换入；默认不覆盖非空目录；发现疑似密钥默认拒绝，显式 `allowSensitive: true` 才继续；`sourcePath` 读取拒绝符号链接，manifest 里不写来源绝对路径。超过 2000 文件 / 100MB / 12 层或知识快照超过 2MB 的条目会被跳过或拒绝。
- `scanContextBundleText()` / `scanContextBundleSecrets()`：提示疑似密钥、Bearer token、凭证赋值等，只返回遮蔽片段；它不是安全边界。
- `rewriteContextBundleLinks()`：把本地绝对路径 Markdown 链接改写为包内相对路径或源 URL；越出包根 / 映射目标不在包内的链接保留原样并进入 `unresolved`；代码块和行内代码不改。
- 约束：Context Bundle 是知了的临时包约定，不声称行业标准；导入端应使用 `readContextBundle().ok === true` 的结果，为每份知识生成新的本地 material id 并保留 `contentHash` / `source` / `snapshotAt`。

### 6. Context Bundle v1 桌面端接线（阶段 3 收尾）

- 新增 [`src/main/capability/context-bundles.ts`](../../src/main/capability/context-bundles.ts)：
  - 导出：`previewContextSelectionExport` / `exportContextSelectionBundle` 只接受用户勾选的白名单（某个不可变资料快照、Skills、成果文件、项目指令 / 根 AGENTS.md）；调用内核 `previewContextBundleExport` / `writeContextBundle`，并在导出前把文档里指向已选本地文件的绝对链接改写为包内相对路径（`rewriteContextBundleLinks`，无法改写进入 `unresolvedLinks`，不伪造目标）。链接被改写时清单哈希按改写后的正文重算。
  - 导入：目录先安全复制到隔离临时目录，zip 先校验条目路径 / 解压大小再解压；`readContextBundle` 通过后才展示预览（知识、指令、成果、Skills、冲突、未支持项、警告）。提交前重新校验。确认后：
    - 知识 → `MaterialManager.importSnapshot`：不归一化原文、校验清单哈希、保留来源 / 标签 / 许可 / `snapshotAt`，总是生成新的本地 material id 与快照 id；导入记录保存包内 id → 本地 material id / snapshot id 的映射（引用重绑定）。原资料不覆盖。
    - Skills → 既有 `installCapability` 生命周期：拷贝进受管目录、默认停用、同名冲突跳过、不执行脚本 / hooks。
    - 成果与导入的 AGENTS.md → 独立受管目录 `capability/context-bundles/<importId>/`（不与内部 `artifacts/` 证据 / 工具输出溢出目录混用）。导入记录写入 `capability/context-imports.json`。
  - 导入的 AGENTS.md 由目录 Provider `context-bundle-context` 暴露为 `origin: 'context-bundle'` 的 context 能力（可按 `ownerAgentId` 归属）；系统提示里单独标注来源，优先级低于工作区根 AGENTS.md，不会覆盖 `settings.project.instructions`。
- 设置页「能力包」新增「可携带上下文包」区（`ContextBundleSection`）：选择资料 / Skills / 指令 / 成果 → 生成预览（文件清单、大小、敏感信息遮蔽片段、未改写链接）→ 选目录导出；导入目录 / zip 前先看预览、冲突与归属身份。
- IPC / preload：`contextBundle:previewExport`、`contextBundle:pickArtifacts`、`contextBundle:export`、`contextBundle:previewImport`、`contextBundle:cancelImport`、`contextBundle:import`、`contextBundle:imports`、`contextBundle:forgetImport`。
- 默认不含对话历史、Memory、内部截图 / AX 证据、任务日志或工具输出 artifact；导出遇到疑似密钥时内核默认拒绝，UI 需要用户勾选确认后才带 `allowSensitive`。

### 7. 运行中能力撤销与动态 AGENTS.md（阶段 4 收尾）

- `agentRuntime.notifyCapabilityChanged(reason)`：插件 / Skill / MCP 的安装、启停、升级、卸载与范围变更后调用。对每个运行中任务重算目录并把工具 / Skill / 上下文与启动时计划取交集（`resolver.ts` 的 `frozen`），**只收紧不扩权**；新启用的能力只对后续任务生效。被移除项写入 `capability_revoked` 任务事件（`removedTools` / `removedSkills` / `removedContext` / `revisionBefore` / `revisionAfter` / `reason`）和新的 `capability_plan` 事件（`reason: 'revoked:<原因>'`）；执行工具前（含等待确认之后）再次检查计划。停用 / 卸载的 MCP Server 同时从运行中任务的工具快照移除。
- 动态 AGENTS.md：文件类工具（`fs_read` / `fs_list` / `fs_write` / `fs_append` / `fs_delete` / `fs_move` / `fs_search` 显式 root）访问子目录时，按「工作区根 → 目标目录」链读取 `AGENTS.md`，把新增文档合并进 `state.capabilityPlan.context`（新 revision，`agents_md_loaded` 事件记录 source / path / sha256 / priority），并在工具结果后补发带来源与“不是更高优先级安全指令”说明的系统上下文。工具与 Skill 仍只允许收紧。
- 动态读取只接受工作区内路径；符号链接越界等由内核 reader 记入 skipped，不读取工作区外文件。

### 8. 按身份启用、安装记录备份与健康诊断（阶段 4 其余）

- `CapabilityInstallRecord.enabledAgentIds`：省略 / 空数组 = 所有身份；非空时 Resolver 只对这些 agent id 放行该安装包的 Skill / MCP 工具（`identity_scope` 原因码），不绕过身份原有工具范围与风险确认。`setCapabilityInstallAgents` + IPC `capability:setInstallAgents`；设置页安装项里可按身份多选，升级保留该设置。
- 安装记录自动滚动备份：每次写 `capability/installations.json` 前把上一版复制到 `capability/backups/installations-*.json`，最多保留最近 10 份；备份失败不阻断主写入。
- `refreshCapabilityInstallHealth`：检查安装目录、Skill 的 SKILL.md 校验、MCP 配置是否存在 / 是否被手动停用 / OAuth 是否需重新授权 / 连接错误，写回 `health` / `lastError` / `healthIssues`；只读诊断，不连接 MCP、不执行 hooks。`capability:installations` / `capability:refreshHealth` 返回刷新后的记录，UI 显示健康标签、问题与「重新检查」按钮。

### 9. 阶段 0 冻结边界、扩展命名空间与标准样例包

- [`docs/adr/0001-interoperable-context-boundaries.md`](../adr/0001-interoperable-context-boundaries.md)：冻结标准版本；扩展命名空间采用 `com.eccstartup.zhiliao`（与 macOS bundle id 一致）；共享 / 默认私有数据边界；AGENTS.md 与 `settings.project.instructions` 并存的口径；hooks 受控子集；偏好快照本期不做；权限声明不是沙箱。
- [`vendor/zhiliao-core/src/capability/namespace.ts`](../../vendor/zhiliao-core/src/capability/namespace.ts)：`ZHILIAO_EXTENSION_NAMESPACE`、`zhiliaoMetadataKey` / `zhiliaoExtensionKey`、`readZhiliaoField`。已安装 Agent Skill 的宿主提示优先从 `metadata["com.eccstartup.zhiliao.<字段>"]` 读取，旧式非标准顶层字段作为兼容回退。
- 标准样例包（测试也会读取，防止样例与校验器漂移）：
  - `test/fixtures/interoperable/agent-plugin-meeting-notes/`：Agent Plugins 1.1.0 `plugin.json` + Agent Skill（命名空间 metadata）+ `mcp.json` + `hooks.json`（报告不支持，不执行）。
  - `test/fixtures/interoperable/context-bundle-meeting-2026/`：Context Bundle v1 的 `AGENTS.md`、Skill、知识快照（source + meta）、用户成果，清单哈希 / 大小齐全。
  - `test/fixtures/interoperable/invalid-agent-plugin/`：被拒绝的非法包样例。
- 新增 `test/interoperable-fixtures.test.ts` 验证样例包可被校验 / 预览 / 读取。

### 10. 触发器 Provider 与 Context Bundle 导入历史收尾

- [`src/main/capability/providers/triggers.ts`](../../src/main/capability/providers/triggers.ts)：把现有 Watch（关注任务）与 Automation（自动化）翻译成 `trigger` 类型 descriptor，进入 Catalog 与 `TaskCapabilityPlan.triggers` / `grants[*]=['trigger:list']`；停用项仍在目录中并给出 `disabled` 原因（含全局暂停、自动暂停健康原因）；不新增执行路径，不开放第三方触发器。
- Context Bundle 导入历史（设置页「能力包 → 可携带上下文包」）：
  - 导入记录可展开查看详情：导入 id / 时间 / 来源 / 归属身份、知识 → 本地 material / snapshot / 哈希、Skills 安装 id 或错误、成果本地路径、未支持项与提示。
  - `setContextBundleInstructionEnabled` + IPC `contextBundle:setInstructionEnabled`：按导入内的单个 `AGENTS.md` 文档启停；停用后 descriptor `enabled=false`，计划给出 `disabled` 原因，重新启用恢复。
  - 冲突替换：`ContextBundleImportOptions.conflictPolicy: 'skip' | 'replace'`（默认 skip）；预览标出 `conflictKind` / `replaceable`。`replace` 只替换受管的同名独立 Agent Skill 安装（复用 `upgradeCapability`，保留原启用状态），本地 / 内置 / 插件包里的同名 Skill 仍跳过，不覆盖用户数据。
  - 一键重新导出：`previewContextBundleImportReexport` / `exportContextBundleImportReexport` + IPC `contextBundle:previewReexport` / `contextBundle:reexport`，从本地已导入的受管快照 / 安装 / 成果 / 指令重建 Context Bundle，不依赖已清理的临时包；读不到的项进入 `skipped`；导出仍走敏感信息预览与显式确认。
- IPC / preload：`contextBundle:previewReexport`、`contextBundle:reexport`、`contextBundle:setInstructionEnabled`、`capability:hooks`、`capability:setHookApproval`。

### 11. 阶段 5：特权能力宿主、会议会话与 hooks 受控子集

- [`src/main/host/privileged-host.ts`](../../src/main/host/privileged-host.ts)：通用 `PrivilegedCapabilityHost` — 只接受 `session` 类能力注册；维护长会话状态机、`AbortController`、超时、事件流环形缓冲 / `seq` / 丢弃计数、`afterSeq` 重放与订阅、调用者控制权与读取授权、`fail` / 幂等 `stop`、`onChange` 观察；`publish` 拒绝未声明的流与 Buffer / Uint8Array / ArrayBuffer（原始音频）数据。
- `TaskCapabilityPlan.sessions`（core `types.ts` / `resolver.ts`）：`session` kind 现在进入计划并授予 `session:use`；桌面 Resolver 加 `session` 选择器与 frozen 收紧；Runtime 的运行中撤销会同步 `removedSessions`。计划只是“可看见 / 可请求”的绑定，真正的启动 / 订阅仍由宿主复核。
- [`src/main/host/meeting.ts`](../../src/main/host/meeting.ts)：首个领域服务 `session:meeting` — 用户显式开始，`allowedAgentIds` 显式授权可读智能体；唯一流 `transcript`（文本，`agentAccess: true`）；`appendTranscript` / `subscribeTranscript`；暂停 / 继续 / 结束；6 小时超时；最多 5000 段 / 50 万字；持久化到 `meetings/sessions.json`，重启后遗留活跃会话标为 `failed`（`app-restarted`）；不接收 / 不暴露原始音频。
- 接线：`meeting:*` IPC、preload、设置页「会议会话（特权能力宿主）」区（开始 / 暂停 / 继续 / 结束、授权可读智能体、查看转写、追加文本转写）。
- hooks 受控子集：
  - [`vendor/zhiliao-core/src/capability/agent-plugin-hooks.ts`](../../vendor/zhiliao-core/src/capability/agent-plugin-hooks.ts)：本地校验 `hooks.json`（固定 schema、handler 字段、command 只能裸名或 `./` 且不越界、args 占位符；不执行）。
  - [`src/main/capability/hook-runtime.ts`](../../src/main/capability/hook-runtime.ts)：`CapabilityInstallRecord.approvedHooks` 逐项授权；只运行已启用安装 + 已授权 + 受控子集的 handler；独立子进程、最小环境、cwd=插件根、3 秒超时、64KB stdout、4000 字上下文上限、AbortSignal kill；只接受 `additional_context`，失败相互隔离。
  - Runtime 只在两个通用位置调用：任务首次准备消息时（root 任务的 SessionStart）与工具结果写入后（PostToolUse）；返回文本以带来源系统上下文注入并写 `plugin_hooks_session_start` / `plugin_hooks_post_tool_use` 任务事件。`UserPromptSubmit` / `PreToolUse` / `Stop` 明确不支持并报告，不能授权。
  - 设置页「能力安装」显示 hooks 列表与逐项授权复选框；安装 / 升级不会自动授权。

### 12. Agent Plugins 1.1.0 标准导出与知识 / 成果上下文绑定

- [`vendor/zhiliao-core/src/capability/agent-plugins-export.ts`](../../vendor/zhiliao-core/src/capability/agent-plugins-export.ts)：
  - `previewAgentPluginExport` 在系统临时目录构建标准布局 `plugin.json` / `skills/` / `mcp.json`，`writeAgentPluginExport` 先写到目标父目录临时目录再原子换入；默认不覆盖非空目录，敏感信息需显式 `allowSensitive`。
  - Skills 走既有 Agent Skills 校验并复制 `references` / `assets` / `scripts`；MCP Server 走既有 `parseAgentPluginMcp` 校验，逐个 Server 隔离：无效项跳过并报告。exporter 不写 `hooks.json`，也不写 Context Bundle 的 `context.json`。
  - 固定版本 `$schema` 与标准字段；包名按 Agent Plugins 规则校验。已验证可被 `readAgentPlugin` 重新读取。
- [`src/main/capability/plugin-export.ts`](../../src/main/capability/plugin-export.ts)：
  - 把用户勾选的本地 / 已安装 Skills 与 MCP 配置翻译为标准包；`http` → `streamable-http`；`enabled` / `tools` / `exposure` / `timeoutMs` / `oauth` 等宿主配置不导出。
  - 按安装记录把 `PLUGIN_ROOT` / `PLUGIN_DATA` 展开出的绝对路径还原为 `${PLUGIN_ROOT}` / `${PLUGIN_DATA}`；插件目录外无法可移植化的 command / cwd 会跳过并报告。
  - 疑似凭证或 `${secret:…}` / `${env:…}` 引用从 env / headers 剔除（只报告字段名，不回显值）；args 疑似含凭证时跳过该 Server。
  - 新 IPC：`agentPlugin:exportOptions` / `agentPlugin:previewExport` / `agentPlugin:export`；设置页「能力包」下新增「Agent Plugins 导出」区（勾选、包信息、预览、敏感确认、选择空目录），`AgentPluginExportSection`。
- [`src/main/capability/providers/resources.ts`](../../src/main/capability/providers/resources.ts)：
  - `knowledgeContextDescriptors`：按身份可见的资料库资料生成 `kind: 'knowledge'` 的 context descriptor（`context:material:<id>@<snapshotId>`），带 `sha256` / `snapshotId` / `snapshotAt` / `chars` / 来源 URL / 许可；最新快照变化会产生新的 source / revision；停用资料仍进目录但排除。从 Context Bundle 导入的知识标为 `origin: context-bundle`。
  - `importedArtifactContextDescriptors`：只把 Context Bundle 导入的受管用户成果生成为 `kind: 'artifact'` 的 context descriptor（`context:artifact:<recordId>:<relativePath>`），带相对路径 / 哈希 / 字节数，并检查文件仍是原普通文件；**不接入内部 `artifacts/` 工具输出证据**。遗忘导入记录后 descriptor 消失。
  - 这两类 context 只做来源声明 / 审计，`content` 不填正文；现有系统提示只渲染 `instructions`，知识仍通过 `search_materials` / `read_material`，成果仍按路径读取。
  - 资料 IPC 的导入 / 删除 / 启停 / 刷新会调用 `agentRuntime.notifyCapabilityChanged('material-…')`，运行中任务只收紧计划并写 `capability_revoked`。

## 关键不变量

1. Catalog 只读；新增能力来源 = 新增 Provider，不改 Runtime 主循环。
2. 计划是纯数据：`tools`、`skills`、`context`、`triggers`、`grants`、`provenance`、`excluded`、`revision`。
3. `provenance` 一直保留工具 / Skill → packageId；外部来源不会变成“内置”。
4. `excluded` 给出每个未进入计划的条目与稳定 reason code（`identity_scope`、`feature_disabled`、`not_in_allowlist`、`disabled`、`health:error` …）。
5. AGENTS.md 只是有来源的上下文：提示词明确它不是更高优先级的安全指令；文件里的命令仍走原有工具审批。
6. Agent Plugins 的 hooks 只支持受控子集（`SessionStart` / `PostToolUse` 的 `additional_context`）：默认不执行，必须用户逐项授权；在独立子进程运行、可超时 / 可取消；不接触 `RuntimeHooks`、不能改变控制流或放宽权限。
7. 旧 `skills/`、`mcp.json`、`tools.custom`、能力包 v1 的数据位置和执行路径没有改动。
8. 特权能力（`session`）只通过独立领域服务 + `PrivilegedCapabilityHost` 接入；`TaskCapabilityPlan.sessions` 只是绑定，不替代宿主的会话所有权与调用者校验。
9. `TaskCapabilityPlan.context` 的 knowledge / artifact 项只声明引用、哈希与来源，不改写真实读取路径，也不把正文自动塞进提示词；内部证据目录永不被当作可携带用户成果。

## 收口记录（原“尚未做”均已落地）

- 触发器 Provider：`src/main/capability/providers/triggers.ts`，纳入 Watch / Automation，`triggers` 不再为空；不开放第三方触发器（有意边界）。
- Context Bundle 导入历史详情 / 冲突替换 / 一键重新导出：见上第 10 节。
- 导入的 AGENTS.md 按导入内单个文档启停：见上第 10 节。
- 阶段 5 特权能力宿主 + 会议会话验证 + hooks 受控子集：见上第 11 节与 [privileged-capability-host.md](../privileged-capability-host.md)。
- 偏好快照 Memory 导出按 ADR D6 明确不做（有意边界，不是遗漏）。
- 追加的回归 / 契约测试：`test/capability-triggers.test.ts`、`test/context-bundle-history.test.ts`、`test/privileged-host.test.ts`、`test/plugin-hooks.test.ts`、`test/interoperable-fixtures.test.ts`。
- Agent Plugins 标准导出：`vendor/zhiliao-core/test/agent-plugin-export.test.mjs`、`test/agent-plugin-export.test.ts`。
- 知识 / 导入成果进入任务计划：`test/context-resources.test.ts`。

## 测试

- `vendor/zhiliao-core/test/capability.test.mjs`：目录 / 解析器 / Session / AGENTS.md / Agent Skills / Agent Plugins / standalone 计划。
- `test/capability-plan.test.ts`：桌面端目录装配、计划、AGENTS.md 注入、任务事件、`getCapabilityPlan`。
- `test/capability-install.test.ts`：预览不落盘、默认停用、启停、独立 Agent Skill、冲突跳过、非法包 / 符号链接拒绝、升级保留数据与宿主 MCP 配置、卸载清理。
- `vendor/zhiliao-core/test/context-bundle.test.mjs`：Context Bundle 布局与往返、导出预览、不覆盖 / 显式替换、敏感信息遮蔽与确认、篡改 / 越界 / 符号链接 / 版本拒绝、未知文件、无效组件跳过、链接重写。
- `test/context-bundle-desktop.test.ts`：白名单导出（不含未选资料 / 内部证据）、链接改写与哈希、目录 / zip 导入预览、新 material / snapshot 与引用状态、来源 / 标签 / snapshotAt 保留、冲突跳过、敏感信息默认拒绝 / 显式允许、导入 Skill 默认停用及启用、导入指令进入 Catalog。
- `test/capability-revocation.test.ts`：运行中停用插件 Skill 的撤销事件与计划收紧、新启用不扩权、按身份启用范围、安装记录滚动备份、健康诊断。
- `test/agents-md-dynamic.test.ts`：文件工具访问子目录后动态读取 AGENTS.md、来源 / 优先级 / 事件 / 系统上下文，及只收紧不扩权。
- `test/capability-triggers.test.ts`：Watch / Automation → trigger descriptor、`TaskCapabilityPlan.triggers`、停用 / 全局暂停 / 自动暂停原因、坏数据隔离。
- `test/context-bundle-history.test.ts`：导入历史 / AGENTS.md 按文档启停 / 计划收紧、冲突种类与可替换性、显式 replace 升级已安装 Skill 且不覆盖本地 Skill、导入后重新导出往返与哈希 / 来源核对、资料被删后的 skipped。
- `test/privileged-host.test.ts`：宿主生命周期 / 所有权 / 授权 / 流缓冲 / afterSeq 重放 / 二进制拒绝 / 失败隔离 / 超时；会议会话转写、订阅、暂停继续结束、持久化、重启中断、计划中的 `sessions` / `session:use`。
- `test/plugin-hooks.test.ts`：hooks.json 校验、默认不执行、逐项授权 / 撤销、受控子集输出校验、超时与坏输出隔离、停用安装、任务内 SessionStart / PostToolUse 上下文注入与任务事件。
- `test/interoperable-fixtures.test.ts`：标准样例包可校验、Agent Plugins 预览（hooks 只报告）与 Context Bundle 清单核对；命名空间 metadata 读取。
