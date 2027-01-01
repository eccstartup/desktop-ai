// 调用随插件分发的 tinyasr-helper（macOS arm64）。
// stdout 是逐行 JSON；stderr 只用于诊断，不会混进 MCP 的结果。

import { spawn } from 'node:child_process'
import readline from 'node:readline'
import { runProcess } from './audio.mjs'

function parseLines(stdout) {
  const lines = stdout.split(/\r?\n/).map((line) => line.trim()).filter(Boolean)
  let last = null
  for (const line of lines) {
    try {
      last = JSON.parse(line)
    } catch {
      // 忽略不是 JSON 的诊断行
    }
  }
  return last
}

export class TinyasrHelper {
  constructor(helperPath, { log = () => {} } = {}) {
    this.helperPath = helperPath
    this.log = log
    this.versionPromise = null
  }

  async run(args) {
    const { stdout, stderr } = await runProcess(this.helperPath, args, { timeoutMs: 2 * 60 * 1000 })
    const parsed = parseLines(stdout)
    if (stderr.trim()) this.log(stderr.trim())
    if (!parsed) throw new Error('tinyasr-helper 没有返回可解析的结果')
    if (parsed.ok === false) throw new Error(parsed.error || 'tinyasr-helper 调用失败')
    return parsed
  }

  async version() {
    if (!this.versionPromise) {
      this.versionPromise = this.run(['version']).then((value) => value.api)
      this.versionPromise.catch(() => {
        this.versionPromise = null
      })
    }
    return this.versionPromise
  }

  async detect({ vadPath, lidPath, wavPath, candidates, threads }) {
    const parsed = await this.run([
      'detect',
      '--vad', vadPath,
      '--lid', lidPath,
      '--wav', wavPath,
      '--candidates', candidates.join(','),
      '--threads', String(threads)
    ])
    return {
      speech: parsed.speech === true,
      language: typeof parsed.language === 'string' ? parsed.language : '',
      probability: Number(parsed.probability) || 0
    }
  }

  /**
   * 流式读取 helper 的逐行输出并转成事件。
   * @param {object} options
   * @param {(event: object) => void} options.onEvent
   * @param {(child: import('node:child_process').ChildProcess) => void} [options.onSpawn]
   */
  transcribe({ modelPath, vadPath, wavPath, language, threads, beam, title, description, onEvent, onSpawn }) {
    const args = [
      'transcribe',
      '--model', modelPath,
      '--vad', vadPath,
      '--wav', wavPath,
      '--lang', language,
      '--threads', String(threads)
    ]
    if (Number.isInteger(beam) && beam > 0) args.push('--beam', String(beam))
    if (title) args.push('--title', String(title).slice(0, 2000))
    if (description) args.push('--description', String(description).slice(0, 4000))

    return new Promise((resolve, reject) => {
      let child
      try {
        child = spawn(this.helperPath, args, { stdio: ['ignore', 'pipe', 'pipe'] })
      } catch (error) {
        reject(error)
        return
      }
      onSpawn?.(child)
      let stderr = ''
      let helperError = null
      let done = null
      let settled = false
      const finish = (fn, value) => {
        if (settled) return
        settled = true
        fn(value)
      }

      const rl = readline.createInterface({ input: child.stdout })
      rl.on('line', (line) => {
        const trimmed = line.trim()
        if (!trimmed) return
        let message
        try {
          message = JSON.parse(trimmed)
        } catch {
          this.log(`忽略无法解析的 helper 输出：${trimmed.slice(0, 200)}`)
          return
        }
        if (message.ok === false) {
          helperError = message.error || 'tinyasr-helper 返回失败'
          return
        }
        if (message.type === 'done') {
          done = {
            duration: Number(message.duration) || 0,
            language: typeof message.language === 'string' ? message.language : '',
            segmentCount: Number(message.segments) || 0
          }
          return
        }
        if (message.type === 'segments' && Array.isArray(message.segments)) {
          onEvent?.({ type: 'segments', segments: message.segments })
          return
        }
        if (message.type === 'progress') {
          onEvent?.({
            type: 'progress',
            progress: Number(message.progress) || 0,
            position: Number(message.position) || 0,
            duration: Number(message.duration) || 0,
            segments: Number(message.segments) || 0
          })
        }
      })
      child.stderr.setEncoding('utf8')
      child.stderr.on('data', (chunk) => {
        if (stderr.length < 20_000) stderr += chunk
      })
      child.on('error', (error) => finish(reject, error))
      child.on('close', (code, signal) => {
        rl.close()
        if (stderr.trim()) this.log(stderr.trim().slice(0, 4000))
        if (helperError) {
          finish(reject, new Error(helperError))
          return
        }
        if (code !== 0 || !done) {
          finish(
            reject,
            new Error(
              `本机转写进程异常结束（exit ${code}${signal ? `, ${signal}` : ''}）。${
                stderr.trim().split('\n').slice(-3).join(' ').slice(0, 500) || '请重试。'
              }`
            )
          )
          return
        }
        finish(resolve, done)
      })
    })
  }
}
