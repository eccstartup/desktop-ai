import type { ToolRegistry, ToolContext } from './registry'

export interface OperationToolHost {
  wait(taskId: string, args: Record<string, unknown>): Promise<{ ok: boolean; content: string; error?: string }>
  list(taskId: string, args: Record<string, unknown>): Promise<{ ok: boolean; content: string; error?: string }>
}

/**
 * 操作等待工具。它们只登记等待、读取宿主记录，不轮询提供方，也不直接请求模型。
 */
export function registerOperationTools(registry: ToolRegistry, host: OperationToolHost): void {
  registry.register(
    {
      name: 'wait_for_operation',
      title: '等待后台操作',
      description:
        '把已经在运行的外部长操作交给宿主内核等待，然后任务休眠：期间不调用模型；完成、失败、停滞或到期时才唤醒一次。适用于已经由宿主启动、还没有结束的操作。不要在循环里用 shell 或 list_operations 反复检查同一操作。操作已经结束时直接返回结果，不会休眠。',
      inputSchema: {
        type: 'object',
        properties: {
          operationId: { type: 'string', description: '要用内核等待的操作 id' },
          operationIds: {
            type: 'array',
            description: '要一起等待的多个操作 id（可选；与 operationId 二选一）'
          }
        },
        required: []
      },
      source: 'builtin',
      risk: 'safe',
      maxOutputChars: 5000,
      guidance:
        '只有确认操作仍在运行、并且接下来只是在等它时才调用 wait_for_operation。它会结束本轮模型循环，由宿主在关键时刻再唤醒；不要在等待期间继续调用状态查询工具。'
    },
    async (args, ctx: ToolContext) => host.wait(ctx.taskId, args)
  )

  registry.register(
    {
      name: 'list_operations',
      title: '查看后台操作',
      description:
        '查看当前任务登记过的外部长操作：状态、进度、最近更新、结果和唤醒次数。不发起新的检查，也不会调用模型；需要等某个操作结束时用 wait_for_operation。',
      inputSchema: {
        type: 'object',
        properties: {
          includeFinished: {
            type: 'boolean',
            description: '是否也列出已结束的操作（默认 true）'
          }
        },
        required: []
      },
      source: 'builtin',
      risk: 'safe',
      maxOutputChars: 6000
    },
    async (args, ctx: ToolContext) => host.list(ctx.taskId, args)
  )
}
