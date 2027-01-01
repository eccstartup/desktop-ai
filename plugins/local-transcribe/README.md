# 本机转写（知了第三方插件）

这是知了的一个第三方 Agent Plugin：**用 tinyasr 在本机离线把录音文件转成逐字稿**，再由知了整理成会议纪要，
需要时导出 Markdown、纯文本、SRT 或 VTT。语音识别不需要腾讯云、OpenAI 或任何语音 API Key；首次使用会联网
下载 tinyasr 模型，之后同一语种可离线识别。

> 这个插件处理的是**已经录好的音频文件**，不负责实时录音、不提供说话人分离，也不能拨打或接听电话。
> 需要边开会边录、按说话人编号显示逐字稿时，请看仓库里的「录音纪要」插件（使用腾讯云实时语音识别）。
>
> 需要知了 0.15+、Node.js 22+，并且只支持知了当前支持的平台：macOS Apple Silicon（arm64）。

## 怎么用

1. 安装：在知了 **设置 → 能力与连接 → 能力包 → 能力安装 → 安装目录…** 选择本目录
   （`plugins/local-transcribe`），预览后确认；或者对桌面对话说“安装 `<本目录的绝对路径>` 这个插件”，
   经确认后安装。安装后默认停用，需要回设置里手动启用。
2. 先在系统里拿到录音文件（语音备忘录导出、会议软件录制、手机录音等），然后把**本机绝对路径**告诉知了，例如：

   > 把 `/Users/you/Downloads/周会.m4a` 在本机转成文字，再整理会议纪要。

3. 知了会调用 `start_transcription` 开始后台任务，用 `get_transcription_job` 轮询进度，完成后读取逐字稿、
   生成纪要并保存。第一次转写会先下载模型，可能比之后慢一些。
4. 需要字幕或文件时说“导出 SRT / 导出 Markdown”。也可以随时问“之前转写过哪些录音”。

支持 macOS 系统音频工具（`afconvert`）能够解码的音频，例如 m4a、mp3、wav、aiff、mp4 等。
格式转换失败时，可以先用「语音备忘录」或其它工具转成 m4a / wav 再试。

## 模型与首次下载

模型不随插件分发：插件安装目录有 50 MiB 上限，而 tinyasr 的中文模型解压后约 50 MB，解压后的英文模型约 37 MB。
插件在 `${PLUGIN_DATA}/models` 里按需缓存，缓存后可以断网转写。

| 文件 | 大小（下载） | 用途 |
| --- | --- | --- |
| `silero_vad.onnx.gz` | 约 1.9 MB | 语音活动检测（每次转写都需要） |
| `tinylid.bin.gz` | 约 3.9 MB | 语种自动检测（`language: auto` 时需要） |
| `zh.tzf.gz` | 约 37 MB | 中文（`zh`）模型，解压后约 50 MB |
| `en-es-it-pt.tzf.gz` | 约 32 MB | 英文、西班牙语、意大利语、葡萄牙语共用模型 |
| 其余 `.tzf.gz` | 约 29–39 MB | 其它语种分组模型，具体见 `server/models.mjs` |

模型来自 tinyasr 仓库的固定提交 `c2e03f26442ab2e4b9e14c3919a85eede2f86d84`（Apache-2.0）。
下载地址默认是：

```text
https://raw.githubusercontent.com/dkaraush/tinyasr/<commit>/models/<文件名>.gz
```

需要换镜像时，在知了 **设置 → 能力与连接 → MCP 服务器 → local-transcribe.transcribe → 编辑** 的环境变量里设置：

```text
LOCAL_TRANSCRIBE_MODEL_BASE=https://你的镜像/base/models
```

镜像目录需要包含同名 `.gz` 文件（例如 `zh.tzf.gz`），末尾不要加 `/`。这是可选的；默认地址能用就不需要设置。
不要把模型地址指向需要登录或带 Cookie 的服务——插件只做普通 HTTPS 下载。

语种用 ISO 代码：中文 `zh`、英文 `en`、粤语 `yue`、日语 `ja`、韩语 `ko`、法语 `fr`、德语 `de`… 共覆盖
70 多个语种。`language: auto` 时先用 tinylid 在全部支持的语种里检测，再下载并加载对应模型。
一次识别使用一种语言；同一段录音混说多种语言时，识别准确率可能下降。

## 工具

工具名由知了按 MCP 规则加前缀（例如 `mcp__…__start_transcription`），Skill 里按工具说明选择。

| 工具 | 作用 |
| --- | --- |
| `get_transcription_status` | 查看原生助手、已装模型、可用语种、当前任务与最近任务；只读 |
| `start_transcription` | 用音频绝对路径开始后台转写，返回 `jobId`，可选 `language` / `title` / `context` / `beam` |
| `get_transcription_job` | 轮询任务：`status`、`phase`、`progress`、`error`、`transcriptId` |
| `list_transcriptions` | 列出本机逐字稿摘要，可按关键词过滤 |
| `get_transcript` | 分页读取逐字稿段落（带时间戳）；按 `nextOffset` 翻页 |
| `get_minutes` | 分页读取这份逐字稿已保存的知了纪要 |
| `save_minutes` | 保存/替换一份逐字稿的 Markdown 纪要 |
| `export_transcript` | 导出 `md`（含纪要）、`txt`、`srt`、`vtt` 到插件数据目录并返回路径 |

长任务的设计：MCP 默认工具超时通常只有几十秒，而首次下载和长录音转写可能更久，所以 `start_transcription`
立即返回 `jobId`，真正的识别在 MCP 进程的后台子进程里进行，用 `get_transcription_job` 轮询。同一时刻只跑一个任务；
插件进程退出会让正在跑的任务标记为失败/中断，重新调用一次即可。逐字稿、列表和状态都按知了 MCP 工具的输出上限做了分页/精简，
避免长内容被宿主截断成不完整的 JSON。

## 数据、隐私与限制

- 数据都在知了分配的 `${PLUGIN_DATA}`：`models/`（模型）、`transcripts/`（逐字稿与纪要）、`jobs/`（任务状态）、
  `exports/`（导出文件）、`tmp/`（临时 WAV，任务结束即删）。逐字稿、纪要和任务文件权限为 0600。
- **识别在本机完成**，原始音频只在本机用 `afconvert` 转成 16 kHz 单声道 WAV 后交给本机的 tinyasr 助手，
  不会上传到云端。第一次转写需要联网下载模型。
- **纪要由知了里的聊天模型生成**：相关逐字稿会交给用户在知了当前配置的模型连接。因此不要笼统地告诉用户
  “所有处理都离线”；如果用户关心，分别说明“转写在本机，纪要走知了的模型”。
- tinyasr **不做说话人分离**，逐字稿没有「说话人 1/2」或真实姓名。插件不会猜说话人，也不会根据文件名编参会人。
- 不做实时录音采集、自动加入会议、电话拨打/接听，也不能替换知了内置通话的语音识别。
- 识别结果是人名、数字、专有名词可能有误的机器转写；纪要应基于原文，重要内容提醒用户核对。
- 插件不收集遥测，不需要任何 API Key 或账号。

## 原生助手与打包

tinyasr 是 Rust 库。插件把它的公开 Rust API 包装成一个独立的原生命令行助手 `bin/tinyasr-helper`（约 1 MB，
macOS arm64），由 Node MCP 服务在后台调用；模型由 Node 侧按需下载。插件源码在 `native/helper/src/main.rs`，
构建脚本会浅克隆固定提交的 tinyasr，在临时目录编译，再把二进制复制到 `bin/`。本仓库不把 tinyasr 源码或
模型放进插件目录，避免超过能力包 50 MiB 的安装上限。

需要 Rust 工具链（`cargo`）重建时，在仓库根目录执行：

```sh
sh plugins/local-transcribe/native/build-helper.sh
```

可用环境变量 `TINYASR_REPO`、`TINYASR_COMMIT`、`TINYASR_HELPER_BUILD_DIR` 覆盖仓库、提交和临时构建目录。
插件分发的二进制由上面的固定提交构建，tinyasr 的许可证（Apache-2.0）全文见 `licenses/tinyasr-LICENSE.txt`；模型也来自同一项目。Silero VAD 为 MIT。插件自身代码为 MIT，见 `LICENSE`。

## 开发与自检

```bash
cd plugins/local-transcribe
node --test test/*.test.mjs
```

单元测试覆盖模型目录、存储、导出格式和 MCP stdio 协议；不联网、不需要模型。真实音频的端到端验证见
`test/e2e.test.mjs`，需要设置 `LOCAL_TRANSCRIBE_E2E=1` 并提供一段 16 kHz 单声道 WAV 和已放好的模型；
默认跳过，避免测试时下载模型。

宿主集成测试在仓库根目录：`npx vitest run test/local-transcribe-plugin.test.ts`，覆盖安装预览、默认停用、
启用后发现 MCP 工具、停用关闭服务、卸载清理安装副本。

实现分为：

- `server/models.mjs`：语种 ↔ 模型目录、模型下载与解压；
- `server/audio.mjs`：用系统 `afconvert` 转 WAV；
- `server/helper.mjs`：调用原生助手，解析逐行 JSON；
- `server/engine.mjs`：任务队列与阶段状态；
- `server/store.mjs`：逐字稿、任务的本机存储；
- `server/export.mjs`：Markdown / 纯文本 / SRT / VTT 格式化；
- `server/index.mjs`：MCP stdio 服务与工具定义。
