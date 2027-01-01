// 本机转写引擎：模型准备、音频转换、语种检测、后台转写任务与逐字稿落盘。

import { execFileSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import path from 'node:path'
import os from 'node:os'
import { assertAudioFile, convertToWav, resolveAudioPath } from './audio.mjs'
import { TinyasrHelper } from './helper.mjs'
import {
  LID_FILE,
  SUPPORTED_LANGUAGES,
  VAD_FILE,
  ModelStore,
  modelFileForLanguage,
  normalizeLanguage
} from './models.mjs'
import { TranscriptStore } from './store.mjs'

export const PLUGIN_VERSION = '0.1.0'

function detectThreads() {
  let cores = 0
  try {
    const output = execFileSync('/usr/sbin/sysctl', ['-n', 'hw.perflevel0.physicalcpu'], {
      encoding: 'utf8',
      timeout: 2000
    }).trim()
    cores = Number(output) || 0
  } catch {
    cores = 0
  }
  if (!cores) cores = typeof os.availableParallelism === 'function' ? os.availableParallelism() : os.cpus().length
  return Math.max(1, Math.min(4, cores || 1))
}

function percent(fraction) {
  return `${Math.round(Math.max(0, Math.min(1, fraction)) * 100)}%`
}

function cleanText(value, max) {
  return String(value ?? '')
    .replace(/\u0000/g, '')
    .trim()
    .slice(0, max)
}

export function publicJobSummary(job) {
  return {
    id: job.id,
    status: job.status,
    phase: job.phase,
    title: job.title,
    transcriptId: job.transcriptId ?? null,
    error: job.error ?? null,
    updatedAt: job.updatedAt
  }
}

export function publicJob(job) {
  return {
    id: job.id,
    status: job.status,
    phase: job.phase,
    progress: job.progress,
    detail: job.detail,
    title: job.title,
    sourceName: job.sourceName,
    duration: job.duration ?? null,
    language: job.language ?? null,
    requestedLanguage: job.requestedLanguage,
    languageProbability: job.languageProbability ?? null,
    segmentCount: job.segmentCount ?? null,
    transcriptId: job.transcriptId ?? null,
    error: job.error ?? null,
    createdAt: job.createdAt,
    updatedAt: job.updatedAt
  }
}

export class LocalTranscribeEngine {
  constructor({ dataDir, helperPath, afconvert, modelBase, log = () => {} }) {
    this.dataDir = dataDir
    this.helperPath = helperPath
    this.afconvert = afconvert || '/usr/bin/afconvert'
    this.log = log
    this.store = new TranscriptStore(dataDir, { log })
    this.models = new ModelStore({ dir: path.join(dataDir, 'models'), baseUrl: modelBase, log })
    this.helper = new TinyasrHelper(helperPath, { log })
    this.threads = detectThreads()
    this.activeJobId = null
    this.activeProcess = null
    this.shuttingDown = false
  }

  async init() {
    await this.store.init()
    await this.models.cleanupPartials()
    await this.store.recoverInterruptedJobs()
  }

  async status() {
    let api = null
    let helperError = null
    try {
      api = await this.helper.version()
    } catch (error) {
      helperError = error instanceof Error ? error.message : String(error)
    }
    const models = await this.models.status()
    let activeJob = null
    if (this.activeJobId) {
      try {
        activeJob = publicJob(await this.store.getJob(this.activeJobId))
      } catch {
        activeJob = null
      }
    }
    const recentJobs = (await this.store.listJobs(5)).map(publicJobSummary)
    return {
      plugin: { name: 'local-transcribe', version: PLUGIN_VERSION, platform: process.platform, arch: process.arch },
      helper: {
        path: this.helperPath,
        ready: api !== null,
        api,
        error: helperError
      },
      models,
      supportedLanguages: SUPPORTED_LANGUAGES,
      supportedLanguageCount: SUPPORTED_LANGUAGES.length,
      threads: this.threads,
      activeJob,
      recentJobs
    }
  }

  async start({ audioPath, language, title, context, beam }) {
    if (this.shuttingDown) throw new Error('插件正在停用，不能再开始新的转写。')
    if (this.activeJobId) {
      throw new Error(
        `已有一个转写任务正在进行（${this.activeJobId}）。先用 get_transcription_job 等它完成，再开始下一个。`
      )
    }
    if (process.platform !== 'darwin' || process.arch !== 'arm64') {
      throw new Error('当前平台不支持：本机转写助手目前只为 macOS Apple Silicon（arm64）构建。')
    }
    try {
      await this.helper.version()
    } catch (error) {
      throw new Error(
        `本机转写助手不可用：${error instanceof Error ? error.message : String(error)}。` +
          '请重新安装插件；如果仍然失败，检查插件目录 bin/tinyasr-helper 是否存在并且可执行。'
      )
    }
    const resolved = resolveAudioPath(audioPath)
    await assertAudioFile(resolved)

    const requestedLanguage = normalizeLanguage(language)
    if (requestedLanguage !== 'auto') {
      try {
        modelFileForLanguage(requestedLanguage)
      } catch (error) {
        throw new Error(
          error instanceof Error ? error.message : '不支持的语种参数。'
        )
      }
    }
    let beamValue = 0
    if (beam !== undefined && beam !== null && beam !== '') {
      const value = Number(beam)
      if (!Number.isInteger(value) || value < 1 || value > 8) {
        throw new Error('beam 必须是 1–8 的整数；不传时使用默认值 4')
      }
      beamValue = value
    }
    const fallbackTitle = path.basename(resolved, path.extname(resolved)) || '未命名录音'
    const cleanTitle = cleanText(title, 200) || fallbackTitle
    const description = cleanText(context, 4000)
    const now = new Date().toISOString()
    const job = {
      id: `job-${randomUUID()}`,
      status: 'queued',
      phase: 'queued',
      progress: 0,
      detail: '等待开始',
      audioPath: resolved,
      sourceName: path.basename(resolved),
      title: cleanTitle,
      requestedLanguage,
      description,
      beam: beamValue,
      language: null,
      languageProbability: null,
      duration: null,
      segmentCount: null,
      transcriptId: null,
      error: null,
      createdAt: now,
      updatedAt: now
    }
    await this.store.saveJob(job)
    this.activeJobId = job.id
    setImmediate(() => {
      void this.runJob(job)
    })
    return publicJob(job)
  }

  async getJob(jobId) {
    return publicJob(await this.store.getJob(jobId))
  }

  async update(job, patch) {
    Object.assign(job, patch)
    job.updatedAt = new Date().toISOString()
    await this.store.saveJob(job)
  }

  /** 进度回调里的保存不阻塞识别；写盘失败只记日志，不让 Node 出现未处理的 rejection。 */
  updateInBackground(job, patch) {
    this.update(job, patch).catch((error) => {
      this.log(`保存任务 ${job.id} 进度失败：${error instanceof Error ? error.message : error}`)
    })
  }

  async runJob(job) {
    const wavPath = path.join(this.store.tmpDir, `${job.id}.wav`)
    let children = []
    try {
      const auto = job.requestedLanguage === 'auto'
      await this.update(job, {
        status: 'running',
        phase: 'preparing',
        progress: 0,
        detail: auto ? '准备 VAD 与语种识别模型' : '准备 VAD 模型'
      })
      await this.models.ensureBase({ withLid: auto }, (file, fraction) => {
        this.updateInBackground(job, {
          phase: 'downloading',
          progress: fraction,
          detail: `下载 ${file} ${percent(fraction)}`
        })
      })
      await this.update(job, { phase: 'converting', progress: 0, detail: '转换音频格式（16 kHz 单声道）' })
      await convertToWav(job.audioPath, wavPath, {
        afconvert: this.afconvert,
        onSpawn: (child) => {
          this.activeProcess = child
          children.push(child)
        }
      })

      let language = job.requestedLanguage
      let probability = null
      if (auto) {
        await this.update(job, { phase: 'detecting', progress: 0, detail: '检测语种' })
        const detected = await this.helper.detect({
          vadPath: this.models.path(VAD_FILE),
          lidPath: this.models.path(LID_FILE),
          wavPath,
          candidates: SUPPORTED_LANGUAGES,
          threads: this.threads
        })
        if (!detected.speech || !detected.language) {
          throw new Error('没有在这段音频里检测到语音。请确认录音不是静音，或者明确指定 language。')
        }
        language = normalizeLanguage(detected.language)
        probability = detected.probability
        if (!SUPPORTED_LANGUAGES.includes(language)) {
          throw new Error(`检测到暂不支持的语种「${detected.language}」。可以尝试明确指定 language。`)
        }
      }

      const modelFile = modelFileForLanguage(language)
      if (!(await this.models.isInstalled(modelFile))) {
        await this.update(job, { phase: 'downloading', progress: 0, detail: `下载 ${modelFile}` })
        await this.models.ensure(modelFile, (fraction) => {
          this.updateInBackground(job, {
            phase: 'downloading',
            progress: fraction,
            detail: `下载 ${modelFile} ${percent(fraction)}`
          })
        })
      }

      await this.update(job, {
        phase: 'transcribing',
        progress: 0,
        language,
        languageProbability: probability,
        detail: '本机识别中'
      })

      const segments = []
      const done = await this.helper.transcribe({
        modelPath: this.models.path(modelFile),
        vadPath: this.models.path(VAD_FILE),
        wavPath,
        language,
        threads: this.threads,
        beam: job.beam,
        title: job.title,
        description: job.description,
        onSpawn: (child) => {
          this.activeProcess = child
          children.push(child)
        },
        onEvent: (event) => {
          if (event.type === 'segments') {
            for (const segment of event.segments) {
              const text = String(segment.text ?? '').trim()
              if (!text) continue
              segments.push({
                text,
                start: Math.max(0, Number(segment.start) || 0),
                end: Math.max(0, Number(segment.end) || 0)
              })
            }
            return
          }
          if (event.type === 'progress' && !this.shuttingDown) {
            this.updateInBackground(job, {
              phase: 'transcribing',
              progress: Math.max(0, Math.min(1, event.progress)),
              detail: `本机识别中：已到 ${Math.round(event.position)} 秒 / ${Math.round(event.duration)} 秒`
            })
          }
        }
      })

      const transcriptId = `tr-${randomUUID()}`
      const now = new Date().toISOString()
      const record = {
        id: transcriptId,
        title: job.title,
        sourcePath: job.audioPath,
        sourceName: job.sourceName,
        requestedLanguage: job.requestedLanguage,
        language,
        modelLanguage: done.language || language,
        languageProbability: probability,
        duration: done.duration,
        model: modelFile,
        engine: { name: 'tinyasr', license: 'Apache-2.0' },
        createdAt: now,
        updatedAt: now,
        minutes: '',
        minutesUpdatedAt: null,
        segments,
        text: segments.map((segment) => segment.text).join('\n')
      }
      await this.store.saveTranscript(record)
      await this.update(job, {
        status: 'done',
        phase: 'done',
        progress: 1,
        detail: '转写完成',
        language,
        duration: done.duration,
        segmentCount: segments.length,
        transcriptId,
        error: null
      })
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      this.log(`job ${job.id} failed: ${message}`)
      await this.update(job, {
        status: 'failed',
        phase: 'failed',
        detail: '转写失败',
        error: message
      }).catch(() => {})
    } finally {
      this.activeProcess = null
      this.activeJobId = null
      await this.store.removeTemp(wavPath).catch(() => {})
      for (const child of children) {
        if (child.exitCode === null && child.signalCode === null) {
          try {
            child.kill('SIGTERM')
          } catch {
            // 已退出
          }
        }
      }
    }
  }

  async shutdown() {
    this.shuttingDown = true
    if (this.activeJobId) {
      try {
        const job = await this.store.getJob(this.activeJobId)
        job.status = 'failed'
        job.phase = 'failed'
        job.error = '插件已停用或进程退出，转写任务被中断。请重新调用 start_transcription。'
        job.updatedAt = new Date().toISOString()
        await this.store.saveJob(job)
      } catch {
        // 记录已经不存在
      }
    }
    if (this.activeProcess && this.activeProcess.exitCode === null) {
      try {
        this.activeProcess.kill('SIGTERM')
      } catch {
        // 已退出
      }
    }
  }
}
