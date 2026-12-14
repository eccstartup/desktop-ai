# 知了 · 桌面 AI 助手

一只停在屏幕顶端的小虫子。选中文字按 `⌥Space`、框一块屏幕按 `⌥⇧Space`、或者点它的身体，它就用 [deepseek-flash](https://api-docs.deepseek.com/) 把事讲明白；需要动手时，它也能真的去点按钮、填表单、跑命令。

![桌面宠物](docs/screenshots/pet.png)

| 回答气泡 | 完整面板 |
| --- | --- |
| ![气泡](docs/screenshots/bubble.png) | ![面板](docs/screenshots/panel.png) |

| 框选识图 | 语音通话 | 操作计划 |
| --- | --- | --- |
| ![框选](docs/screenshots/overlay.png) | ![通话](docs/screenshots/call.png) | ![计划](docs/screenshots/plan.png) |

---

## 它是什么

一个常驻 macOS 桌面顶端的 AI 助手，身体就是按钮：

| 部位 | 动作 |
| --- | --- |
| **头** | 展开 / 收起完整面板 |
| **左耳** | 框选屏幕，提取文字 / 翻译 / 表格 / 提问 |
| **右耳** | 打电话：连续语音对话，可随时打断 |
| **身体** | 点一下看屏幕（截图挂到输入框）；按住拖动换位置 |

配合全局快捷键：`⌥Space` 划词提问、`⌥⇧Space` 框选、`⌥V` 通话、`⌥A` 看屏幕、`⌥Z` 面板、`⌘N` 新对话。

## 下载安装

到 [Releases](https://github.com/eccstartup/desktop-ai/releases) 下载最新的 `知了-x.y.z-arm64.dmg`：

1. 打开 DMG，把「知了」拖进「应用程序」
2. 第一次打开被 Gatekeeper 拦下是正常的（本地自签名，没做 Apple 公证）：
   - 右键点图标 →「打开」→ 再点「打开」，或者
   - 终端执行 `xattr -dr com.apple.quarantine "/Applications/知了.app"`

只支持 Apple Silicon（arm64），系统要求 macOS 14+，在 macOS 26 上验证。

## 第一次用（三步）

1. **填 API Key**：点头 → 右上角滑杆图标 → 设置 → 把 [platform.deepseek.com](https://platform.deepseek.com/) 的 Key 粘进去 → 保存 → 测试连通
2. **给权限**：设置 → 权限，把「屏幕录制」「辅助功能」「麦克风」打开
3. **重启**：点设置里的「重启知了」（macOS 对这三个权限只认重启后的进程）

> 每次重新构建签名后，macOS 可能会把授权当成「另一个 app」而失效。知了用的是固定的自签名身份，同版本内不会掉；换新版本若掉了，去系统设置里把「知了」删掉再重新添加一次即可。

## 怎么用

### 1. 划词就问

在 Safari、微信、PDF、VS Code 里选中一段文字 → `⌥Space` → 气泡里直接出结论。

- 有辅助功能权限：直接读选区，**不动你的剪贴板**
- 没有：退回读取剪贴板（先 `⌘C` 再按也行）

### 2. 框一块屏幕来问

`⌥⇧Space` 或点左耳 → 拖一个框 → 工具条上选：

| 按钮 | 结果 |
| --- | --- |
| 提取文字 | 只出字，保留换行，代码自动包代码块 |
| 翻译 | 中文→英文、其他→中文，逐行对应 |
| 表格 | 转成 Markdown 表格 |
| 问这个 | 图挂到输入框，你再说想问什么 |

框选时可以在选区里点一个**红点**，它会优先解释红点处。

### 3. 语音

- **点右耳 / `⌥V`**：打电话。它听你说、用 DeepSeek ASR 转写，回答用语音读出来；**它讲话时你直接开口就能打断**（打断前会先做一次 ASR 确认，避免被噪音误触）
- 朗读引擎可切：macOS 系统语音（免费离线）/ DeepSeek 语音（Stella、Tide，约 ¥0.3/千字）

### 4. 看屏幕 & 动手

**普通看屏**：点身体 / `⌥A` / 眼睛图标 → 抓一张图挂到输入框，然后你说要做什么。

**自动模式**：点亮输入框左边的 ⚡，然后说一句**目标**：

> 在 Safari 里搜一下上海天气
>
> 把这张表单的姓名和手机号填好，提交前停下

它会自己循环：抓屏 → 规划 → 执行 → 等界面稳定 → 再抓屏复核，最多 50 步；执行中发送键变成停止键。

动作集（参考 Selenium）：

| 动作 | 说明 |
| --- | --- |
| `press` / `set_value` / `focus` | 按无障碍元素操作：点按钮、填输入框、聚焦（最稳） |
| `click` / `double_click` / `right_click` | 按相对坐标点（0~1），用于没有无障碍元素的地方 |
| `type` | 输入文字（剪贴板 + ⌘V，中文长文本都行） |
| `key` | 快捷键，如 `cmd+a`、`enter`、`tab` |
| `scroll` / `wait` | 滚动 / 等待 |
| `open` / `activate` | 打开网址 / 切换到某个应用 |
| `shell` | 在终端里跑命令，输出贴回卡片（默认拦截 `sudo`、`rm -rf /` 这类危险命令） |

执行引擎：鼠标键盘走 **CGEvent 真实事件**，输入走**剪贴板 + ⌘V 并还原**，界面定位走**无障碍树（AXUIElement）**，每步之后等无障碍树指纹稳定再继续。

### 5. 历史 & 花费

- 面板右上角时钟图标：翻历史、点一条恢复上下文继续聊
- 设置 → 花费：今天 / 本月 / 累计（按 deepseek-flash 官方价估算）

### 快捷键总表

| 快捷键 | 作用 |
| --- | --- |
| `⌥ Space` | 划词（或剪贴板）提问 |
| `⌥ ⇧ Space` | 框选屏幕 |
| `⌥ A` | 看当前屏幕 |
| `⌥ V` | 语音通话开关 |
| `⌥ Z` | 展开 / 收起面板 |
| `⌘ N` | 新对话 |
| `Esc` | 关闭 / 挂断 / 取消框选 |
| `Enter` | 发送 |

## 费用

| 项 | 单价 | 日常估算 |
| --- | --- | --- |
| deepseek-flash 问答 | 输入 $0.15/M（缓存命中 $0.003）· 输出 $0.6/M，高峰翻倍 | 50 次/天 ≈ ¥0.3 |
| 语音识别 | $0.058/小时（限时 5 折） | 20 分钟 ≈ ¥0.14 |
| 朗读（系统语音） | 免费 | ¥0 |
| 朗读（DeepSeek） | ≈ ¥0.3/千汉字 | 一次回答几分钱 |
| Jev 判断（可选） | 只算输入 token | 忽略不计 |

## 常见问题

**它说抓不到屏幕？**
屏幕录制权限没给到当前这个包。去 系统设置 → 隐私与安全性 → 屏幕录制，把「知了」用 `−` 删掉，再把 `知了.app` 拖进去，然后点设置里的「重启知了」。

**划词没反应，只能用剪贴板？**
辅助功能没授权，或者授权后没重启。同样建议删掉重加再重启。

**点击/输入没生效？**
设置 → 权限 → 「自动化」测一下；再看计划卡里的「实际点击屏幕坐标」，和执行后它自己的复核结论。

**找不到退出入口？**
菜单栏小圆点 →「退出知了」；或者设置页最下面。

**权限老是掉？**
因为重新打包会改变签名。用 `npm run pack` 自带的自签名身份可以避免，但跨版本升级后仍可能要重授权一次。

## 开发

```bash
npm install
npm run dev      # 开发（Vite HMR）
npm run build    # 产出 out/
npm run pack     # 打包 .app 到 dist/mac-arm64
npm run dist     # 打 DMG
npm run typecheck
```

不花钱跑通全链路：

```bash
node scripts/dev/mock-server.cjs 8799
mkdir -p .cache/ud-demo && echo '{"baseUrl":"http://127.0.0.1:8799","showTray":false}' > .cache/ud-demo/settings.json
DEEPSEEK_API_KEY=sk-mock npx electron . --remote-debugging-port=9222 --user-data-dir=.cache/ud-demo
node scripts/dev/e2e-pet.mjs   # 热区 + 展开 + 流式回答
node scripts/dev/shots.mjs     # 重新生成 docs/screenshots
```

更细的说明见：

- [使用指南](docs/usage.zh-CN.md)：每个功能怎么点、参数怎么调
- [架构说明](docs/architecture.md)：模块、数据流、为什么这么选
- [更新日志](CHANGELOG.md)

## 目录

```
src/main/      主进程：窗口、选区、截图、DeepSeek、ASR/TTS、无障碍、输入合成、历史
src/preload/   contextBridge 暴露的最小 API
src/renderer/  React 界面：宠物、气泡、面板、遮罩、设置
src/shared/    共用类型
scripts/       打包签名、安装、预览、mock、e2e
docs/          使用指南、架构、截图
```

## 已知限制

- 只在 Apple Silicon + macOS 26 上验证过
- 部分 Java / 游戏 / Canvas 应用不暴露无障碍树，只能退回坐标点击
- 多显示器时按「鼠标所在的那块屏」截图
- 历史对话不保存截图原图（只存文字），避免本地文件膨胀
- 未做 Apple 公证，需要手动绕过 Gatekeeper

## 路线图

- [x] 桌面宠物四部位交互
- [x] 划词 / 框选 / 识图 / 语音通话（可打断）
- [x] 对话历史、成本统计、固定签名
- [x] 无障碍树定位 + CGEvent 真实输入 + 每步读回校验
- [x] 自动模式（目标驱动、最多 50 步、可随时停）
- [ ] 执行后自动回滚 / 撤销
- [ ] Office 结构化编辑（AppleScript 直接改 PPT / Word 文本框）
- [ ] 多显示器框选
