import crypto from 'node:crypto'
import type { AgentTask, ReviewCandidate } from '../../shared/agent'
import { readDataJson, writeDataJson } from '../store'

export type TaskFailureLayer =
  | 'task_environment'
  | 'context'
  | 'plan'
  | 'tool'
  | 'acceptance'
  | 'permission'

interface ExperienceRecord {
  id: string
  signature: string
  taskId: string
  goal: string
  status: 'done' | 'failed' | 'stopped'
  createdAt: number
}

const EXPERIENCE_FILE = 'task-experiences.json'
const MAX_EXPERIENCES = 500

function signatureOf(goal: string): string {
  return crypto
    .createHash('sha256')
    .update(goal.toLowerCase().replace(/\s+/g, ' ').trim())
    .digest('hex')
    .slice(0, 20)
}

export function classifyFailureLayer(input: {
  task?: Pick<AgentTask, 'usage' | 'plan' | 'waitingReason' | 'verification'>
  summary: string
}): TaskFailureLayer {
  const text = input.summary
  if (/(拒绝|授权|权限|审批|approval|confirm)/i.test(text) || input.task?.waitingReason === 'approval') {
    return 'permission'
  }
  if (/(验收|验证|检查|测试失败|完成条件|acceptance|verification)/i.test(text) || input.task?.verification?.status === 'failed') {
    return 'acceptance'
  }
  if (/(上下文|压缩|context|token|摘要丢失)/i.test(text)) return 'context'
  if (/(计划|步骤|方案|路线|重复|死循环|plan)/i.test(text)) return 'plan'
  if (/(工具|命令|执行|写入|文件|网络|超时|tool|shell|MCP)/i.test(text)) return 'tool'
  return 'task_environment'
}

/**
 * 一次成功只记为低信任经历，不自动生成 Skill。
 * 相同任务模式至少成功三次且没有失败压过它时，才生成人工可审阅的 Skill 候选。
 */
export function recordTaskExperience(task: AgentTask): {
  signature: string
  successCount: number
  candidateReady: boolean
} {
  if (task.status !== 'done' && task.status !== 'failed' && task.status !== 'stopped') {
    return { signature: signatureOf(task.goal), successCount: 0, candidateReady: false }
  }
  const signature = signatureOf(task.goal)
  const list = readDataJson<ExperienceRecord[]>(EXPERIENCE_FILE, [])
  if (!list.some((item) => item.taskId === task.id)) {
    list.push({
      id: `exp_${crypto.randomBytes(4).toString('hex')}`,
      signature,
      taskId: task.id,
      goal: task.goal.slice(0, 300),
      status: task.status === 'done' ? 'done' : task.status === 'failed' ? 'failed' : 'stopped',
      createdAt: Date.now()
    })
  }
  writeDataJson(EXPERIENCE_FILE, list.slice(-MAX_EXPERIENCES))
  const same = list.filter((item) => item.signature === signature)
  const successCount = same.filter((item) => item.status === 'done').length
  const failuresSince = same.filter((item) => item.status !== 'done').length
  return {
    signature,
    successCount,
    candidateReady: task.status === 'done' && successCount >= 3 && successCount > failuresSince
  }
}

export function markExperienceCandidate(signature: string, taskId: string): void {
  const list = readDataJson<ExperienceRecord[]>(EXPERIENCE_FILE, [])
  if (list.some((item) => item.signature === signature && item.id.startsWith('candidate_'))) return
  list.push({
    id: `candidate_${crypto.randomBytes(4).toString('hex')}`,
    signature,
    taskId,
    goal: '',
    status: 'done',
    createdAt: Date.now()
  })
  writeDataJson(EXPERIENCE_FILE, list.slice(-MAX_EXPERIENCES))
}

export function experienceCandidateExists(signature: string): boolean {
  return readDataJson<ExperienceRecord[]>(EXPERIENCE_FILE, []).some(
    (item) => item.signature === signature && item.id.startsWith('candidate_')
  )
}

export function candidateFailureLayer(candidate: ReviewCandidate): TaskFailureLayer | undefined {
  return candidate.failureLayer
}
