// 把用户提供的音频转成 tinyasr 需要的 16 kHz 单声道 32 位 float WAV。
// 解码使用 macOS 自带的 /usr/bin/afconvert，不依赖 ffmpeg 或额外安装。

import { spawn } from 'node:child_process'
import { stat } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

export function expandHome(input) {
  if (typeof input !== 'string') return ''
  if (input === '~') return os.homedir()
  if (input.startsWith('~/')) return path.join(os.homedir(), input.slice(2))
  return input
}

export function resolveAudioPath(input) {
  const value = expandHome(input).trim()
  if (!value) throw new Error('缺少音频文件路径 audioPath')
  if (!path.isAbsolute(value)) {
    throw new Error('audioPath 必须是绝对路径（可以用 ~/ 开头），例如 /Users/you/Downloads/meeting.m4a')
  }
  return value
}

export async function assertAudioFile(audioPath) {
  let info
  try {
    info = await stat(audioPath)
  } catch {
    throw new Error(`找不到音频文件：${audioPath}`)
  }
  if (!info.isFile()) throw new Error(`不是普通文件：${audioPath}`)
  if (info.size === 0) throw new Error(`音频文件是空的：${audioPath}`)
  return info
}

function runProcess(command, args, { timeoutMs = 10 * 60 * 1000, onSpawn } = {}) {
  return new Promise((resolve, reject) => {
    let child
    try {
      child = spawn(command, args, { stdio: ['ignore', 'pipe', 'pipe'] })
    } catch (error) {
      reject(error)
      return
    }
    onSpawn?.(child)
    let stdout = ''
    let stderr = ''
    let settled = false
    const finish = (fn, value) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      fn(value)
    }
    const timer = setTimeout(() => {
      child.kill('SIGKILL')
      finish(reject, new Error(`${path.basename(command)} 超时`))
    }, timeoutMs)
    child.stdout.setEncoding('utf8')
    child.stderr.setEncoding('utf8')
    child.stdout.on('data', (chunk) => {
      if (stdout.length < 1_000_000) stdout += chunk
    })
    child.stderr.on('data', (chunk) => {
      if (stderr.length < 20_000) stderr += chunk
    })
    child.on('error', (error) => finish(reject, error))
    child.on('close', (code, signal) => {
      if (code === 0) finish(resolve, { stdout, stderr })
      else {
        const detail = stderr.trim() || stdout.trim() || `exit ${code}${signal ? ` (${signal})` : ''}`
        const error = new Error(`${path.basename(command)} 失败：${detail}`)
        error.exitCode = code
        error.stdout = stdout
        error.stderr = stderr
        finish(reject, error)
      }
    })
  })
}

/**
 * @param {string} input 原音频绝对路径
 * @param {string} output 目标 WAV 路径（16 kHz 单声道 float32）
 * @param {{afconvert?: string, onSpawn?: (child: import('node:child_process').ChildProcess) => void}} [options]
 */
export async function convertToWav(input, output, options = {}) {
  const afconvert = options.afconvert || '/usr/bin/afconvert'
  await runProcess(
    afconvert,
    ['-f', 'WAVE', '-d', 'LEF32@16000', '-c', '1', input, output],
    { onSpawn: options.onSpawn, timeoutMs: 30 * 60 * 1000 }
  )
  const info = await stat(output).catch(() => null)
  if (!info || info.size <= 44) {
    throw new Error(
      '系统音频转换没有得到可用的 WAV。这个文件可能不是音频，或当前 macOS 无法解码它的格式；' +
        '可以先用「语音备忘录」或 ffmpeg 转成 m4a/wav 再试。'
    )
  }
  return output
}

export { runProcess }
