# ADR 0001：Interoperable Context 的边界、命名空间与 hooks 口径

- 状态：已接受
- 日期：2026-12-26
- 相关：[统一能力层与 Interoperable Context 架构计划](../archive/interoperable-context-plan.md)、[能力内核改造记录](../archive/capability-kernel.md)

## 背景

[interoperable-context-plan.md](../archive/interoperable-context-plan.md) 把“用开放格式搬运上下文”和“把能力统一接入任务”放在同一条线上。进入实现前需要先把几件事冻结下来，避免标准字段被私有扩展污染、避免后来者各自决定命名空间，也避免把“声明了权限”误当成“被沙箱隔离”。

本 ADR 记录已拍板的边界与口径。实现变化以新 ADR 取代本决策，不改写历史。

## 决策

### D1. 冻结的标准版本与本地约定

| 对象 | 冻结的版本 / 位置 | 升级方式 |
| --- | --- | --- |
| Agent Plugins | `1.1.0`（`plugin.json` / `mcp.json` / `hooks.json` 的 `$schema` 固定为本版本） | 单独任务升级，Adapter 隔离版本差异；不联网拉 schema |
| Agent Skills | [agentskills.io/specification](https://agentskills.io/specification) 当前规范（`SKILL.md`、`scripts/`、`references/`、`assets/`） | 同上；旧知了 Skill 继续走宽松解析器 |
| AGENTS.md | [agents.md](https://agents.md/) 的目录链惯例 | 只当上下文，不加新语义 |
| MCP | 继续使用现有 MCP 客户端与协议实现 | 不由本仓库冻结 |
| Context Bundle v1 | [`context.json` `format: zhiliao-context-bundle`, `version: 1`](../../vendor/zhiliao-core/src/capability/context-bundle.ts) | **知了临时约定，不声称行业标准**；版本升级必须保持 v1 可读 |

不联网拉取 schema；所有校验使用本地固定版本实现。

### D2. 知了自有扩展命名空间

**采用 `com.eccstartup.zhiliao`。**

理由：它与 macOS bundle id（`electron-builder.yml: appId: com.eccstartup.zhiliao`）一致，是既有、可追溯的反向域名标识，不新占一个未经确认的域名。

使用规则：

- Agent Plugins 的 `plugin.json`、`mcp.json` Server、`hooks.json` Handler 中的扩展数据统一放在 `extensions["com.eccstartup.zhiliao"]`，不新增顶层字段。
- 插件目录里的知了扩展文件放在顶层目录 `com.eccstartup.zhiliao/`。
- Agent Skills 的知了私有提示（例如 `version` / `triggers` / `tools` / `risk`）不写进标准字段，也不伪装成其他 Agent 会理解的含义。读取时优先取 `metadata["com.eccstartup.zhiliao.<字段>"]`（字符串值），未提供时才回退到宿主扩展区里的旧式同名字段以兼容历史 Skill。
- 导出给第三方的包只保留标准字段与其原有的可移植文件；知了私有提示不进入标准级字段。
- 如果将来更换域名，新版本必须同时识别旧命名空间，写出一律用新值。

常量在 [`vendor/zhiliao-core/src/capability/namespace.ts`](../../vendor/zhiliao-core/src/capability/namespace.ts) 中唯一维护。

### D3. 共享 / 默认私有的数据边界

**只有用户明确勾选的项才进可携带包；不是“全部减去黑名单”。**

| 可携带（需用户选择） | 默认私有（永不自动进包） |
| --- | --- |
| 用户指令、工作区/主题 `AGENTS.md` | 对话历史、临场推理 |
| Agent Skills 目录（含 references / assets / scripts） | Memory / 个性化状态 / episodic 记录 |
| MCP 配置（不含凭证） | OAuth token、API Key、Cookie、本机凭据 |
| 用户选择的不可变知识快照（原文 + 来源 + 哈希 + 许可 + 时间） | 原始屏幕 / AX / 截图证据、`evidence/` |
| 用户明确选择的交付物 | 任务日志、任务事件、工具输出溢出 `artifacts/` |
| —— | 长期运行状态、监控事件原始流、音频原始流 |

导入端重新授权 MCP / 重新生成本地 material id；源哈希与来源保留但不复用本机引用 id。偏好快照不进入本期（见 D6）。

### D4. AGENTS.md 与 `settings.project.instructions` 的关系

**并存，显式展示，不静默覆盖或合并。**

- 现有 `settings.project.instructions` 保持原位置、原语义；工作区 `AGENTS.md` 按“工作区根 → 目标路径”读取，各自标明来源、路径、优先级、sha256。
- 两者都只作为上下文，不是更高优先级的安全指令；提示词里明确说明。
- 修改 `settings.project.instructions` 或导出工作区 `AGENTS.md` 时都由用户显式选择；导入的 `AGENTS.md` 不覆盖已有设置，进入独立受管目录并在系统提示里标注来源（`Context Bundle · ...`），优先级低于工作区根 `AGENTS.md`。
- 导出已有 `AGENTS.md` 前先检查目标目录是否会覆盖；默认拒绝覆盖，由用户显式确认。
- 文件中的命令仍走原有工具风险、确认与审批，不因写进 AGENTS.md 就预先获准。

### D5. Hooks 只支持受控子集（评审结论）

**Agent Plugins hooks 永不直接映射到内部 `RuntimeHooks`，也不一次开放全部宿主事件。**

- 事件来自能力适配层（任务生命周期、工具完成、会话开始），处理器在**独立子进程**中运行，不接触主进程对象、`RuntimeHooks` 或内部管理器。
- 有超时、输出上限、可拒绝、可关闭；失败不改变当前工具调用结果，不阻断取消。
- 每个 handler 必须经用户在安装界面**逐项授予**后才可运行；默认关闭。未授予 / 已停用的 handler 只报告不执行。
- 首期受控子集：`SessionStart` 与 `PostToolUse` 的 `additional_context`（返回文本，由宿主在下一个模型请求前以带来源的系统上下文加入）；`UserPromptSubmit` 的 `deny`、`PreToolUse` 的 `allow/deny`、`Stop` 的 `continue` 会改变控制流或绕开确认，**本期不支持**，明确报告为不支持，不静默执行。
- 任何 hook 都不能扩大工具权限、绕过确认、修改工具参数或替换工具结果。
- 事件不包含原始屏幕、AX、音频流或凭证；对 `tool_input` / `tool_result` 做长度上限与敏感信息遮蔽，遵循与导出扫描相同的隐私边界。
- 导入不带 hooks 的插件不受影响；带 hooks 的包仍可安装（hooks 不生效），只有用户逐项授予后才生效。

详见 [能力内核改造记录 · 第 11 节](../archive/capability-kernel.md)（hooks 受控子集）。

### D6. 暂不做：用户偏好快照的 Memory 可携带

本期只导出“知识资料快照 + 用户选择的成果 + 指令 + Skills”。Memory / 个性化状态不进入可携带上下文；将来若做，只能是用户逐条勾选、可读可编辑的偏好快照，不做 episodic 记录导出。这不是遗漏，而是有意的隐私边界。

### D7. 触发器与特权能力的边界

- `trigger` 能力：现有 Watch / 自动化（Automation）作为本地只读对象进入 Catalog 与 `TaskCapabilityPlan.triggers`，用于解释“为什么任务会被触发”；不开放第三方触发器，不新增执行路径。
- `session` / `surface` 等特权能力：不伪装成 Skill / MCP 工具，也不向普通插件暴露。宿主只提供通用接口（长会话、事件源、流式数据）；具体领域服务持有资源，按会话所有权与显式授权放行。
- 会议会话是首个验证者：音频/转写原始流由宿主领域服务持有，只有转写文本事件可以被授权消费；普通插件只能拿到自己获授权的结论/摘要。
- 资源所有权、调用者身份、失败与取消语义见 [特权能力宿主](../privileged-capability-host.md)。

### D8. 权限声明的真实含义

声明的 `requires` / `grantedPermissions` 只是提示、分组与审计；**不构成系统级沙箱**。MCP、自定义命令、hook 子进程仍以当前用户身份运行。界面与文档不得写成“已被系统隔离”。

## 后果

- 新能力来源只新增 Provider / Host 适配器，不改 Runtime 主循环。
- 标准字段保持可被其他 Agent 客户端解释；知了私有数据留在自己的命名空间。
- hooks 的存在不再等同“导入即执行”；每条 handler 的授权有记录、可撤销、可诊断。
- 本期不导出 Memory、对话、证据、凭证；不会因为“可携带”而扩大隐私暴露面。
