import { execFile } from 'node:child_process'

export interface CommandResult {
  code: number | null
  stdout: string
  stderr: string
  error?: string
}

export interface RunCommandOptions {
  timeoutMs?: number
  env?: Record<string, string>
}

/** 命令执行器；测试注入假实现，真实实现不经过 shell。 */
export type CommandRunner = (command: string, args: string[], options?: RunCommandOptions) => Promise<CommandResult>

/** 用 execFile 执行，不解释 shell；超时与输出上限避免被外部命令拖住。 */
export const nodeCommandRunner: CommandRunner = (command, args, options = {}) =>
  new Promise<CommandResult>((resolve) => {
    execFile(
      command,
      args,
      {
        timeout: options.timeoutMs ?? 120_000,
        maxBuffer: 8 * 1024 * 1024,
        env: options.env ? { ...process.env, ...options.env } : process.env
      },
      (error, stdout, stderr) => {
        if (!error) {
          resolve({ code: 0, stdout: String(stdout), stderr: String(stderr) })
          return
        }
        const err = error as NodeJS.ErrnoException & { code?: number | string; killed?: boolean; signal?: string }
        const numeric = typeof err.code === 'number' ? err.code : null
        resolve({
          code: numeric,
          stdout: String(stdout ?? ''),
          stderr: String(stderr ?? ''),
          error: error.message
        })
      }
    )
  })

export interface CodeSignatureDetails {
  identifier?: string
  /** Developer ID 的 TeamIdentifier；ad-hoc 签名时为 undefined。 */
  teamIdentifier?: string
  rawTeamIdentifier?: string
  authorities: string[]
  signature?: string
  adhoc: boolean
}

function field(output: string, name: string): string | undefined {
  const match = new RegExp(`^${name}=(.+)$`, 'm').exec(output)
  return match ? match[1].trim() : undefined
}

/** 解析 `codesign -dv --verbose=4` 的输出（codesign 把详情写到 stderr）。 */
export function parseCodesignDetails(...outputs: string[]): CodeSignatureDetails {
  const output = outputs.join('\n')
  const rawTeamIdentifier = field(output, 'TeamIdentifier')
  const teamIdentifier =
    rawTeamIdentifier && rawTeamIdentifier !== 'not set' ? rawTeamIdentifier : undefined
  const authorities = [...output.matchAll(/^Authority=(.+)$/gm)].map((m) => m[1].trim())
  const signature = field(output, 'Signature')
  const identifier = field(output, 'Identifier')
  const adhoc = signature === 'adhoc' || authorities.length === 0
  return {
    ...(identifier ? { identifier } : {}),
    ...(teamIdentifier ? { teamIdentifier } : {}),
    ...(rawTeamIdentifier ? { rawTeamIdentifier } : {}),
    authorities,
    ...(signature ? { signature } : {}),
    adhoc
  }
}

/** 解析 `hdiutil attach` 的输出，得到挂载点（用于未指定 -mountpoint 的兜底）。 */
export function parseHdiutilMountPoint(stdout: string): string | undefined {
  const lines = stdout.trim().split('\n').filter(Boolean)
  for (const line of lines) {
    const parts = line.split('\t')
    if (parts.length >= 3) return parts[parts.length - 1].trim()
  }
  return undefined
}

export function combinedOutput(result: CommandResult, limit = 4000): string {
  const text = [result.stdout, result.stderr, result.error].filter(Boolean).join('\n').trim()
  return text.length > limit ? `${text.slice(0, limit)}…` : text
}
