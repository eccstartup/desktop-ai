import { appendJsonl } from '../store'

const SECRET_KEYS = /(api[_-]?key|token|secret|password|passwd|authorization|cookie|credential)/i
const SECRET_VALUE =
  /\b(sk-[A-Za-z0-9_-]{8,}|Bearer\s+[A-Za-z0-9._-]{8,}|gh[pousr]_[A-Za-z0-9]{16,}|AKIA[0-9A-Z]{16})\b/g

export function redactText(text: string): string {
  return text
    .replace(SECRET_VALUE, '***')
    .replace(/(["']?(?:api[_-]?key|token|secret|password|passwd|authorization)["']?\s*[:=]\s*["']?)[^\s"',}]+/gi, '$1***')
}

export function redactArgs(args: unknown, maxStringLength = 400): unknown {
  if (Array.isArray(args)) return args.map((item) => redactArgs(item, maxStringLength))
  if (args && typeof args === 'object') {
    const out: Record<string, unknown> = {}
    for (const [k, v] of Object.entries(args as Record<string, unknown>)) {
      if (SECRET_KEYS.test(k)) out[k] = '***'
      else if (typeof v === 'string') out[k] = redactText(v).slice(0, maxStringLength)
      else out[k] = redactArgs(v, maxStringLength)
    }
    return out
  }
  if (typeof args === 'string') return redactText(args).slice(0, maxStringLength)
  return args
}

export function auditTool(entry: {
  taskId: string
  tool: string
  args: unknown
  ok: boolean
  durationMs?: number
  error?: string
  risk?: string
  confirmed?: boolean
}): void {
  try {
    appendJsonl('audit.jsonl', [
      {
        ts: Date.now(),
        taskId: entry.taskId,
        tool: entry.tool,
        args: redactArgs(entry.args),
        ok: entry.ok,
        durationMs: entry.durationMs,
        error: entry.error ? redactText(entry.error).slice(0, 300) : undefined,
        risk: entry.risk,
        confirmed: entry.confirmed
      }
    ])
  } catch {
    /* ignore */
  }
}
