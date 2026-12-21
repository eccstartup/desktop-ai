import { spawn } from 'node:child_process'
import os from 'node:os'
import process from 'node:process'
import { IS_WINDOWS } from './index'

export interface ShellResult {
  stdout: string
  stderr: string
}

export interface ShellOptions {
  cwd?: string
  timeoutMs?: number
  maxBuffer?: number
  env?: NodeJS.ProcessEnv
}

/** agent / 工具默认命令的宿主 shell 与参数 */
export function shellInvocation(command: string): { file: string; args: string[] } {
  if (IS_WINDOWS) {
    const script = [
      "$ErrorActionPreference = 'Stop'",
      "$ProgressPreference = 'SilentlyContinue'",
      '$OutputEncoding = [Console]::OutputEncoding = [System.Text.Encoding]::UTF8',
      '$global:LASTEXITCODE = 0',
      'try {',
      command,
      'if ($global:LASTEXITCODE -ne $null -and $global:LASTEXITCODE -ne 0) { exit $global:LASTEXITCODE }',
      '} catch {',
      '  Write-Error $_',
      '  exit 1',
      '}'
    ].join('\n')
    const encoded = Buffer.from(script, 'utf16le').toString('base64')
    return {
      file: 'powershell.exe',
      args: ['-NoLogo', '-NoProfile', '-NonInteractive', '-EncodedCommand', encoded]
    }
  }
  return { file: '/bin/zsh', args: ['-lc', command] }
}

function killTree(pid: number | undefined): void {
  if (!pid) return
  if (IS_WINDOWS) {
    try {
      spawn('taskkill', ['/PID', String(pid), '/T', '/F'], {
        stdio: 'ignore',
        windowsHide: true
      })
    } catch {
      /* ignore */
    }
  }
}

/** 运行一条 shell 命令；macOS 用 zsh，Windows 用 Windows PowerShell 5.1（UTF-8 输出） */
export function runShellCommand(command: string, options: ShellOptions = {}): Promise<ShellResult> {
  const timeout = options.timeoutMs ?? 120_000
  const maxBuffer = options.maxBuffer ?? 4 * 1024 * 1024
  const { file, args } = shellInvocation(command)
  return new Promise((resolve, reject) => {
    const child = spawn(file, args, {
      cwd: options.cwd || os.homedir(),
      env: options.env ? { ...process.env, ...options.env } : process.env,
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true
    })
    let stdout = ''
    let stderr = ''
    let timedOut = false
    let overflow = false
    const timer = setTimeout(() => {
      timedOut = true
      if (IS_WINDOWS) {
        // taskkill /T 先杀掉整棵进程树；只 kill PowerShell 自己会把子进程留下来
        killTree(child.pid)
      }
      try {
        child.kill()
      } catch {
        /* ignore */
      }
    }, timeout)
    timer.unref?.()

    child.stdout?.on('data', (chunk: Buffer) => {
      if (stdout.length >= maxBuffer) {
        overflow = true
        return
      }
      stdout += chunk.toString('utf8')
    })
    child.stderr?.on('data', (chunk: Buffer) => {
      if (stderr.length >= maxBuffer) {
        overflow = true
        return
      }
      stderr += chunk.toString('utf8')
    })
    child.on('error', (err) => {
      clearTimeout(timer)
      reject(err)
    })
    child.on('close', (code) => {
      clearTimeout(timer)
      if (timedOut) {
        reject(new Error(`命令超时（${timeout}ms）`))
        return
      }
      if (overflow) {
        reject(new Error('命令输出过大'))
        return
      }
      if (code !== 0 && code !== null) {
        const err = new Error(
          `${stderr || stdout || `命令退出码 ${code}`}`.trim().slice(0, 800)
        ) as Error & { stdout?: string; stderr?: string; code?: number | null }
        err.stdout = stdout
        err.stderr = stderr
        err.code = code
        reject(err)
        return
      }
      resolve({ stdout, stderr })
    })
  })
}
