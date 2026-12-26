# 腾讯会议纪要（知了一方第三方插件）

这个目录是一个可通过**知了设置里的「安装目录…」**单独安装的 Agent Plugin，不随知了
安装包分发。它把腾讯会议的逐字稿、发言人、腾讯智能纪要和录音带到本机，并提供自己的
会议面板；最终纪要由知了里的智能体根据逐字稿整理。

> 需要知了 0.15+ 和 Node.js 20+。插件代码没有第三方 npm 依赖，但 MCP Server 和官方
> `tmeet` CLI 都需要 Node。

## 它做什么

- **会后导入**：调用已登录的腾讯会议官方 `tmeet` CLI 搜索录制，导入逐字稿、发言人和
  腾讯智能纪要。
- **查看与整理**：打开插件自己的本地会议面板；知了读取逐字稿后生成并保存带结论、决定、
  待办、未决问题的纪要。
- **保存录音**：用户明确要求时，通过官方 CLI 取得临时下载地址，把音频或视频保存到本机。
- **会中实时文字**：配置企业自建应用后，调用腾讯会议官方接口开启本场逐字稿和推送；
  腾讯通过 Webhook 推送带发言人的文字，面板刷新显示。

插件不转写音频。逐字稿质量、说话人识别由腾讯会议提供；录音默认留在腾讯会议云端，
只有用户要求保存时才下载到本机。

## 安装

1. 在知了打开 **设置 → 能力与连接 → 能力包 → 能力安装**，点「安装目录…」，选择本目录
   （`plugins/tencent-meeting-minutes`），阅读预览并确认；或者直接对桌面对话说
   “安装 `/你的路径/plugins/tencent-meeting-minutes` 这个插件”，让它先预览、再经你确认后安装。
2. 安装后默认停用。回到同一区域点「启用」，启用后才会启动插件的 MCP Server。
3. 在知了对话里说“打开腾讯会议纪要面板”，或用下面的方式导入和整理。

知了会把目录复制到自己的受管目录，不会从源码目录直接运行。停用会关闭插件的 MCP
进程与本地服务；卸载会移除安装副本和 MCP 配置，默认保留 `${PLUGIN_DATA}` 里的会议。
智能体安装入口只接受本机目录（没有 URL 直装）；装完后启用/停用始终由你在设置里决定。

## 会后导入：只依赖官方 CLI

腾讯会议官方 CLI 支持设备码 OAuth 登录，个人、专业、商业和企业版均已开放。插件不读取
它的令牌文件，只调用已经登录的 CLI。

```bash
npm install -g @tencentcloud/tmeet
tmeet auth login
tmeet auth status
```

然后对知了说：

> 看看腾讯会议最近一周的录制，找出「产品周会」，确认后导入并整理成纪要。

知了会先列候选，确认后才导入。也可以直接说“打开腾讯会议纪要面板”，再在面板里查看
逐字稿和已经保存的纪要。

导入的会议逐字稿和腾讯智能纪要保存在插件的 `${PLUGIN_DATA}/meetings.json`。同一录制
文件重复导入只会更新同一批段落，不会重复追加。

## 会中实时文字：需要企业自建应用

实时模式需要腾讯会议**企业自建应用**（AK/SK 鉴权）以及主持人本人。官方 CLI 使用的
OAuth 登录只用于会后导入；本版实时模式不替代或读取 CLI 的 OAuth 令牌。

### 1. 在腾讯会议开放平台准备

1. 创建企业自建应用，取得 `AppId`、`SdkId`、`SecretId`、`SecretKey`。操作者的
   `operator_id` 是主持人的企业用户 ID（`operator_id_type=1`）。
2. 为应用开通实时逐字稿相关权限。开启逐字稿、逐字稿推送的接口要求操作者是该场会议的
   **主持人**，且会议正在进行。
3. 在应用的「事件订阅」里添加 `meeting.asr-push`。回调地址必须是腾讯服务器能访问的
   公网 HTTP(S) 地址，通常是 HTTPS 中继，最终转发到本机的
   `http://127.0.0.1:17653/webhook/tencent`。
4. 记下事件订阅配置里的 **Token**；如配置了 **EncodingAESKey**，也记下它。

本地 `127.0.0.1` 不能被腾讯服务器直接访问；仓库不替你创建公网隧道或云端中继。
`cloudflared`、`ngrok` 或自己的 HTTPS 中继都可以，但都要把 `/webhook/tencent` 原样
转发到本机端口。事件订阅的 URL 校验（GET `check_str`）也由插件处理。

### 2. 在知了的 MCP 设置里填密钥

安装插件后，**设置 → 能力与连接 → MCP 服务器**里会出现
`tencent-meeting-minutes.minutes`。点「编辑」，在“密钥（每行 KEY=VALUE）”里填写：

```text
tmeet_aksk_app_id=你的 AppId
tmeet_aksk_sdk_id=你的 SdkId
tmeet_aksk_secret_id=你的 SecretId
tmeet_aksk_secret_key=你的 SecretKey
tmeet_operator_id=主持人的企业用户 ID
tmeet_webhook_token=腾讯会议事件订阅里的 Token
tmeet_webhook_aes_key=EncodingAESKey（如已配置）
```

不要填在 `plugin.json`、`SKILL.md` 或仓库里的任何文件中。插件的 `mcp.json` 已经在
环境变量里用 `${secret:tmeet_...}` 占位，安装与预览不会读取或连接任何外部服务。
缺少某个密钥时，工具会直接告诉你缺哪一项。

`TMEET_INSTANCE_ID` 在 `mcp.json` 里默认是 `2`（Mac）；如果主持人用 PC 开启会议，
在 MCP 编辑界面的环境变量里把它改成 `1`（PC）；Web 是 `5`、iOS 是 `4`，其它值见腾讯
会议官方接口文档。`TMEET_PANEL_PORT` 默认 `17653`，用隧道时建议保持固定；端口被占用
会退回随机本地端口，这时需要同步修改隧道目标。

官方文档：

- [企业自建应用鉴权（AK/SK）](https://cloud.tencent.com/document/product/1095/42413)
- [开启或关闭逐字稿](https://cloud.tencent.com/document/product/1095/106034)
- [开启或关闭会中逐字稿推送](https://cloud.tencent.com/document/product/1095/107522)
- [会中逐字稿推送（meeting.asr-push）](https://cloud.tencent.com/document/product/1095/107523)
- [事件加解密](https://cloud.tencent.com/document/product/1095/54658)
- [签名校验](https://cloud.tencent.com/document/product/1095/51612)
- [回调服务要求](https://cloud.tencent.com/document/product/1095/51608)

### 3. 开启一场实时会议

在腾讯会议里进入会议后，对知了说：

> 给腾讯会议号 `123456789` 开启实时纪要。

这是会修改会议设置的操作，智能体会先确认会议号。工具会调用
`PUT /v1/real-control/meetings/{meeting_id}/asr` 开启逐字稿，并调用
`POST /v1/asr/push-status` 开启逐字稿内容推送，然后给出本地面板地址。

要停止时说“关闭会议号 `123456789` 的实时纪要”。停止操作只关闭本场逐字稿和推送，
不会删除本机已经保存的文字，也不会删除云端录制。腾讯会议实时推送的事件里只有文字，
没有音频；需要录音时请同时开启云录制。

### 没有实时模式时

会后导入不需要这些企业应用配置。如果只是想在会议结束后整理纪要，直接使用
「会后导入」即可。

## 保存录音

对知了说“把这场会议的录音保存下来”，并确认是哪一场。插件会调用：

```bash
tmeet record access --action address --meeting-record-id <回顾 ID>
```

然后在本次请求内下载腾讯返回的临时地址到
`${PLUGIN_DATA}/recordings/`。默认优先音频，其次视频；不会自动下载。默认单文件上限
2 GiB，可以调大 MCP 环境变量 `TMEET_MAX_DOWNLOAD_BYTES`，或改用腾讯会议客户端保存。
文件存下来后，删除本机这场会议会同时删除对应的本地录音。

## 面板与文字显示

插件不向知了的设置页注入 HTML，也不往知了主进程注册界面。它通过自己的 MCP 进程启动
一个仅监听 `127.0.0.1` 的面板：

- 访问路径每次启动随机生成，不把会议数据暴露给其它网站；
- 展示逐字稿（发言人、时间）、知了纪要、腾讯智能纪要；
- 实时文字到达后约 2 秒刷新；
- 可以删除本机的这一场会议，删除会同时移除逐字稿、纪要和已保存的录音。

在知了里说“打开腾讯会议纪要面板”即可取得地址并让系统默认浏览器打开。插件停用后，
MCP 进程关闭，面板 API 也会随之消失。`scripts/package.sh` 显式检查打包后的
`app.asar` 不包含 `plugins/`。

## 数据位置与隐私

- `${PLUGIN_DATA}/meetings.json`：会议元数据、逐字稿、腾讯智能纪要、知了纪要；
  `0600` 权限、临时文件替换写入。
- `${PLUGIN_DATA}/recordings/`：只有用户要求保存录音时才存在。
- 知了生成纪要时会把相关逐字稿交给你在知了里配置的模型；这是把内容交给模型处理，
  不是纯本地推理。
- 只把腾讯会议登录交给官方 CLI 管理；本插件不读取其凭据，也不保存登录令牌。
- 面板 Token 只出现在本地地址中；Webhook 必须通过腾讯会议签名校验，配置了
  EncodingAESKey 时还要能通过 AES-256-CBC 解密。

插件进程仍以当前用户权限运行，不是系统级沙箱。只安装你信任的第三方插件。

## 当前限制

- 实时模式只实现了企业自建应用 AK/SK；没有实现第三方 OAuth 应用的实时逐字稿流程。
- 实时推送依赖腾讯的公网回调，插件不会自动创建或维护隧道。
- 实时模式只有文字，不包含音频；音频保存要在会后通过云录制下载。
- 逐字稿和腾讯智能纪要是腾讯会议生成的内容。知了纪要由模型生成，重要决定与待办仍需
  对照逐字稿复核。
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
