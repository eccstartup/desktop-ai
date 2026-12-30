# 知了 0.18.0 · macOS

## 核心最小独立运行与能力自生长

- **默认最小运行时**：新增独立的 `zhiliao-core/runtime` 入口，内核库与操作系统执行分层。无 Electron 环境下可用 `zhiliao-core service` 长驻运行：持有单执行者租约、写服务状态与事件日志、按间隔执行任务；`zhiliao-core supervise` 在进程外启动、保活、识别崩溃并重启，用户主动停止后不再拉起；`zhiliao-core status` 可读取服务状态。最小任务默认带受控代码工作区（工作区读写 / 补丁 / 验证，命令白名单，默认不联网）。
- **可执行扩展运行时**：扩展沿用统一手脚契约（完整 `HandContract` + 工具参数表），经清单校验、安全目录检查、隔离验证、受管版本安装后启用。每个扩展运行在独立 Node 子进程和权限受限的环境中（文件范围、联网、子进程、内存、调用超时、崩溃隔离），支持停用、卸载、版本回滚与重启重新挂载。超出宿主预授权范围时返回 `needs_approval` 并列出缺少的权限，不自行授予；凭据只声明名称，值由宿主在调用时提供。
- **能力自生长闭环**：最小服务在空闲时按内核触发条件与每日预算做模型反思，形成意图与演化目标；第 4 层目标进入“获取计划 → 作者写出候选 → 宿主代码工作区写入 → 隔离验证 → 预授权范围内安装启用 → 刷新自我模型”的闭环，下一次任务即可调用新工具。失败按真实原因重试并记录演化结果。
- **CLI**：`zhiliao-core ext list|describe|verify|install|enable|disable|uninstall|rollback|restart` 手工管理扩展；`extension-policy.json` 保存权限边界与自动获取开关。
- **桌面宿主**：每个身份独立扩展目录与进程；启用的扩展作为普通工具进入任务，仍受身份工具范围、权限档案、风险确认与任务能力计划约束；停用 / 崩溃 / 待授权状态进入能力目录与自我模型。设置页「能力包」新增「可执行扩展」区，支持安装前预览与确认、启用授权确认、停用、回滚和卸载。
- 实现记录与已知限制见 `docs/archive/core-standalone-and-self-growth-implementation.md`。

## 验证

- 内核 `npm test`：62 项通过（新增扩展与最小运行时测试 24 项）。
- 桌面 `npm test`：129 个文件通过、2 个按环境跳过；657 项通过、2 项跳过。
- `npm run typecheck`、`npm run build` 通过。

## 下载

适用于 macOS 14 及以上的 Apple Silicon Mac（arm64）。DMG 使用本地固定自签名身份（`Zhiliao Local Signing`），未经 Apple 公证，不需要 Apple Developer ID；首次打开如被 Gatekeeper 拦下，按 README 的说明放行。
