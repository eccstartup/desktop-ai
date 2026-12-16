# 知了 0.10.1 · 小猫身份形象

常驻 macOS 桌面顶端的 AI 助手。这一版给「知了」以外的身份换上了 15 只不同品种的小猫，桌面宠物、子代理舞台和设置页身份列表统一使用新的卡通形象。

![身份形象：知了和 15 只不同品种的小猫](https://raw.githubusercontent.com/eccstartup/desktop-ai/v0.10.1/docs/screenshots/avatars.png)

## 这一版更新

- **15 只不同品种的小猫**：橘猫、三花猫、玳瑁猫、缅因猫、布偶猫、金渐层、黑猫、暹罗猫、异瞳白猫、英短蓝猫、奶牛猫、狸花猫、折耳猫、银渐层、豹猫；全部为手绘 SVG，沿用知了的软萌画风，带眨眼和尾巴轻摆。
- **按职责自动匹配**：资料采集、网络检索、复核、计划、记忆、文件归档、代码、翻译、看图、听写、通知、安全边界、备份、灵感、数据表格各对应一个品种。
- **桌宠**：非知了身份显示对应的小猫；点击热区按猫头和猫耳重新对位（左耳截图、右耳通话、头展开面板），悬停会高亮。
- **子代理舞台**：节点显示小猫形象和品种名。
- **设置 → 智能体**：身份列表从首字母圆标换成 40px 小猫头像，悬停显示「名字 · 品种」。
- 主身份「知了」保持原来的橙色小蝉形象。

## 安装

从 [Releases](https://github.com/eccstartup/desktop-ai/releases/tag/v0.10.1) 下载 `zhiliao-0.10.1-arm64.dmg`，打开后把「知了」拖进「应用程序」。

1. 第一次打开若被 Gatekeeper 拦下：右键点图标 →「打开」→ 再点「打开」；或者执行 `xattr -dr com.apple.quarantine "/Applications/知了.app"`。
2. 首次使用请在 设置 → 基础 填 DeepSeek API Key，并给「屏幕录制 / 辅助功能 / 麦克风」权限。
3. 权限授权后按设置里的「重启知了」。

只支持 Apple Silicon（arm64），系统要求 macOS 14+，在 macOS 26 上验证。

## 从 0.10.0 升级

- 覆盖安装即可，配置、API Key、历史对话和记忆会保留。
- 身份与各自的小猫形象按身份保存，升级后继续使用原来的形象映射。
- 若新版本首次启动后系统权限掉了，去 系统设置 → 隐私与安全性 里把「知了」删掉，再加回 `知了.app`，然后重启应用。

## 已知限制

- 默认本地构建使用稳定自签名，未做 Apple 公证，首次打开需按上面的步骤绕过 Gatekeeper。
- 设置里还没有手动更换小猫品种的界面；如需更换，后续可以补上品种选择器。

## 文档

- [README](https://github.com/eccstartup/desktop-ai/blob/v0.10.1/README.md)
- [桌面多智能体使用指南](https://github.com/eccstartup/desktop-ai/blob/v0.10.1/docs/desktop-agents-guide.zh-CN.md)
- [配置说明](https://github.com/eccstartup/desktop-ai/blob/v0.10.1/docs/configuration.md)
- [更新日志](https://github.com/eccstartup/desktop-ai/blob/v0.10.1/CHANGELOG.md)
