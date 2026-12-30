# 知了 0.19.1 · macOS

## 可替换内核、扩展发布签名与远程更新源

- **对话里直接管理自己**：你可以在对话窗口直接说「你重启一下」「更新一下某个内核能力」「写个插件安装上去」「卸载某个插件」。新增可执行扩展工具 `list_extensions / preview_extension / install_extension / enable_extension / disable_extension / uninstall_extension / grow_extension`，以及能力包启停 / 卸载工具 `set_capability_plugin_enabled / uninstall_capability_plugin`；知了在自主演化任务里也调用同一套工具。安装第三方代码、启停与卸载都会再次请求确认；缺失权限或凭据时停在等待授权，卸载默认保留插件数据；这些工具不从 IM、自动化、关注任务或对等消息开放。
- **知了可以自主管理自己**：开启「自动执行代码类演化」后，空闲反思还可以根据真实事实自行重启，或停用 / 卸载由知了自己生成的可执行扩展与它自己安装的能力包。它不会代替你重新启用任何东西，也不会处理你安装的扩展 / 能力包；每次结果记入反思状态，缺失权限或凭据时仍会停下等待你决定。
- **内核变成真正的可替换版本槽**：知了现在可以在应用内编译、运行测试、签名并切换内核。应用自带受管内核源码、Node 26 与 TypeScript 工具链，`kernel_build` 完成构建与测试，`kernel_activate` 只登记候选并重启；启动自检失败、连续崩溃或显式回滚会回到上一稳定版本，失败版本保留现场供诊断。
- **知了可以自己改内核**：新增 `kernel_status / kernel_list / kernel_read / kernel_write / kernel_build / kernel_activate / kernel_rollback / kernel_restart` 工具，设置页新增「可替换内核」面板。第 5–6 层自动演化在没有受信任源码仓库时使用受管内核源码副本；`autoUpdate` 默认关闭，只留下已签名版本槽。
- **插件兼容性**：新内核激活前会校验扩展清单 / 状态格式 / runner 协议与扩展声明的 Node 引擎范围；不兼容的扩展明确停用并说明原因，回滚时恢复原状态。缺少凭据的扩展保持停用并标记为需要配置。
- **凭据安全录入**：桌面用 Electron safeStorage 加密保存凭据，按身份 + 扩展 id + 凭据名隔离；设置页支持录入 / 轮换 / 清除。值只在授权调用时注入受限子进程，不回显到界面、日志、自我状态或提示词。
- **独立运行时客户端 API**：`zhiliao-core service` 默认提供只绑定 `127.0.0.1` 的 bearer-token 认证 API，支持读取状态、分页读取事件与受控停止；token 文件权限为 0600，不新开任意执行入口，客户端断开 / 重连不影响服务。
- **扩展发布签名与远程更新源**：扩展可带 `release.json`，列出全部文件的大小与 sha256 并由发布者 Ed25519 私钥签名；设置页支持导入 / 移除发布公钥，本地安装与远程更新都必须通过受信任签名校验，已签名版本不能被未签名版本覆盖。远程源只接受 HTTPS（本机回环可用 HTTP），不跟随重定向且要求文件同源；先验签清单再下载，逐文件复核哈希后进入原有隔离安装路径。启动与设置页可检查更新，确认后按原启停状态应用，不自动安装或批准新增权限。新增 `scripts/sign-extension.mjs` 发布者签名工具与[发布签名文档](../extension-release-signing.md)。
- **其它补齐**：扩展协作取消 / 有界进度 / 部分结果；批准后真实环境集成验证与未自动验证行为记录；设置页「立即反思一次」；扩展获取独立的每日模型调用 / token / 费用上限与逐次记录；独立服务文件事件源唤醒；按工具启停、扩展图标、扩展数据清理、来源 / 签名说明、重装 / 修复与本地来源更新策略。
- **修正打包**：`scripts/build-kernel.mjs` 纳入打包流程并校验 Resources/kernel；本地已有 Electron zip 时离线打包，避免打包阶段联网失败。
- **自生长可靠性**：补齐内核扩展作者要求的完整手脚契约字段示例，真实模型现在能一次生成可执行扩展并通过隔离验证与安装。

## 验证

- 内核 `npm test`：76 项通过。
- 桌面 `npm test`：142 个文件通过、3 项按环境跳过；699 项通过。
- `npm run typecheck` 与 `npm run build` 通过。
- 真实模型（DeepSeek）在隔离 userData 中实测对话自管理：「你重启一下」→ `kernel_restart`；「写个插件安装上去」→ `grow_extension` 生成并安装 `ext:integer-add`；「卸载某个插件」→ `list_extensions` → `uninstall_extension`；「更新一下内核能力」→ `kernel_write` → `kernel_build`（76/76 通过）→ `kernel_activate`。
- 打包应用在隔离 userData 中完成内核编译 → 测试 → 签名 → 激活 → 重启加载 → 观察期提升，以及坏内核自检失败自动回滚；临时监督者根目录下完成同一应用槽的重启、候选提升与回滚。

## 下载

适用于 macOS 14 及以上的 Apple Silicon Mac（arm64）。DMG 使用本地固定自签名身份（`Zhiliao Local Signing`），未经 Apple 公证，不需要 Apple Developer ID；首次打开如被 Gatekeeper 拦下，按 README 的说明放行。
