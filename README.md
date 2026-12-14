# 知了 · 桌面 AI 助手

一只停在屏幕顶端的 AI 小虫。它的身体就是按钮：

| 部位 | 动作 |
| --- | --- |
| **头** | 点一下展开完整对话面板，再点收起 |
| **左耳** | 框选屏幕提问（识图） |
| **右耳** | 打电话：边听边说，回答自动读出来 |
| **身体** | 点一下看屏幕（给建议/操作计划）；按住拖动换位置 |

平时不用开窗：选中文字按 `⌥Space`，回答会像对话气泡一样直接浮在它旁边；要追问再展开面板。

## 特性

- 常驻所有窗口之上，可拖拽、可收起，不抢焦点
- 身体就是「看屏幕」按钮：点一下分析当前界面，再决定要不要它动手
- 两种界面：**气泡**（快速看答案，不打断当前操作）和**面板**（完整对话、追问、切口径）
- 对话自动存在本机：面板右上角时钟图标可翻历史、一键恢复上下文继续追问
- **看屏幕动手**：点身体 / `⌥A` 抓当前整屏，先告诉你怎么填/哪里不对；需要它动手时给出操作计划，你点「执行」才会真的点鼠标、敲字
- **聊天里一键带屏幕**：⚡ 会随状态变——已经挂了图就「把图发出去」，有文字就「抓屏 + 用这句话提问」，什么都没有就「抓一张挂上」；抓屏时按钮会灰掉，不会像死按钮
- 动作集参考 Selenium：点击 / 双击 / 右键 / 输入 / 快捷键 / 滚动 / 等待 / 打开网址 / 切换应用
- 说「帮我跑一下 git status」这类话会自动抓屏（不用先按 ⚡），动手类的命令可以走 `shell` 动作，计划卡里会显示命令原文再执行
- 执行动作走 **CGEvent 真实鼠标键盘事件**（不是 System Events 的 `click at`），输入用「剪贴板 + ⌘V」，所以只需要**辅助功能**权限，不需要「自动化」；执行前会把目标应用切到前台、把自己的悬浮窗藏起来
- **按控件操作，不靠猜坐标**：快照里带无障碍树，模型用元素 id 点按钮 / 填输入框；每步读回校验，执行完再截屏让模型自己复核
- 识图：框选任意屏幕区域，还能在图上点一个红点，让它优先解释那一处
- 打电话：连续语音对话，DeepSeek ASR 听你说；朗读可选 macOS `say`（免费）或 DeepSeek 语音（更像真人），随时可打断
- 三种回答口径：**秒懂** / **展开** / **往外挖一圈**
- API Key 加密存本机（权限 600），历史只留在本机

## 快捷键

| 快捷键 | 作用 |
| --- | --- |
| `⌥ Space` | 读当前选中的文字（没有选区就用剪贴板）→ 气泡里直接出答案 |
| `⌥ ⇧ Space` | 框选一块屏幕提问 |
| `⌥ A` | 看当前屏幕，给建议或操作计划 |
| `⌥ V` | 开始 / 结束语音通话 |
| `⌥ Z` | 展开 / 收起完整面板 |
| `Esc` / 面板右上角 `×` | 关闭对话窗 / 挂断 / 取消框选 |
| `⌘ N` | 开一段新对话（清空上下文） |
| `Enter` / `⇧ Enter` | 发送 / 换行 |

## 安装

```bash
# 直接跑打包产物
open dist/mac-arm64/知了.app
# 或装到「应用程序」
bash scripts/install.sh
```

`.app` 是本地构建 + ad-hoc 签名的，第一次打开如果被拦，右键 →「打开」，或者：

```bash
xattr -dr com.apple.quarantine "/Applications/知了.app"
```

## 首次配置

1. 点小虫的头 → 右上角设置（或菜单栏图标 →「设置…」）
2. 去 [platform.deepseek.com](https://platform.deepseek.com/) 生成 API Key，粘贴进「模型与密钥」，保存 → 测试连通
3. 到「权限」里授权，然后点那一栏的 **「重启知了」**（macOS 对这两个权限只认重启后的进程）

### 三个权限

| 权限 | 用途 | 不授权会怎样 |
| --- | --- | --- |
| 辅助功能 | 模拟 `⌘C` 读取当前选区 | 只能用剪贴板里的内容提问 |
| 屏幕录制 | 框选屏幕区域 | 框选提问不可用 |
| 麦克风 | 语音提问 / 打电话 | 语音相关功能不可用 |

> macOS 改「屏幕录制 / 辅助功能」后必须重启应用才生效，所以设置页放了「重启知了」按钮。

## 开发

```bash
npm install
npm run dev      # 开发模式（Vite HMR）
npm run build    # 产出 out/
npm run pack     # 打包 .app（dist/mac-arm64）
npm run dist     # 打包 .dmg
npm run icon     # 从 build/icon.svg 重新生成图标
```

调试开关（环境变量）：

```bash
# 把宠物窗渲染成 PNG 看效果（不需要屏幕录制权限）
ZHILIAO_SHOT_DIR=./.cache/shots npm run dev

# 单独预览框选 / 打电话界面
npx electron scripts/preview-overlay.cjs
npx electron scripts/preview-call.cjs
```

### 不花一分钱先跑通链路

```bash
# 1) 假的 DeepSeek 服务（流式 SSE + ASR + 计费字段）
node scripts/dev/mock-server.cjs 8799

# 2) 让知了指向它
mkdir -p .cache/ud-demo
echo '{"baseUrl":"http://127.0.0.1:8799","showTray":false}' > .cache/ud-demo/settings.json
DEEPSEEK_API_KEY=sk-mock npx electron . --remote-debugging-port=9222 --user-data-dir=.cache/ud-demo

# 3) 另开终端，CDP 自动点一遍
node scripts/dev/e2e-pet.mjs   # 热区 + 展开面板 + 流式回答
node scripts/dev/e2e-chat.mjs  # 输入 → 流式 → 朗读 → 多轮
node scripts/dev/shots.mjs     # 生成 docs/screenshots
```

### 自动化是怎么跑通的

```
抓屏（截图） + 读无障碍树（AXUIElement，JXA 桥）
      ↓  元素列表：[12] Button「登录」· 可点    [7] TextField「手机号」· 可输入
模型输出 actions：press id=12 / set_value id=7 / 坐标兜底
      ↓  用户点「执行」
主进程按「窗口根 → 子节点索引路径」重新定位元素 → AXPress / AXSetValue
      ↓  每个控件操作后读回一次（值对不对、元素是否消失）
再来一张截图 → 模型复核「目标达成没有」，没达成就说差什么
```

为什么用路径而不是直接存 AXUIElement：osascript 每次都是新进程，元素引用活不过一次调用。路径在界面没变时是稳定的，所以快照后要立刻执行；界面一变就返回「元素找不到（界面可能变了）」，不会乱点。

### 目录

```
src/
├─ main/                 主进程
│  ├─ index.ts           启动、单实例、登录项
│  ├─ windows.ts         宠物窗 / 对话窗 / 设置窗
│  ├─ actions.ts         划词、截图、通话三条入口
│  ├─ selection.ts       读选区（模拟 ⌘C + 剪贴板还原）
│  ├─ screenshot.ts      框选遮罩与截图
│  ├─ deepseek.ts        SSE 流式客户端、计费换算
│  ├─ asr.ts             DeepSeek 语音识别
│  ├─ tts.ts             macOS say 朗读（可打断）
│  ├─ prompts.ts         三种口径的提示词
│  ├─ store.ts           设置 / 密钥 / 历史 / 用量
│  └─ ipc.ts             所有 IPC 出口
├─ preload/              contextBridge 暴露的最小 API
├─ renderer/             React 界面（宠物、气泡、面板、遮罩、设置）
└─ shared/               主进程与界面共用的类型
```

## 花费

按 `deepseek-flash` 官方价（高峰/闲时不同）估算，日常划词问答约 **¥0.3/天**；语音识别约 **¥0.4/小时**；朗读用系统语音 **免费**，改用 DeepSeek 语音约 **¥0.3/千字**（一声「朗读」通常几分钱）。

## 已知限制

- 部分 Java / 游戏类应用读不到选区，会退化为剪贴板
- 框选只在鼠标所在的那块屏幕上生效
- 气泡是固定尺寸，答案特别长时要在气泡里滚动
- 本地 ad-hoc 签名：重新打包后「辅助功能 / 屏幕录制」可能需要重新勾选
- 只在 Apple Silicon + macOS 26 上验证过

## 路线图

- [x] 桌面宠物：头 / 左耳 / 右耳 / 身体四个可点区域
- [x] 气泡回答，不强制开窗
- [x] 语音通话（听 → 想 → 说 → 再听）
- [x] 只读：看屏幕回答「这里该填什么 / 这页哪里不对」
- [x] 半自动：模型给操作计划（点击/输入/快捷键），**用户点确认**才执行
- [ ] 全自动：多步连续执行 + 执行后自动复核 + 撤销；Office 结构化编辑（AppleScript 直接改 PPT 文字框）
