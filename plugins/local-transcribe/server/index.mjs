#!/usr/bin/env node
// 知了「本机转写」能力包的 MCP stdio 服务。
// 协议：每行一个 JSON-RPC 消息；stdout 只写协议消息，日志全部走 stderr。

import fs from 'node:fs'
import path from 'node:path'
import readline from 'node:readline'
import { fileURLToPath } from 'node:url'
import { LocalTranscribeEngine, PLUGIN_VERSION } from './engine.mjs'
import { EXPORT_FORMATS, renderExport, safeFileStem } from './export.mjs'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const SERVER_NAME = 'local-transcribe'

function log(...args) {
  console.error('[local-transcribe]', ...args)
}

function parseArgs(argv) {
  const result = { data: process.env.LOCAL_TRANSCRIBE_DATA || '', helper: '', modelBase: '' }
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--data') result.data = argv[++i] || ''
    else if (argv[i] === '--helper') result.helper = argv[++i] || ''
    else if (argv[i] === '--model-base') result.modelBase = argv[++i] || ''
  }
  return result
}

function requireString(value, name) {
  if (typeof value !== 'string' || !value.trim()) throw new Error(`缺少必填参数 ${name}`)
  return value.trim()
}

function optionalString(value, name, max = 10_000) {
  if (value === undefined || value === null) return ''
  if (typeof value !== 'string') throw new Error(`参数 ${name} 必须是字符串`)
  if (value.length > max) throw new Error(`参数 ${name} 太长（最多 ${max} 个字符）`)
  return value
}

function boundedInt(value, fallback, min, max) {
  if (value === undefined || value === null) return fallback
  const number = Number(value)
  if (!Number.isFinite(number)) throw new Error('分页参数必须是数字')
  return Math.min(max, Math.max(min, Math.floor(number)))
}

const TOOL_DEFINITIONS = [
  {
    name: 'get_transcription_status',
    description:
      '查看「本机转写」插件是否就绪：原生命令行助手、已下载的 tinyasr 模型、可用语种、当前任务和最近任务。只读，不会下载模型或开始转写。',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    annotations: { readOnlyHint: true, openWorldHint: false }
  },
  {
    name: 'start_transcription',
    description:
      '开始在本机离线转写一个音频文件。立即返回 jobId，不同步等待；用 get_transcription_job 轮询到 completion。首次使用会自动联网下载 tinyasr 模型（中文约 50 MB，另有 VAD 和语种模型）到插件数据目录，之后可离线使用。支持 macOS 系统音频工具能解码的 m4a/mp3/wav/aiff/mp4 等格式。不提供说话人分离。',
    inputSchema: {
      type: 'object',
      properties: {
        audioPath: {
          type: 'string',
          description: '音频文件的绝对路径（可用 ~ 开头），例如 /Users/you/Downloads/meeting.m4a'
        },
        language: {
          type: 'string',
          description:
            '语种代码（zh、en、yue、ja、ko、fr、de、es 等），默认 auto：用 tinylid 自动检测。中文使用 zh。'
        },
        title: { type: 'string', description: '可选：标题，也是逐字稿和导出文件的标题' },
        context: {
          type: 'string',
          description: '可选：人名、产品名、术语等提示词，用来提高这些词的识别率'
        },
        beam: {
          type: 'integer',
          minimum: 1,
          maximum: 8,
          description: '可选：解码 beam 宽度，默认 4；1 最快但精度略低'
        }
      },
      required: ['audioPath'],
      additionalProperties: false
    },
    annotations: { readOnlyHint: false, openWorldHint: true }
  },
  {
    name: 'get_transcription_job',
    description:
      '查询一个转写任务的进度和结果。status 为 done 时 transcriptId 是逐字稿 id；failed 时 error 说明原因。phase 和 progress 表示当前阶段及阶段内进度。',
    inputSchema: {
      type: 'object',
      properties: { jobId: { type: 'string', description: 'start_transcription 返回的 jobId' } },
      required: ['jobId'],
      additionalProperties: false
    },
    annotations: { readOnlyHint: true, openWorldHint: false }
  },
  {
    name: 'list_transcriptions',
    description:
      '列出本机已保存的逐字稿（只有摘要：标题、时间、时长、语种、段数、是否有纪要）。可按标题、原文或纪要中的关键词过滤。',
    inputSchema: {
      type: 'object',
      properties: {
        query: { type: 'string', description: '可选关键词' },
        limit: { type: 'integer', minimum: 1, maximum: 200, description: '返回条数，默认 50' }
      },
      additionalProperties: false
    },
    annotations: { readOnlyHint: true, openWorldHint: false }
  },
  {
    name: 'get_transcript',
    description:
      '分页读取一份本机逐字稿的文本段（含时间戳）。返回 hasMore 和 nextOffset；逐字稿较长时必须按 nextOffset 翻页直到 hasMore 为 false，再写纪要。这里不返回纪要正文，用 get_minutes 读取已保存的纪要。',
    inputSchema: {
      type: 'object',
      properties: {
        id: { type: 'string', description: '逐字稿 id（以 tr- 开头）' },
        offset: { type: 'integer', minimum: 0, description: '从第几段开始，默认 0' },
        limit: { type: 'integer', minimum: 1, maximum: 200, description: '每页段数，默认 100' }
      },
      required: ['id'],
      additionalProperties: false
    },
    annotations: { readOnlyHint: true, openWorldHint: false }
  },
  {
    name: 'get_minutes',
    description:
      '分页读取一份本机逐字稿已经保存的知了纪要（Markdown）。没有纪要时 hasMinutes 为 false。',
    inputSchema: {
      type: 'object',
      properties: {
        id: { type: 'string', description: '逐字稿 id（以 tr- 开头）' },
        offset: { type: 'integer', minimum: 0, description: '从第几个字符开始，默认 0' },
        limit: { type: 'integer', minimum: 200, maximum: 4000, description: '每页字符数，默认 4000' }
      },
      required: ['id'],
      additionalProperties: false
    },
    annotations: { readOnlyHint: true, openWorldHint: false }
  },
  {
    name: 'save_minutes',
    description:
      '把知了整理的 Markdown 纪要保存到一份本机逐字稿。每次调用会替换这份逐字稿已有的纪要；逐字稿本身不变。',
    inputSchema: {
      type: 'object',
      properties: {
        id: { type: 'string', description: '逐字稿 id（以 tr- 开头）' },
        minutes: { type: 'string', description: '完整的 Markdown 纪要' }
      },
      required: ['id', 'minutes'],
      additionalProperties: false
    },
    annotations: { readOnlyHint: false, destructiveHint: true, openWorldHint: false }
  },
  {
    name: 'export_transcript',
    description:
      '把一份本机逐字稿导出到插件的本机数据目录，返回文件绝对路径。md 导出会带上已保存的知了纪要；srt / vtt 可用于字幕。',
    inputSchema: {
      type: 'object',
      properties: {
        id: { type: 'string', description: '逐字稿 id（以 tr- 开头）' },
        format: {
          type: 'string',
          enum: EXPORT_FORMATS,
          description: '导出格式：md（含纪要）、txt、srt、vtt'
        }
      },
      required: ['id', 'format'],
      additionalProperties: false
    },
    annotations: { readOnlyHint: false, openWorldHint: false }
  }
]

function result(value) {
  return {
    content: [{ type: 'text', text: typeof value === 'string' ? value : JSON.stringify(value, null, 2) }]
  }
}

function errorResult(error) {
  return {
    isError: true,
    content: [{ type: 'text', text: error instanceof Error ? error.message : String(error) }]
  }
}

function createToolHandlers(engine) {
  const { store } = engine
  return {
    async get_transcription_status() {
      return engine.status()
    },

    async start_transcription(args) {
      return engine.start({
        audioPath: requireString(args.audioPath, 'audioPath'),
        language: optionalString(args.language, 'language', 40) || 'auto',
        title: optionalString(args.title, 'title', 200),
        context: optionalString(args.context, 'context', 4000),
        beam: args.beam
      })
    },

    async get_transcription_job(args) {
      return engine.getJob(requireString(args.jobId, 'jobId'))
    },

    async list_transcriptions(args) {
      const listed = await store.listTranscripts({
        query: optionalString(args.query, 'query', 500),
        limit: boundedInt(args.limit, 50, 1, 200)
      })
      const transcripts = []
      for (const item of listed.transcripts) {
        const candidate = {
          total: listed.total,
          returned: transcripts.length + 1,
          hasMore: false,
          transcripts: [...transcripts, item]
        }
        if (JSON.stringify(candidate, null, 2).length > 5000 && transcripts.length > 0) break
        transcripts.push(item)
      }
      return {
        total: listed.total,
        returned: transcripts.length,
        hasMore: listed.total > transcripts.length,
        transcripts
      }
    },

    async get_transcript(args) {
      const id = requireString(args.id, 'id')
      const offset = boundedInt(args.offset, 0, 0, 10_000_000)
      const limit = boundedInt(args.limit, 100, 1, 200)
      const record = await store.getTranscript(id)
      const segments = Array.isArray(record.segments) ? record.segments : []
      const minutes = typeof record.minutes === 'string' ? record.minutes : ''
      const base = {
        id: record.id,
        title: record.title,
        language: record.language,
        modelLanguage: record.modelLanguage,
        sourceName: record.sourceName,
        duration: record.duration,
        createdAt: record.createdAt,
        segmentCount: segments.length,
        offset,
        limit,
        hasMinutes: Boolean(minutes.trim()),
        minutesUpdatedAt: record.minutesUpdatedAt || null,
        minutesLength: minutes.length
      }
      const build = (page) => ({
        ...base,
        segments: page,
        hasMore: offset + page.length < segments.length,
        nextOffset: offset + page.length
      })
      const page = []
      for (let index = offset; index < segments.length && index - offset < limit; index++) {
        const segment = segments[index]
        const candidate = [
          ...page,
          {
            index,
            start: segment.start,
            end: segment.end,
            text: segment.text
          }
        ]
        // 知了的 MCP 工具结果默认上限是 6000 字符，分页结果保持在安全范围内。
        if (JSON.stringify(build(candidate), null, 2).length > 5200 && page.length > 0) break
        page.push(candidate[page.length])
      }
      return build(page)
    },

    async get_minutes(args) {
      const id = requireString(args.id, 'id')
      const offset = boundedInt(args.offset, 0, 0, 10_000_000)
      const limit = boundedInt(args.limit, 4000, 200, 4000)
      const record = await store.getTranscript(id)
      const text = typeof record.minutes === 'string' ? record.minutes : ''
      const part = text.slice(offset, offset + limit)
      return {
        id: record.id,
        title: record.title,
        hasMinutes: Boolean(text.trim()),
        minutesUpdatedAt: record.minutesUpdatedAt || null,
        minutesLength: text.length,
        offset,
        limit,
        hasMore: offset + part.length < text.length,
        nextOffset: offset + part.length,
        minutes: part
      }
    },

    async save_minutes(args) {
      const id = requireString(args.id, 'id')
      if (typeof args.minutes !== 'string') throw new Error('缺少 minutes（完整的 Markdown 纪要）')
      if (args.minutes.length > 200_000) throw new Error('纪要太长（最多 20 万个字符）')
      const record = await store.saveMinutes(id, args.minutes)
      return {
        id: record.id,
        title: record.title,
        minutesUpdatedAt: record.minutesUpdatedAt,
        changed: true
      }
    },

    async export_transcript(args) {
      const id = requireString(args.id, 'id')
      const format = requireString(args.format, 'format').toLowerCase()
      const record = await store.getTranscript(id)
      const rendered = renderExport(record, format)
      const fileName = `${safeFileStem(record.title)}.${rendered.extension}`
      const file = await store.writeExport(id, fileName, rendered.content)
      return {
        id,
        format,
        path: file,
        bytes: Buffer.byteLength(rendered.content, 'utf8'),
        includesMinutes: Boolean(record.minutes && record.minutes.trim()) && format === 'md'
      }
    }
  }
}

async function main() {
  const options = parseArgs(process.argv.slice(2))
  if (!options.data) {
    log('缺少 --data <目录>（或环境变量 LOCAL_TRANSCRIBE_DATA）。请从知了的能力安装启用插件。')
    process.exit(1)
  }
  const dataDir = path.resolve(options.data)
  const helperPath = path.resolve(options.helper || path.join(HERE, '..', 'bin', 'tinyasr-helper'))
  if (!fs.existsSync(helperPath)) {
    log(`找不到本机转写助手：${helperPath}`)
  }
  const engine = new LocalTranscribeEngine({
    dataDir,
    helperPath,
    afconvert: process.env.LOCAL_TRANSCRIBE_AFCONVERT || '/usr/bin/afconvert',
    modelBase: options.modelBase || process.env.LOCAL_TRANSCRIBE_MODEL_BASE || '',
    log
  })
  await engine.init()
  const handlers = createToolHandlers(engine)

  let closed = false
  const shutdown = async (code = 0) => {
    if (closed) return
    closed = true
    try {
      await engine.shutdown()
    } catch (error) {
      log('停止时出错：', error instanceof Error ? error.message : error)
    }
    process.exit(code)
  }
  process.on('SIGINT', () => void shutdown(0))
  process.on('SIGTERM', () => void shutdown(0))

  const send = (message) => {
    process.stdout.write(`${JSON.stringify(message)}\n`)
  }

  const handleMessage = async (message) => {
    if (!message || typeof message !== 'object' || message.jsonrpc !== '2.0') return
    const hasId = Object.prototype.hasOwnProperty.call(message, 'id')
    const { id, method, params = {} } = message
    try {
      if (method === 'initialize') {
        send({
          jsonrpc: '2.0',
          id,
          result: {
            protocolVersion:
              typeof params.protocolVersion === 'string' ? params.protocolVersion : '2024-11-05',
            capabilities: { tools: { listChanged: false } },
            serverInfo: { name: SERVER_NAME, version: PLUGIN_VERSION },
            instructions:
              '本机离线语音转写。用 start_transcription 开始任务，轮询 get_transcription_job；完成后用 get_transcript 读逐字稿、save_minutes 保存知了纪要、export_transcript 导出。首次转写会联网下载模型。不提供说话人分离。'
          }
        })
        return
      }
      if (!hasId || method?.startsWith('notifications/')) return
      if (method === 'ping') {
        send({ jsonrpc: '2.0', id, result: {} })
        return
      }
      if (method === 'tools/list') {
        send({ jsonrpc: '2.0', id, result: { tools: TOOL_DEFINITIONS } })
        return
      }
      if (method === 'tools/call') {
        const name = params && typeof params.name === 'string' ? params.name : ''
        const handler = handlers[name]
        if (!handler) {
          send({ jsonrpc: '2.0', id, result: errorResult(new Error(`未知工具：${name}`)) })
          return
        }
        const args = params && params.arguments && typeof params.arguments === 'object' ? params.arguments : {}
        try {
          const value = await handler(args)
          send({ jsonrpc: '2.0', id, result: result(value) })
        } catch (error) {
          send({ jsonrpc: '2.0', id, result: errorResult(error) })
        }
        return
      }
      send({ jsonrpc: '2.0', id, error: { code: -32601, message: `Method not found: ${method}` } })
    } catch (error) {
      if (hasId) {
        send({
          jsonrpc: '2.0',
          id,
          error: { code: -32603, message: error instanceof Error ? error.message : String(error) }
        })
      }
    }
  }

  const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity })
  rl.on('line', (line) => {
    const trimmed = line.trim()
    if (!trimmed) return
    let message
    try {
      message = JSON.parse(trimmed)
    } catch {
      send({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } })
      return
    }
    void handleMessage(message)
  })
  rl.on('close', () => void shutdown(0))
  log(`started; data=${dataDir}; helper=${helperPath}`)
}

main().catch((error) => {
  log('启动失败：', error instanceof Error ? error.stack || error.message : error)
  process.exit(1)
})
