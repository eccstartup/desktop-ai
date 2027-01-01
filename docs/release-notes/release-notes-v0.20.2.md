# 知了 0.20.2 · macOS

这次修掉 Skydive 展开窗口的交互手感：整个窗口都能拖动，通话期间不提供拖拽改变大小。

## 按住哪里都能拖

- **整窗可拖**：Skydive 展开后，按住头像、字幕、提示文字、按钮或空白处都能整体移动窗口，不用再去找顶部的隐藏标题栏。
- **按钮仍然好点**：在按钮上按住后拖动会移动窗口，不拖动则照常触发「收起 / 打断 / 挂断」。
- **手势反馈**：可拖动区域显示抓取光标，拖动中显示抓取中的光标。

## 通话期间不再能拖拽缩放

- **没有缩放热区**：Skydive 展开期间不再渲染边缘 / 四角的缩放区域和右下角缩放手柄，鼠标移到窗口边缘也不会出现缩放光标。
- **窗口尺寸真的锁住**：主进程同步关闭窗口缩放，避免通过系统边缘继续改变大小；窗口仍可整体拖动。
- **退出即恢复**：挂断、按 `Esc`、再点肚子或异常中断后，普通聊天面板恢复原有的拖拽缩放；收起成小圆点后仍可按住拖动并记住位置。

## 验证

- `npm run typecheck` 通过。
- `npx electron-vite build` 通过。
- 桌面 `npm test`：156 个文件、764 项通过，3 项按环境跳过（`task-fault-worker`、`kernel-real-build`、`long-task-benchmark`）。
- 新增 Skydive 展开窗口整窗拖动、尺寸锁定、小圆点收起 / 展开与通话结束恢复的测试。

## 已知限制

- 仅 Skydive 通话层采用整窗拖动与锁定尺寸；普通语音通话和普通聊天面板保持原有交互。
- 当前包需要 macOS 26 和 Apple Silicon（arm64）。DMG 使用本地固定自签名身份（`Zhiliao Local Signing`），未经 Apple 公证；首次打开如被 Gatekeeper 拦下，请按 README 的说明确认来源并放行。

## 下载

从 [Releases](https://github.com/eccstartup/desktop-ai/releases) 下载 `zhiliao-0.20.2-arm64.dmg`，并核对同页的 `zhiliao-0.20.2-arm64.SHA256SUMS`。
