# 归档文档

这里保存已经落地、被取代或只作历史参考的设计方案与草稿，只供追溯。它们不代表当前行为或对未完成事项的承诺；当前文档见 [docs/README.md](../README.md)。

## 计划与设计

| 文档 | 归档原因 |
| --- | --- |
| [知了 Agent 能力升级计划](agent-capability-plan.md) | P0–P11 已落地；当前架构看 [architecture.md](../architecture.md) |
| [桌面智能体·协作场景集](agent-collaboration-scenarios.md) | 多智能体设计草案 v4，配套当时的计划 v7 |
| [桌面视觉智能体能力补全计划](desktop-agent-capability-plan.md) | W0–W5 已落地，是阶段性对比和计划 |
| [桌面宠物、多智能体、环境与协作计划](desktop-agents-plan.md) | 计划草案 v7；实现记录见 [desktop-agents-implementation.md](desktop-agents-implementation.md) |
| [设置与「每日简报」入口重构方案](settings-ux-refactor-plan.md) | 0.11.3 已实现并已上线 |
| [routerplus 全模型 API Provider 目录计划](routerplus-all-model-apis-plan.md) | routerplus 仓库的实施计划，不是知了的当前实现说明 |
| [统一能力层与 Interoperable Context 架构计划](interoperable-context-plan.md) | 阶段 0–5 已全部落地；实现记录见 [capability-kernel.md](capability-kernel.md) |
| [资料体系设计计划](materials-plan.md) | v1 已实施；PDF、MCP resource 等仍在后续 |
| [主动智能体方案](proactive-agent-plan.md) | 主动智能体 v1 → v2 与 P1–P3 已实现 |
| [省资源的长任务监督内核方案](resource-saving-long-task-monitoring-plan.md) | 阶段 1 与阶段 2 的关键部分已实现，阶段 3–4 未做 |
| [知了长任务工作能力提升计划](long-task-work-capability-plan.md) | W0–W5 已随 0.16.1 落地（W6 为可选后续）；当前能力见 [long-task-work.md](../long-task-work.md) |
| [Zhiliao Windows 版方案](windows-plan.md) | 尚未实现的 Windows 平台设计草案 |
| [智能体存储即环境状态](agent-storage-environment-plan.md) | 已实施；当前存储契约见 [architecture.md](../architecture.md) |
| [自我感知、自演化与代码工作台计划](self-evolution-and-code-workspace-plan.md) | 相关能力已落地；实现与验证记录见 [self-evolution-implementation.md](self-evolution-implementation.md) 与 [kernel-self-update.md](kernel-self-update.md) |
| [zhiliao-core 最小独立运行与能力自生长计划](core-standalone-and-self-growth-plan.md) | 已实现（含已知限制）；实现记录见 [core-standalone-and-self-growth-implementation.md](core-standalone-and-self-growth-implementation.md) |

## 实现与验证记录

| 文档 | 归档原因 |
| --- | --- |
| [桌面多智能体架构实现记录](desktop-agents-implementation.md) | 多智能体架构落地记录；当前使用见 [desktop-agents-guide.zh-CN.md](../desktop-agents-guide.zh-CN.md) |
| [智能体交流重新设计：消息中心、会话与群聊](agent-conversations-redesign.md) | 消息中心 / 会话 / 群聊设计落地记录；当前行为见 [architecture.md](../architecture.md) |
| [桌面智能体 · 原生 helper 与 macOS 升级回归记录](desktop-agents-macos-regression.md) | 原生 helper 与 macOS 升级回归记录 |
| [能力内核改造记录](capability-kernel.md) | 统一能力层与 Interoperable Context 第一批实现记录 |
| [自包含内核自更新、插件闭环与本地客户端 API](kernel-self-update.md) | 内核版本槽、插件兼容、凭据与本地客户端 API 的实现与验证记录 |
| [长任务监控实现记录](long-task-monitoring-implementation.md) | 长任务监控实现记录 |
| [自我感知、自演化与代码能力实现记录](self-evolution-implementation.md) | 自我模型、连续性、反思演化、代码能力与自动反思调度的实现记录 |
| [最小独立运行与能力自生长实现记录](core-standalone-and-self-growth-implementation.md) | 独立运行、可执行扩展运行时与能力自生长实现记录 |
