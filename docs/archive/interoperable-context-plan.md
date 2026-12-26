# 知了统一能力层与 Interoperable Context 架构计划

> 状态：阶段 0–5 已全部落地（含 Context Bundle v1 桌面端接线、运行中撤销审计、按身份启用、安装记录备份与健康诊断；触发器 Provider、导入历史 / 冲突替换 / 一键重新导出、按文档启停导入指令；阶段 5 特权能力宿主 + 会议会话验证 + hooks 受控子集），并补齐 Agent Plugins 1.1.0 标准导出与知识 / 导入成果的 `TaskCapabilityPlan.context` 绑定。实现记录见 [capability-kernel.md](../capability-kernel.md)，阶段 5 细节见 [privileged-capability-host.md](../privileged-capability-host.md)，边界与命名空间决策见 [ADR 0001](../adr/0001-interoperable-context-boundaries.md)。  
> 日期：2026-12-26  
> 目标：让知了以后增加能力时不再逐个改主任务循环；让用户能把自己的指令、技能、知识和成果带到其他 AI 工具里，也能从其他工具带回来。

## 0. 一页结论

建议分两条线推进，但共用一个能力模型：

1. **统一能力接入方式**：内核统一“能力如何被声明、解析、授权、装配给任务”，不统一各种能力的执行器。Skills、MCP、自定义工具、上下文来源和未来的会议会话仍然各用各的实现；内核只提供一个能力目录和一个任务级的能力计划。
2. **实现 Interoperable Context**：不自创一个封闭的大标准，优先兼容已有标准——Agent Plugins、Agent Skills、AGENTS.md、MCP；对还没有标准的“知识 + 成果”先用一个薄的可携带上下文包承载。

关键判断：

- 真正要统一的是**契约**，不是把所有东西塞进一个巨大的 Manager，也不是把所有功能变成工具。
- 外部插件只通过标准包、MCP、Skill 文本和受控钩子接入。**不给第三方任意主进程代码和 `RuntimeHooks`。**
- 会议录音、实时字幕、后台长会话属于“特权能力”。内核要提供通用的会话、事件和宿主服务接口，再由具体功能实现；这类能力不能伪装成普通 Skill 或 MCP 工具。
- 对话历史、内部记忆、原始屏幕证据和凭证默认不进入可交换上下文。Interoperable Context 不是“全量导出”。
- 先做只读模型和适配器，保留现有 Skills / MCP / 自定义工具 / 能力包的行为，不做一次性重写。

建议的第一批交付：**能力目录 + 任务能力计划**，随后接入 **Agent Plugins、Agent Skills、AGENTS.md**，再做知识/成果的可携带上下文包。会议会话宿主能力和外部 hooks 单独立项。

## 1. 目标与非目标

### 目标

- 新增一个 Skill、MCP 服务或上下文来源，不再需要修改 `runtime.ts`、添加 `RuntimeHooks` 字段或修改系统提示的组装逻辑。
- 每个生效的能力都能说清楚：来自哪里、版本、给了哪个身份、申请了什么权限、为什么启用或被禁用。
- 一个任务开始时得到一份确定的 `TaskCapabilityPlan`；运行中不发散地到处查询管理器。
- 可以导入、预览、启停、卸载第三方能力包；默认不执行不可信内容。
- 可以在知了内部和其他工具之间搬运：项目指令、Skills、MCP 配置（不含凭证）、知识资料和用户明确选择的成果。
- 保持现有用户数据、能力和测试兼容。
- 给以后出现的“会议能力”这类需要系统音频、长会话和界面的功能留出正确的接口位置。

### 非目标（本期不做）

- 不做插件市场、在线商店、云同步或账号体系。
- 不开放任意 TypeScript / 原生代码直接进入主进程。
- 第一版不开放通用 UI 插件 SDK；可以做有明确边界的界面挂载点，但要晚于能力模型。
- 不把对话历史、内部任务日志、屏幕/AX 证据、所有 Memory 自动打包。
- 不替换 MCP、Skills、ToolRegistry、Watch 或各领域管理器。
- 不声称“实现了 Interoperable Context 标准”。它是一份行业倡议；本文只选取它点名的已有标准，并在知识/成果处补一个临时约定。
- 不承诺对声明权限做操作系统级沙箱。权限声明、审批与真实隔离是三件事，必须分开说明。

## 2. 外部标准基线

截至本次调研（2026-12-26）：

| 标准 | 作用 | 知了的用法 |
| --- | --- | --- |
| [Interoperable Context 倡议](https://interoperable-context.org/letter) | 方向和原则，不是可执行规范 | 用“用户可带走上下文”作为产品方向；明确私有数据边界 |
| [Agent Plugins 1.1.0](https://agent-plugins.org/specification) | 可移植插件包：`plugin.json`、`skills/`、`mcp.json`、`hooks.json`、扩展命名空间 | 首期支持 Skills 与 MCP；hooks 先明确报“不支持”，以后单独做 |
| [Agent Skills](https://agentskills.io/specification) | `SKILL.md` 的格式与目录约定 | 作为新导入 Skill 的规范格式；旧的知了 Skill 继续兼容 |
| [AGENTS.md](https://agents.md/) | 项目/目录级指令文件 | 作为可导入的项目指令来源；不自动执行文件里的命令 |
| [MCP](https://modelcontextprotocol.io/specification) | 工具与资源协议 | 继续使用现有 MCP 客户端，只加 Agent Plugins 配置映射 |

注意这些标准的边界：Agent Plugins 规定包如何摆放、发现和传递环境变量，不规定知了内部如何运行。**不要把 Agent Plugins 的清单直接当成知了运行时对象。** 先转成知了自己的标准描述，再进入能力目录。

## 3. 现状：哪些能复用，缺口在哪里

| 领域 | 现状 | 可以保留 | 缺口 |
| --- | --- | --- | --- |
| 工具执行 | `vendor/zhiliao-core/src/registry.ts` 的 `ToolRegistry` 统一校验、超时、输出截断和溢出落盘 | **保留为唯一工具执行入口** | 它只管“工具怎么执行”，不管能力来自哪里、是否安装、有没有权限 |
| Skills | `src/main/skills/manager.ts` 支持 `SKILL.md`、脚本、引用和资源，按需加载 | 目录、渐进加载、脚本限制 | 不是完整 Agent Skills 规范；frontmatter 只做简单解析；导入的任意 Skill 没有统一安装生命周期 |
| MCP | `src/main/mcp/manager.ts` 已有 stdio/HTTP、OAuth、工具过滤、按需发现 | **全部保留，不重写客户端** | 现在的 `mcp.json` 是知了格式，需要映射到 Agent Plugins 的 `$schema`、`type`、路径和 `${PLUGIN_ROOT}` 规则 |
| 自定义工具 | `src/main/config/tools.ts` 通过外部命令注册带参数的工具 | 继续工作 | 不在能力包里，没有独立安装/授权/版本，不属于可移植插件 |
| 能力包 v1 | `src/main/packages/manager.ts` 只包含 Skills 和 MCP 配置，导入的 MCP 默认停用 | 继续读取旧包，作为兼容入口 | 没有清单、版本兼容、声明权限、生命周期、上下文知识或成果；不是完整的插件规范 |
| 项目指令 | `settings.project.instructions` 是手动填的一段文本 | 现有设置不丢 | 不会读取工作区的 AGENTS.md，也没有说明多份指令的优先级 |
| 资料 | `src/main/materials/manager.ts` 有不可变快照、切块、引用和版本 | 直接作为可移植知识的本地存储 | 没有导出/导入；引用 ID 只在当前安装有效 |
| 成果与证据 | `artifacts/` 是工具输出溢出全文，`evidence/` 是截图/AX 等内部证据 | 保留内部使用 | 没有“用户交付物”与“内部证据”的清晰可携带边界 |
| 权限 | 身份有工具/Skills/MCP 范围；工具带 risk/confirm；MCP 有 allow/deny | 作为解析器的输入 | 没有安装包级别的授权、来源和同意记录 |
| Runtime | `src/main/agent/runtime.ts` 接近 5000 行；`RuntimeHooks` 挂着大量具体钩子 | 任务循环、取消、确认、恢复等机制 | 能力注册和提示词拼装直接读各 Manager；每加一种深度能力都容易再长一个分支 |

这个现状不是必须推倒重来的理由。**工具注册表、Skills 的渐进披露、MCP 连接、资料快照都是好资产。** 缺的是它们上面的共同描述和任务装配层。

## 4. 目标架构：声明、解析、执行

```text
内置工具 / 用户 Skills / MCP / 自定义工具 / Agent Plugins / 上下文包 / 未来的特权能力
                                  │
                         适配器（只翻译，不改变执行器）
                                  ▼
                         Capability Catalog
              安装记录 · 版本 · 来源 · 声明权限 · 健康状态 · 启用范围
                                  │
                  + 身份环境 + 用户授权 + 任务来源
                                  ▼
                    Capability Resolver
                         TaskCapabilityPlan
              tools · skills · instructions · context · triggers
                 grants · provenance · revision
                                  │
                系统提示拼装 / ToolRegistry / Watch / 会话服务
```

### 4.1 五个对象

| 对象 | 职责 | 不应该负责 |
| --- | --- | --- |
| **Capability Package** | 可安装的单元：Agent Plugin、旧能力包、上下文包、内置能力组 | 直接调用 Runtime 或写任务状态 |
| **Capability Descriptor** | 标准化后的声明：ID、类型、来源、版本、提供的组件、声明权限、配置项 | 保存执行细节或连接对象 |
| **Provider / Adapter** | 把一种来源变成上面的描述；必要时驱动现有 Manager | 把不同执行器合成一个大类 |
| **Capability Catalog** | 聚合、查询、展示和诊断所有能力；是只读视图 | 执行工具、调度任务 |
| **Capability Resolver** | 根据身份、授权、任务来源和配置，计算 `TaskCapabilityPlan` | 修改用户配置、绕过审批 |

`Capability Catalog` 不是新的“大一统执行器”。`SkillManager`、`McpManager`、`ToolRegistry`、Watch、ScriptManager 继续各自干活，只是通过 Adapter 出现在共同的目录和计划里。

### 4.2 统一的描述，而不是统一的执行器

第一版把能力分成这些类型：

| 类型 | 例子 | 首期如何处理 |
| --- | --- | --- |
| `skill` | `SKILL.md`、随附脚本和资料 | 进入目录；任务计划中只放索引，按需加载正文 |
| `tool` | 内置工具、MCP 工具、自定义命令 | 最终仍注册进 `ToolRegistry`；来源和包 ID 进入审计 |
| `context` | AGENTS.md、知识资料、用户交付物 | 解析成有来源的上下文片段，不假装成工具 |
| `trigger` | 文件变更、定时、外部事件 | 首期只纳入目录和诊断，不急于开放第三方触发器 |
| `session` | 会议录制、实时转写、长任务 | 特权能力：内核提供通用宿主接口，插件提供实现或适配器 |
| `surface` | 实时字幕、独立面板、设置页 | 后置；先由内核提供有限的原生承载点 |

示意契约如下，具体命名在实现时再冻结：

```ts
interface CapabilityDescriptor {
  id: string                 // 由包/提供方命名空间限定，不能只叫同名工具
  kind: 'skill' | 'tool' | 'context' | 'trigger' | 'session' | 'surface'
  packageId?: string
  origin: 'builtin' | 'local' | 'agent-plugin' | 'context-bundle'
  version?: string
  provides: string[]         // 工具名、Skill 名、资源 URI 等
  requires?: string[]        // 声明的资源需求，不是操作系统沙箱
  configSchema?: object
  health?: 'ready' | 'needs-config' | 'needs-auth' | 'error' | 'disabled'
}

interface TaskCapabilityPlan {
  taskId: string
  agentId: string
  revision: string
  tools: string[]
  skills: string[]
  context: Array<{ source: string; kind: 'instructions' | 'knowledge' | 'artifact' }>
  triggers: string[]
  sessions: string[]         // 阶段 5：特权会话绑定（只是可见 / 可请求，资源仍由宿主领域服务持有）
  grants: Record<string, string[]>
  provenance: Record<string, string>  // 工具/Skill → packageId
}
```

说明：

- `TaskCapabilityPlan` 在任务开始时计算一次。禁用插件、授权变化默认只影响之后的新任务；安全撤销可以立即终止当前任务的工具权限。
- 计划是纯数据，可写进任务事件或诊断日志，便于回答“为什么刚才那个工具可用”。
- 外部能力的来源必须一直保留到审计、界面和提示词里；不能注册后就变成没有出处的“内置”。
- 计划不是新的权限系统，它是身份范围、用户授权、包声明、工具风险四者的交汇点。

### 4.3 新建功能时走哪条路

以后新增一个功能，先按下面的顺序判断：

1. 只是操作手册、模板、输出规范 → **Skill**。
2. 主要是访问外部服务或数据源 → **MCP，必要时打 Agent Plugin 包**。
3. 需要本地外部命令 → 自定义工具；不要再往主进程写条件分支。
4. 需要新工具能力且触及文件、网络、屏幕、麦克风等受控资源 → 新建独立模块或宿主服务，通过统一描述和权限层注册。
5. 需要持续事件、流式数据、长会话或原生界面 → 内核只增加**通用宿主能力**，具体业务通过 Provider 接入；不把某个厂商写进 Runtime。

对会议纪要的含义：录系统声音、混麦克风、维持会话、恢复会话、显示实时字幕属于第 5 类；腾讯会议取数、ASR 服务、纪要模板属于第 2 类或 Skill。两者分开，才能做到内核不变地换会议来源或总结模型。

## 5. Interoperable Context 的可携带单元

### 5.1 什么可以共享，什么默认私有

| 类别 | 是否默认可携带 | 说明 |
| --- | --- | --- |
| 用户指令、项目约定 | 是 | AGENTS.md 或明确导出的指令文件 |
| Skills | 是 | Agent Skills 目录；脚本和 references/assets 一起走 |
| 外部工具配置 | 是，但不含凭证 | MCP 配置；OAuth token、API Key 永不进入包 |
| 知识资料 | 是，由用户选择 | 保留原文快照、来源、许可/更新时间、内容哈希 |
| 用户成果 | 是，由用户选择 | Markdown、文档、图片等明确交付物；不自动包含内部证据 |
| 用户主动挑选的偏好 | 后续可做 | 必须是可读、可编辑、可逐条选择的资料，不做隐式搬运 |
| 对话历史 | 默认否 | 可能混入隐私和临场推理，不作为上下文包的一部分 |
| Memory / 个性化状态 | 默认否 | 若以后支持，只支持显式选择的“偏好快照”，不导出 episodic 记录 |
| 凭证、OAuth token | 永远不导出 | 导入端自己重新授权 |
| 原始屏幕、AX、截图证据、任务日志 | 默认否 | 属于本机运行证据，不是用户想带走的上下文 |

### 5.2 指令：AGENTS.md

- 在配置的工作区根目录查找 `AGENTS.md`；在操作某个子目录文件时，按 AGENTS.md 的惯例检查最近的相关文件，并记录每一段来源和层级。
- 只把文件当**上下文/项目约定**，不是更高优先级的安全指令。优先级建议：系统安全与硬边界 → 当前用户明确要求 → 最近目录的 AGENTS.md → 更远祖先 → 其他背景。
- 现有 `settings.project.instructions` 继续保留。迁移时不要静默覆盖或合并；在界面上分别展示来源，用户确认后再决定以哪一个为准。
- 文件里的命令只能由模型按现有工具审批规则决定是否执行，不能因为写进了 AGENTS.md 就预先获准。
- 导出时让用户选择是否把当前项目指令另存成 AGENTS.md，并先检查会不会覆盖已有文件。

### 5.3 可移植的 Skill

- 导入时按 Agent Skills 规范校验 `name`、`description`、目录名和可选字段；新 Skill 不再依赖知了的简单 frontmatter 解析器作为唯一标准。
- `version`、触发词、`tools`、`risk` 等知了私有提示放在宿主扩展数据或本地配置里，不伪装成所有 Agent 都能理解的通用 Skill 字段。
- `allowed-tools` 最多作为提示，不绕过知了的身份权限、工具风险和确认。
- `scripts/` 只从包内解析，拒绝越界符号链接；执行仍进入 ScriptManager、任务取消和运行列表。
- 旧格式 Skill 通过 legacy adapter 读取，新导入使用兼容校验；不能因为规范更严格就让用户现有 Skill 突然失效。

### 5.4 可移植的工具：Agent Plugins 和 MCP

- 首期接受 Agent Plugins 标准的 `plugin.json` 和 `mcp.json`，兼容 skills 和 MCP 两类组件。
- `mcp.json` 的 `$schema`、`type`、stdio / Streamable HTTP、相对路径、`${PLUGIN_ROOT}` / `${PLUGIN_DATA}` 按规范解释。
- 知了特有的 `enabled`、`exposure`、工具 allow/deny/confirm、`timeoutMs`、OAuth 配置等属于宿主配置或扩展命名空间，**不往标准字段里乱塞**；导出时只保留能跨客户端解释的字段。
- 使用自己可控域名的反向域名作为扩展命名空间。该域名/命名空间要先作为设计决策确定，本文不先占用。
- Agent Plugins 的 hooks 第一阶段明确标记为“不支持”。标准允许客户端只支持部分组件；不要在旧的事件钩子上直接扩展出外部执行入口。
- 导入的 MCP 默认停用，用户看到命令、URL、工具和权限后才启用；OAuth 在导入端重新授权。

### 5.5 知识、资料和用户成果：Context Bundle v1

目前没有和“可携带知识/成果”成熟度相当的标准，先做一个薄约定，不把它包装成行业标准：

```text
meeting-context/
├── context.json                 # 格式、版本、条目、大小、sha256、来源
├── AGENTS.md                    # 可选：项目或主题指令
├── skills/<name>/SKILL.md       # 可选：仍是 Agent Skills 目录
├── knowledge/<id>/source.md     # 原文快照
├── knowledge/<id>/meta.json     # 标题、来源 URL、标签、快照时间、哈希
└── artifacts/<path>             # 用户选择的交付物，保持原文件
```

约束：

- 以原始文本和普通文件为主，不导出 BM25 索引、切块、向量或内部数据库；这些都可以在导入端重建。
- `context.json` 是知了的临时包清单，不声称已获社区认可。字段只记录跨工具确实需要的信息。
- 知识导出选择的是某个**不可变快照**，不是永远追着最新版本走；`context.json` 中写内容哈希与来源。导入后生成新的本地 material ID，并把引用指向这个新快照，原有来源和哈希保留。
- 用户成果与内部证据分开。`artifacts/` 只收用户明确选中的交付物；`evidence/`、截图、AX 树、任务事件和工具输出溢出文件不自动进包。
- 文档之间的链接改为相对路径或源 URL，不依赖本机绝对路径；需要重定位时显示成待解决链接，不静默伪造。
- 导出前做预览与敏感信息扫描，显示将导出的文件、排除项和预计大小；导入前也先预览，冲突不覆盖，先落临时目录再提交。

### 5.6 导入流程

1. 选择目录或 zip，进入隔离的临时目录，不直接写进正式目录。
2. 按已支持的格式和版本校验；未知组件跳过并报告，不让整个包静默失败。
3. 展示：清单、来源、版本、组件、将要新增/跳过的项目、声明的资源需求、未支持项。
4. 高风险内容保持关闭：MCP 不连接、hooks 不执行、脚本不运行。
5. 用户确认后写入安装记录；技能/知识可以被引用，但默认只对选择的身份范围启用。
6. 启用时才连接 MCP、要求缺少的凭证、展示 OAuth 授权；所有调用继续经过风险、确认和审计。

首期不要做“导入即生效”。能导入不等于信任它，能安装也不等于授权执行。

## 6. 权限、生命周期与安全

### 6.1 授权模型

有效授权至少是四层的交集：

1. **宿主硬边界**：危险命令、受保护路径、审批和取消，任何包都不能覆盖。
2. **身份范围**：这个智能体允许用哪些工具、Skills、MCP、挂哪些上下文。
3. **包声明与安装授权**：包申请了什么、用户实际同意了哪些。默认最小授权，缺项显示“需要配置/需要授权”。
4. **单次动作风险**：`safe / ui / write / exec / network` 继续经过原有确认策略。

注意：声明权限目前只能帮助我们提示、分组和审计，**不能单独构成沙箱**。MCP/自定义命令进程仍可能继承当前用户权限。界面上要如实说明，不要把“已声明”写成“已被系统隔离”。以后若做更严格的限制，再引入独立沙箱或系统能力。

### 6.2 安装与启用

需要一份安装记录，至少包含：

- 包 ID、版本、来源（本地目录/文件）、内容哈希、安装时间；
- 安装的绝对根目录与独立的持久化数据目录；
- 提供的组件、声明需求、用户已授予的权限；
- 启用范围（所有身份或指定身份）、当前健康状态、最近错误；
- 卸载后保留还是清除持久化数据的决定。

生命周期规则：

- 安装包默认停用；卸载默认只影响新任务。
- 版本不兼容时拒绝安装而不是部分加载；组件级别失败应隔离，不让整个应用启动失败。
- 升级不覆盖用户数据；`PLUGIN_DATA` 语义与 Agent Plugins 对齐，更新后保留。
- 现有 `skills/`、`mcp.json`、`tools.custom` 和旧能力包继续走原有位置；新安装记录不是它们的替代品，只是统一视图和生命周期入口。

### 6.3 安全底线

- 第三方扩展不进入主进程；不提供任意代码的 in-process API。
- 加载时使用本地校验器和固定版本的 schema，不依赖联网拉 schema。
- 拒绝路径越界、指向包外的符号链接；对文件数、大小、嵌套深度设上限；所有名字与已有项冲突时默认跳过，不覆盖。
- 不在包和导出包中保存密钥、OAuth token、cookie、本机绝对路径凭据。
- 外部 hooks 晚于能力模型单独设计：事件从适配层来，不暴露内部 `RuntimeHooks`；处理器在独立进程、可超时、可拒绝、可关闭；涉及注入上下文或拦截工具调用时必须逐项审批。
- 失败边界尽量小：一个 Skill 坏掉，不影响同一插件的 MCP；一个 MCP 连不上，不影响内置工具和其他能力。

## 7. 代码边界与迁移顺序

实现时建议新增一个扩展/能力领域模块（具体命名实现前再定），把下面几类职责分开：

| 模块职责 | 可能的位置 | 说明 |
| --- | --- | --- |
| 能力契约 | `src/shared/` 新子目录 | 描述、清单、权限、任务计划类型；主进程和渲染层共用 |
| 目录与解析 | `src/main/` 新子目录 | Catalog、Resolver、安装记录、诊断 |
| 来源适配器 | 同一领域的 `providers/` | Skills、MCP、自定义工具、内置、Agent Plugins、上下文包 |
| 可携带包读写 | 同一领域的 `portable/` | 校验、预览、哈希、敏感信息检查、导入导出 |
| 执行器 | 原地保留 | `ToolRegistry`、`SkillManager`、`McpManager`、Watch、ScriptManager |

对现有代码的最小侵入点：

- `runtime.ts`：从“到处询问各 Manager”改成从 Resolver 拿 `TaskCapabilityPlan`；工具仍注册进原来的 `ToolRegistry`，MCP 仍由原 Manager 连接。
- `runtime-prompt.ts`：Skill 索引、项目指令和能力说明改从计划里的上下文绑定生成，并保留来源标签。
- `runtime-extra-tools.ts` / `hooks.ts`：继续承载宿主自己的能力。**规则是新增业务能力不得在这里加可选钩子字段。**
- `AgentEnvironment`：保留现有字段，通过适配器转成能力选择；不要为一个新分类再加一一对应的字段。
- `src/main/capabilities.ts` 的“能给用户建议什么”也逐步从 Catalog 派生，避免另一份能力清单漂移。
- 旧能力包继续可读。新导出优先产生 Agent Plugins 包或上下文包；至少保留一个版本的兼容读取窗口，不静默转换用户旧目录。

这是一条渐进迁移路线，不是大爆炸重构：先加目录做只读聚合，再让任务使用计划，最后才迁安装与界面。

## 8. 分阶段计划

工作量和时间只是实现前粗估，单位为人日；“退出条件”是能否进入下一阶段的硬标准。

| 阶段 | 内容 | 退出条件 | 粗估 |
| --- | --- | --- | --- |
| **0. 冻结边界** | 确认规范版本；列出“共享/默认私有”数据边界；确定自有扩展命名空间；建立标准样例包；补 ADR | 范围、术语和优先级拍板；样例包覆盖 skills、MCP、知识、成果和拒绝用例 | 0.5–1 天 |
| **1. 统一只读模型** | 定义 Descriptor、Catalog、TaskCapabilityPlan；为内置工具、Skills、MCP、自定义工具、上下文写 Adapter；Resolver 接入任务 | 现有测试通过；能解释每个身份为何有这个工具/Skill；加一个测试 Provider 不需改运行时循环 | 4–6 天 |
| **2. 标准插件与指令** | Agent Plugins 1.1.0 导入（Skills + MCP）；Agent Skills 校验；重映射 `mcp.json`；默认停用；AGENTS.md 解析与来源 | 标准样例导入后可用 Skills、能连 MCP；无效包被拒绝；hooks 被报告但不执行；AGENTS.md 不影响安全边界 | 4–6 天 |
| **3. 可携带上下文包** | Context Bundle v1：指令、Skills、知识快照、用户成果；清单、哈希、预览、冲突处理、引用重映射 | 跨目录往返后哈希、原文、来源可核对；默认不含对话、Memory、证据、密钥；引用可打开 | 4–6 天 |
| **4. 生命周期与能力中心** | 安装/启停/卸载/升级；按身份启用；权限和缺项展示；健康与诊断；安装记录备份 | 安装失败可回滚；卸载不影响旧任务；禁用对下一次任务确定生效；旧配置无回归 | 3–5 天 |
| **5. 特权能力宿主**（已完成） | 通用事件源、长会话和流式数据接口；先以会议会话验证；Agent Plugins hooks 受控子集评审与落地 | 新会议功能通过宿主服务实现，不向 runtime 加业务分支；不把原始系统音频暴露给普通插件 | 另立项 |

建议先完成 0–2，它们已经能让“新 Skill/MCP 能力”统一进入，并拿到 Interoperable Context 的最小可验证成果。3–4 再做知识和成果的可携带性与正式安装体验。5 不塞进这次改造。

> 最终状态：0–5 全部落地（阶段 5 作为独立立项完成，见 [privileged-capability-host.md](../privileged-capability-host.md)）。

## 9. 验收清单

> 状态更新：2026-12-26。`[x]` 表示已有代码与测试覆盖；本轮全部验收项已勾选（阶段 0–5 全部完成）。

### 功能与回归

- [x] 新增一个 Skill 或 MCP 能力，只安装/导入，不改 `runtime.ts`、`RuntimeHooks` 或系统提示代码。
  - 已落地：能力安装写入受管目录 / `mcp.json`，任务通过 Capability Catalog 与计划消费；见 `test/capability-install.test.ts`。
- [x] 任意时刻能列出某个身份实际生效的 `TaskCapabilityPlan`、来源和禁用原因。
  - 已落地：`agentRuntime.getCapabilityPlan(taskId)`、`capability_plan` 任务事件、`excluded` 原因码；见 `test/capability-plan.test.ts`。
- [x] 禁用或卸载插件后，新任务不再看到它；正在运行的任务有明确、可审计的处理。
  - 新任务路径已实现并测试（Skill 不再可加载、MCP 配置变为停用 / 被移除）。运行中任务通过 `agentRuntime.notifyCapabilityChanged` 与启动时计划取交集，只收紧不扩权，写入 `capability_revoked` 与新的 `capability_plan` 任务事件，执行前再次复核工具仍在计划内；见 `test/capability-revocation.test.ts`。
- [x] 既有 77 个测试文件、`npm run typecheck` 和现有 `npm run eval` 的基线不退化；新增测试覆盖新契约。
  - 当前 91 个测试文件 / 424 个测试通过，`npm run eval` 12 个文件 / 28 个测试通过，`npm run typecheck` 通过；`vendor/zhiliao-core` 另 25 个测试通过。
- [x] 旧的 `skills/`、`mcp.json`、`tools.custom`、能力包 v1 存在时仍按原路径工作。
  - 旧目录 / 配置位置与执行路径没有改动；`test/capability-pack.test.ts` 等回归通过。

### Interoperable Context

- [x] 能导入一个符合 Agent Plugins 1.1.0 的“Skills + MCP”样例包，未支持的组件被诚实告知。
  - 已落地：安装前预览、默认停用、启用后可用；hooks 只报告不执行，旧 `sse` 明确报告不支持；见 `test/capability-install.test.ts`。
- [x] 能把用户选择的 Skills + MCP 导出为符合 Agent Plugins 1.1.0 的标准包。
  - 已落地：标准布局 `plugin.json` / `skills/` / `mcp.json`；只写标准字段，不导出 `enabled` / `tools` / `exposure` / `timeoutMs` / `oauth` 等宿主配置、凭证、hooks 或 hook 授权；`${PLUGIN_ROOT}` / `${PLUGIN_DATA}` 还原，非法组件跳过并报告，默认不覆盖，敏感信息需显式确认。见 `vendor/zhiliao-core/src/capability/agent-plugins-export.ts`、`src/main/capability/plugin-export.ts`、`test/agent-plugin-export.test.ts` 与 `vendor/zhiliao-core/test/agent-plugin-export.test.mjs`。
- [x] 能按 Agent Skills 规范导入 Skill；知了私有字段不污染其他 Agent 会读的标准字段。
  - 已落地：`validateAgentSkill` / `validateAgentSkillDirectory` 校验，自装 Agent Skill 进入受管目录与能力目录；宿主字段只从扩展区读取。
- [x] 能读取工作区的 AGENTS.md，标明来源和优先级，且不在未经审批时执行文件中的命令。
  - 已落地：内核 reader + 任务计划 `context` 绑定 + 系统提示来源说明；见 `test/capability-plan.test.ts`。桌面端在文件工具访问子目录时按目标路径动态读取 `AGENTS.md` 链，合并进计划并写 `agents_md_loaded` 事件、向模型补发带来源的系统上下文；见 `test/agents-md-dynamic.test.ts`。
- [x] 能导出/导入只含知识、指令、成果的上下文包；原文哈希和来源保留，引用重新绑定到本地新快照。
  - 已落地：内核布局 / 哈希 / 原文 / 来源校验（`vendor/zhiliao-core/test/context-bundle.test.mjs`）+ 桌面端 `context-bundles.ts` 接线。导出选择不可变快照并保留来源、许可、snapshotAt；导入经隔离暂存 / zip 校验与预览后，由 `MaterialManager.importSnapshot` 生成新的本地 material id 与快照 id，导入记录保存 `bundleId → materialId / snapshotId` 映射；链接在导出时改写为包内相对路径或源 URL，无法改写时保留并报告；见 `test/context-bundle-desktop.test.ts`。
- [x] 知识资料与导入的用户成果进入 `TaskCapabilityPlan.context`，标明来源、快照与哈希，而正文仍按需读取。
  - 已落地：资料库可见资料按身份生成 `kind: 'knowledge'` 的只读 context descriptor（含 `snapshotId` / `snapshotAt` / `sha256` / `chars`），Context Bundle 导入的成果生成 `kind: 'artifact'` 的只读 descriptor（仅受管成果，不含内部 `artifacts/` 证据）；只声明引用，不把正文塞进系统提示，不改变 `search_materials` / `read_material` 或文件读取路径；停用资料进入 `excluded`；见 `src/main/capability/providers/resources.ts` 与 `test/context-resources.test.ts`。
- [x] 导出预览中默认没有对话历史、Memory、内部证据、OAuth token 和本机凭据。
  - 已落地：全部输入是用户勾选的白名单（资料快照 / Skills / 成果 / 指令）；导出预览只展示将写入的文件、大小、清单与敏感信息遮蔽片段，默认拒绝带疑似密钥的导出，显式确认才继续；不自动扫描 / 打包对话、Memory、evidence/、任务日志或工具输出 artifact；见 `test/context-bundle-desktop.test.ts`。
- [x] 冲突不覆盖；无效包不半加载；导入不等于授权执行。
  - Agent Plugins / Agent Skills 已由测试覆盖（冲突组件跳过、非法包拒绝、暂存目录回滚、默认停用）；Context Bundle 内核同样默认不覆盖、先校验后原子换入，并发现敏感信息默认拒绝导出。

### 架构守卫

- [x] 外部插件不能访问 `RuntimeHooks` 或任意主进程模块。
  - 外部能力只以 Skill 数据、MCP 配置、声明和文件进入；不加载主进程代码，脚本不因导入而运行。hooks 仅在用户逐项授权后由独立子进程按 ADR D5 受控子集运行（只返回 `additional_context`），不能访问 `RuntimeHooks` 或主进程模块。
- [x] 不为了每个新功能增加一个 Runtime 可选钩子字段或一条业务 `if`。
  - 新增能力来源走 Provider / Catalog / Resolver 契约。阶段 3 的 Context Bundle 完全在工作区宿主接线，未改 Runtime；阶段 4 的运行中撤销走一个通用的计划重算 / 收紧方法，动态 AGENTS.md 读取只看工具参数里的工作区路径（不按工具名写分支），二者都消费既有计划机制。阶段 5 的 hooks 只在“任务首次准备消息 / 工具结果写入后”两个通用生命周期位置调用一次适配层，不按插件或业务写分支；会议会话完全走独立 `PrivilegedCapabilityHost` 领域服务，Runtime 只多 `sessions` 计划绑定。
- [x] Catalog 只读；它不能成为新的“什么都做”的服务。
  - Catalog 只聚合 Descriptor 与 issue；执行仍在 ToolRegistry / SkillManager / McpManager 原有路径。
- [x] 新增特权能力必须走独立的领域服务/宿主接口，并写清谁能调用、谁持有资源、失败和取消怎么处理。
  - 已落地：`PrivilegedCapabilityHost` + 会议会话领域服务（`session:meeting`），`TaskCapabilityPlan.sessions`、`meeting:*` IPC / 设置页、持久化与重启中断处理；调用者 / 资源归属 / 失败与取消见 [privileged-capability-host.md](../privileged-capability-host.md)。hooks 受控子集（逐项授权、独立子进程、超时、可取消、只贡献 `additional_context`）也在同阶段落地；见 `test/privileged-host.test.ts`、`test/plugin-hooks.test.ts`。

阶段 0–5 的验收项已全部勾上。偏好快照 Memory 导出按 ADR D6 明确不做（有意的隐私边界，不是遗漏）；第三方触发器、`surface` 等仍按原计划保持最小 / 后置。

## 10. 风险与待拍板事项

| 风险 / 选择 | 建议 |
| --- | --- |
| 标准还在演进 | 冻结已实现版本（Agent Plugins 1.1.0），Adapter 隔离版本差异；升级当成独立任务，不追着最新规范改核心对象 |
| 一次做大而全，重写所有 Manager | 先做只读目录和计划；执行器不动；用现有身份回归测试守边界 |
| 抽象过度，功能实现反而变慢 | 只为已经出现的能力种类建契约；“trigger/session/surface”在真正落地前保持最小 |
| 权限声明被误当成安全沙箱 | 文案和文档明确区分；第三方代码仍在独立进程、沿用用户权限与审批；高权限能力留内核 |
| 工具和 Skill 过多，占满上下文 | 沿用 MCP 的 direct/deferred、Skill 索引、概览加载；计划里只放必要绑定 |
| 上下文包变成另一个私有孤岛 | 包内容用 Markdown、Agent Skills、MCP 和普通文件；`context.json` 只做薄的临时清单，不发明 DSL |
| 导入内容与现有同名项冲突 | 以包内命名空间和安装实例区分；导入不覆盖；由用户选择替换或跳过 |
| Hooks 打开攻击面 | 第一期不支持或明确忽略；后续单独设计，默认关、逐项授权、独立进程、可超时 |
| 私有数据误导出 | 导出用白名单选择，不用“全部减去黑名单”；预览 + 敏感扫描 + 不变量测试 |

原待拍板事项（已由 [ADR 0001](../adr/0001-interoperable-context-boundaries.md) 拍板）：

1. 扩展命名空间：采用 `com.eccstartup.zhiliao`（与 macOS bundle id 一致）；常量见 `vendor/zhiliao-core/src/capability/namespace.ts`。
2. AGENTS.md 与现有 `settings.project.instructions`：并存、分别展示来源与优先级、显式确认，不静默替换或合并。
3. 用户主动选择的偏好快照：本期不做，Memory / 个性化状态不导出；将来若做只允许逐条选择的可读可编辑偏好快照（ADR D6）。
4. Agent Plugins hooks：只支持受控子集（`SessionStart` / `PostToolUse` 的 `additional_context`），逐项授权、独立子进程、可超时可取消；控制流类事件暂不支持（ADR D5）。

## 11. 结论

这次不是“再给知了加一个会议插件”，而是把知了从“功能各自接入 Runtime”推进到“能力通过统一契约进入，任务只消费确定的计划”。同时，用开放格式拿回用户对自己上下文的控制权：指令、技能、知识和成果可以在不同 Agent 间流动；私人记忆、运行证据和凭证留在这里。

先做**目录、解析器、标准适配器和上下文包**，别先做插件市场、任意 UI 插件或第三方的内核代码。把边界定对，会议只是一个能力；边界定错，会议会成为下一段 Runtime 里的特殊分支。
