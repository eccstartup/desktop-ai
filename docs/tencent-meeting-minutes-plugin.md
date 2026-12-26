# 腾讯会议纪要插件：适配说明

> 对应代码：`plugins/tencent-meeting-minutes/`。这是知了的第三方 Agent Plugin，不在
> 知了安装包内；业务文档在[插件 README](../plugins/tencent-meeting-minutes/README.md)。

## 为什么主程序只改打包边界

知了已经有 Agent Plugins 1.1.0 的目录校验、默认停用、启用、升级、卸载和
`${PLUGIN_ROOT}` / `${PLUGIN_DATA}`。这次没有为腾讯会议增加宿主专用分支。

会议面板属于插件自己的 MCP 进程：它用 Node 内置的 HTTP 服务监听 `127.0.0.1`，访问
路径带每次启动随机生成的令牌。知了既不在渲染页里嵌入第三方 HTML，也不把宿主
`MeetingSessionService` 或内部对象交给插件。于是：

- 不改主进程业务模块、RuntimeHooks 或设置页信息架构；
- 插件停用后 MCP 进程结束，面板随之不可访问；
- 会议数据按 Agent Plugin 规则留在 `${PLUGIN_DATA}`，卸载默认保留，用户也可以在
  面板里按场删除；
- `plugins/` 不进知了安装包。`electron-builder.yml` 用
  `"!plugins/**/*"` 明确排除，`scripts/package.sh` 还在打包后用 `asar list`
  检查 `app.asar` 没有 `/plugins/`。

现有的宿主「会议会话」（`session:meeting`）仍是另一条线：它只接受文本，供宿主领域
服务验证长会话与授权模型。这个插件**不读写** `meetings/sessions.json`，也不要求用户
进设置页手工追加文字；它的会议记录与面板由插件管理。两条线以后如果要合并，应当增加
通用的会话/视图适配，而不是让腾讯会议代码进入主进程。

## 腾讯会议数据怎么映射

| 需要的数据 | 使用的官方能力 | 规范化 |
| --- | --- | --- |
| 登录与令牌 | 官方 `tmeet` CLI 的设备码 OAuth、加密存储 | 插件不读取令牌；只调用已登录 CLI |
| 会后录制候选 | `tmeet record search` | `extractRecordCandidates()` 兼容嵌套的回顾、录制文件数组 |
| 逐字稿 | `tmeet record content --action paragraphs`，失败时尝试 `--action transcript` | 发言人统一成 `speaker` / `speakerId`；时间统一成毫秒偏移；`pid` 成为去重身份 |
| 腾讯智能纪要 | `tmeet record content --action minutes` | 保留原始 JSON，尽量提取可读 Markdown；缺失不阻断逐字稿导入 |
| 录音／视频 | `tmeet record access --action address` 得到临时地址，再立刻下载 | 只把最终文件放 `${PLUGIN_DATA}/recordings/`，不保存会过期的链接 |
| 会中逐字稿 | AK/SK 签名调用 `PUT /v1/real-control/meetings/{meeting_id}/asr` 与 `POST /v1/asr/push-status` | 开启前需主持人、进行中会议；关闭时同时关闭逐字稿与推送 |
| 实时文本 | 事件订阅 `meeting.asr-push` 的 Webhook 回调 | 验签（Token）→ 可选 AES-256-CBC（EncodingAESKey）→ `normalizeAsrPush()` |
| 最终纪要 | 知了的任务模型 + 本插件 Skill；写入 `save_meeting_minutes` | 存 Markdown 到同一场会议的 `minutes` |

逐字稿的事件字段对应关系：

- `meeting_info.meeting_id` / `subject` / `start_time` → 会议 ID、标题、开始时间；
- `asr_content[].sid` → `sid:<meetingId>:<sid>`，重试或重复推送时覆盖同一段；
- `speaker.nickname` → 展示名；`speaker.userid` / `open_id` / `ms_open_id` →
  `speakerId`。展示名和稳定 ID 分开，不把 `speakerId` 猜成真实姓名；
- `speech_time`（毫秒）→ 绝对 `at`，有会议开始时间时再计算 `startMs`；
- `content.text` → 正文。事件没有音频字段，也不应该从插件主动去抓会议客户端字幕。

逐字稿段落用 `pid`，实时句子用 `sid` 做幂等键。CLI 的逐字稿和同日实时推送如果合并到
同一场会议，段落键不同，不能保证互不重行；本版主要保证各来源内部重复导入不重复。

## 密钥与运行环境

Agent Plugins 的 `mcp.json` 可以做 `${secret:name}` 引用。这个引用由知了现有的 MCP
管理器在运行时展开到环境变量；插件安装、预览和导出不会读取真实密钥。当前插件在
`mcp.json` 中声明的映射：

| 用途 | 环境变量 | `secret` 名 |
| --- | --- | --- |
| Webhook 验签 Token | `TMEET_WEBHOOK_TOKEN` | `tmeet_webhook_token` |
| Webhook AESKey | `TMEET_WEBHOOK_AES_KEY` | `tmeet_webhook_aes_key` |
| 自建应用 | `TMEET_AKSK_APP_ID` | `tmeet_aksk_app_id` |
| 应用子 ID | `TMEET_AKSK_SDK_ID` | `tmeet_aksk_sdk_id` |
| SecretId | `TMEET_AKSK_SECRET_ID` | `tmeet_aksk_secret_id` |
| SecretKey | `TMEET_AKSK_SECRET_KEY` | `tmeet_aksk_secret_key` |
| 主持人操作者 ID | `TMEET_OPERATOR_ID` | `tmeet_operator_id` |

`TMEET_OPERATOR_ID_TYPE`（默认 1：userid）、`TMEET_INSTANCE_ID`（默认 2：Mac，按
实际主持人客户端设置）和 `TMEET_PANEL_PORT`（默认 17653）是环境变量，不是密钥。
`TMEET_PANEL_PORT` 被占用时监听随机回环端口；使用公网隧道时必须确认隧道目标与新端口
一致。

插件没有把 Node 运行时打进仓库：`mcp.json` 使用 `node` 命令，用户需要 Node.js 20+。
正常路径下安装官方 `tmeet` CLI 已经需要 Node；只用官方 CLI 完成会后导入时也不会要求
其它第三方依赖。

## Webhook 与 API 的安全边界

- Webhook 路由为 `/webhook/tencent`。GET 校验按腾讯要求原样返回解密后的 `check_str`；
  POST 校验 `sha1(sort(token, timestamp, nonce, data))`，配置 EncodingAESKey 时按
  官方方式做 AES-256-CBC、IV 取密钥前 16 字节、PKCS#7 拆填充；成功回复固定文本
  `successfully received callback`。
- 不配置 Token 时 Webhook 返回 503，不接收任何事件。Token 或签名不正确时 403。
- 面板 API 只在 Host 为回环地址且随机访问路径完全匹配时可读；没有 CORS 头。
- 开实时会议前必须同时检查 AK/SK 与 Webhook Token。开启失败时尝试关闭已打开的推送，
  不在没有逐字稿的情况下假装实时可用。
- 实时接口不能自动获得公网回调地址，插件不会开端口映射或创建隧道；用户必须在
  腾讯会议应用后台和隧道中完成这项配置。

## 本次同步更新的资料

- 根 [README.md](../README.md)：补第三方插件的目录、安装、打包排除与开发入口。
- [能力包开发规范](capability-authoring.md)：补 MCP `${secret:…}`、本地 `127.0.0.1`
  面板和“不另起 detached 守护进程”的作者约定。
- [plugins/README.md](../plugins/README.md)：第三方插件目录说明。
- [插件 README](../plugins/tencent-meeting-minutes/README.md)：安装、CLI、企业应用、
  隧道、保存录音、限制与测试方法。
- [docs/README.md](README.md)：收录本开发说明。
- [CHANGELOG.md](../CHANGELOG.md)：记录第三方插件交付与打包排除。
- 同轮补齐智能体安装入口：桌面对话可以先只读预览本机插件目录，再带内容哈希安装，安装
  固定要用户确认且保持停用；启用/停用在设置里。实现说明见
  [能力包开发规范](capability-authoring.md) 第 6 节。

## 验证范围

仓库内测试覆盖：

- 清单、Skill、MCP 安装预览与宿主安装；导入默认停用；启用后 MCP 工具可被发现；
  停用后状态为 disabled；卸载删除受管副本；
- MCP stdio 的 `initialize` / `tools/list` / `tools/call` 协议闭环；
- AK/SK 签名测试向量、官方接口的方法/路径/请求体、实时开启的头部字段；
- Webhook 签名、AES 解密和 URL 验证挑战；坏签名拒绝；
- 逐字稿两种返回形状、`meeting.asr-push` 字段、录音地址提取；
- 存储幂等合并、分页、纪要保存、重启读取、本地录音下载与删除；
- `electron-builder.yml` 的显式排除与打包脚本的 `app.asar` 检查。

真实的腾讯会议接口联调需要用户的腾讯会议企业应用、主持人账号和公网回调，仓库不带
这些凭据，因此没有在自动化测试里调用真实账号。真实环境第一次使用时，请先验证
`tmeet auth status` 和一场有逐字稿的会后录制；实时模式再按官方开放平台的 URL 验证
结果确认 Webhook。

## 暂不在本版内

- 第三方 OAuth 应用的实时逐字稿订阅（会后导入仍可用官方 CLI 的 OAuth）；
- 自动开通或托管公网回调隧道；
- 在知了设置页里内嵌这个面板（目前是插件自己的本地面板）；
- 系统音频采集、插件内 ASR 或说话人分离；
- 把实时现场文字和会后复读逐字稿做跨来源段落去重。
