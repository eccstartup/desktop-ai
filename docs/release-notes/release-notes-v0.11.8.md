# 知了 0.11.8 · 语音能动手，协作看得见

常驻 macOS 桌面顶端的 AI 助手。0.11.8 让打电话也能交办任务，桌面上能看见智能体之间的协作，并新增可跨 App 共享的 routerplus 连接配置。

## 语音通话

- 打电话时每个身份仍是自己：实时语音提示词、通话字幕与待回答卡片都使用窗口所属身份，Agent Runtime 任务也按该身份执行，修复所有身份都自称「知了」的问题。
- 千问实时语音新增 `run_agent_task` 函数调用：看屏幕、操作界面、读写文件、跑命令、查资料 / 记忆、联系其他智能体等请求，会交给同一身份的 Agent Runtime 执行，结果回填后继续用语音回答。
- 普通语音链路（未启用千问实时语音）同样把动手 / 工具 / 对等协作请求交给 Agent Runtime，并把流式回复按句朗读；打断或挂断会停止对应任务。实时语音开口打断 / 挂断也会取消正在执行的工具任务。
- 实时语音轮次归并：一次 function call 和工具结果后的后续回答合并为同一轮，避免聊天记录里出现空的助手气泡；用户开口打断时正确关闭等待工具的旧轮次并开始新轮。

## 桌面智能体

- 协作连线可见：桌面有 ≥2 个可见宠物时保留透明、点击穿透的连线层，不再等有线程时才临时建窗口；连线窗口挂载后主动拉状态，线程结束后保留 12 秒 afterglow（✓ / ✕），活动连线流动高亮。
- 对等智能体实时状态：任务开始与每一轮模型请求前注入「对等智能体实时状态」（忙碌 / 空闲 / 等用户、当前宠物桌面、允许公开的目标、活动协作线程）；状态变化自动补发，上下文压缩后重新注入；`list_peer_agents` 返回 `busy` / `activity` / `currentGoal`（受 shareWork 限制）。
- 新增 `speech_bubble` 工具：只对 `source=chat` 注册，让每个智能体在桌面左上 / 右上角弹出一两句口语（120 字上限、自动避开招呼卡、多个智能体纵向堆叠）；气泡一直保留到用户点击，点击后销毁并展开该身份的完整对话面板；截图前自动隐藏，身份隐藏 / 模式切换后清理。

## 共享 routerplus 连接配置

- 新增 `~/.config/routerplus/connection.json` 共享配置（可用 `ROUTERPLUS_CONFIG_PATH` 指定路径），格式为 routerplus 标准 Connection Config（`provider` / `api_key` / `endpoint` / `model` / `params` / `extra_headers`）。
- 共享文件存在且通过 routerplus 校验时：同 id 供应商的 routerplus 连接与 API Key 以共享文件为准，缺失的供应商会自动添加；写了 `model` 时问答与 Agent 角色指向 `provider/model`。`judge`、语音、联网等其他角色以及知了自己的提示词 / 工具 / 运行参数仍来自 `config.json`。
- 共享文件缺失或校验失败时自动回退到 `config.json`；设置页「模型与密钥」显示共享连接状态和错误。知了保存 `config.json` 时不会把共享连接写进去。

## 验证

- `npm test`：63 个测试文件 / 286 个测试全部通过。
- `npm run typecheck`、`npm run build`、`npm run pack` 和 `npm run dist` 通过。
- 本次发布 macOS arm64。

## 下载

从 [Releases](https://github.com/eccstartup/desktop-ai/releases/tag/v0.11.8) 下载 `zhiliao-0.11.8-arm64.dmg`，或者直接在应用的「设置 → 权限与数据 → 软件更新」里检查更新。

## 从 0.11.7 升级

- 覆盖安装即可，配置、API Key、历史对话、记忆、身份、协作记录、资料、任务、目标、承诺候选、规则与通知都会保留。
- 可选：如果已经放了一份共享 routerplus Connection Config，知了会自动使用；没有则继续用 `config.json`，不需要改动。
