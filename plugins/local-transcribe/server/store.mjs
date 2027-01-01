// 逐字稿与纪要的本机存储。所有内容都在 ${PLUGIN_DATA} 下，文件权限 0600。

import { chmod, mkdir, readdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { randomUUID } from 'node:crypto'

const ID_PATTERN = /^[a-z0-9][a-z0-9-]{0,100}$/i

export function isValidId(id) {
  return typeof id === 'string' && ID_PATTERN.test(id)
}

async function writeJsonAtomic(file, value) {
  const temp = `${file}.${process.pid}.${randomUUID()}.tmp`
  await writeFile(temp, `${JSON.stringify(value, null, 2)}\n`, { mode: 0o600 })
  await rename(temp, file)
  await chmod(file, 0o600).catch(() => {})
}

async function readJson(file) {
  return JSON.parse(await readFile(file, 'utf8'))
}

export class TranscriptStore {
  constructor(dataDir, { log = () => {} } = {}) {
    this.dataDir = dataDir
    this.transcriptsDir = path.join(dataDir, 'transcripts')
    this.jobsDir = path.join(dataDir, 'jobs')
    this.exportsDir = path.join(dataDir, 'exports')
    this.tmpDir = path.join(dataDir, 'tmp')
    this.log = log
    this.jobWrites = Promise.resolve()
  }

  async init() {
    for (const dir of [this.dataDir, this.transcriptsDir, this.jobsDir, this.exportsDir, this.tmpDir]) {
      await mkdir(dir, { recursive: true, mode: 0o700 })
    }
  }

  transcriptPath(id) {
    if (!isValidId(id)) throw new Error('无效的逐字稿 id。先用 list_transcriptions 查看已有记录。')
    return path.join(this.transcriptsDir, `${id}.json`)
  }

  jobPath(id) {
    if (!isValidId(id)) throw new Error('无效的任务 id')
    return path.join(this.jobsDir, `${id}.json`)
  }

  async saveTranscript(record) {
    await writeJsonAtomic(this.transcriptPath(record.id), record)
    return record
  }

  async getTranscript(id) {
    const file = this.transcriptPath(id)
    try {
      return await readJson(file)
    } catch (error) {
      if (error && error.code === 'ENOENT') {
        throw new Error(
          id && id.startsWith('job-')
            ? 'id 看起来是任务 id。逐字稿 id 在任务完成后由 get_transcription_job 的 transcriptId 给出。'
            : '本地没有这份逐字稿。先用 list_transcriptions 查看已有记录。'
        )
      }
      throw error
    }
  }

  async listTranscripts({ query = '', limit = 50 } = {}) {
    const max = Math.min(200, Math.max(1, Number(limit) || 50))
    let names = []
    try {
      names = await readdir(this.transcriptsDir)
    } catch (error) {
      if (!error || error.code !== 'ENOENT') throw error
    }
    const tokens = String(query || '').toLowerCase().split(/\s+/).filter(Boolean)
    const summaries = []
    for (const name of names) {
      if (!name.endsWith('.json')) continue
      try {
        const record = await readJson(path.join(this.transcriptsDir, name))
        const haystack = [record.title, record.sourceName, record.language, record.text, record.minutes]
          .filter(Boolean)
          .join('\n')
          .toLowerCase()
        if (tokens.some((token) => !haystack.includes(token))) continue
        summaries.push({
          id: record.id,
          title: record.title,
          createdAt: record.createdAt,
          updatedAt: record.updatedAt,
          duration: record.duration,
          language: record.language,
          sourceName: record.sourceName,
          segmentCount: Array.isArray(record.segments) ? record.segments.length : 0,
          hasMinutes: Boolean(record.minutes && record.minutes.trim()),
          preview: typeof record.text === 'string' ? record.text.replace(/\s+/g, ' ').slice(0, 120) : ''
        })
      } catch (error) {
        this.log(`跳过无法读取的逐字稿 ${name}: ${error instanceof Error ? error.message : error}`)
      }
    }
    summaries.sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)))
    return { total: summaries.length, transcripts: summaries.slice(0, max) }
  }

  async saveMinutes(id, minutes) {
    const record = await this.getTranscript(id)
    record.minutes = String(minutes)
    record.minutesUpdatedAt = new Date().toISOString()
    record.updatedAt = record.minutesUpdatedAt
    await this.saveTranscript(record)
    return record
  }

  async writeExport(id, fileName, content) {
    const file = path.join(this.exportsDir, `${id}-${fileName}`)
    await writeFile(file, content, { mode: 0o600 })
    await chmod(file, 0o600).catch(() => {})
    return file
  }

  // ---- jobs ----

  saveJob(job) {
    // 进度事件会并发触发保存；按调用顺序串行写入，并且写当时的状态快照。
    const snapshot = JSON.parse(JSON.stringify(job))
    const file = this.jobPath(job.id)
    this.jobWrites = this.jobWrites
      .catch(() => {})
      .then(() => writeJsonAtomic(file, snapshot))
    return this.jobWrites
  }

  async getJob(id) {
    try {
      return await readJson(this.jobPath(id))
    } catch (error) {
      if (error && error.code === 'ENOENT') {
        throw new Error('本地没有这个转写任务。任务 id 由 start_transcription 返回。')
      }
      throw error
    }
  }

  async listJobs(limit = 10) {
    let names = []
    try {
      names = await readdir(this.jobsDir)
    } catch {
      return []
    }
    const jobs = []
    for (const name of names) {
      if (!name.endsWith('.json')) continue
      try {
        jobs.push(await readJson(path.join(this.jobsDir, name)))
      } catch {
        // 忽略损坏的任务记录
      }
    }
    jobs.sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)))
    return jobs.slice(0, Math.min(100, Math.max(1, Number(limit) || 10)))
  }

  async recoverInterruptedJobs() {
    const jobs = await this.listJobs(100)
    for (const job of jobs) {
      if (['queued', 'running'].includes(job.status)) {
        job.status = 'failed'
        job.phase = 'failed'
        job.error = '插件进程在转写完成前退出，任务被中断。请重新调用 start_transcription 开始一次新的转写。'
        job.updatedAt = new Date().toISOString()
        await this.saveJob(job)
      }
    }
  }

  async removeTemp(file) {
    if (!file) return
    await rm(file, { force: true }).catch(() => {})
  }
}
