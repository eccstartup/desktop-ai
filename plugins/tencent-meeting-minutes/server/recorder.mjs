import fs from 'node:fs'
import path from 'node:path'
import { TencentRealtimeAsr, readTencentAsrConfig } from './tencent-asr.mjs'

const SAMPLE_RATE = 16_000
const CHANNELS = 1
const BYTES_PER_SAMPLE = 2
const BYTE_RATE = SAMPLE_RATE * CHANNELS * BYTES_PER_SAMPLE
const WAV_HEADER_BYTES = 44
const INACTIVITY_TIMEOUT_MS = 30_000
const MAX_AUDIO_UPLOAD_BYTES = 2 * 1024 * 1024 * 1024

function httpError(status, message) {
  const error = new Error(message)
  error.status = status
  return error
}

function safeFileStem(value) {
  return String(value ?? 'recording').replace(/[^A-Za-z0-9._-]/g, '_').slice(0, 120) || 'recording'
}

function wavHeader(dataBytes = 0) {
  const size = Math.min(0xffffffff, dataBytes)
  const header = Buffer.alloc(WAV_HEADER_BYTES)
  header.write('RIFF', 0, 'ascii')
  header.writeUInt32LE(Math.min(0xffffffff, size + 36), 4)
  header.write('WAVE', 8, 'ascii')
  header.write('fmt ', 12, 'ascii')
  header.writeUInt32LE(16, 16)
  header.writeUInt16LE(1, 20)
  header.writeUInt16LE(CHANNELS, 22)
  header.writeUInt32LE(SAMPLE_RATE, 24)
  header.writeUInt32LE(BYTE_RATE, 28)
  header.writeUInt16LE(CHANNELS * BYTES_PER_SAMPLE, 32)
  header.writeUInt16LE(16, 34)
  header.write('data', 36, 'ascii')
  header.writeUInt32LE(size, 40)
  return header
}

export function wavDurationMs(dataBytes) {
  return Math.max(0, Math.round((Number(dataBytes || 0) / BYTE_RATE) * 1000))
}

export function repairWavFile(filePath) {
  if (!filePath || !fs.existsSync(filePath)) return { bytes: 0, dataBytes: 0, durationMs: 0 }
  const stat = fs.statSync(filePath)
  if (stat.size < WAV_HEADER_BYTES) return { bytes: stat.size, dataBytes: 0, durationMs: 0 }
  const dataBytes = stat.size - WAV_HEADER_BYTES
  const header = wavHeader(dataBytes)
  const fd = fs.openSync(filePath, 'r+')
  try {
    fs.writeSync(fd, header, 0, WAV_HEADER_BYTES, 0)
  } finally {
    fs.closeSync(fd)
  }
  return { bytes: stat.size, dataBytes, durationMs: wavDurationMs(dataBytes) }
}

class WavFileWriter {
  constructor(filePath) {
    this.filePath = filePath
    fs.mkdirSync(path.dirname(filePath), { recursive: true, mode: 0o700 })
    this.fd = fs.openSync(filePath, 'w', 0o600)
    fs.writeSync(this.fd, wavHeader(0), 0, WAV_HEADER_BYTES, 0)
    this.dataBytes = 0
    this.closed = false
  }

  append(chunk) {
    if (this.closed) throw new Error('录音文件已经关闭')
    if (!chunk?.length) return
    fs.writeSync(this.fd, chunk, 0, chunk.length, WAV_HEADER_BYTES + this.dataBytes)
    this.dataBytes += chunk.length
  }

  close() {
    if (this.closed) return this.dataBytes
    this.closed = true
    try {
      fs.writeSync(this.fd, wavHeader(this.dataBytes), 0, WAV_HEADER_BYTES, 0)
    } finally {
      fs.closeSync(this.fd)
    }
    return this.dataBytes
  }
}

function compressedAudioType(contentType) {
  const base = String(contentType || '').split(';')[0].trim().toLowerCase()
  const types = {
    'audio/webm': { extension: 'webm', mimeType: 'audio/webm' },
    'audio/ogg': { extension: 'ogg', mimeType: 'audio/ogg' },
    'audio/mp4': { extension: 'm4a', mimeType: 'audio/mp4' },
    'audio/x-m4a': { extension: 'm4a', mimeType: 'audio/mp4' },
    'audio/mpeg': { extension: 'mp3', mimeType: 'audio/mpeg' },
    'audio/wav': { extension: 'wav', mimeType: 'audio/wav' },
    'audio/x-wav': { extension: 'wav', mimeType: 'audio/wav' }
  }
  return types[base]
}

export function audioMimeType(filePath) {
  const ext = path.extname(String(filePath || '')).toLowerCase()
  return (
    {
      '.wav': 'audio/wav',
      '.webm': 'audio/webm',
      '.ogg': 'audio/ogg',
      '.m4a': 'audio/mp4',
      '.mp3': 'audio/mpeg',
      '.mp4': 'video/mp4',
      '.mov': 'video/quicktime'
    }[ext] || 'application/octet-stream'
  )
}

function assertInsideRecordings(dataDir, target) {
  const recordingsRoot = path.resolve(dataDir, 'recordings')
  const resolved = path.resolve(target)
  const relative = path.relative(recordingsRoot, resolved)
  if (!relative || relative.startsWith('..') || path.isAbsolute(relative)) {
    throw new Error('录音文件不在插件数据目录内')
  }
  return resolved
}

/**
 * 本机录音的生命周期管理：写入 WAV、转发 PCM 给实时 ASR、收尾并保存状态。
 * 浏览器面板只负责采集和上报 200ms 的 PCM；音频文件和逐字稿由这里落盘。
 */
export class LocalRecorderManager {
  constructor({
    store,
    env = process.env,
    WebSocketImpl = globalThis.WebSocket,
    newAsr = (options) => new TencentRealtimeAsr(options),
    now = () => Date.now()
  }) {
    this.store = store
    this.env = env
    this.WebSocketImpl = WebSocketImpl
    this.newAsr = newAsr
    this.now = now
    this.sessions = new Map()
    this.recovered = store.recoverInterruptedRecordings()
  }

  active() {
    return [...this.sessions.values()].map((session) => ({
      meetingId: session.meetingId,
      title: session.title,
      startedAt: session.startedAt,
      bytes: session.bytes,
      chunks: session.nextSeq - 1,
      lastChunkAt: session.lastChunkAt,
      asrState: session.asrState
    }))
  }

  async start({ title, startedAt = this.now() } = {}) {
    if (this.sessions.size) {
      throw httpError(409, '已经有一场录音正在进行，请先停止它。')
    }
    const meeting = this.store.createLocalRecording({ title, startedAt })
    const recordingsDir = path.join(this.store.dataDir, 'recordings')
    fs.mkdirSync(recordingsDir, { recursive: true, mode: 0o700 })
    const wavPath = path.join(recordingsDir, `${safeFileStem(meeting.id)}.wav`)
    const writer = new WavFileWriter(wavPath)
    this.store.patchMeeting(meeting.id, {
      recording: {
        localPath: wavPath,
        fileName: path.basename(wavPath),
        bytes: WAV_HEADER_BYTES,
        kind: 'audio',
        format: 'wav',
        mimeType: 'audio/wav',
        sampleRate: SAMPLE_RATE,
        channels: CHANNELS,
        durationMs: 0,
        inProgress: true,
        createdAt: startedAt
      }
    })
    const session = {
      meetingId: meeting.id,
      title: meeting.title,
      startedAt,
      writer,
      wavPath,
      bytes: WAV_HEADER_BYTES,
      nextSeq: 1,
      lastChunkAt: startedAt,
      asr: undefined,
      asrState: 'idle',
      asrError: '',
      persistTimer: undefined,
      inactivityTimer: undefined,
      stopping: undefined
    }
    this.sessions.set(meeting.id, session)
    const asrConfig = readTencentAsrConfig(this.env)
    if (!asrConfig.configured) {
      session.asrState = 'unconfigured'
      this.store.patchMeeting(meeting.id, {
        transcription: {
          provider: 'tencent-cloud-asr',
          state: 'unconfigured',
          engine: asrConfig.config.engine,
          missing: asrConfig.missing,
          updatedAt: this.now()
        }
      })
    } else {
      const asr = this.newAsr({
        config: asrConfig.config,
        WebSocketImpl: this.WebSocketImpl,
        onState: (state, detail) => this._onAsrState(session, state, detail),
        onSentences: (lines) => this._onAsrSentences(session, lines)
      })
      session.asr = asr
      this.store.patchMeeting(meeting.id, {
        transcription: {
          provider: 'tencent-cloud-asr',
          state: 'connecting',
          engine: asrConfig.config.engine,
          updatedAt: this.now()
        }
      })
      try {
        await asr.connect()
      } catch (error) {
        // 录音本身不依赖识别服务。识别失败时保留音频，并把具体错误显示在面板。
        session.asrError = error instanceof Error ? error.message : String(error)
        session.asrState = 'error'
      }
    }
    this._armInactivityTimer(session)
    return {
      meeting: this.store.getMeeting(meeting.id),
      asr: {
        configured: asrConfig.configured,
        missing: asrConfig.missing,
        engine: asrConfig.config.engine,
        state: session.asrState,
        ...(session.asrError ? { error: session.asrError } : {})
      }
    }
  }

  _onAsrState(session, state, detail) {
    session.asrState = state
    if (detail?.message) session.asrError = detail.message
    if (!this.sessions.has(session.meetingId)) return
    try {
      this.store.patchMeeting(session.meetingId, {
        transcription: {
          provider: 'tencent-cloud-asr',
          state,
          ...(detail?.message ? { error: detail.message } : {}),
          updatedAt: this.now()
        }
      })
    } catch {
      // 录音收尾期间会议可能已经被用户删除；不能因此打断正在写文件的流程。
    }
  }

  _onAsrSentences(session, lines) {
    if (!this.sessions.has(session.meetingId)) return
    try {
      this.store.upsertMeeting({ id: session.meetingId }, lines, {}, { persist: false })
      if (!session.persistTimer) {
        session.persistTimer = setTimeout(() => {
          session.persistTimer = undefined
          try {
            this.store.persist()
          } catch {
            // 下一次落盘还会重试；不要因为临时写盘失败丢掉当前内存里的文字。
          }
        }, 500)
        session.persistTimer.unref?.()
      }
      if (lines.some((line) => line.final === true)) {
        clearTimeout(session.persistTimer)
        session.persistTimer = undefined
        this.store.persist()
      }
    } catch {
      // 见上：用户删除当前会议后，迟到的 ASR 消息不应造成未捕获异常。
    }
  }

  _flushPersist(session) {
    if (session.persistTimer) {
      clearTimeout(session.persistTimer)
      session.persistTimer = undefined
    }
    try {
      this.store.persist()
    } catch {
      // 收尾仍以音频落盘为主。
    }
  }

  _armInactivityTimer(session) {
    if (session.inactivityTimer) clearTimeout(session.inactivityTimer)
    session.inactivityTimer = setTimeout(() => {
      if (!this.sessions.has(session.meetingId)) return
      void this.stop(session.meetingId, {
        state: 'interrupted',
        reason: '长时间没有收到音频数据',
        asrFinishTimeoutMs: 1500
      }).catch(() => undefined)
    }, INACTIVITY_TIMEOUT_MS)
    session.inactivityTimer.unref?.()
  }

  append(meetingId, seq, chunk) {
    const session = this.sessions.get(meetingId)
    if (!session) throw httpError(404, '这场录音不在进行中')
    const number = Number(seq)
    if (!Number.isInteger(number) || number < 1) throw httpError(400, '音频分片的 seq 不合法')
    if (number < session.nextSeq) {
      return { ok: true, duplicate: true, seq: number, bytes: session.bytes }
    }
    if (number !== session.nextSeq) {
      throw httpError(409, `音频分片乱序：期望 ${session.nextSeq}，收到 ${number}`)
    }
    const bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
    if (!bytes.length) throw httpError(400, '音频分片不能为空')
    if (bytes.length > 64 * 1024) throw httpError(413, '单个音频分片过大')
    session.writer.append(bytes)
    session.bytes += bytes.length
    session.nextSeq += 1
    session.lastChunkAt = this.now()
    this._armInactivityTimer(session)
    if (session.asr) session.asr.write(bytes)
    return { ok: true, seq: number, bytes: session.bytes }
  }

  async stop(
    meetingId,
    { state = 'completed', reason = '', asrFinishTimeoutMs = undefined } = {}
  ) {
    const session = this.sessions.get(meetingId)
    if (!session) {
      const existing = this.store.getMeeting(meetingId)
      if (existing && ['completed', 'interrupted'].includes(existing.audioCapture?.state)) return existing
      throw httpError(404, '这场录音不在进行中')
    }
    if (session.stopping) return session.stopping
    session.stopping = (async () => {
      if (session.inactivityTimer) clearTimeout(session.inactivityTimer)
      let asrResult = { complete: false }
      if (session.asr) {
        asrResult = await session.asr.finish(asrFinishTimeoutMs)
      }
      this._flushPersist(session)
      const dataBytes = session.writer.close()
      const bytes = WAV_HEADER_BYTES + dataBytes
      const endedAt = this.now()
      const transcription =
        session.asrState === 'unconfigured'
          ? { state: 'unconfigured' }
          : session.asrError || asrResult?.error
            ? {
                state: 'error',
                error:
                  session.asrError ||
                  asrResult?.error?.message ||
                  '实时语音识别没有正常结束'
              }
            : asrResult?.timedOut
              ? {
                  state: 'ended',
                  warning: '等待最终识别结果超时，已经收到的文字已保存'
                }
              : { state: 'ended' }
      this.store.patchMeeting(meetingId, {
        endedAt,
        recording: {
          localPath: session.wavPath,
          fileName: path.basename(session.wavPath),
          bytes,
          kind: 'audio',
          format: 'wav',
          mimeType: 'audio/wav',
          sampleRate: SAMPLE_RATE,
          channels: CHANNELS,
          durationMs: wavDurationMs(dataBytes),
          inProgress: false
        },
        audioCapture: {
          state,
          endedAt,
          ...(reason ? { reason } : {})
        },
        transcription: {
          provider: 'tencent-cloud-asr',
          ...transcription,
          updatedAt: endedAt
        }
      })
      this.sessions.delete(meetingId)
      return this.store.getMeeting(meetingId)
    })().catch((error) => {
      this.sessions.delete(meetingId)
      try {
        session.writer.close()
      } catch {
        // ignore
      }
      throw error
    })
    return session.stopping
  }

  async closeAll() {
    await Promise.all(
      [...this.sessions.keys()].map((meetingId) =>
        this.stop(meetingId, {
          state: 'interrupted',
          reason: '插件停止或应用退出，录音提前结束',
          asrFinishTimeoutMs: 1000
        }).catch(() => undefined)
      )
    )
  }

  /**
   * 浏览器在停止录音后会把压缩好的音频（通常是 WebM/Opus）回传；保存成功后用它替掉
   * 为防丢音而实时写入的 WAV。压缩音频回传失败时 WAV 仍然能播放，不影响逐字稿。
   */
  async saveCompressedAudio(meetingId, stream, contentType) {
    const meeting = this.store.getMeeting(meetingId)
    if (!meeting) throw httpError(404, '本地没有这场录音')
    if (this.sessions.has(meetingId)) throw httpError(409, '请先停止录音，再上传压缩音频')
    const kind = compressedAudioType(contentType)
    if (!kind) throw httpError(415, '浏览器回传的录音格式不受支持')
    const maxBytes = Number(this.env.TMEET_MAX_AUDIO_BYTES) || MAX_AUDIO_UPLOAD_BYTES
    const target = assertInsideRecordings(
      this.store.dataDir,
      path.join(this.store.dataDir, 'recordings', `${safeFileStem(meetingId)}-audio.${kind.extension}`)
    )
    const part = `${target}.${process.pid}.part`
    fs.mkdirSync(path.dirname(target), { recursive: true, mode: 0o700 })
    const fd = fs.openSync(part, 'w', 0o600)
    let bytes = 0
    try {
      for await (const incoming of stream) {
        const chunk = Buffer.isBuffer(incoming) ? incoming : Buffer.from(incoming)
        bytes += chunk.length
        if (bytes > maxBytes) throw httpError(413, '压缩音频超过大小上限')
        fs.writeSync(fd, chunk)
      }
    } catch (error) {
      try {
        fs.closeSync(fd)
      } catch {
        // ignore
      }
      fs.rmSync(part, { force: true })
      throw error
    }
    fs.closeSync(fd)
    if (!bytes) {
      fs.rmSync(part, { force: true })
      throw httpError(400, '压缩音频是空文件')
    }
    fs.renameSync(part, target)
    const previous = meeting.recording?.localPath
    this.store.patchMeeting(meetingId, {
      recording: {
        ...meeting.recording,
        localPath: target,
        fileName: path.basename(target),
        bytes,
        mimeType: kind.mimeType,
        format: kind.extension,
        kind: 'audio',
        inProgress: false,
        updatedAt: this.now()
      }
    })
    if (previous && previous !== target) {
      try {
        assertInsideRecordings(this.store.dataDir, previous)
        fs.rmSync(previous, { force: true })
      } catch {
        // 旧 WAV 清理失败不影响新音频和逐字稿。
      }
    }
    return { bytes, localPath: target, mimeType: kind.mimeType }
  }
}

export { SAMPLE_RATE, CHANNELS }
