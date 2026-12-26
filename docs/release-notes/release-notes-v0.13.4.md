# 知了 0.13.4 · macOS

## 切换桌面后，每个桌面都还能用

- 修复单智能体 /「所有桌面一致」模式下，切换到其它桌面后点击宠物看不到对话浮层的问题。
- 原因：macOS 会把隐藏过的 NSPanel 的 Space 归属收敛到当时所在的桌面；Electron 的 `setVisibleOnAllWorkspaces` 只改 collectionBehavior，无法把它加回所有桌面。现在原生 Space addon 会在每次显示全局窗口后补全所有 Space 的成员关系，宠物、对话浮层、说话气泡和屏幕文字都会跟着你切桌面。
- 按桌面分别调出的逐 Space 绑定不受影响。

## 下载

适用于 macOS 14 及以上的 Apple Silicon Mac（arm64）。DMG 使用本地自签名，未经 Apple 公证。
