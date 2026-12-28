import type { ToolSpec } from '../../shared/agent'
import type { RuntimeHooks } from './hooks'
import type { Source } from './runtime-types'
import type { ToolRegistry } from './tools/registry'

function registerMissionTool(
  registry: ToolRegistry,
  spec: ToolSpec,
  key: string
): void {
  registry.register(spec, async (args, ctx) => {
    const hooks = ctx.hooks as unknown as RuntimeHooks
    if (!hooks.missionTool) {
      return { ok: false, content: '', error: '当前任务不支持协作任务工具' }
    }
    return hooks.missionTool(key, args)
  })
}

/**
 * 协作任务工具。任务优先：智能体通过它拆解 / 记录 / 交接文件，
 * 但子任务的派发、验收和停止由宿主调度器决定，不靠互相发消息维持。
 */
export function registerMissionTools(registry: ToolRegistry, source: Source): void {
  if (source !== 'chat' && source !== 'peer' && source !== 'mission') return

  registerMissionTool(
    registry,
    {
      name: 'mission_list',
      title: '列出我参与的协作任务',
      description:
        '列出当前智能体参与的协作任务（含状态、目标、负责人、进度与待处理原因）。协作任务是独立于消息线程的任务对象。',
        guidance:
        '当用户要求多个智能体围绕一个复杂目标分工、按依赖推进并在完成后验收停止时，先用 mission_list / mission_create，而不是只发消息或临时委派。协作任务会由宿主按子任务依赖自动调度。',
      inputSchema: { type: 'object', properties: {}, required: [] },
      source: 'builtin',
      risk: 'safe',
      confirm: 'never',
      maxOutputChars: 8000
    },
    'mission_list'
  )

  registerMissionTool(
    registry,
    {
      name: 'mission_get',
      title: '查看协作任务',
      description:
        '查看一个协作任务的完整信息：目标、验收条件、子任务及依赖、状态、共享产物、备注、最近事件。只能查看自己参与或创建的任务。',
      inputSchema: {
        type: 'object',
        properties: { missionId: { type: 'string' } },
        required: []
      },
      source: 'builtin',
      risk: 'safe',
      confirm: 'never',
      maxOutputChars: 14000
    },
    'mission_get'
  )

  if (source === 'chat' || source === 'peer') {
    registerMissionTool(
      registry,
      {
        name: 'mission_create',
        title: '创建协作任务',
        description:
          '创建一个由宿主调度的协作任务；默认只指定一位负责人，由 TA 自行拆解目标、按需召集其他智能体并分配任务，不需要调用者或用户预先挑团队、列子任务。也支持显式传入参与者 / 子任务（可带 key / dependsOn 依赖）、文本验收条件、机器验收检查与预算。默认创建后立即开始调度；负责人统筹子任务完成后宿主自动推进依赖，全部完成后创建汇总验收子任务，验收通过才 completed。创建可能触发多次模型调用，需用户确认。',
      guidance:
          '用户希望“把一件复杂的事交给谁负责并在真正完成后停下”时使用：先只填 owner（用户点名的人，否则自己），不要把选人、拆子任务变成用户的负担；负责人会在任务里看到可召集的智能体，并自行用 mission_add_subtask 组队与分工，宿主负责推进和最终验收。只有用户已经明确指定分工时才传 participants / subtasks。写清目标和验收标准即可；不要用 call_agent 代替任务调度。除非用户明确要求，默认立即开始。',
        inputSchema: {
          type: 'object',
          properties: {
            title: { type: 'string', description: '任务名称' },
            goal: { type: 'string', description: '完整目标 / 交付物' },
            owner: {
              type: 'string',
              description: '唯一负责人（智能体 id 或名字）；默认当前智能体。负责人自行决定组队、拆解与分配，并负责最终汇总与验收'
            },
            participants: {
              type: 'array',
              items: { type: 'string' },
              description: '可选：仅当用户已明确指定参与者时填写。通常留空，让负责人按需通过 mission_add_subtask 召集其他智能体'
            },
            subtasks: {
              type: 'array',
              description: '可选：初始子任务，仅当用户已明确指定分工时填写；依赖通过 key / dependsOn 表达。通常留空，让负责人自行拆解',
              items: {
                type: 'object',
                properties: {
                  key: { type: 'string', description: '本次请求内的引用名' },
                  dependsOn: {
                    type: 'array',
                    items: { type: 'string' },
                    description: '依赖的 key'
                  },
                  title: { type: 'string' },
                  instructions: { type: 'string', description: '自包含的子任务说明' },
                  assignee: { type: 'string', description: '负责该子任务的智能体 id 或名字' },
                  maxAttempts: { type: 'number', minimum: 1, maximum: 20 }
                },
                required: ['title', 'assignee']
              }
            },
            acceptanceCriteria: {
              type: 'array',
              items: { type: 'string' },
              description: '需要汇总智能体 / 用户核对的文本验收条件'
            },
            checks: {
              type: 'array',
              description:
                '宿主机器验收检查：file_exists / file_not_exists / file_contains / file_not_contains / artifact_exists / artifact_contains',
              items: {
                type: 'object',
                properties: {
                  type: {
                    type: 'string',
                    enum: [
                      'file_exists',
                      'file_not_exists',
                      'file_contains',
                      'file_not_contains',
                      'artifact_exists',
                      'artifact_contains'
                    ]
                  },
                  path: { type: 'string', description: '任务共享目录内的相对路径' },
                  artifactName: { type: 'string', description: '共享产物名称（检查最新版本）' },
                  text: { type: 'string' },
                  ignoreCase: { type: 'boolean' }
                },
                required: ['type']
              }
            },
            autoFinalize: {
              type: 'boolean',
              description: '全部普通子任务完成后是否自动创建汇总验收子任务，默认 true'
            },
            requireUserApproval: {
              type: 'boolean',
              description: '自动验收通过后是否仍需用户确认，默认 false'
            },
            budget: {
              type: 'object',
              properties: {
                maxParallel: { type: 'number' },
                maxAgentRuns: { type: 'number' },
                maxAttemptsPerSubtask: { type: 'number' },
                maxWallMs: { type: 'number' },
                maxCostUsd: { type: 'number' },
                deadlineAt: { type: 'number' }
              }
            },
            startImmediately: {
              type: 'boolean',
              description: '默认 true；false 只创建待启动任务'
            }
          },
          required: ['title', 'goal']
        },
        source: 'builtin',
        risk: 'write',
        confirm: 'always',
        timeoutMs: 30_000,
        maxOutputChars: 8000
      },
      'mission_create'
    )
  }

  registerMissionTool(
    registry,
    {
      name: 'mission_add_subtask',
      title: '追加协作子任务',
      description:
        '给仍在执行中的协作任务追加一个待执行子任务。负责人用它在任务进入验收前按需召集其他智能体、分配交付物和依赖，不需要用户事先指定团队；子任务负责人会自动加入协作成员。依赖用 dependencyIds 指定已有子任务 id；依赖全部完成后宿主自动派发。',
      inputSchema: {
        type: 'object',
        properties: {
          missionId: { type: 'string' },
          title: { type: 'string' },
          instructions: { type: 'string' },
          assignee: { type: 'string', description: '智能体 id 或名字' },
          dependencyIds: { type: 'array', items: { type: 'string' } },
          maxAttempts: { type: 'number' }
        },
        required: ['title', 'assignee']
      },
      source: 'builtin',
      risk: 'safe',
      confirm: 'never',
      maxOutputChars: 8000
    },
    'mission_add_subtask'
  )

  registerMissionTool(
    registry,
    {
      name: 'mission_update_subtask',
      title: '修改待执行子任务',
      description:
        '修改尚未开始执行的子任务的名称、说明、负责人、依赖或最大尝试次数（仅任务负责人可改）。',
      inputSchema: {
        type: 'object',
        properties: {
          missionId: { type: 'string' },
          subtaskId: { type: 'string' },
          title: { type: 'string' },
          instructions: { type: 'string' },
          assignee: { type: 'string' },
          dependencyIds: { type: 'array', items: { type: 'string' } },
          maxAttempts: { type: 'number' }
        },
        required: ['subtaskId']
      },
      source: 'builtin',
      risk: 'safe',
      confirm: 'never',
      maxOutputChars: 8000
    },
    'mission_update_subtask'
  )

  registerMissionTool(
    registry,
    {
      name: 'mission_remove_subtask',
      title: '移除待执行子任务',
      description: '移除尚未开始执行、且没有被其他子任务依赖的子任务（仅任务负责人）。',
      inputSchema: {
        type: 'object',
        properties: { missionId: { type: 'string' }, subtaskId: { type: 'string' } },
        required: ['subtaskId']
      },
      source: 'builtin',
      risk: 'safe',
      confirm: 'never',
      maxOutputChars: 6000
    },
    'mission_remove_subtask'
  )

  registerMissionTool(
    registry,
    {
      name: 'mission_note',
      title: '写协作备注',
      description:
        '在协作任务时间线上写一条备注（发现、风险、建议、交接说明）。备注不会触发新的执行，但会出现在后续子任务的上下文和界面时间线中。需要实时对话时仍可使用 call_agent，但不要用聊天替代任务依赖和验收。',
      inputSchema: {
        type: 'object',
        properties: {
          missionId: { type: 'string' },
          text: { type: 'string' },
          subtaskId: { type: 'string' }
        },
        required: ['text']
      },
      source: 'builtin',
      risk: 'safe',
      confirm: 'never',
      maxOutputChars: 4000
    },
    'mission_note'
  )

  registerMissionTool(
    registry,
    {
      name: 'mission_publish_artifact',
      title: '发布协作共享产物',
      description:
        '把自己的私有工作区文件复制发布为任务共享产物（同名递增版本，不覆盖旧版本），供其他参与者读取 / 导入。参数 path 是当前智能体工作区内路径（或绝对路径，需权限允许）。发布成功会进入任务共享目录并记录发布者、sha256 和版本。',
      guidance:
        '协作任务里需要把结果交给别人时，先把文件产物用 mission_publish_artifact 发布；不要只把私有路径写在消息里。共享目录由宿主管理，其他智能体默认不能直接访问你的私有工作区。',
      inputSchema: {
        type: 'object',
        properties: {
          missionId: { type: 'string' },
          path: { type: 'string', description: '要发布的文件路径' },
          name: { type: 'string', description: '可选逻辑文件名' },
          note: { type: 'string', description: '版本说明 / 交接备注' }
        },
        required: ['path']
      },
      source: 'builtin',
      risk: 'write',
      confirm: 'never',
      maxOutputChars: 4000
    },
    'mission_publish_artifact'
  )

  registerMissionTool(
    registry,
    {
      name: 'mission_list_artifacts',
      title: '列出协作共享产物',
      description: '列出任务共享产物的全部版本、id、发布者、大小、说明与校验值。',
      inputSchema: {
        type: 'object',
        properties: { missionId: { type: 'string' } },
        required: []
      },
      source: 'builtin',
      risk: 'safe',
      confirm: 'never',
      maxOutputChars: 6000
    },
    'mission_list_artifacts'
  )

  registerMissionTool(
    registry,
    {
      name: 'mission_read_artifact',
      title: '读取协作共享产物',
      description:
        '读取一个任务共享产物的文本内容（二进制 / 大文件只返回元数据，请改用 mission_import_artifact 导入自己的私有工作区）。可按 artifactId，或 name + 可选 version 读取。',
      inputSchema: {
        type: 'object',
        properties: {
          missionId: { type: 'string' },
          artifactId: { type: 'string' },
          name: { type: 'string' },
          version: { type: 'number' }
        },
        required: []
      },
      source: 'builtin',
      risk: 'safe',
      confirm: 'never',
      maxOutputChars: 8000
    },
    'mission_read_artifact'
  )

  registerMissionTool(
    registry,
    {
      name: 'mission_import_artifact',
      title: '导入协作共享产物',
      description:
        '把任务共享产物复制到当前智能体的私有工作区，之后可用文件工具处理。destination 是相对私有工作区的路径（默认 mission-artifacts/<name>）；默认不覆盖已有文件。',
      inputSchema: {
        type: 'object',
        properties: {
          missionId: { type: 'string' },
          artifactId: { type: 'string' },
          name: { type: 'string' },
          version: { type: 'number' },
          destination: { type: 'string' },
          overwrite: { type: 'boolean' }
        },
        required: []
      },
      source: 'builtin',
      risk: 'write',
      confirm: 'never',
      maxOutputChars: 4000
    },
    'mission_import_artifact'
  )

  if (source === 'mission') {
    registerMissionTool(
      registry,
      {
        name: 'mission_fail_subtask',
        title: '报告协作子任务无法完成',
        description:
          '当确认自己的子任务无法完成时调用：停止当前子任务并说明原因。宿主会按最大尝试次数自动重试，或标记失败并交由负责人 / 用户处理。不要用 finish 假装完成无法交付的任务。',
        guidance:
          '只有确实无法完成（缺少必要输入、权限或外部条件）时才调用；不要因为任务困难或想换方案就调用。调用会结束当前模型循环，因此应把具体原因和已尝试的方法写进 reason。',
        inputSchema: {
          type: 'object',
          properties: { reason: { type: 'string' } },
          required: ['reason']
        },
        source: 'builtin',
        risk: 'safe',
        confirm: 'never',
        maxOutputChars: 2000
      },
      'mission_fail_subtask'
    )
  }
}
