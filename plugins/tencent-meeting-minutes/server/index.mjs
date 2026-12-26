#!/usr/bin/env node
import path from 'node:path'
import { MeetingStore } from './store.mjs'
import { StsTokenStore } from './sts-token.mjs'
import { startPanelServer } from './panel-server.mjs'
import { openLocalPanel } from './browser.mjs'
import {
  createTencentApi,
  findTencentRecordings,
  downloadTencentRecording,
  importTencentRecording,
  requestTencentStsToken,
  startTencentLive,
  stopTencentLive
} from './service.mjs'
const VERSION = '0.3.0'
const SERVER_NAME = 'tencent-meeting-minutes'

function parseArgs(argv) {
  const result = { data: '', noMcp: false }
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--data') result.data = argv[++i] ?? ''
    else if (argv[i] === '--no-mcp') result.noMcp = true
  }
  return result
}

function log(...args) {
  // stdout 留给 MCP JSON-RPC，日志必须走 stderr。
  console.error('[tencent-meeting-minutes]', ...args)
}

function asText(value) {
  return typeof value === 'string' ? value : value === undefined || value === null ? '' : String(value)
}

function jsonText(value) {
  return JSON.stringify(value, null, 2)
}

function optionalPositiveInt(value, fallback, max) {
  const n = Number(value)
  if (!Number.isFinite(n) || n < 0) return fallback
  return Math.min(max, Math.floor(n))
}

function localMeeting(store, args) {
  if (typeof args.meetingId !== 'string' || !args.meetingId.trim()) {
    throw new Error('缺少 meetingId。先用 list_meetings 或 find_tencent_recordings 找到会议。')
  }
  const value = args.meetingId.trim()
  const meeting = store.resolveMeeting({ localId: value, meetingId: value })
  if (!meeting) throw new Error('本地没有这场录音。先用 list_meetings 查看已有录音或导入的会议。')
  return meeting
}

function result(value) {
  return { content: [{ type: 'text', text: typeof value === 'string' ? value : jsonText(value) }] }
}

function errorResult(error) {
  return {
    isError: true,
    content: [{ type: 'text', text: error instanceof Error ? error.message : String(error) }]
  }
}

const TOOL_DEFINITIONS = [
  {
    name: 'open_recording_panel',
    description:
      '打开或取得「录音纪要」插件的本地面板。用户在面板里点「开始录音」，浏览器授权后会采集麦克风/电脑声音并实时显示逐字稿、保存录音；按标题找历史录音、查看知了纪要也在这里。此工具不会自动开始采集音频。',
    inputSchema: {
      type: 'object',
      properties: {
        open: {
          type: 'boolean',
          description: '是否用系统默认浏览器打开面板，默认 true；只检查状态时传 false'
        },
        title: {
          type: 'string',
          description: '可选：打开面板时预先填好的录音标题'
        }
      },
      additionalProperties: false
    },
    annotations: { readOnlyHint: false, openWorldHint: false }
  },
  {
    name: 'open_meeting_panel',
    description: 'open_recording_panel 的兼容别名；打开录音纪要插件的本地面板。',
    inputSchema: {
      type: 'object',
      properties: {
        open: {
          type: 'boolean',
          description: '是否用系统默认浏览器打开面板，默认 true；只检查状态时传 false'
        }
      },
      additionalProperties: false
    },
    annotations: { readOnlyHint: false, openWorldHint: false }
  },
  {
    name: 'get_recording_status',
    description:
      '查看当前是否有本机录音正在进行、腾讯云实时语音识别是否已配置，以及最近一场录音的状态。只读；不会开始或停止录音。',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    annotations: { readOnlyHint: true }
  },
  {
    name: 'list_meetings',
    description:
      '列出已经保存在本机的录音与会议（只有摘要：标题、时间、逐字稿段数、发言人、录音状态、是否已有纪要）。可按标题、发言人、逐字稿文字过滤；腾讯会议号导入的也能按会议号过滤。',
    inputSchema: {
      type: 'object',
      properties: {
        query: { type: 'string', description: '标题、会议号、发言人、逐字稿文字关键词' },
        limit: { type: 'integer', minimum: 1, maximum: 100, description: '返回场数，默认 50' }
      },
      additionalProperties: false
    },
    annotations: { readOnlyHint: true }
  },
  {
    name: 'get_meeting',
    description:
      '读取一场本机会议的元数据、知了纪要、腾讯智能纪要（节选）和发言人列表，不返回整篇逐字稿。',
    inputSchema: {
      type: 'object',
      properties: {
        meetingId: { type: 'string', description: 'list_meetings 返回的 id，或腾讯会议 ID' }
      },
      required: ['meetingId'],
      additionalProperties: false
    },
    annotations: { readOnlyHint: true }
  },
  {
    name: 'get_meeting_transcript',
    description:
      '分页读取一场本机录音/会议的已定稿逐字稿，保留发言人和时间。默认不返回仍在识别的草稿句；需要查看实时草稿时传 includeDrafts=true。逐字稿较长时必须翻页直到 hasMore 为 false。',
    inputSchema: {
      type: 'object',
      properties: {
        meetingId: { type: 'string', description: 'list_meetings 返回的 id，或腾讯会议 ID' },
        offset: { type: 'integer', minimum: 0, description: '从第几段开始，默认 0' },
        limit: { type: 'integer', minimum: 1, maximum: 200, description: '每页段数，默认 120' },
        speaker: { type: 'string', description: '可选：只看发言人名称或 ID 包含此值的段落' },
        includeDrafts: {
          type: 'boolean',
          description: '是否包含实时识别中的草稿句，默认 false；整理纪要时一般不需要草稿'
        }
      },
      required: ['meetingId'],
      additionalProperties: false
    },
    annotations: { readOnlyHint: true }
  },
  {
    name: 'save_meeting_minutes',
    description:
      '把知了整理的 Markdown 纪要保存到一场本机录音/会议，面板里随后可以看到。每次调用会替换该会议已有的知了纪要。',
    inputSchema: {
      type: 'object',
      properties: {
        meetingId: { type: 'string', description: 'list_meetings 返回的 id，或腾讯会议 ID' },
        markdown: { type: 'string', description: '完整的最终 Markdown 纪要' }
      },
      required: ['meetingId', 'markdown'],
      additionalProperties: false
    },
    annotations: { readOnlyHint: false, destructiveHint: true }
  },
  {
    name: 'find_tencent_recordings',
    description:
      '通过腾讯会议开放平台 REST API（AK/SK 鉴权）查询录制候选。只返回候选项，不导入；用导入工具把用户确认的那一场存到本机。时间范围最多 31 天。',
    inputSchema: {
      type: 'object',
      properties: {
        query: { type: 'string', description: '会议主题或录制标题关键词，最多 50 字' },
        start: { type: 'string', description: '查询开始时间，ISO 8601；默认最近 7 天' },
        end: { type: 'string', description: '查询结束时间，ISO 8601；默认当前时间' },
        limit: { type: 'integer', minimum: 1, maximum: 30, description: '最多返回候选数，默认 15' }
      },
      additionalProperties: false
    },
    annotations: { readOnlyHint: true, openWorldHint: false }
  },
  {
    name: 'import_tencent_recording',
    description:
      '通过腾讯会议开放平台 REST API 导入一条录制的逐字稿和腾讯智能纪要。必须由用户确认录制后再调用，并把候选里的 recordFileId、meetingId、meetingRecordId、标题和时间一起带上。重复导入同一个录制文件不会重复追加文字。',
    inputSchema: {
      type: 'object',
      properties: {
        recordFileId: { type: 'string', description: 'find_tencent_recordings 返回的 recordFileId' },
        meetingId: { type: 'string', description: '腾讯会议 ID（从候选项带入，便于后续实时模式合并）' },
        meetingRecordId: { type: 'string', description: '腾讯会议回顾 ID（可选）' },
        title: { type: 'string', description: '会议标题；候选项里有就带入' },
        startedAt: { type: 'string', description: '开始时间，ISO 8601；候选项里有就带入' },
        endedAt: { type: 'string', description: '结束时间，ISO 8601；候选项里有就带入' },
        includeOfficialMinutes: {
          type: 'boolean',
          description: '是否同时读取腾讯智能纪要，默认 true'
        }
      },
      required: ['recordFileId'],
      additionalProperties: false
    },
    annotations: { readOnlyHint: false, destructiveHint: true }
  },
  {
    name: 'start_live_tencent_meeting',
    description:
      '为一场正在进行、由用户主持的腾讯会议开启逐字稿和逐字稿内容推送。会改变会议设置，必须先得到用户确认。要求企业自建应用 AK/SK 和回调 Token 已在 MCP 密钥里配置。',
    inputSchema: {
      type: 'object',
      properties: {
        meetingId: { type: 'string', description: '腾讯会议 ID，不是本机会议 id' },
        title: { type: 'string', description: '可选的显示标题' }
      },
      required: ['meetingId'],
      additionalProperties: false
    },
    annotations: { readOnlyHint: false, destructiveHint: true, openWorldHint: true }
  },
  {
    name: 'save_tencent_recording',
    description:
      '通过腾讯会议开放平台 REST API 取得临时下载地址，把一场会议的录音或视频保存到本机插件数据目录。文件可能很大，只有用户明确要求保存录音时才调用，而且要先确认会议。',
    inputSchema: {
      type: 'object',
      properties: {
        meetingId: { type: 'string', description: '本机会议 id 或腾讯会议 ID' },
        meetingRecordId: { type: 'string', description: '腾讯会议回顾 ID；本机会议已有可省略' },
        recordFileId: { type: 'string', description: '腾讯会议录制文件 ID（用于定位本机会议）' },
        media: {
          type: 'string',
          enum: ['auto', 'audio', 'video'],
          description: '保存哪一种：auto 优先录音，其次视频；默认 auto'
        }
      },
      additionalProperties: false
    },
    annotations: { readOnlyHint: false, destructiveHint: true, openWorldHint: false }
  },
  {
    name: 'refresh_tencent_sts_token',
    description:
      '请求腾讯会议生成新的企业自建应用 STS Token（6 小时有效）。它是读取逐字稿详情、查询单个回顾详情的前置条件，票据由腾讯通过 common.sts-token Webhook 回调并自动保存。只应在提示缺少 STS Token 时调用。',
    inputSchema: {
      type: 'object',
      properties: {},
      additionalProperties: false
    },
    annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: true }
  },
  {
    name: 'stop_live_tencent_meeting',
    description:
      '关闭一场腾讯会议的实时逐字稿和逐字稿推送，不删除本机已经保存的会议文字。',
    inputSchema: {
      type: 'object',
      properties: {
        meetingId: { type: 'string', description: '腾讯会议 ID' }
      },
      required: ['meetingId'],
      additionalProperties: false
    },
    annotations: { readOnlyHint: false, destructiveHint: true, openWorldHint: true }
  }
]

async function dispatch(name, args, context) {
  const { store, server, env, stsTokenStore } = context
  const api = () => createTencentApi({ env, stsTokenStore })
  switch (name) {
    case 'open_recording_panel':
    case 'open_meeting_panel': {
      const status = await server.status(false)
      const title = typeof args?.title === 'string' ? args.title.trim().slice(0, 120) : ''
      const suffix = title ? `?title=${encodeURIComponent(title)}` : ''
      if (args?.open === false) {
        return result({
          panelUrl: `${server.panelUrl()}${suffix}`,
          opened: false,
          asr: status.asr,
          recorder: status.recorder,
          api: status.api,
          sts: status.sts,
          live: status.live
        })
      }
      const panel = await server.openPanel(suffix)
      return result({
        panelUrl: panel.url,
        opened: panel.opened,
        asr: status.asr,
        recorder: status.recorder,
        api: status.api,
        sts: status.sts,
        live: status.live
      })
    }
    case 'get_recording_status': {
      const status = await server.status(true)
      const latest = store.listMeetings({ limit: 8 })
      return result({
        asr: status.asr,
        active: status.asr.active,
        recovered: status.recorder?.recovered ?? [],
        recent: latest
      })
    }
    case 'list_meetings': {
      const limit = optionalPositiveInt(args?.limit, 50, 100) || 50
      return result({
        meetings: store.listMeetings({
          query: typeof args?.query === 'string' ? args.query : '',
          limit
        })
      })
    }
    case 'get_meeting': {
      const meeting = localMeeting(store, args ?? {})
      const speakers = [
        ...new Set(meeting.lines.map((line) => line.speaker || line.speakerId).filter(Boolean))
      ]
      const official = meeting.officialMinutes?.markdown ?? ''
      return result({
        meeting: store.summary(meeting),
        speakers,
        minutes: meeting.minutes ?? null,
        officialMinutes: meeting.officialMinutes
          ? {
              markdown: official.slice(0, 8000),
              truncated: official.length > 8000,
              hasRaw: meeting.officialMinutes.raw !== undefined
            }
          : null
      })
    }
    case 'get_meeting_transcript': {
      const meeting = localMeeting(store, args ?? {})
      const page = store.transcriptPage(meeting, {
        offset: args?.offset,
        limit: args?.limit,
        speaker: args?.speaker,
        includeDrafts: args?.includeDrafts === true
      })
      return result({
        meeting: {
          id: meeting.id,
          title: meeting.title,
          ...(meeting.meetingId ? { meetingId: meeting.meetingId } : {})
        },
        ...page
      })
    }
    case 'save_meeting_minutes': {
      const meeting = localMeeting(store, args ?? {})
      const minutes = store.saveMinutes(meeting.id, asText(args?.markdown))
      return result({ ok: true, meetingId: meeting.id, savedAt: minutes.updatedAt })
    }
    case 'find_tencent_recordings':
      return result(await findTencentRecordings(api(), args ?? {}))
    case 'import_tencent_recording':
      return result(
        await importTencentRecording({ api: api(), store, stsTokenStore, args: args ?? {} })
      )
    case 'save_tencent_recording':
      return result(
        await downloadTencentRecording({ api: api(), store, stsTokenStore, args: args ?? {}, env })
      )
    case 'refresh_tencent_sts_token':
      return result(await requestTencentStsToken({ env }))
    case 'start_live_tencent_meeting':
      return result(await startTencentLive({ env, store, server, args: args ?? {} }))
    case 'stop_live_tencent_meeting':
      return result(await stopTencentLive({ env, args: args ?? {} }))
    default:
      throw new Error(`未知工具：${name}`)
  }
}

function makeMcpHandler(context) {
  return async (message) => {
    if (!message || message.jsonrpc !== '2.0' || typeof message.method !== 'string') return undefined
    if (message.id === undefined) return undefined
    const id = message.id
    if (message.method === 'initialize') {
      return {
        jsonrpc: '2.0',
        id,
        result: {
          protocolVersion: message.params?.protocolVersion || '2024-11-05',
          capabilities: { tools: { listChanged: false } },
          serverInfo: { name: SERVER_NAME, version: VERSION }
        }
      }
    }
    if (message.method === 'ping') return { jsonrpc: '2.0', id, result: {} }
    if (message.method === 'tools/list') {
      return { jsonrpc: '2.0', id, result: { tools: TOOL_DEFINITIONS } }
    }
    if (message.method === 'tools/call') {
      try {
        const value = await dispatch(message.params?.name, message.params?.arguments ?? {}, context)
        return { jsonrpc: '2.0', id, result: value }
      } catch (error) {
        return { jsonrpc: '2.0', id, result: errorResult(error) }
      }
    }
    return {
      jsonrpc: '2.0',
      id,
      error: { code: -32601, message: `Method not found: ${message.method}` }
    }
  }
}

async function main() {
  const parsed = parseArgs(process.argv.slice(2))
  const dataDir = parsed.data || process.env.PLUGIN_DATA || process.env.TMEET_DATA_DIR || ''
  if (!dataDir) {
    throw new Error('没有配置插件数据目录。请从知了的“能力安装”启用本插件，或使用 --data 指定目录。')
  }
  const store = new MeetingStore(path.resolve(dataDir))
  const stsTokenStore = new StsTokenStore(store.dataDir)
  const env = process.env
  const server = await startPanelServer({
    store,
    env,
    version: VERSION,
    stsTokenStore,
    openBrowser: openLocalPanel
  })
  log(`本地会议面板已启动，监听 127.0.0.1:${server.port}`)

  const shutdown = async () => {
    await server.close().catch(() => undefined)
    process.exit(0)
  }
  process.once('SIGTERM', () => void shutdown())
  process.once('SIGINT', () => void shutdown())

  if (parsed.noMcp) {
    console.error(`[tencent-meeting-minutes] 面板地址：${server.panelUrl()}`)
    return
  }

  const context = { store, server, env, stsTokenStore }
  const handleMessage = makeMcpHandler(context)
  let buffer = ''
  let queue = Promise.resolve()
  process.stdin.setEncoding('utf8')
  process.stdin.on('data', (chunk) => {
    buffer += chunk
    let newline
    while ((newline = buffer.indexOf('\n')) >= 0) {
      const line = buffer.slice(0, newline).trim()
      buffer = buffer.slice(newline + 1)
      if (!line) continue
      let message
      try {
        message = JSON.parse(line)
      } catch {
        log('忽略一行不是 JSON 的 stdin 输入')
        continue
      }
      // 串行处理请求，避免同一场会议的并发保存乱序；MCP 请求量本身很小。
      queue = queue.then(async () => {
        const response = await handleMessage(message)
        if (response) process.stdout.write(`${JSON.stringify(response)}\n`)
      })
    }
  })
  process.stdin.on('end', () => void shutdown())
  process.stdin.resume()
}

main().catch((error) => {
  console.error('[tencent-meeting-minutes] 启动失败：', error instanceof Error ? error.message : String(error))
  process.exit(1)
})
