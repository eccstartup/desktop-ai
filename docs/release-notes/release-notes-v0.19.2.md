# 知了 0.19.2 · macOS

## 更省内存，更少后台进程

- **文档和飞书能力改为用时加载**：Excel、PDF、DOCX、PPTX 的读写依赖不再随应用启动全部加载，第一次打开对应类型的文稿时才加载；PDF 页面图片渲染同样按需加载。飞书 SDK 只在真正连接飞书渠道时才加载。
- **插件服务按需启停**：已启用的 MCP 服务器和第三方插件自带的服务不再随应用启动而常驻。第一次用到它们的工具时才启动连接，最后一次使用后空闲 5 分钟自动退出，下次用到时自动重连；正在调用工具时不会因为空闲检查被中断。
- **使用时的小变化**：第一次打开某类文档或使用某个插件工具时会有短暂的加载时间；插件服务空闲退出后，设置页可能显示「未连接」，下次使用时自动连上，无需手动处理。退出应用时所有插件服务仍会统一关闭。

## 验证

- `npm run typecheck` 与 `npm run build` 通过。
- 桌面 `npm test`：142 个文件通过、699 项通过，3 项按环境跳过（`task-fault-worker`、`kernel-real-build`、`long-task-benchmark`）。

## 下载

适用于 macOS 14 及以上的 Apple Silicon Mac（arm64）。DMG 使用本地固定自签名身份（`Zhiliao Local Signing`），未经 Apple 公证，不需要 Apple Developer ID；首次打开如被 Gatekeeper 拦下，按 README 的说明放行。
