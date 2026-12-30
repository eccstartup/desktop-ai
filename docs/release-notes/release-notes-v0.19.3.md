# 知了 0.19.3 · macOS

## 回复内容可以局部复制

- **复制选中的文字**：在知了里选中回复、消息或设置页里的一段文字，按 ⌘C 就能复制所选内容；右键选中的文字会看到「复制」和「全选」。之前这些窗口是非激活面板，系统不会把编辑快捷键交给页面，只能点每条消息的「复制」按钮复制整条回复。
- **输入框编辑快捷键**：输入框里 ⌘C / ⌘X / ⌘V、⌘A / ⌘Z / ⇧⌘Z 都恢复可用；代码编辑器继续使用自己的全选与撤销映射。
- **「关于知了」回到托盘菜单**：托盘菜单「设置…」下方重新提供「关于知了」，可查看版本、图标和项目说明。

## 验证

- `npm run typecheck` 与 `npm run build` 通过。
- 桌面 `npm test`：143 个文件通过、704 项通过，3 项按环境跳过（`task-fault-worker`、`kernel-real-build`、`long-task-benchmark`）。

## 下载

适用于 macOS 14 及以上的 Apple Silicon Mac（arm64）。DMG 使用本地固定自签名身份（`Zhiliao Local Signing`），未经 Apple 公证，不需要 Apple Developer ID；首次打开如被 Gatekeeper 拦下，按 README 的说明放行。
