# Zhiliao Windows 版方案

基线：0.11.5（2026-12-18）。目标是在同一个仓库、同一套 Electron 代码上增加 Windows 平台实现，而不是 fork 一份或重写。

已确认（2026-12-18）：

- 首发只支持 Windows 11 x64。
- 发布不做任何代码签名，接受 SmartScreen 提示，不依赖证书的自动更新。
- 不做 Windows 虚拟桌面跟随；多智能体的三种使用方式与 macOS 版保持一致，桌面维度映射为显示器。
- 系统 OCR 能覆盖的就用系统的，不打包额外 OCR 引擎。
- 产品名、可执行文件、安装目录、开始菜单快捷方式和数据目录用 ASCII（`Zhiliao` / `zhiliao`）；界面里的中文内容和助手身份「知了」保留。
- 更新采用「下载安装包 → 手动运行覆盖安装」即可。

> **一句话结论**：产品壳、智能体、记忆、MCP、渠道、主动层基本可以原样复用；真正要新建的是 Windows 的「手和眼」——用 UI Automation 替代 macOS 无障碍树，用 SendInput 替代 CGEvent，用 Win32/ShellExecute 替代 AppleScript 与 `lsappinfo`，用系统 OCR 替代 Vision，用 NSIS 代替 DMG。先把这些替身做成一个独立 helper 并在真机上验证，再谈功能对齐。

---

## 一、目标与范围

### v1 要达到的

- Windows 11（22H2+，x64）能装、能升、能卸（Windows 10 不在首发范围）。
- 与 macOS 版同形态：桌面宠物、气泡/面板、设置、托盘、全局快捷键、开机自启。
- 划词提问、框选识图、看屏幕、语音对话（ASR 不变）、模型与配置体系全部可用。
- 桌面执行闭环可用：读前台窗口 → 抓屏 + 界面树 → 模型规划 → 鼠标/键盘/窗口操作 → 复核结果。
- **多智能体与 macOS 版保持同一套能力**：单智能体 / 多智能体（按桌面分别调出）/ 多智能体（所有桌面一致）三种使用方式、身份与独立 context/环境、委托协作、显示/隐藏即停、按桌面保存布局都保留。Windows 没有 Space，「按桌面分别调出」映射为「按显示器分别调出」；「所有桌面一致」在 Windows 上是「全局一致」，仍是一组全局窗口（不复制到每块显示器，见 4.7）。
- 单智能体与多智能体的身份/委托/记忆/资料/技能/MCP/IM 渠道/关注任务可用；多显示器可用。
- 产品身份全部用 ASCII：产品名 `Zhiliao`、可执行文件 `Zhiliao.exe`、安装目录 `%LOCALAPPDATA%\Programs\Zhiliao`、开始菜单快捷方式 `Zhiliao`、数据目录 `%APPDATA%\Zhiliao`；安装器和应用内文案仍是中文。
- 打包为 per-user NSIS 安装包；应用内更新识别 `.exe`，下载后由用户运行覆盖安装即可；不签名。

### v1 明确不做

- 跨 Windows 虚拟桌面（Virtual Desktop）常驻与「按虚拟桌面分别调出」多智能体模式（见 4.7；v1 先按显示器划分，保留降级路径）。
- 原生「日历 / 邮件」主动来源（macOS 用 EventKit / Mail 脚本；Windows 先用 Outlook 或 Graph MCP 替代）。
- 操作以管理员身份运行的目标窗口（UIPI 限制），以及 UAC 安全桌面内的操作。
- Windows Store / MSIX 分发、Linux、Windows 7/8、自动下载后静默升级（v1 用现有「下载 → 打开安装包」流程）。
- Windows on ARM 首发（helper 用 AnyCPU 编写，后续验证，不作为首发阻塞项）。
- Authenticode 代码签名与依赖 publisher 校验的自动更新（发布不做证书）。

### 明确的兼容承诺

设置、存储、工具协议、Agent 运行时、提示词骨架、渲染层结构基本不动；**只在平台差异处加适配层**。macOS 现有行为不回归。

---

## 二、现有 macOS 依赖盘点

### 1. 产品壳与集成

| 能力 | 现有实现 | Windows 做法 |
| --- | --- | --- |
| 应用形态 | `LSUIElement`、`app.setActivationPolicy('accessory')`、无 Dock 图标 | 无 Dock 概念；窗口 `skipTaskbar` + 托盘常驻即可，`setActivationPolicy` 仅 macOS 调用 |
| 产品身份与路径 | `productName: 知了`、`app.setName('知了')`、数据目录随应用名 | Windows 改用 `Zhiliao` / `zhiliao`：产品和安装包名、可执行文件、安装目录、快捷方式、`userData` 都是 ASCII；macOS 的 `知了.app` 与现有数据目录不动，避免升级后丢配置 |
| 宠物 / 气泡 / 浮层窗口 | 透明、无边框、置顶、`type: 'panel'`、`setVisibleOnAllWorkspaces` | 透明无边框置顶可用；`type: 'panel'` 与 `setVisibleOnAllWorkspaces` 在 Windows 上没有对应语义。`windows.ts` 的 `applyWindowSpacePolicy()` / `pinToAllSpaces()` 会被宠物、舞台、连线层调用，`screenshot.ts` 还直接调用了 `setVisibleOnAllWorkspaces`，这些路径要在平台层统一 guard 或确认只是 no-op，不能假设它们会自动失效 |
| 设置 / 关于窗口 | `titleBarStyle: 'hiddenInset'` + `trafficLightPosition` | 改为 `titleBarStyle: 'hidden'` + `titleBarOverlay`，或先保留原生标题栏；渲染层的自定义拖拽区已有 |
| 托盘 | PNG/SVG 模板图，`Command+,`、`Command+Q` 等加速键 | 多尺寸 `.ico`；右键菜单重新组织，去掉 macOS 角色项；`CommandOrControl` 语义；左键切换面板 |
| 全局快捷键 | `Alt+Space`、`Alt+Shift+Space`、`Alt+Shift+Escape` 等 | `Alt+Space` 与窗口系统菜单冲突，`Alt+Shift` 与输入法切换冲突，注册可能失败。默认键位按平台区分，并把「注册失败」展示给用户；建议同时补一个可修改快捷键的设置页 |
| 通知 | Electron `Notification` | Windows 需要 AppUserModelID + 开始菜单快捷方式（NSIS 会建），开发态要显式 `app.setAppUserModelId`；系统通知只做点击跳转，动作仍在应用内收件箱处理（现有实现已如此） |
| 开机自启 | `app.setLoginItemSettings` | 同 API 支持 Windows；建议加 `--hidden` 参数以静默进托盘，并处理启动时该参数 |
| 权限中心 | 屏幕录制 / 辅助功能 / 麦克风，跳 `x-apple.systempreferences:` | 无屏幕录制、无辅助功能授权概念，两项返回「不需要」；只保留麦克风，跳 `ms-settings:privacy-microphone`；不再提示「改完要重启」 |
| 字体 / 文案 / 快捷键提示 | `-apple-system`、`PingFang SC`、`⌘N`、`⌥Space` | 字体改为 `Segoe UI` + `Microsoft YaHei` 回退；按平台替换 `⌘`、`⌥` 与权限说明；`README`、`description`、关于页同步 |

### 2. 桌面能力

| 能力 | 现有实现（文件） | Windows 做法 | v1 |
| --- | --- | --- | --- |
| 读选中文字 | `selection.ts`：JXA `AXSelectedText` → JXA 发 `⌘C` → System Events | UIA `TextPattern.GetSelection()` → SendInput 发 `Ctrl+C` + 剪贴板还原 → 提示用户先复制 | 是 |
| 抓屏 / 框选 | `screenshot.ts`：`desktopCapturer` + `/usr/sbin/screencapture` 兜底 | `desktopCapturer` 可用，无需屏幕录制权限；兜底改为 helper 的 GDI 抓屏；仍保留「抓图前藏起自己的窗口」 | 是 |
| OCR | `ocr.ts`：JXA 调系统 Vision | `Windows.Media.Ocr`（系统自带，需对应语言包）；只在自动操作的界面树为空时兜底；无语言包时给出提示并继续用模型看图，不打包额外 OCR 引擎 | 是，可降级 |
| 界面树（看） | `ax.ts`、`agent.ts`：AXUIElement，节点 ≤ 240、深度 ≤ 6，记录子节点索引路径 | UI Automation（UIA）树：从 `GetForegroundWindow()` 取根，`ControlView` 行走，保持 `AxNode` / `AgentCapture` 形状不变 | 是 |
| 界面操作（点/填/聚焦） | `actions.ts`：`AXPress`、`AXValue`、`AXFocused` | UIA `InvokePattern` / `TogglePattern` / `SelectionItemPattern` / `ValuePattern.SetValue` / `SetFocus`；失败时回退到坐标点击 | 是 |
| 鼠标键盘合成 | `input.ts`：CGEvent | Win32 `SendInput`（鼠标、滚轮、Unicode 文本、组合键） | 是 |
| 前台应用 / 窗口标题 | `agent.ts`：`lsappinfo`、AX `AXFocusedWindow` + `AXTitle` | `GetForegroundWindow` + `GetWindowText` + 进程名；监听用现有 2 秒轮询或 `SetWinEventHook` | 是 |
| 启动 / 切换应用 | `agent.ts`：`open location`、AppleScript `activate`、`lsappinfo` | Win32 `SetForegroundWindow`（处理前台锁定）→ 枚举 `AppsFolder` / 开始菜单 / 进程；`ShellExecute` 打开 URL 与应用 | 是 |
| 多桌面 | `agents/desktop-space.ts` + `space-window.mm`，`CGS*` 私有 API | 不接虚拟桌面；桌面键用显示器 ID；多智能体三种使用方式全部保留（按显示器分别调出 / 全局一致） | 是（显示器级） |
| 语音朗读 | `tts.ts`：`/usr/bin/say`、`afplay` | helper 调 SAPI（`System.Speech`）朗读；DeepSeek 返回的 WAV 用 `SoundPlayer` 或渲染层 `Audio` 播放，保留「说话时监听打断」 | 是 |
| 语音识别 | HTTP ASR，前端录音 | 无改动；只处理麦克风权限弹窗与诊断 | 是 |
| 系统能力源 | `proactive/sources.ts`：AppleScript 日历/邮件 | v1 隐藏 calendar / mail 触发；Outlook / Graph 留给后续 | 否 |
| 工具 / shell | `/bin/zsh -lc`、`/bin/zsh`、`mdfind`、`/bin/zsh -lc command -v` | PowerShell 封装；`mdfind` 换 Windows Search / 目录递归；MCP 命令解析用 `where.exe` 并处理 `.cmd` shim；技能脚本按扩展名分派 | 是 |
| 危险命令 | `agent/policy.ts` 只有 Unix 黑名单 | 补 Windows 破坏性命令（`format`、`diskpart`、`bcdedit`、`reg delete`、`Remove-Item -Recurse -Force C:\`、`shutdown` 等） | 是 |
| 密钥 | AES-GCM + `device.key`，依赖 0600 文件权限 | Windows 文件权限模型不同，用 Electron `safeStorage`（DPAPI）或 helper 的 `CryptProtectData` 保护密钥；不改 macOS 格式 | 是 |
| 主进程环境 | 多处依赖 `HOME`、`SHELL`、`/bin/zsh`、`chmod` | 改用 `os.homedir()`、`USERPROFILE`、`ComSpec`、`PATHEXT`、`APPDATA`/`LOCALAPPDATA`；`mode` 参数在 Windows 无效 | 是 |
| 更新 | `updater.ts` 只认 `.dmg` / `.zip` | 按平台识别 `.exe`，打开安装包后由用户完成安装 | 是 |
| 打包 | `electron-builder --mac`、自签名、DMG、arm64 | `--win nsis`、x64、不签名、`icon.ico`、平台化 `extraResources` | 是 |
| 自动化构建 | `scripts/package.sh`、`build-desktop-helper.sh`、`predev`/`prebuild` 调 `bash` | 打包/helper 构建按平台用 Node 脚本或 PowerShell 编排；不能假设有 Git Bash | 是 |
| CI | 无 | 增加 Windows runner：typecheck、单测、helper 构建、pack；发布产物 | 是 |

---

## 三、总体架构

### 3.1 平台层边界

新增 `src/main/platform/`，把平台差异收进接口，主流程不直接写 `process.platform`：

```ts
export interface PlatformCapabilities {
  desktopAutomation: boolean      // 界面树 + 输入合成
  selectionViaUI: boolean
  systemOcr: boolean
  perDisplayAgents: boolean
  virtualDesktopAgents: boolean
  nativeCalendar: boolean
  nativeMail: boolean
  requiresAccessibilityPermission: boolean
  requiresScreenPermission: boolean
}

export interface DesktopPlatform {
  foreground(): Promise<ForegroundInfo | null>
  observe(hwnd: number, opts: ObserveOptions): Promise<DesktopSnapshot>
  act(snapshot: DesktopSnapshot, step: AgentStep): Promise<AgentStepResult>
  readSelection(): Promise<SelectionResult>
  captureDisplay(display: Electron.Display): Promise<CapturedImage>
  ocr(image: Buffer): Promise<OcrResult>
  listApps(): Promise<AppInfo[]>
  launchApp(nameOrPath: string): Promise<void>
  activateWindow(hwnd: number): Promise<boolean>
  speak(text: string, opts: SpeakOptions): Promise<void>
}
```

- 现有 `agent/environment.ts` 的 `DesktopEnvironment` 已经是 runtime 的接缝，保留它，在它后面放 `MacDesktopEnvironment` / `WindowsDesktopEnvironment`。
- `ax.ts`、`input.ts`、`selection.ts`、`ocr.ts`、`tts.ts`、`permissions.ts`、`screenshot.ts` 保留不动，由 `platform/mac/` 适配；Windows 使用 `platform/win/`。不要为了让两者共用而改 macOS 的已验证行为。
- 能力矩阵由主进程通过 IPC 暴露给渲染层，设置页按能力隐藏/禁用不支持的项（权限行、虚拟桌面模式、日历邮件触发、快捷键说明等）。这比在组件里散落 `platform === 'win32'` 更可控，也让测试能注入假平台。
- `process.platform` 只允许出现在 `platform/index.ts`、打包脚本和极少数展示逻辑中。现有 `windows.ts` 的 `panelWindowOptions()` 等调用点改为查询能力。

### 3.2 Windows helper：一个常驻的 C# 进程

推荐把 Windows 原语放进 `native/win/zhiliao-win-helper.exe`，由 Electron 主进程 `spawn`，走 stdin/stdout 的 JSON Lines 协议（每行一个请求/响应，带 `id`）；helper 崩溃由主进程重启，主进程退出时结束子进程。

**为什么不是 PowerShell 脚本或 Node 原生 addon**

- 现有 macOS 是「每次调用起一个 osascript 进程」。Windows 如果每次起 PowerShell 做 UIA 枚举，冷启动加 COM 初始化会显著拖慢「观察—动作—复核」循环，且执行策略、编码、弹窗都是额外变量。
- C#（.NET Framework 4.8，Windows 11 自带 4.8/4.8.1）可直接引用 `UIAutomationClient`、`UIAutomationTypes`、`System.Windows.Forms`、`System.Speech`，P/Invoke `user32/gdi32` 也简单；用系统自带的 `csc.exe`（或 CI 的 VS Build Tools）即可编译，**不向用户机器分发运行时**，也不引入 NuGet。
- Node N-API addon 也能做，但要同时处理 Node 头文件、x64/arm64 预编译、COM STA 线程，收益不大；`winax`/`node-ffi` 等第三方绑定有维护和 ABI 风险。
- 不选第三方 UI 自动化框架（已停更、许可不明或自带运行时）；思路与 macOS 一致：尽量只用系统能力。

**建议的命令集**（先做这些，其余按能力补）：

| 命令 | 作用 |
| --- | --- |
| `ping` | 版本、OS build、DPI 感知、是否以管理员运行、UIA 可用性、OCR 语言包、TTS 语音列表 |
| `foreground` | 前台 `hwnd`、`pid`、进程名、窗口标题 |
| `windows` | 顶层窗口列表（标题、进程、是否前台） |
| `apps.list` / `apps.launch` / `apps.activate` | 枚举、启动、切换到应用（含 Store 应用 AUMID） |
| `uia.snapshot` | 从指定 `hwnd` 取界面树：节点 id 路径、角色、名称、值、可用性、物理像素 bounds、可用模式 |
| `uia.invoke` / `uia.setValue` / `uia.focus` / `uia.fingerprint` | 按路径执行并复核 |
| `input.mouse` / `input.drag` / `input.scroll` / `input.key` / `input.type` | SendInput 合成；坐标用物理像素，点击/拖拽优先 SetCursorPos 精确定位 |
| `screen.grab` | 兜底抓屏（GDI），返回 PNG 字节或临时文件路径 |
| `ocr.recognize` | `Windows.Media.Ocr` 识别，返回带 bbox 的文本 |
| `tts.speak` / `tts.stop` | SAPI 朗读 / 停止 |

协议层要限制单条消息大小、请求超时、节点数/深度、树遍历耗时（例如 1.5 秒硬上限）；helper 只接受当前父进程的 stdio 输入，不监听端口；所有路径、文本参数做长度校验；主进程把「目标窗口已经不是快照时的窗口」「目标进程以管理员运行」「前台切换被拒绝」作为结构化错误码返回，而不是抛一句泛化错误。

**构建**：helper 源码放 `native/win/`，构建脚本在 Windows 上输出 `native/bin/zhiliao-win-helper.exe`；Electron 打包时放进 `resources/`。Helper、主程序、安装包都不签名；Windows 可能因此出现 SmartScreen 提示，这是已接受的产品取舍。

### 3.3 坐标与 DPI：先定单位，再写代码

这是 Windows 上最容易产生「点偏 10 像素」的地方，必须单独一层：

- **契约**：窗口位置、鼠标、UIA bounds、SendInput 一律用物理屏幕像素（虚拟桌面左上角为原点，允许负坐标）；Electron 的 DIP 坐标只在 `platform` 边界转换。
- Electron 提供 `screen.dipToScreenPoint` / `screen.screenToDipPoint` / `dipToScreenRect`；模型仍然只拿 0~1 的相对坐标和「元素 + 屏幕上的位置」，沿用现有 `ScreenMap` 与缩放裁剪逻辑。
- helper 必须声明 Per-Monitor DPI aware（启动时 `SetProcessDpiAwarenessContext(PER_MONITOR_AWARE_V2)` + manifest），否则 UIA bounds 会被系统虚拟化，和 SendInput 对不上。
- 混合缩放（主屏 150%、副屏 100%）、副屏在主屏左侧（负坐标）、旋转屏都要有单测和手工用例。回归重点是框选裁剪、点击落点、宠物拖动、连线层位置。

### 3.4 失败时的降级

| 情况 | v1 行为 |
| --- | --- |
| helper 不存在 / 崩溃 / 启动失败 | 应用仍能聊天、抓屏、读剪贴板；「看屏幕」退化为截图 + 模型看图（无界面树）；自动执行明确报「桌面执行不可用」，不静默降级成盲点 |
| 目标窗口是管理员进程 / UAC 界面 | 返回明确错误，提示以管理员身份重启或放弃；不尝试绕过 UIPI |
| 目标应用 UIA 树为空/不完整（Chromium、Electron、自绘应用） | 仍返回截图与已拿到的节点；模型用相对坐标；执行层每步前核对前台窗口，界面变了就停 |
| 系统 OCR 无中文语言包 | OCR 工具返回可操作提示，可继续用模型看图；设置页显示「系统 OCR 语言包」状态 |
| 虚拟桌面 / Space 能力 | 返回 `virtualDesktopAgents = false`，不提供跨虚拟桌面的跟随；多智能体仍按显示器分组，宠物只在当前虚拟桌面可见；布局按显示器保存 |

### 3.5 主进程接线清单

| 文件 | 改动 |
| --- | --- |
| `src/main/index.ts` | 调用 `app.setAppUserModelId`；`setActivationPolicy` 用平台 guard；解析启动参数；创建/关闭 helper；权限硬化逻辑不变 |
| `src/main/windows.ts` | 设置/关于窗口标题栏；Space 相关调用只留给 macOS；Windows 上窗口置顶、focus、`skipTaskbar` 行为实测；虚拟桌面能力判断 |
| `src/main/screenshot.ts`、`lines.ts`、`stage.ts` | `setVisibleOnAllWorkspaces`、`type: 'panel'` 等无 Windows 语义的调用加 guard；抓屏兜底走平台层 |
| `src/main/windows.ts` 的 `applyWindowSpacePolicy` / `pinToAllSpaces` | 由调用方（宠物、舞台、连线层、截图）传入的 Space 策略在 Windows 不生效；统一在平台层门控，保留 macOS 行为 |
| `src/main/shortcuts.ts`、`tray.ts` | 平台默认快捷键、注册失败展示、托盘菜单与图标、菜单项文案 |
| `src/main/selection.ts`、`ax.ts`、`input.ts`、`agent.ts` | 改为经平台层调用；保留 macOS 实现；前台追踪、应用解析/启动、执行动作统一走接口 |
| `src/main/ocr.ts`、`tts.ts`、`permissions.ts`、`actions.ts` | 平台实现 + 能力判断；错误与提示文案按平台区分 |
| `src/main/agents/*`、`desktop-space.ts`、`space-window.ts` | 不使用 Space helper，桌面键改由显示器提供；多智能体的按显示器模式 / 全局一致模式与 macOS 版的模式切换、布局持久化、显示隐藏逻辑保持一致 |
| `src/main/agent/environment.ts` | 选择平台环境 |
| `src/main/agent/tools/fs-tools.ts`、`skills/manager.ts`、`mcp/client.ts`、`agent.ts` 的 shell 步骤 | 命令执行、文件搜索、命令解析走平台封装 |
| `src/main/agent/policy.ts`、`runtime-prompt.ts`、`prompts.ts` | Windows 危险命令；给模型注入平台说明（PowerShell、路径、界面树语义、键位） |
| `src/main/store.ts` | 密钥保护、原子写入重试、`userData` 路径核对 |
| `src/main/updater.ts` | 资产筛选与安装包后缀 |
| `src/renderer/src/**` | 字体回退、平台快捷键提示与权限文案；按能力隐藏入口 |
| `package.json`、`electron-builder.yml`、`scripts/**`、`build/**`、`.github/workflows/**` | 见第五节 |

---

## 四、关键实现要点

### 4.1 界面树：从 AX 到 UIA

保持 `AxNode` / `AgentCapture` / `AgentStep` 的对外形状不变，模型不需要学第二套协议：

| macOS（AX） | Windows（UIA） |
| --- | --- |
| `AXUIElementCreateApplication(pid)` | `AutomationElement.FromHandle(GetForegroundWindow())` / `FromHandle(窗口句柄)` |
| 子节点索引路径 `[2, 0, 1]` | 沿 `TreeWalker.ControlViewWalker` 的同一路径；动作时重新定位并核对节点与窗口句柄 |
| `AXRole`、`AXTitle`、`AXValue`、`AXEnabled` | `ControlType`、`Name`、`ValuePattern` 的值、`IsEnabled`，映射成现有 role 词汇 |
| `AXPress` | `InvokePattern`；勾选/选择类控件补 `TogglePattern` / `SelectionItemPattern` |
| `AXValue` 写入 | `ValuePattern.SetValue`；不支持时回退「聚焦 → 全选 → 粘贴」 |
| `AXFocused` | `SetFocus()` |
| 树指纹等稳定 0.8s | 对关注属性做指纹；同样等稳定，或监听 UIA 属性的变化后复核 |

实现约束：

- 用 `CacheRequest` 批量取属性，控制遍历成本；从前景窗口根开始，不遍历桌面根；深层容器截断并标出「还有子节点」。
- 快照记录目标 `hwnd`、`pid`、窗口标题。执行前核对前台窗口与快照一致，不一致就失败并说明「界面已经切换」；不盲点坐标。
- UIA 树可能不完整：Chromium/Electron 需要目标应用开启无障碍支持，具体表现要在真机上测试。兜底路径保持「截图 + 坐标 + 键盘」，和现有空 AX 树时一致。不要假设 UIA 能覆盖所有应用。
- UIA 的 `BoundingRectangle` 是物理像素；对隐藏/离屏/禁用元素做过滤，避免模型点到不可见控件。
- 键盘名称做归一化：Windows 上 `Ctrl` 是主修饰键；模型若沿用 `cmd+c`，平台层映射到 `Ctrl+C`，并在系统提示里明确说明 Windows 键位。

### 4.2 取词（选中文字）

顺序与 macOS 一致，但细节不同：

1. 全局快捷键触发时**不要先激活自己的窗口**；在目标应用仍是前台时，用 UIA 取焦点元素的 `TextPattern.GetSelection()`。
2. 没有 TextPattern 时，SendInput 发 `Ctrl+C`，等待剪贴板序列号变化后读取，再还原之前的文本。注意 Windows 11 剪贴板历史/云同步可能记录这次复制；还原不了非文本格式，这是已知限制。
3. 仍失败则提示用户手动复制；读取已有剪贴板内容。
4. 自检页展示实际路径（UIA / 模拟复制 / 剪贴板）；「辅助功能权限」这一行在 Windows 上改为「无需授权」，不要冒充权限状态。

### 4.3 截图与 OCR

- `desktopCapturer` 在 Windows 不需要屏幕录制授权，保留现有「藏窗口 → 抓图 → 恢复」流程；`getMediaAccessStatus('screen')` 只用于诊断，不作为开关。
- 抓屏兜底从 `screencapture` 换成 helper 的 GDI；独占全屏游戏、DRM 保护内容、UAC 安全桌面天然抓不到，验收时写明。
- **本地 OCR 什么时候用到**：全项目只有一处——自动操作时界面树为空且 `settings.agent.ocrFallback` 打开，才把截图交给本地 OCR 生成参考文本（`agent/runtime.ts`）。框选后的「提取文字 / 翻译 / 表格」走的是主模型的视觉能力，不经过本地 OCR；Jev（TypeSafe）是判断模型（`vision: false`），负责「做完了吗 / 还在加载吗」这类判断，不是 OCR 路径。所以这条路线只影响「界面树读不到时给模型补文字」这一处兜底。
- OCR 用 `Windows.Media.Ocr`，启动时读取 `OcrEngine.AvailableRecognizerLanguages`；没有中文包（或未安装 OCR 语言功能）时提示去「设置 → 时间和语言 → 语言和区域」安装，并允许只用模型看图，**不打包额外 OCR 引擎**。注意它是 WinRT API，C# helper 需要 Windows SDK 引用并使用 `System.Runtime.WindowsRuntime` 桥接异步；如果这条编译/运行链路在真机上不顺，备选是单独的 PowerShell WinRT 脚本，接口保持可替换。
- 区域裁剪仍在前端 canvas 完成；像素坐标来自显示器物理分辨率，裁剪结果和 `ScreenMap` 的归一化逻辑不要改。

### 4.4 输入、前台与窗口核对

- SendInput 支持鼠标移动/左右键/双击/拖拽/滚轮、Unicode 文本、组合键；切换虚拟桌面用 Win+Ctrl+←/→。文本输入优先 Unicode 直输，失败或批量文字用剪贴板粘贴；输入后等待目标窗口稳定再复核。
- 快捷键字符串解析需要一张与 macOS 独立的键位表（`Return`/`Enter`、`Esc`、`Tab`、方向键、`Win`/`Meta` 等）；解析失败要报错不能乱按。
- 切换前台时 `SetForegroundWindow` 受前台锁定限制：先展示/隐藏自己的窗口，再尝试切换并**验证 `GetForegroundWindow()`**；失败时可以用一次 Alt 键序列辅助，再进行第二次尝试；仍失败就返回错误，不盲发点击。
- 目标应用若是管理员进程，UIPI 会同时挡住 UIA 和 SendInput；启动时检测自身是否提权，失败原因要能让用户看懂。v1 不自动提权，只提供「以管理员身份重启」的可选入口。

### 4.5 语音

- 系统朗读：helper 用 `System.Speech.Synthesis.SpeechSynthesizer` 列出并调用 SAPI 语音，保留语速、选声、打断。
- DeepSeek TTS 的 WAV：建议统一在渲染层用 `Audio` 播放，杀进程/切歌逻辑更一致；如果继续在主进程放，则用 `SoundPlayer` 并在 helper 或主进程持有句柄。
- 录音、ASR 上传、监听打断逻辑不动。Windows 上麦克风访问由系统隐私设置和 Electron 的权限处理器决定，没有 macOS 那套按应用授权弹窗；要补「系统禁用麦克风」时的诊断与引导，权限页链接 `ms-settings:privacy-microphone`，不要求重启。

### 4.6 工具、shell、技能与 MCP

- 新增一个 `shell.ts` 平台封装：macOS 仍 `/bin/zsh -lc`；Windows 默认 `powershell.exe -NoLogo -NoProfile -NonInteractive -Command`，用 `-EncodedCommand` 传 UTF-16LE 命令避免多层引号问题，并显式设置输出编码为 UTF-8。默认工作目录用 `os.homedir()`（Windows 上 `HOME` 常常不存在）。
- 超时要杀掉整个进程树（如 `taskkill /T /F` 或 Job Object）；现在的 `execFile` 超时只杀直接子进程，Windows 上 PowerShell 子进程可能让调用挂住，必须验证。
- 危险命令规则增加 Windows 变体；但真正的安全边界仍是确认流程、workspace 限制和工具 allow/deny，黑名单只是兜底。
- 技能脚本：macOS 的 `scripts/*.sh` 在 Windows 上不可直接执行。按扩展名分派 `.ps1`（PowerShell）、`.cmd`/`.bat`（cmd）、`.js`/`.mjs`（Node）；执行能力可通过能力矩阵暴露。现有纯 shell 技能在 Windows 上给出提示，不假装能跑。
- MCP：`command -v` 换成 `where.exe` / `Get-Command`；`npx` 在 Windows 上是 `.cmd` shim，Node 直接 spawn `.cmd` 有限制，需要解析真实入口或用 `cmd.exe /c`；补齐 Windows 常见 PATH（`%APPDATA%\npm` 等）；对 stdio 服务器同样处理编码和退出清理。
- 文件搜索：`mdfind` 换成 Windows Search 索引查询（helper 里通过 OLE DB 查 `SystemIndex`）；索引不可用或没有 `root` 时给出提示，有 `root` 时沿用现有递归搜索。内容搜索只在指定目录时做。
- `get_context`、前台监听、应用启动全部走平台层。
- 提示词：在系统提示里加平台段落——操作系统、默认 shell、路径分隔符、常用键位、界面树来自 UIA（id 可操作、坐标可兜底）、权限模型不同。不要只改错误信息而让模型继续用 `osascript`/`open -a`/`mdfind`。

### 4.7 多智能体与显示器

多智能体是产品亮点，Windows 版**不做简化版**，三种使用方式都保留，只把「桌面」这个维度换成显示器：

| macOS 版 | Windows 版 | 行为 |
| --- | --- | --- |
| 单智能体（默认） | 单智能体（默认） | 只有知了一个全局宠物窗口；显示 / 隐藏同步，宠物在哪个显示器就在哪个显示器 |
| 多智能体（按桌面分别调出） | 多智能体（按显示器分别调出） | 每个显示器可以调出不同身份，同一显示器也可以同时多只宠物；布局按显示器保存 |
| 多智能体（所有桌面一致） | 多智能体（全局一致） | 仍然是一组全局窗口（和 macOS 一样，一个身份一个窗口，不按显示器复制）；显示 / 隐藏与当前身份全局同步；首次切换时沿用当前可见身份的并集 |

- 实现上复用现有 `PresenceManager` 的 `single` / `multi` / `multi-sync` 状态机与持久化，只换桌面键的来源：Windows 由 `display:<displayId>` 提供，不再接入 macOS 的 Space 拓扑。窗口仍按 `(agentId, desktopKey)` 创建和管理；身份、独立 context/环境、委托协作、隐藏即停、布局恢复等逻辑不变。
- 单智能体模式保持「一个全局宠物窗口」，不能为了覆盖多显示器而在每块屏复制一只；多智能体模式按显示器生成窗口。需要专项验证：多显示器下切换当前身份、隐藏某个显示器上的身份、窗口拖到另一显示器后归属更新、模式切换时布局迁移。
- 不接 Windows 虚拟桌面：宠物和浮层只在当前虚拟桌面上可见，切换虚拟桌面不会跟随，也不会被「钉到所有桌面」；设置页文案需要明确说明这一点（避免用户按 macOS 的「所有桌面」理解）。这不是多智能体模式的删减，只影响跨虚拟桌面的可见性。
- 不依赖 `zhiliao-space-window.node` 与 `zhiliao-desktop-spaces.exe`；打包时必须从 Windows 产物里排除它们。`desktop-space.ts` 找不到 Space helper 时的回退路径要测试。
- 不实现虚拟桌面 COM 私有接口（`IVirtualDesktopPinnedApps` 等）的 spike；后续如果需要，单独评估，不影响当前模式设计。

### 4.8 存储与安全

- Key 不做跨平台迁移：Windows 首次启动生成新密钥。用 `safeStorage.isEncryptionAvailable()`（Windows 上是 DPAPI）加密 `device.key` 或直接加密 secret；不再依赖 `chmod 0600`。`jev.bin` 同样处理，保持 mac 格式不变。
- `userData` 用 ASCII：Windows 上显式设为 `%APPDATA%\Zhiliao`（或 `app.setPath` 指向该目录），不要依赖 `app.setName('知了')` 推导；`app.setName` 按平台设置，macOS 仍用 `知了`，保证旧数据目录不被改变。卸载默认保留数据（与升级兼容）。
- 原子写入的 `rename` 在 Windows 上会被杀软/索引器短暂占用；遇到 `EPERM`/`EBUSY` 做有限重试。路径比较要处理盘符大小写、`\`、junction/符号链接、保留设备名（`CON`、`NUL` 等）；文件工具的「越界」判断不能只在 POSIX 语义下成立。
- 保留现有 IPC 白名单、CSP、sandbox、contextIsolation；helper 不新增监听端口；安装包与下载更新继续校验 GitHub digest（已有 sha256 逻辑）。没有 Authenticode 校验，安装包完整性依赖 HTTPS + GitHub Release 的 sha256 digest，并在下载页/发布说明里公布哈希。

- `electron-builder`：新增 Windows 构建配置，目标 `nsis`、`x64`；per-user 安装（避免 UAC）、允许选安装目录、创建开始菜单/桌面快捷方式、中文安装器语言；`artifactName` 带平台与架构，例如 `zhiliao-${version}-win-${arch}.${ext}`，避免与 mac 的 `.dmg` 混淆。`icon.ico`、`installerIcon`、`uninstallerIcon` 都要多尺寸；`extraResources` 拆到 `mac` / `win` 各自名下，确保 Windows 包里没有 `.dmg`/Swift 二进制，mac 包里没有 helper exe。
- 产品名：Windows 构建配置用 `productName: Zhiliao`、可执行文件 `Zhiliao.exe`，macOS 构建继续用 `知了`；通过平台构建配置或打包入口生成配置来分开，不用全局改 `productName` 导致 mac 的 `.app` 名变化。`app.setName` 同样按平台设置。
- 图标：从现有 `build/icon.svg` / `icon-1024.png` 生成应用 `.ico`（16/20/24/32/40/48/64/128/256）和托盘 `.ico`（16/20/24/32/40/48），扩展 `scripts/icon-main.cjs` 或加构建脚本，不手工维护。
- **不签名**：不购买、不使用任何证书，也不配置 `signtool`。代价是首次运行/下载会出现 SmartScreen「未知发布者」，需要 README 写明「更多信息 → 仍要运行」；不启用依赖 publisher 校验的自动更新。发布说明与下载页如实标注「未签名」，并公布安装包 SHA-256（下载器已有 digest 校验）。
- 更新：`updater.ts` 的 `pickAsset` 按 `process.platform` 过滤（mac：`.dmg`；win：`.exe`），`openLatestDownloadedUpdate` 的文件后缀同步扩展；`openDownloadedUpdate` 打开安装包前提示保存工作并退出应用，避免安装程序检测到应用占用。Windows 上直接运行新版本安装包覆盖即可（per-user 路径稳定、数据目录独立保留）；v1 不做静默自动升级，也不引入 `electron-updater`。
- 构建脚本：把 `scripts/package.sh`、`build-desktop-helper.sh` 的入口搬到 Node（或 PowerShell），Windows 上不依赖 `bash`；`predev`/`prebuild` 要能在无 bash 环境跑过；Windows 上跳过 mac helper 构建。由于 helper 用 `csc` 编译、NSIS 打包在 Windows 上最稳，**正式 Windows 产物在 Windows runner 上构建**。
- CI：`.github/workflows` 增加 Windows job（`npm ci`、`typecheck`、`vitest`、`electron-vite build`、helper 构建、`electron-builder --win nsis`），保留 mac job；tag 推送时上传产物。GUI 端到端测试用自托管 Windows runner 或本地 VM，不依赖托管 runner 的桌面会话。

### 4.10 用户可见的文案与键位

- 产品名：Windows 上的安装包、`Zhiliao.exe`、开始菜单、安装目录、数据目录、关于页标题、设置窗口标题（`Zhiliao · 设置`）、系统通知里指代产品的地方用 `Zhiliao`；助手身份仍叫「知了」，应用内中文文案不改。macOS 保持现状。
- 多智能体设置页在 Windows 上把「按桌面分别调出」写成「按显示器分别调出」、「所有桌面一致」写成「全局一致」，并注明「宠物只在当前虚拟桌面可见，切换虚拟桌面不会跟随」；模式切换、身份列表、隐藏即停等交互与 macOS 版一致。
- README 开头、package.json 的 `description`、权限说明、首次启动引导、截图失败提示（现在直接写 `~/Applications/知了.app` 和系统设置路径）都要按平台分支。
- 快捷键默认值与提示：Windows 上用 `Ctrl` 系；`Alt+Space` 在 Windows 上是系统窗口菜单，不能作为默认。建议的起点是 `Ctrl+Alt+Space`（划词）等，但要以干净 Windows 上实际注册结果为准，并提供「快捷键被占用」的可视化反馈；`Cmd+N` 提示改为 `Ctrl+N`。
- 托盘菜单去掉 macOS 的 `About/Services/Hide` 角色结构；退出项走 Windows 习惯。
- CSS 字体栈补 `'Segoe UI', 'Microsoft YaHei'`；检查中文标点、窗口圆角、滚动条在 Windows 上的观感。

---

## 五、分阶段计划

工作量是单人粗估，按依赖排序；每阶段结束都有可演示的产物。

| 阶段 | 内容 | 退出标准 | 粗估 |
| --- | --- | --- | --- |
| P0 可行性 spike | 在真实 Windows 11 机器上编译最小 helper；验证 Notepad/Chrome/资源管理器的 UIA 树、SendInput、前台切换、UIA 取词、DPI 150% 与副屏负坐标 | 能「看到」界面树并能点中一个按钮；已知 UIA 空白应用与管理员窗口的行为 | 2–3 人日 |
| P1 可启动的 Windows 壳 | Node 构建脚本、electron-builder win 配置、产品名/路径 ASCII、图标、CI；能力层与平台守卫；托盘/快捷键/设置/宠物/气泡能跑；未签名 NSIS 可装 | 干净 Win11 上安装、启动、打开面板、切换托盘；无 mac-only 调用报错 | 3–5 人日 |
| P2 桌面能力内核 | helper 协议与生命周期；UIA 快照与动作；SendInput；取词；前台/窗口/启动应用；截图兜底；平台层接进 `DesktopEnvironment`；坐标模块与测试；危险命令 | 在测试应用上完成「观察 → 计划 → 点击/输入 → 复核」闭环；失败有结构化错误 | 6–10 人日 |
| P3 功能收口 | 权限页与芯片文案；语音朗读与打断；系统 OCR 兜底；Windows 策略/工具/shell/技能/MCP/文件搜索；通知、自启、标题栏；多智能体三种模式按显示器落地与模式切换验证；提示词与 README | 与 macOS 功能清单逐项对照，未支持项都有能力提示；多智能体模式行为对照通过；Windows 专属单测/集成测试通过 | 4–6 人日 |
| P4 发布 | 安装/升级/卸载、更新资产识别、未签名说明与哈希、候选版本手工验收、发布说明与下载页 | 验收清单通过；发布产物在干净 VM 可安装并工作；SmartScreen 处理说明明确 | 3–5 人日 |

合计约 **17–28 人日**，加上评审、真机问题修复和 Windows 特有问题，预期 **4–6 周**（单人）。如果 v1 要先做「能聊天 + 能截图 + 能取词」的先行版，可把 P2 的自动执行拆到第二个版本；但验证 helper 的 P0 必须提前做，因为它的结果决定后面所有桌面能力的上限。

### 建议的第一批 PR

1. 构建地基：Node 版打包/helper 脚本、`electron-builder` win 配置、图标 `.ico`、Windows CI。
2. 平台能力层与守卫：`platform/*`、能力 IPC、窗口/托盘/快捷键/标题栏的平台分支、字体与文案。
3. helper 骨架：进程管理、协议、日志、`ping`/`foreground`/`windows`，带假 helper 单测。
4. UIA 快照与执行 + SendInput + 坐标转换；接进 `DesktopEnvironment`，补真机/回放测试。
5. 取词、截图兜底、OCR、TTS、权限页。
6. shell/技能/MCP/文件搜索/策略/提示词。
7. 多智能体按显示器模式、更新资产、未签名安装器，收尾验收。

---

## 六、测试与验收

### 自动化

- 单测在 Windows 与 macOS 都跑：平台层用可注入的假实现，覆盖坐标转换（100/125/150/200%、负坐标、混合 DPI）、快捷键归一化、资产筛选、危险命令、能力门控、UIA 协议解析与错误码。
- helper 集成测试（Windows runner）：前台窗口、UIA 树读取、动作、SendInput、剪贴板、OCR 语言包检测、TTS 列表；用测试窗口而不是依赖系统应用。
- Electron 冒烟：启动、加载各窗口、IPC、托盘创建；GUI 全链路（拖拽、真机取词/自动操作）在自托管 runner 或本地 VM 上用现有 `scripts/dev/e2e-*` 改造后跑。
- 打包冒烟：构建 NSIS，检查安装包和 `resources` 中不包含 mac 产物；安装、启动、单实例、托盘退出。

### 手工验收矩阵

| 维度 | 必测 |
| --- | --- |
| 系统 | Windows 11 22H2/23H2/24H2 x64 |
| 缩放/屏幕 | 100%、125%、150%、200%；双屏不同缩放；副屏在主屏左侧；竖屏（可选） |
| 权限 | 普通用户；UAC 管理员目标（应明确失败）；麦克风被系统禁用（应提示去设置） |
| 输入 | 英文键盘；中文输入法（取词与文本输入）；组合键；长文本剪贴板粘贴 |
| 应用 | 记事本、资源管理器、Chrome/Edge、VS Code、微信/办公软件（尽量覆盖 UIA 弱应用）；独占全屏应用（明确不支持覆盖） |
| 场景 | 划词、框选、看屏幕、语音对话、点击/输入/滚动/切换应用、取消与中断、截图期间隐藏自身、多智能体三种模式（单智能体 / 按显示器分别调出 / 全局一致）、虚拟桌面切换（宠物不跟随）、托盘、通知、自启、覆盖升级、卸载保留数据 |

### 性能目标

- helper 常驻后 `foreground` 查询 < 50ms，UIA 快照（普通应用，≤240 节点）< 500ms，单步输入 < 100ms；超时不能卡死主进程。
- 宠物常驻内存、CPU 空闲占用与 macOS 版同一量级；透明窗口在混合 DPI 下无明显残影。

---

## 七、风险与对策

| 风险 | 影响 | 对策 |
| --- | --- | --- |
| UIA 对 Chromium/Electron/自绘应用覆盖不稳定 | 自动执行成功率低 | P0 先实测；保持截图+坐标兜底；每步核对前台窗口；明确标注支持范围 |
| UIPI / 管理员窗口 | 无法自动化一部分企业软件 | 明确报错与可选提权重启；不绕过系统安全边界 |
| `SetForegroundWindow` 前台锁定 | 切应用失败、点击落到错误窗口 | 切换后强制校验；失败即停；自动化测试覆盖 |
| DPI/多屏坐标 | 点偏、截图裁剪错位 | 统一物理像素契约；平台层转换；混合 DPI 单元与手工测试 |
| Windows Defender / SmartScreen 误报或拦截（不签名已确定） | 首次下载/运行被拦或显示未知发布者，用户可能放弃 | 下载页和 README 写清「更多信息 → 仍要运行」，公布 SHA-256；安装器路径、文件名保持稳定，减少误报写法；如实说明自动化能力 |
| 用户按 macOS 的「桌面」理解 Windows 多智能体 | 以为切虚拟桌面宠物还跟着 | Windows 设置页把模式写成「按显示器 / 全局一致」，并在切换模式和首次引导里注明只在当前虚拟桌面可见 |
| 剪贴板历史与格式还原 | 用户剪贴板被污染/格式丢失 | 优先 UIA 取词；只在必要时模拟复制；文档说明限制 |
| PowerShell/编码/进程树清理 | 命令输出乱码、超时挂起 | `-EncodedCommand`、UTF-8 输出、杀进程树、Windows 专属测试 |
| 技能生态以 shell 脚本为主 | 现有技能在 Windows 不可用 | 明确能力矩阵，支持 `.ps1`/`.cmd`/Node 脚本；逐步迁移常用技能 |
| 现有代码散落 mac 假设 | 回归、漏改 | 平台层收口 + 能力矩阵 + 静态检查（例如 CI 禁止业务代码直接引用 `/usr/bin`、`osascript`、`/bin/zsh`） |
| 测试只覆盖 UI 自动化少数应用 | 用户真实场景失败 | 真机矩阵 + 结构化错误反馈 + 可回放环境 |

---

## 八、已确认决策

| 项 | 决定 |
| --- | --- |
| 代码组织 | 同一个仓库、同一套代码结构，新增平台层；不 fork、不复制一份 Windows 工程 |
| 系统与架构 | Windows 11 x64 首发；Windows 10 不承诺；ARM64 后续 |
| 代码签名 | 发布不做任何证书、不签名；接受 SmartScreen「未知发布者」提示；不采用依赖 publisher 校验的自动更新 |
| 虚拟桌面 | 不做虚拟桌面跟随 / 钉住；多智能体按显示器实现 |
| OCR | 只用 `Windows.Media.Ocr`，不打包 OCR 引擎；仅在界面树为空时兜底；截图提取文字/翻译/表格走主模型视觉，Jev 负责判断而不是 OCR |
| 更新 | 下载 `.exe` 安装包 → 运行覆盖安装；保留数据；不做静默自动升级 |
| 产品名 | `Zhiliao` / `zhiliao`，安装/开始菜单/可执行文件/数据目录全 ASCII；界面中文与助手身份「知了」保留 |
| 多智能体 | 单智能体、多智能体（按显示器分别调出）、多智能体（全局一致）三种方式全部保留，行为与 macOS 版对齐；仅去掉虚拟桌面维度 |
| 字体/键位/权限 | Windows 用 `Ctrl` 系快捷键；权限只保留麦克风；无「改完权限要重启」 |

---

## 九、开发分支与代码组织

**结论：继续用当前代码结构，在同一个仓库里做；从 `main` 拉一个长期分支 `feat/windows` 做集成，不要 fork、不要复制出第二个工程。**

理由：Windows 版要改动的主进程文件（`windows.ts`、`tray.ts`、`shortcuts.ts`、`actions.ts`、脚本和构建配置）都是 macOS 也在使用的共享文件。长期在 `main` 上直接改会让 macOS 的日常发布承担风险；另起一份代码又会让两边的修复和功能漂移，最后合并成本更高。分支隔离风险，平台层保证结构仍是同一套。

具体做法：

1. 先把这个方案文档提交到 `main`，然后从 `main` 创建 `feat/windows`。
2. P0 的 helper 验证可以放在 `spike/win-helper` 或直接放在 `feat/windows`；验证失败的实验直接丢弃，不污染主分支。
3. 平台层、能力层、构建脚本这类「对 macOS 无行为变化」的改动，拆成小 PR 尽早合回 `main`（新文件为主，冲突小）；纯 Windows 的实现、helper 和打包配置留在 `feat/windows`，至少在每个 macOS 版本发布后把 `main` 合回来一次。
4. CI 同时跑 macOS 和 Windows；PR 合入 `main` 前 macOS 必须保持绿色，macOS 版本继续从 `main` 发布，Windows 版本从 `feat/windows` 发预览。
5. Windows v1 稳定后把 `feat/windows` 合入 `main`；此后新功能只在 `main` 上开发，通过平台层区分实现，不再维护长期分支。

如果之后确认全程只有一个人开发、macOS 期间不需要发版，也可以省掉长期分支、直接在 `main` 上按平台守卫提交；但按当前 `main` 的发布节奏，`feat/windows` 更稳。

---

## 十、实现状态（feat/windows）

已落地的基础设施与桌面能力：

- 跨平台打包入口 `scripts/package.mjs`、原生构建入口 `scripts/build-native.mjs`、Windows 图标 `build/icon.ico` / `build/tray-icon.ico`、`electron-builder.win.yml`、GitHub Actions（macOS / Windows）。
- 平台能力层 `src/main/platform/`、`platform:info` IPC、Windows 快捷键默认值、ASCII 产品身份 `Zhiliao`、数据目录 `%APPDATA%\Zhiliao`、Windows 标题栏/托盘/权限/文案适配。
- C# helper（`native/win/`，14 条命令，含 GDI 抓屏兜底；PROTOCOL.md；已在 macOS 上用 .NET Framework 4.8 / C# 5 参考程序集编译，Windows CI 用系统 `csc.exe` 编译），Node 侧 JSON Lines 客户端、UIA / 输入 / 应用切换 / 取词 / 自动执行接入。
- Windows 系统 OCR（Windows.Media.Ocr，PowerShell WinRT）与 SAPI 朗读、DPAPI 保护 `device.key`、PowerShell 命令封装、`where.exe`/`.cmd` MCP、技能脚本分派、Windows 危险命令、文件搜索兜底。
- 多智能体按显示器 fallback、全局一致模式、原生日历/邮件在 Windows 上禁用并给出明确提示。

GitHub Actions 已经验证（Windows 11 x64 runner）：

- 用系统自带的 `csc.exe` 编译 helper；helper 能启动并完成 ping 握手。
- 真实启动并切换 Notepad；启动受控 WinForms 测试窗口后完成了 UIA 快照、`ValuePattern` 填值、`InvokePattern` 按按钮、`SendInput` 输入文字与鼠标点击、二次快照校验。
- SAPI 语音枚举、`Windows.Media.Ocr` 对英文 PNG 的文字识别（PowerShell WinRT 链路）。
- 用 `dist:win` 产物启动 Electron 应用，通过 `ZHILIAO_SHOT_DIR` 截图确认桌面宠物（132×132）、对话面板（460×690）、设置窗口都能正常渲染，随后结束进程；截图与日志在 CI 的 `zhiliao-windows-app-smoke` artifact 中。
- 静默安装 NSIS 包到 `%LOCALAPPDATA%\Programs\Zhiliao`，确认安装目录里有 `resources\zhiliao-win-helper.exe`，启动已安装应用并截图确认宠物与设置窗口，静默卸载，确认用户数据目录的测试文件保留。设置页品牌显示为 `Zhiliao`。
- `electron-builder --win nsis` 生成并上传未签名安装包；macOS job 同时通过 typecheck / test / `npm run pack`。

一个已知现象：runner 上的 Win11 记事本（WinUI）UIA 树为空（多次等待后仍为空），但同一会话里的 WinForms 窗口 UIA 正常；这符合计划中的“UIA 覆盖不稳定，用截图 + 坐标兜底”的风险项，仍需在真机上的其他 WinUI / Chromium / Electron 应用上确认覆盖情况。

仍需在 Windows 真机/CI 验证或收尾：

- 实际运行 Electron 应用（窗口/托盘/通知/快捷键冲突）、混合 DPI、真机上的 UIA 应用覆盖。
- NSIS 安装向导/覆盖升级的交互流程（CI 已验证静默安装、启动、静默卸载；覆盖安装与向导页面仍需真机点一次）。
- 麦克风权限、`app.launch` 的 Start Menu 匹配、Windows 通知。
- GDI 抓屏兜底已实现（`screen.grab`），但 Windows 真机上的 desktopCapturer 失败场景没有专门造过。
- Windows 版尚未做真机验收和发布；未签名发布是既定决策。
