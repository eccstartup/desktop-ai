import type { ToolRegistry, ToolContext } from './registry'
import type { RuntimeHooks } from '../hooks'

const h = (ctx: ToolContext): RuntimeHooks => ctx.hooks as unknown as RuntimeHooks

export function registerScriptTools(registry: ToolRegistry): void {
  registry.register(
    {
      name: 'start_script',
      title: '后台脚本 / 循环脚本',
      description:
        '在后台启动一个脚本并立即返回 scriptId。传 repeatEveryMs 就是循环脚本（间隔毫秒，至少 1000），可选 maxRuns / durationMs；不传只跑一次。一次性长任务可传 waitForCompletion=true：交给宿主内核等待，任务休眠，完成 / 失败 / 停滞时再唤醒，等待期间不消耗模型 token。每个脚本都会出现在运行列表里，用户可以随时停止；需要同步输出时用 shell。',
      inputSchema: {
        type: 'object',
        properties: {
          command: { type: 'string', description: '要执行的 shell 命令或脚本内容' },
          label: { type: 'string', description: '给用户看的简短名称' },
          cwd: { type: 'string', description: '工作目录；默认用当前工作区或用户主目录' },
          repeatEveryMs: {
            type: 'number',
            description: '循环间隔（毫秒，至少 1000）；传了才会循环'
          },
          maxRuns: { type: 'integer', description: '最多循环多少次；不传或 0 表示一直循环到用户停止' },
          durationMs: {
            type: 'number',
            description: '最长运行多久（毫秒）；到点自动停止循环'
          },
          timeoutMs: {
            type: 'number',
            description:
              '单次执行的超时（毫秒）；循环脚本每次都会用这个超时，默认 120 秒，传 0 表示不限制'
          },
          waitForCompletion: {
            type: 'boolean',
            description:
              '仅用于一次性后台命令：true 时把等待交给宿主内核，本轮模型循环结束，完成 / 异常时再唤醒。不要在循环脚本上使用。'
          },
          expectedDurationMs: {
            type: 'number',
            description: '可选：预计运行多久（毫秒），用于唤醒与检查策略；只影响等待方式，不终止命令'
          },
          stallAfterMs: {
            type: 'number',
            description:
              '可选：超过这么久没有输出变化就唤醒一次（毫秒）。只提醒模型判断，不自动终止命令。'
          }
        },
        required: ['command']
      },
      source: 'builtin',
      risk: 'exec',
      maxOutputChars: 3000,
      timeoutMs: 15_000,
      guidance:
        '需要持续运行、定时重复或和用户并行做别的事时用 start_script：它会在后台运行并出现在「运行中的脚本」里。一次性长任务（生成、编译、下载等）要持续等到结束的，设置 waitForCompletion=true，让宿主内核休眠等待，不要用 shell 或反复 list_scripts 轮询；阶段完成后直接结束任务或调用 wait_for_operation 等剩余操作。循环脚本默认一直运行到用户手动停止；除非用户明确要求长期运行，否则请设置 maxRuns 或 durationMs。启动后不要假设成功；不再需要时用 stop_script 结束，不要留下无人管理的循环。'
    },
    async (args, ctx) => {
      const hook = h(ctx)
      if (!hook.startScript) return { ok: false, content: '', error: '当前任务不支持后台脚本' }
      const r = await hook.startScript(args)
      return { ok: r.ok, content: r.content, error: r.error }
    }
  )

  registry.register(
    {
      name: 'list_scripts',
      title: '查看运行中的脚本',
      description:
        '列出正在运行和最近结束的命令 / 循环脚本：状态、是否循环、已跑次数、启动时间、最近输出。运行中的脚本可以按 id 停止。',
      inputSchema: {
        type: 'object',
        properties: {
          all: { type: 'boolean', description: 'true 时也列出最近已结束的脚本；默认只显示运行中' }
        },
        required: []
      },
      source: 'builtin',
      risk: 'safe',
      maxOutputChars: 6000
    },
    async (args, ctx) => {
      const hook = h(ctx)
      if (!hook.listScripts) return { ok: false, content: '', error: '当前任务不支持查看脚本' }
      const r = await hook.listScripts(args)
      return { ok: r.ok, content: r.content, error: r.error }
    }
  )

  registry.register(
    {
      name: 'stop_script',
      title: '停止脚本',
      description:
        '停止一个后台脚本 / 循环脚本（传 scriptId），或停止全部正在运行的脚本（all=true）。循环脚本会取消后续调度，正在跑的那一轮也会结束。',
      inputSchema: {
        type: 'object',
        properties: {
          scriptId: { type: 'string', description: 'start_script / list_scripts 返回的脚本 id' },
          all: { type: 'boolean', description: 'true 表示停止所有正在运行的脚本' }
        },
        required: []
      },
      source: 'builtin',
      risk: 'safe',
      maxOutputChars: 2000
    },
    async (args, ctx) => {
      const hook = h(ctx)
      if (!hook.stopScript) return { ok: false, content: '', error: '当前任务不支持停止脚本' }
      const r = await hook.stopScript(args)
      return { ok: r.ok, content: r.content, error: r.error }
    }
  )
}
