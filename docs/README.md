# 知了文档索引

本目录只保留当前仍需直接查阅的文档。历史版本说明在 [release-notes/](release-notes/README.md)，设计计划与历史方案在 [archive/](archive/README.md)。

## 使用与配置

- [使用指南](usage.zh-CN.md)：每个功能怎么点、参数怎么调
- [文稿：解析器、阅读器与智能体操作](documents.md)：内置 Office / PDF / Markdown 能力、独立阅读器、`document_*` 工具与能力包接入契约
- [聊天输入框的 `/` 指令与 `@` 引用](chat-commands.md)：输入框里的指令、文件 / 链接 / 对话引用，以及子智能体与桌面多智能体点名
- [桌面多智能体使用指南](desktop-agents-guide.zh-CN.md)：开启、对话、协作和排障
- [协作任务（Mission）](collaboration-missions.zh-CN.md)：任务、子任务依赖、验收、共享产物、预算、停止与迟到结果
- [模型与配置](configuration.md)：config.json 全字段与示例

## 开发与扩展

- [架构说明](architecture.md)：模块、数据流和设计取舍
- [内核架构（随源码快照同步）](../vendor/zhiliao-core/docs/ARCHITECTURE.md)：zhiliao-core 的分层、任务生命周期、统一能力层、手脚契约、扩展隔离与数据布局
- [自我感知、自演化与代码工作台计划](self-evolution-and-code-workspace-plan.md)：zhiliao-core 的自我模型、手脚统一规范、反思与演化生命周期、持续运行与更新安全、代码能力、Git 推送和身份镜像
- [core 最小独立运行与能力自生长计划](core-standalone-and-self-growth-plan.md)：内核从默认最小宿主出发自行生成、测试、挂载可执行能力
- [最小独立运行与能力自生长实现记录](core-standalone-and-self-growth-implementation.md)：已落地的扩展声明与获取计划、可执行扩展运行时 / 沙箱 / 长驻服务 / 监督入口、反思到扩展获取闭环与桌面接线
- [自包含内核自更新、插件闭环与本地客户端 API](kernel-self-update.md)：可替换内核版本槽、应用内编译 / 测试 / 签名 / 回滚、插件兼容性、凭据、独立服务 API 与本轮验证记录
- [剩余待办与已知限制](remaining-todos.md)：可执行扩展、能力自生长、独立运行时与桌面接线尚未完成或有环境限制的事项
- [自我感知、自演化与代码能力实现记录](self-evolution-implementation.md)：已落地的内核契约 / 自我模型 / 感知 / 连续性 / 反思演化 / 代码能力 / 更新交接、桌面代码工作台与自动反思调度，以及已知限制
- [外部进程监督者与版本槽更新](supervisor.md)：版本槽安装器、独立更新器、启动握手、观察期激活与回退、LaunchAgent 安装和限制
- [收件箱](inbox.md)：唯一的用户收件箱、写入接口、智能体工具与插件接入
- [智能体存储即环境状态](agent-storage-environment-plan.md)：单状态库、主体隔离、共享活链接、子智能体候选与迁移记录
- [能力包开发规范（给智能体）](capability-authoring.md)：Agent Plugins / Agent Skills 的目录、字段、hooks、文稿提供方声明、安装约束与验收清单
- [能力内核改造记录](capability-kernel.md)：统一能力层与 Interoperable Context 第一批实现
- [特权能力宿主](privileged-capability-host.md)：会议会话等长生命周期特权能力的宿主层
- [边界与命名空间 ADR](adr/0001-interoperable-context-boundaries.md)：标准版本、扩展命名空间、hooks 口径
- [人类控制与能力发现](control-and-capabilities.md)：脚本 / 循环、打断、招呼卡、桌面术语与能力建议

## 实现记录

- [桌面多智能体架构实现记录](desktop-agents-implementation.md)
- [智能体交流重新设计：会话、多 session 与群聊](agent-conversations-redesign.md)
- [协作任务（Mission）](collaboration-missions.zh-CN.md)
- [桌面智能体 · 原生 helper 与 macOS 升级回归记录](desktop-agents-macos-regression.md)
- [长任务监控实现记录](long-task-monitoring-implementation.md)
- [长任务工作能力：任务契约、范围授权、验收、独立复核、重启恢复与基准](long-task-work.md)

## 其它

- [发布说明](release-notes/README.md)
- [归档文档](archive/README.md)
- `screenshots/`：README 使用的界面截图
