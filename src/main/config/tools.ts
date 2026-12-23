import type { CustomToolConfig, GlobalConfig, RuntimeParams, ToolOverride } from '../../shared/config'
import { SAVE_SKILL_TOOL, type ToolSpec } from '../../shared/agent'
import type { ToolOutput, ToolRegistry } from '../agent/tools/registry'
import { readSecretMap } from '../store'
import { getConfig } from './index'
import { scriptManager } from '../processes'

function fillTemplate(template: string, args: Record<string, unknown>): string {
  return template.replace(/\{\{\s*([A-Za-z0-9_.-]+)\s*\}\}/g, (_m, key: string) => {
    const v = args[key]
    if (v === undefined || v === null) return ''
    return typeof v === 'string' ? v : JSON.stringify(v)
  })
}

function resolveEnv(env: Record<string, string> | undefined): Record<string, string> {
  const out: Record<string, string> = {}
  // 允许在自定义工具的环境变量里用 ${secret:name} 引用 MCP 密钥
  let secrets: Record<string, string> | null = null
  for (const [k, v] of Object.entries(env ?? {})) {
    out[k] = v.replace(/\$\{\s*secret:([A-Za-z0-9_.-]+)\s*\}/g, (_m, name: string) => {
      secrets ??= readSecretMap('mcp-secrets.bin')
      return secrets[name] ?? ''
    })
  }
  return out
}

function parseOutput(stdout: string, stderr: string): ToolOutput {
  const text = stdout.trim()
  if (!text) {
    return stderr.trim() ? { ok: true, content: stderr.trim() } : { ok: true, content: '（自定义工具没有输出）' }
  }
  if (text.startsWith('{')) {
    try {
      const parsed = JSON.parse(text) as Record<string, unknown>
      if ('content' in parsed || 'ok' in parsed || 'error' in parsed) {
        return {
          ok: parsed['ok'] !== false,
          content: typeof parsed['content'] === 'string' ? parsed['content'] : text,
          error: typeof parsed['error'] === 'string' ? parsed['error'] : undefined,
          image: typeof parsed['image'] === 'string' ? parsed['image'] : undefined,
          verified: typeof parsed['verified'] === 'boolean' ? parsed['verified'] : undefined
        }
      }
    } catch {
      /* 当普通文本 */
    }
  }
  return { ok: true, content: text }
}

function customToolSpec(custom: CustomToolConfig, params: RuntimeParams): ToolSpec {
  return {
    name: custom.name,
    title: custom.title || custom.name,
    description: custom.description || custom.name,
    guidance: custom.guidance,
    inputSchema: custom.inputSchema,
    source: 'custom',
    risk: custom.risk,
    confirm: custom.confirm,
    timeoutMs: custom.timeoutMs ?? params.defaultToolTimeoutMs,
    maxOutputChars: custom.maxOutputChars ?? params.defaultToolMaxOutputChars
  }
}

function registerCustomTool(registry: ToolRegistry, custom: CustomToolConfig, params: RuntimeParams): void {
  registry.register(customToolSpec(custom, params), async (args, ctx) => {
    const cmdArgs = (custom.run.args ?? []).map((a) => fillTemplate(a, args))
    const timeout = custom.timeoutMs ?? params.defaultToolTimeoutMs
    const env = {
      ...process.env,
      ...resolveEnv(custom.run.env),
      ZHILIAO_TOOL_NAME: custom.name,
      ZHILIAO_TOOL_ARGS: JSON.stringify(args),
      ZHILIAO_TASK_ID: ctx.taskId,
      ZHILIAO_GOAL: ctx.goal
    }
    const res = await scriptManager.run({
      command: `${custom.run.command} ${cmdArgs.join(' ')}`.trim(),
      label: `自定义工具 ${custom.title || custom.name}`,
      kind: 'custom',
      file: custom.run.command,
      args: cmdArgs,
      cwd: custom.run.cwd,
      env,
      shell: custom.run.shell === true,
      timeoutMs: timeout,
      taskId: ctx.taskId,
      agentId: ctx.agentId,
      signal: ctx.signal
    })
    if (!res.ok) {
      const detail = (res.error ?? res.output ?? '执行失败').trim()
      return { ok: false, content: '', error: `自定义工具 ${custom.name} 失败：${detail.slice(0, 400)}` }
    }
    return parseOutput(res.output, '')
  })
}

function applyOverride(spec: ToolSpec, o: ToolOverride): Partial<ToolSpec> {
  const patch: Partial<ToolSpec> = {}
  if (o.title !== undefined) patch.title = o.title
  if (o.description !== undefined) patch.description = o.description
  if (o.guidance !== undefined) patch.guidance = o.guidance
  if (o.risk !== undefined) patch.risk = o.risk
  if (o.confirm !== undefined) patch.confirm = o.confirm
  if (o.timeoutMs !== undefined) patch.timeoutMs = o.timeoutMs
  if (o.maxOutputChars !== undefined) patch.maxOutputChars = o.maxOutputChars
  return patch
}

/**
 * 按配置处理工具：
 * - disabled：从注册表移除
 * - overrides.enabled=false：移除；其它字段覆盖工具元数据
 * - custom：用外部命令注册新工具；与内置同名时直接替换实现
 */
export function applyToolsConfig(registry: ToolRegistry, config: GlobalConfig = getConfig()): void {
  const disabled = new Set(config.tools.disabled)
  for (const [name, override] of Object.entries(config.tools.overrides)) {
    if (override.enabled === false) disabled.add(name)
  }
  for (const name of disabled) registry.unregister(name)
  for (const [name, override] of Object.entries(config.tools.overrides)) {
    if (override.enabled === false) continue
    const spec = registry.getSpec(name)
    if (!spec) continue
    registry.updateSpec(name, applyOverride(spec, override))
  }
  for (const custom of config.tools.custom) {
    if (disabled.has(custom.name) || custom.name === SAVE_SKILL_TOOL) continue
    registerCustomTool(registry, custom, config.params)
  }
}
