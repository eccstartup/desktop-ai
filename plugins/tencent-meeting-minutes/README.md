# 腾讯会议纪要（知了一方第三方插件）

这个目录是一个可通过**知了设置里的「安装目录…」**单独安装的 Agent Plugin，不随知了
安装包分发。它**只调用腾讯会议开放平台的服务端 REST API**（企业自建应用 AK/SK 鉴权）
读取录制、逐字稿、发言人和腾讯智能纪要，并提供插件自己的本地会议面板。

它不使用腾讯会议客户端或 `tmeet` CLI，也不依赖客户端里的「智能纪要」按钮：不需要安装
腾讯会议软件、不需要 `tmeet auth login`，只配置企业自建应用的 API 凭据。最终的结构化
纪要还可以由知了里的智能体根据逐字稿整理并保存。

> 需要知了 0.15+ 和 Node.js 20+。插件代码没有第三方 npm 依赖。**会后导入也需要配置腾讯
> 会议企业自建应用**（AK/SK），与实时模式共用同一套凭据。

## 它做什么

- **会后导入**：直接调用 `GET /v1/records` 查询回顾列表，调用
  `GET /v1/records/transcripts/details` 读取逐字稿和发言人，调用
  `GET /v1/smart/minutes/{record_file_id}` 读取腾讯会议智能纪要。
- **查看与整理**：打开插件自己的本地会议面板；知了读取 API 返回的逐字稿后，可以生成并
  保存带结论、决定、待办、未决问题的「知了纪要」。
- **保存录音**：用户明确要求时，通过 `GET /v1/addresses/{record_file_id}` 取得临时下载
  地址，把音频或视频保存到本机。
- **会中实时文字**：调用腾讯会议开放平台接口开启本场逐字稿和推送；腾讯通过
  `meeting.asr-push` Webhook 推送带发言人的文字，面板刷新显示。

插件不转写音频。逐字稿质量、说话人识别由腾讯会议提供；录音默认留在腾讯会议云端，只有
用户要求保存时才下载到本机。

## 安装

1. 在知了打开 **设置 → 能力与连接 → 能力包 → 能力安装**，点「安装目录…」，选择本目录
   （`plugins/tencent-meeting-minutes`），阅读预览并确认；或者直接对桌面对话说
   “安装 `/你的路径/plugins/tencent-meeting-minutes` 这个插件”，让它先预览、再经你确认后安装。
2. 安装后默认停用。回到同一区域点「启用」，启用后才会启动插件的 MCP Server。
3. 按下一节配置腾讯会议企业自建应用，然后在知了对话里说“看看腾讯会议最近一周的录制”。

知了会把目录复制到自己的受管目录，不会从源码目录直接运行。停用会关闭插件的 MCP
进程与本地服务；卸载会移除安装副本和 MCP 配置，默认保留 `${PLUGIN_DATA}` 里的会议。
智能体安装入口只接受本机目录（没有 URL 直装）；装完后启用/停用始终由你在设置里决定。

## 配置腾讯会议 API（AK/SK）

会后导入、保存录音和会中实时文字都只使用这一套企业自建应用凭据。

### 1. 在腾讯会议开放平台创建企业自建应用

1. 在腾讯会议开放平台创建**企业自建应用**，取得 `AppId`、`SdkId`（如有）、
   `SecretId`、`SecretKey`。
2. 为应用开通录制和回顾相关权限：查看/管理企业录制、查看/管理企业回顾；实时模式还需要
   逐字稿相关的写入权限。操作者需要在「用户管理 → 角色管理」中勾选
   「账户管理 → 录制管理 → 查看」和「回顾管理 → 查看」等读权限。
3. 操作者 `operator_id` 用该企业内的 userid（`operator_id_type` 默认 1）。

### 2. 在知了的 MCP 设置里填密钥

安装插件后，**设置 → 能力与连接 → MCP 服务器**里会出现
`tencent-meeting-minutes.minutes`。点「编辑」，在“密钥（每行 KEY=VALUE）”里填写：

```text
tmeet_aksk_app_id=你的 AppId
tmeet_aksk_sdk_id=你的 SdkId
tmeet_aksk_secret_id=你的 SecretId
tmeet_aksk_secret_key=你的 SecretKey
tmeet_operator_id=操作者（主持人）的企业用户 ID
tmeet_webhook_token=腾讯会议事件订阅里的 Token
tmeet_webhook_aes_key=EncodingAESKey（如已配置）
```

不要填在 `plugin.json`、`SKILL.md` 或仓库里的任何文件中。插件的 `mcp.json` 已经在
环境变量里用 `${secret:tmeet_...}` 占位，安装与预览不会读取或连接任何外部服务。
缺少某个密钥时，工具会直接告诉你缺哪一项。

`TMEET_OPERATOR_ID_TYPE`（默认 1：userid）、`TMEET_INSTANCE_ID`（实时模式使用，默认
2：Mac，按实际主持人客户端设置）和 `TMEET_PANEL_PORT`（默认 17653）是环境变量，不是
密钥。`TMEET_PANEL_PORT` 被占用时监听随机回环端口；使用公网隧道时必须确认隧道目标与
新端口一致。

### 3. STS Token：新建自建应用读取逐字稿时的额外要求

自 2026 年起新建的企业自建应用，调用以下「数据敏感」接口时，除了 AK/SK 签名还必须在
请求 Header 中携带 `STS-Token`：

- `GET /v1/records/transcripts/details`（查询逐字稿详情）
- `GET /v1/addresses/{record_file_id}`（查询单个回顾详情，用于获取下载地址）

获取方式不是把 token 写进配置，而是：

1. 在腾讯会议开放平台为该应用添加事件订阅：**公共事件 → STS Token 生成**
   （`common.sts-token`），回调地址是腾讯服务器能访问的**公网 HTTPS 地址**，最终转发
   到本机 `http://127.0.0.1:17653/webhook/tencent`。事件订阅同样要填 Token；如配置了
   EncodingAESKey，把 Token 和 AESKey 填进上面的 `tmeet_webhook_token` /
   `tmeet_webhook_aes_key`。
2. 在知了对话里说“获取腾讯会议 STS Token”。插件会调用
   `POST /v1/app/sts-token` 请求腾讯生成 6 小时有效的票据（要求操作者是超级管理员或
   管理员，且应用有「管理企业资源」权限；该接口的 `operator_id_type` 固定为 1，即
   `TMEET_OPERATOR_ID` 要填 userid）。
3. 腾讯通过 `common.sts-token` Webhook 把票据推到本机，插件验签后保存到
   `${PLUGIN_DATA}/tencent-sts.json`（`0600` 权限），之后调用逐字稿详情和下载地址时会
   自动带上 `STS-Token` Header。面板只显示是否存在及过期时间，不显示 token 原文。
4. 票据过期后重新说“获取腾讯会议 STS Token”即可；有效期是 6 小时。

本地 `127.0.0.1` 不能被腾讯服务器直接访问；仓库不替你创建公网隧道或云端中继。
`cloudflared`、`ngrok` 或自己的 HTTPS 中继都可以，但都要把 `/webhook/tencent` 原样
转发到本机端口。事件订阅的 URL 校验（GET `check_str`）也由插件处理。

如果应用创建得较早、腾讯未强制该接口要求 STS Token，不配置事件订阅也可以先尝试导入；
工具报错时再按上面的步骤获取 STS Token。

### 4. 会后导入

对知了说：

> 看看腾讯会议最近一周的录制，找出「产品周会」，确认后导入并整理成纪要。

知了会先列候选，确认后才导入。实际调用链：

- 列出候选：`GET /v1/records`（`start_time`、`end_time` 最多 31 天，`page_size` 最大 20）；
  关键词在插件里按录制主题、会议号过滤。
- 导入逐字稿：`GET /v1/records/transcripts/details`（分页使用 `pid` / `limit`，按 `pid`
  去重）。
- 读取腾讯智能纪要：`GET /v1/smart/minutes/{record_file_id}`（`text_type=2`，Markdown）。

导入的会议逐字稿和腾讯智能纪要保存在插件的 `${PLUGIN_DATA}/meetings.json`。同一录制
文件重复导入只会更新同一批段落，不会重复追加。

### 5. 保存录音

对知了说“把这场会议的录音保存下来”，并确认是哪一场。插件会调用
`GET /v1/addresses/{record_file_id}` 取得 `audio_address` / `download_address`，然后在
本次请求内把音频或视频下载到 `${PLUGIN_DATA}/recordings/`。默认优先音频，其次视频；
不会自动下载。默认单文件上限 2 GiB，可以调大 MCP 环境变量
`TMEET_MAX_DOWNLOAD_BYTES`。文件存下来后，删除本机这场会议会同时删除对应的本地录音。

## 会中实时文字：需要企业自建应用

实时模式与会后导入使用同一套 AK/SK 配置；此外必须配置事件订阅的 **Token**，并由
主持人本人操作。开启逐字稿、逐字稿推送的接口要求操作者是该场会议的**主持人**，且会议
正在进行中。

1. 在应用的「事件订阅」里添加 `meeting.asr-push`。回调地址必须是腾讯能访问的公网
   HTTP(S) 地址，最终转发到 `http://127.0.0.1:17653/webhook/tencent`。
2. 记下事件订阅配置里的 **Token**；如配置了 **EncodingAESKey**，也记下它，并填进上面
   的 MCP 密钥。
3. 在腾讯会议里进入会议后，对知了说：

   > 给腾讯会议号 `123456789` 开启实时纪要。

   这是会修改会议设置的操作，智能体会先确认会议号。工具会调用
   `PUT /v1/real-control/meetings/{meeting_id}/asr` 开启逐字稿，并调用
   `POST /v1/asr/push-status` 开启逐字稿内容推送，然后给出本地面板地址。
4. 要停止时说“关闭会议号 `123456789` 的实时纪要”。停止操作只关闭本场逐字稿和推送，
   不会删除本机已经保存的文字，也不会删除云端录制。腾讯会议实时推送的事件里只有文字，
   没有音频；需要录音时请同时开启云录制。

没有实时模式时，会后导入照常使用；只是需要先配置好 AK/SK，并在遇到 STS Token 要求时
完成上一节的订阅配置。

## 面板与文字显示

插件不向知了的设置页注入 HTML，也不往知了主进程注册界面。它通过自己的 MCP 进程启动
一个仅监听 `127.0.0.1` 的面板：

- 访问路径每次启动随机生成，不把会议数据暴露给其它网站；
- 展示逐字稿（发言人、时间）、知了纪要、腾讯智能纪要；
- 显示腾讯会议 API 配置、STS Token 与实时模式的状态；
- 实时文字到达后约 2 秒刷新；
- 可以删除本机的这一场会议，删除会同时移除逐字稿、纪要和已保存的录音。

在知了里说“打开腾讯会议纪要面板”即可取得地址并让系统默认浏览器打开。插件停用后，
MCP 进程关闭，面板 API 也会随之消失。`scripts/package.sh` 显式检查打包后的
`app.asar` 不包含 `plugins/`。

## 数据位置与隐私

- `${PLUGIN_DATA}/meetings.json`：会议元数据、逐字稿、腾讯智能纪要、知了纪要；
  `0600` 权限、临时文件替换写入。
- `${PLUGIN_DATA}/tencent-sts.json`：企业自建应用 STS Token 与过期时间，`0600` 权限；
  状态接口只报告是否有效，面板和模型工具拿不到 token 原文。
- `${PLUGIN_DATA}/recordings/`：只有用户要求保存录音时才存在。
- 知了生成纪要时会把相关逐字稿交给你在知了里配置的模型；这是把内容交给模型处理，
  不是纯本地推理。
- 插件只通过知了 MCP 密钥环境变量读取 AK/SK 凭据，不写入文件，也不读取腾讯会议客户端
  或 `tmeet` CLI 的登录凭据。
- 面板 Token 只出现在本地地址中；Webhook 必须通过腾讯会议签名校验，配置了
  EncodingAESKey 时还要能通过 AES-256-CBC 解密。

插件进程仍以当前用户权限运行，不是系统级沙箱。只安装你信任的第三方插件。

## 当前限制

- 只支持企业自建应用 AK/SK；没有实现第三方 OAuth 2.0 应用的授权与取数流程。
- 新建企业自建应用读取逐字稿详情、回顾详情依赖 STS Token，需要通过事件订阅的
  `common.sts-token` Webhook 获取；插件不会自动创建或维护公网隧道。
- 实时模式只有文字，不包含音频；音频保存要在会后通过云录制下载。
- 逐字稿和腾讯智能纪要是腾讯会议生成的内容。知了纪要由模型生成，重要决定与待办仍需
  对照逐字稿复核。
- 会后查询一次最多 31 天；关键词只在本次查询结果内过滤。
- 插件目前没有按时间自动清理数据；可在面板逐场删除，或停用后保留。

## 开发与自检

```bash
cd plugins/tencent-meeting-minutes
npm test
node server/index.mjs --data ./dev-data --no-mcp   # 只启动本地面板，不接 MCP
```

仓库根目录另有一项宿主集成测试，覆盖预览、导入后默认停用、启用后发现 MCP 工具、
停用后服务关闭、卸载后删除副本：

```bash
npx vitest run test/tencent-meeting-minutes-plugin.test.ts
```

架构和接口对应关系见 [开发说明](../../docs/tencent-meeting-minutes-plugin.md)。
