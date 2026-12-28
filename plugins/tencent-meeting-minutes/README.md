# 录音纪要（知了第三方插件）

这是知了的一个第三方 Agent Plugin：**在本机录下你听得见的声音，边录边显示逐字稿，结束后由知了整理成
会议纪要**。不用先进腾讯会议，不加入会议机器人，也不要求安装腾讯会议客户端。

面板可以只录麦克风、只录电脑里播放的声音，或两者一起录。录音文件和逐字稿保存在这台电脑；实时文字使用
**腾讯云实时语音识别**（国内模型，默认带说话人分离）。参考同类工具（Granola、Meetily、Minutes）的
共同做法：先在本机采集麦克风和系统声音，实时转写，再基于逐字稿总结，而不是只做某一款会议软件的会后导入。

> 目录名和插件 id 仍叫 `tencent-meeting-minutes`，是为了让已经安装过旧版的用户原地升级；界面上显示为
> 「录音纪要」。**腾讯会议云录制导入已经降为可选项**，不配置也不影响独立录音。
>
> 需要知了 0.15+ 和 Node.js 22+（实时语音识别使用 Node 内置 WebSocket）。只监听本机回环地址，
> 不随知了安装包分发；用 Chrome / Edge 打开面板最稳妥。

## 怎么用

1. 安装：在知了 **设置 → 能力与连接 → 能力包 → 能力安装 → 安装目录…** 选择本目录
   （`plugins/tencent-meeting-minutes`），预览后确认；或者对桌面对话说“安装 `<本目录的绝对路径>` 这个插件”，
   经你确认后安装。安装后默认停用，需要回设置里手动启用。
2. 在知了对话里说“打开录音面板”。面板地址也可以由 `open_recording_panel` 工具取得。
3. 在面板里填标题（可选），勾选声源，点**开始录音**：
   - **麦克风**：浏览器会请求麦克风权限；macOS 还需要在「系统设置 → 隐私与安全性 → 麦克风」允许浏览器。
   - **电脑声音**：会打开浏览器的共享选择器。推荐用 Chrome / Edge，选择正在播放会议或视频的**标签页**
     （或浏览器/系统支持时选择屏幕、窗口），并勾选**分享音频**。只支持哪种共享方式由浏览器版本和系统决定；
     选择器里没有音频选项时，请换 Chrome / Edge 的标签页重试，或只录麦克风。Safari / Firefox 的电脑声音
     支持有限，不要把它们当作固定可用的路径。
   - 同时录麦克风和电脑声音时建议戴耳机，否则外放的会议声音会被麦克风再录一遍（回声）。
   - 录音不受会议软件限制：语音消息、视频、浏览器会议、原生 App 外放的声音，只要浏览器能作为电脑声音
     共享进来，都可以录；只录麦克风时可以直接录房间里的声音。
4. 录音过程中，面板的**实时逐字稿**会随说话滚动出现；说话人显示为「说话人 1、2…」（腾讯云话者分离的
   匿名编号，不是真实姓名）。停止要点面板里的**停止录音**。停止后可以回放、下载录音，并在「知了纪要」里看总结。
5. 回到知了对话框，说“把刚才的录音整理成会议纪要”（或带上标题）。知了会读取已定稿逐字稿，生成带结论、
   决定、待办和未决问题的 Markdown，保存回同一场录音。面板里的「知了纪要」会显示出来。

只有用户明确要“找回腾讯会议云录制”时，才需要使用下文的可选导入工具；**独立录音的启动入口是面板，不是腾讯会议**。

## 配置腾讯云实时语音识别

不配置也能录音（保存为 WAV），只是不会实时出字。要实时逐字稿，在知了
**设置 → 能力与连接 → MCP 服务器 → tencent-meeting-minutes.minutes → 编辑** 的密钥里填：

```text
tencent_asr_app_id=你的腾讯云 APPID
tencent_asr_secret_id=你的腾讯云 SecretId
tencent_asr_secret_key=你的腾讯云 SecretKey
```

三项会由知了以 `${secret:…}` 的形式展开到插件的 `TENCENT_ASR_APP_ID` / `TENCENT_ASR_SECRET_ID` /
`TENCENT_ASR_SECRET_KEY` 环境变量，不会写进插件源码或日志。需要先在腾讯云开通**语音识别**服务，并在
访问管理里创建 API 密钥。这些是**腾讯云账号**的凭据，和腾讯会议企业自建应用的凭据不是一套。保存后若面板
仍显示未配置，停用再启用一次插件。

**和 RouterPlus 的关系**：生成纪要的聊天模型连接仍由知了通过 RouterPlus 管理。这里没有把 ASR 密钥塞进
RouterPlus，是因为第三方插件只能经知了 MCP 的 `${secret:…}` 取凭据，不能调用宿主内部的 RouterPlus；
并且当前 RouterPlus 目录里没有腾讯云实时语音识别 V2 的端点和这种 `AppID + SecretId + SecretKey` 的
HMAC-SHA1 查询签名适配（目录里的腾讯条目是 TokenHub 的同步／异步语音识别）。若以后要让 RouterPlus
统一管理实时 ASR，需要先在 RouterPlus 和宿主侧增加实时 ASR 的端点、签名适配和可授权给插件的凭据引用，
这是产品层改动，不在这个第三方插件里硬接。

默认参数（可用插件 MCP 配置里的环境变量覆盖）：

| 环境变量 | 默认值 | 说明 |
| --- | --- | --- |
| `TENCENT_ASR_ENGINE` | `16k_zh_en_speaker_2.0` | 腾讯云实时语音识别 V2 的说话人分离引擎，中英混合，适合长会议 |
| `TENCENT_ASR_SPEAKER_DIARIZATION` | `1` | 开启话者分离，返回「说话人 1、2…」编号；最多 10 个发言人 |
| `TENCENT_ASR_SENTENCE_STRATEGY` | `1` | `0` 语义单句，`1` 段落模式 |

腾讯云的混元 ASR 引擎（`Hy-ASR`）目前在官方文档中标注**仅支持 5 分钟以内、仅 16 kHz 单声道 PCM、不支持
话者分离**；所以本插件默认用 V2 的 `16k_zh_en_speaker_2.0`，而不是把 `Hy-ASR` 当作长会议默认引擎。确需切换时
自己设置 `TENCENT_ASR_ENGINE` 即可，超时和断线会由面板提示，音频和已有文字会保留。

## 录音、存储与隐私

- 浏览器采集音频并重采样为 16 kHz、单声道、16 bit 小端 PCM；每 200 ms 一个分片按序号传给本机插件。
  本机插件实时把 PCM 写给腾讯云实时语音识别 WebSocket（`wss://asr.cloud.tencent.com/asr/v2/<APPID>`），
  签名在插件进程里生成，SecretKey 不会进入浏览器。
- 录音边录边写入 `${PLUGIN_DATA}/recordings/<会议 id>.wav`，因此页面/进程意外退出时已经收到的部分还在；
  下次启动会修复 WAV 头并把状态标为中断。正常停止时，浏览器再把同一段声音的压缩录音（通常是
  `audio/webm;codecs=opus`，Safari 可能是 `audio/mp4`）回传，插件用它替换 WAV 作为日常保存的录音；
  回传失败或浏览器不支持时保留 WAV。
- 逐字稿（含实时草稿）、说话人编号、状态、知了纪要在 `${PLUGIN_DATA}/meetings.json`（0600，临时文件替换）。
  草稿句用同一个 id 覆盖更新；停止后查看/整理纪要默认只用已定稿句子。
- 音频的实时识别会把 PCM 发给腾讯云；写纪要时相关逐字稿会交给知了里配置的聊天模型（由 RouterPlus 管理连接）。
  不是纯本地推理。插件不会把录音上传到腾讯会议，也不读取任何会议客户端的数据。
- 进程退出/停用插件时会收尾并把进行中的录音标为中断；连续 30 秒没有新音频分片会自动结束，避免留下
  永远“录音中”的场次。同一时刻只允许一场本机录音。
- 面板只监听 `127.0.0.1`，页面和 API 路径带每次启动随机生成的令牌；没有 CORS；电脑声音需要用户在浏览器
  共享选择器里明确授权。**开始和停止录音都要你在面板里点击**，智能体不会替你授权麦克风或点按钮。

## 可选：导入腾讯会议云录制

只有需要找回腾讯会议云端录制（逐字稿、腾讯智能纪要或下载录音）时才使用；需要另配腾讯会议**企业自建应用**的
AK/SK，不能拿腾讯云 ASR 的 SecretId/SecretKey 代替。旧版文档里的这些工具仍然保留：

- `find_tencent_recordings` → 用户确认后 `import_tencent_recording`：通过腾讯会议开放平台 REST API 读取逐字稿和
  智能纪要；`save_tencent_recording` 仅在用户明确要求时下载临时地址的音频/视频。
- 新建企业自建应用读取逐字稿详情/回顾详情可能要求 `STS-Token`：在腾讯会议开放平台订阅 `common.sts-token`，
  用公网 HTTPS 中继转发到本机 `/webhook/tencent`，再调用 `refresh_tencent_sts_token` 触发；票据保存在
  `${PLUGIN_DATA}/tencent-sts.json`（0600）。
- `start_live_tencent_meeting` / `stop_live_tencent_meeting` 是**可选的腾讯会议会中逐字稿推送**，不是本机录音
  入口：要求主持人、会议进行中、企业应用 AK/SK 和 `meeting.asr-push` 的 Webhook Token，并需要公网回调。
- 对应的 MCP 密钥名是旧的 `tmeet_aksk_app_id`、`tmeet_aksk_sdk_id`、`tmeet_aksk_secret_id`、
  `tmeet_aksk_secret_key`、`tmeet_operator_id`、`tmeet_webhook_token`、`tmeet_webhook_aes_key`。
  不需要云录制导入时完全可以不填。

这些可选能力和独立录音共用本地面板与存储；它们的 REST API、STS 和 Webhook 细节官方文档在
<https://cloud.tencent.com/document/product/1095>。本插件自己的实现都在 `server/` 里，不再有产品层文档。

## 开发与自检

```bash
cd plugins/tencent-meeting-minutes
npm test
node server/index.mjs --data ./dev-data --no-mcp   # 只启动本地面板，不接 MCP
```

宿主集成测试在仓库根目录：`npx vitest run test/tencent-meeting-minutes-plugin.test.ts`。它覆盖安装、默认停用、
启用后发现 MCP 工具、停用关闭服务、卸载清理副本。插件自身测试覆盖腾讯云 ASR 签名与 V2 句子规范化、录音
WAV/压缩回传、实时草稿到定稿、崩溃恢复、面板 API 与可选腾讯会议导入。自动化测试不会使用真实腾讯云账号；
真实联调需要你自己的腾讯云 APPID、SecretId、SecretKey，或腾讯会议企业应用凭据。
