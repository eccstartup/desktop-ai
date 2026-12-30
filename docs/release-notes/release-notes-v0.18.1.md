# 知了 0.18.1 · macOS

## 桌面可执行扩展自生长与权限等待结算

- **桌面第 4 层演化接入自生长闭环**：开启「启用空闲自动反思」和「自动执行代码类演化」后，反思形成的第 4 层（`new-extension-code`）演化直接走与最小运行时相同的闭环：模型写候选 → 宿主工作区写入 → 隔离验证 → 安装 → 在预授权范围内启用；第 5–6 层仍走受信任仓库的独立工作树。
- **设置页可见、可手动触发**：设置页「能力包 → 可执行扩展」新增「让它自己补一项能力」输入框、待获取的第 4 层演化目标列表、最近的自我生长记录；记录展示阶段、尝试次数、隔离验证通过数、缺少权限和失败原因。新增 IPC `extensions:growth` / `extensions:grow`。
- **权限等待不再卡死在执行中**：扩展已安装但缺权限或凭据时，演化目标退回 `accepted` 并记录 `pendingApproval`；用户批准并启用后按运行时真实的 `active` 状态结算为 `succeeded`。长驻服务重启后也会接续上次中断的第 4 层获取目标。
- **关闭自动启用时仍能按权限边界获取**：宿主策略 `autoActivate: false` 时，自生长仍会显式尝试启用，预授权范围内成功、缺权限则停下等待批准。
- 剩余待办与已知限制见 `docs/remaining-todos.md`。

## 验证

- 内核 `npm test`：64 项通过。
- 桌面 `npm test`：131 个文件通过、2 个按环境跳过；661 项通过、2 项跳过。
- `npm run typecheck`、`npm run build` 通过。

## 下载

适用于 macOS 14 及以上的 Apple Silicon Mac（arm64）。DMG 使用本地固定自签名身份（`Zhiliao Local Signing`），未经 Apple 公证，不需要 Apple Developer ID；首次打开如被 Gatekeeper 拦下，按 README 的说明放行。
