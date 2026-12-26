# 腾讯会议纪要插件：适配说明

> 对应代码：`plugins/tencent-meeting-minutes/`。这是知了的第三方 Agent Plugin，不在
> 知了安装包内；业务文档在[插件 README](../plugins/tencent-meeting-minutes/README.md)。

## 取数方式：只用腾讯会议 REST API

插件只调用腾讯会议开放平台的服务端 REST API，使用**企业自建应用 AK/SK** 签名。它不
依赖腾讯会议客户端，也不调用或安装 `tmeet` CLI；此前的 `tencent-cli.mjs` 已删除。会后
导入和会中实时模式共用同一套 AK/SK 配置。

为什么改：用户要的是“使用腾讯会议 API”，而不是“用腾讯会议软件做纪要”。所以：

- 会后数据全部通过 REST API 取：回顾列表 → 逐字稿详情 → 智能纪要 → 下载地址；
- 自己不做音频转写，也不从客户端抓字幕；语音识别与说话人识别仍然是腾讯会议提供的；
- 「知了纪要」只是智能体基于 API 返回的逐字稿整理的 Markdown，不是取数来源；
- 不读取腾讯会议客户端的本地数据，不依赖 `tmeet` 的 OAuth 登录态。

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

| 需要的数据 | 使用的官方 REST API | 规范化 |
| --- | --- | --- |
| 鉴权 | 企业自建应用 AK/SK：`X-TC-Key` / `X-TC-Signature` / `X-TC-Timestamp` / `X-TC-Nonce` 等 Header | `TencentMeetingApi` 统一签名；密钥只来自 MCP `${secret:…}` 环境变量 |
| 会后录制候选 | `GET /v1/records`（`start_time`、`end_time`、`page`、`page_size`） | `extractRecordCandidates()` 读取 `record_meetings[].record_files[].record_file_id`、`transcript_state` 等；时间范围最多 31 天，关键词在插件内过滤 |
| 逐字稿 | `GET /v1/records/transcripts/details`（`record_file_id`、`meeting_id`、`pid`、`limit`）；用 `more` 和最后一个 `pid` 翻页 | 段落 `pid` 去重；`sentences[].words[].text` 合成正文；`speaker_info.username/userid` → `speaker`/`speakerId`；时间统一成毫秒偏移 |
| 腾讯智能纪要 | `GET /v1/smart/minutes/{record_file_id}`（`text_type=2` 取 Markdown，`lang=zh`） | 存入 `officialMinutes.markdown`；失败（没有纪要/套餐不支持）不阻断逐字稿导入 |
| 录音／视频 | `GET /v1/addresses/{record_file_id}`（`audio_address`、`download_address` 等临时地址），再立刻下载 | 只把最终文件放 `${PLUGIN_DATA}/recordings/`，不保存会过期的链接 |
| STS Token | `POST /v1/app/sts-token` 触发；腾讯以 `common.sts-token` Webhook 推送 `token_info.sts_token` / `expire_ts` | `StsTokenStore` 存到 `${PLUGIN_DATA}/tencent-sts.json`（0600）；只对需要的接口带 `STS-Token` Header |
| 会中逐字稿 | AK/SK 签名调用 `PUT /v1/real-control/meetings/{meeting_id}/asr` 与 `POST /v1/asr/push-status` | 开启前需主持人、进行中会议且事件订阅已配置；关闭时同时关闭逐字稿与推送 |
| 实时文本 | 事件订阅 `meeting.asr-push` 的 Webhook 回调 | 验签（Token）→ 可选 AES-256-CBC（EncodingAESKey）→ `normalizeAsrPush()` |
| 最终纪要 | 知了的任务模型 + 本插件 Skill；写入 `save_meeting_minutes` | 存 Markdown 到同一场会议的 `minutes` |

逐字稿的事件字段对应关系：

- `meeting_info.meeting_id` / `subject` / `start_time` → 会议 ID、标题、开始时间；
- `asr_content[].sid` → `sid:<meetingId>:<sid>`，重试或重复推送时覆盖同一段；
- `speaker.nickname` → 展示名；`speaker.userid` / `open_id` / `ms_open_id` →
  `speakerId`。展示名和稳定 ID 分开，不把 `speakerId` 猜成真实姓名；
- `speech_time`（毫秒）→ 绝对 `at`，有会议开始时间时再计算 `startMs`；
- `content.text` → 正文。事件没有音频字段，也不应该从插件主动去抓会议客户端字幕。

逐字稿段落用 `pid`，实时句子用 `sid` 做幂等键。会后逐字稿和同日实时推送如果合并到
同一场会议，段落键不同，不能保证互不重行；本版主要保证各来源内部重复导入不重复。

## STS Token（新建自建应用的额外要求）

腾讯会议文档说明：自 2026 年起新建的企业自建应用，在调用「查询逐字稿详情」
（`GET /v1/records/transcripts/details`）和「查询单个回顾详情」
（`GET /v1/addresses/{record_file_id}`）时，除了 AK/SK 签名，还必须带 `STS-Token`
Header。

- 票据不是 `POST /v1/app/sts-token` 的同步返回值：该接口只返回 `req_id`，票据由事件
  订阅 `common.sts-token`（公共事件 → STS Token 生成）通过 Webhook 回调。
- 事件订阅需要公网 HTTPS 回调，通常由用户用隧道把 `/webhook/tencent` 转到本机；插件的
  Webhook 入口会完成 URL 校验、签名校验与可选的 AES-256-CBC 解密。
- 票据通过 `StsTokenStore` 保存，状态/面板只显示 `present`、`valid`、`expiresAt`，不
  返回 token 原文，也不写进日志。
- 票据有效期 6 小时（请求时固定 `valid_time=6`），到期前 60 秒起不再自动携带，需要
  用户再次触发获取。
- `MCP` 工具 `refresh_tencent_sts_token` 负责触发；调用需要操作者是超级管理员/管理员，
  应用具备「管理企业资源」权限。工具报错时如实转述，不要声称票据已经到手。
- 较早创建、未被强制该要求的企业自建应用，可以不带 STS-Token 直接调用；导入失败时，
  错误文案会提示先获取 STS Token。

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
| 操作者 ID | `TMEET_OPERATOR_ID` | `tmeet_operator_id` |

`TMEET_OPERATOR_ID_TYPE`（默认 1：userid）、`TMEET_INSTANCE_ID`（默认 2：Mac，按
实际主持人客户端设置；仅实时模式需要）和 `TMEET_PANEL_PORT`（默认 17653）是环境变量，
不是密钥。`TMEET_PANEL_PORT` 被占用时监听随机回环端口；使用公网隧道时必须确认隧道目标
与新端口一致。

插件运行只需要 Node.js 20+，没有第三方 npm 依赖；不再需要安装官方 `tmeet` CLI，也不再
需要 `tmeet auth login`。`readTencentMeetingConfig()` 只要求 AppId、SecretId、
SecretKey、operatorId 等会后 API 必需项；`readTencentLiveConfig()` 才额外要求
`TMEET_INSTANCE_ID`。

## Webhook 与 API 的安全边界

- Webhook 路由为 `/webhook/tencent`。GET 校验按腾讯要求原样返回解密后的 `check_str`；
  POST 校验 `sha1(sort(token, timestamp, nonce, data))`，配置 EncodingAESKey 时按
  官方方式做 AES-256-CBC、IV 取密钥前 16 字节、PKCS#7 拆填充；成功回复固定文本
  `successfully received callback`。
- 不配置 Token 时 Webhook 返回 503，不接收任何事件。Token 或签名不正确时 403。
- `common.sts-token` 只接受通过验签/解密的事件；收到的票据写入 `StsTokenStore`，不写
  日志，也不出现在任何面板或工具状态里。
- 面板 API 只在 Host 为回环地址且随机访问路径完全匹配时可读；没有 CORS 头。
- 开实时会议前必须同时检查 AK/SK 与 Webhook Token。开启失败时尝试关闭已打开的推送，
  不在没有逐字稿的情况下假装实时可用。
- 实时接口不能自动获得公网回调地址，插件不会开端口映射或创建隧道；用户必须在
  腾讯会议应用后台和隧道中完成这项配置。
- 查询回顾列表的限制会在插件里校验并原样说明：时间区间最多 31 天、`page_size` 最大 20。

## 本次同步更新的资料

- 根 [README.md](../README.md)：补第三方插件的目录、安装、打包排除与开发入口。
- [能力包开发规范](capability-authoring.md)：补 MCP `${secret:…}`、本地 `127.0.0.1`
  面板和“不另起 detached 守护进程”的作者约定。
- [plugins/README.md](../plugins/README.md)：第三方插件目录说明。
- [插件 README](../plugins/tencent-meeting-minutes/README.md)：安装、API 配置、STS Token、
  录音保存、限制与测试方法。
- [docs/README.md](README.md)：收录本开发说明。
- [CHANGELOG.md](../CHANGELOG.md)：记录第三方插件交付、打包排除与纯 API 取数。
- 同轮补齐智能体安装入口：桌面对话可以先只读预览本机插件目录，再带内容哈希安装，安装
  固定要用户确认且保持停用；启用/停用在设置里。实现说明见
  [能力包开发规范](capability-authoring.md) 第 6 节。

## 验证范围

仓库内测试覆盖：

- 清单、Skill、MCP 安装预览与宿主安装；导入默认停用；启用后 MCP 工具可被发现；
  停用后状态为 disabled；卸载删除受管副本；
- MCP stdio 的 `initialize` / `tools/list` / `tools/call` 协议闭环；
- AK/SK 签名测试向量、官方接口的方法/路径/请求体、实时开启的头部字段；
- `/v1/records` 的查询参数与分页、逐字稿详情的 `pid` 翻页与 `speaker_info` 规范化、
  智能纪要与下载地址的接口路径、`/v1/app/sts-token` 的请求体；
- STS Token 的 `0600` 存储、秒/毫秒过期时间、过期后不再携带、状态中不泄露 token；
- `common.sts-token` Webhook 验签并保存票据；
- Webhook 签名、AES 解密和 URL 验证挑战；坏签名拒绝；
- 逐字稿两种返回形状、`meeting.asr-push` 字段、录音地址提取；
- 存储幂等合并、分页、纪要保存、重启读取、本地录音下载与删除；
- `electron-builder.yml` 的显式排除与打包脚本的 `app.asar` 检查。

真实的腾讯会议接口联调需要用户的腾讯会议企业应用、主持人账号和公网回调，仓库不带
这些凭据，因此没有在自动化测试里调用真实账号。真实环境第一次使用时，请先填好 AK/SK，
调用 `find_tencent_recordings` 看候选，再用一场有逐字稿的会后录制确认导入；新建应用
遇到 STS Token 提示时，按 README 的步骤配置 `common.sts-token` 事件订阅再重试。实时
模式请按官方开放平台的 URL 验证结果确认 `meeting.asr-push` Webhook。

## 暂不在本版内

- 第三方 OAuth 2.0 应用的授权与取数（当前只支持企业自建应用 AK/SK）；
- 自动开通或托管公网回调隧道；
- 在知了设置页里内嵌这个面板（目前是插件自己的本地面板）；
- 系统音频采集、插件内 ASR 或说话人分离；
- 把实时现场文字和会后复读逐字稿做跨来源段落去重。
