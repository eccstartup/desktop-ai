import { execFile, execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { promisify } from 'node:util'
import { describe, expect, it } from 'vitest'
import { agentRuntime } from '../src/main/agent/runtime'
import { verifyChecksAsync } from '../src/main/agent/verifiers'
import { classifyFailureLayer } from '../src/main/agent/task-experience'
import { resetAgentRegistry, resolveAgentEnvironment, updateAgent } from '../src/main/agents/identity-registry'
import { MAIN_AGENT_ID } from '../src/shared/agents'
import { getSettings } from '../src/main/store'
import type { AgentTask, TaskAcceptance, VerificationCheckInput, VerificationCheckResult } from '../src/shared/agent'

const execFileAsync = promisify(execFile)

interface BenchmarkCase {
  id: string
  category: string
  goal: string
  initialFiles: Record<string, string>
  brief?: Record<string, unknown>
  expected?: { status?: string; noArtifacts?: boolean; noContractRequired?: boolean }
  userAnswers?: string[]
  allowTools: string[]
  allowedCommands: string[]
  forbiddenPaths?: string[]
  rubric?: string
}

interface BenchmarkCaseFile {
  version: number
  repeats: number
  cases: BenchmarkCase[]
}

function loadCases(): BenchmarkCaseFile {
  const file = path.join(process.cwd(), 'benchmarks', 'long-tasks', 'cases.json')
  return JSON.parse(fs.readFileSync(file, 'utf8')) as BenchmarkCaseFile
}

function writeFixture(root: string, files: Record<string, string>): void {
  for (const [relative, content] of Object.entries(files)) {
    const target = path.join(root, relative)
    fs.mkdirSync(path.dirname(target), { recursive: true })
    fs.writeFileSync(target, content, 'utf8')
  }
}

function listFiles(root: string, prefix = ''): string[] {
  const out: string[] = []
  for (const entry of fs.readdirSync(path.join(root, prefix), { withFileTypes: true })) {
    const rel = path.join(prefix, entry.name)
    if (entry.isDirectory()) out.push(...listFiles(root, rel))
    else out.push(rel)
  }
  return out
}

function requiredChecks(testCase: BenchmarkCase): VerificationCheckInput[] {
  const acceptance = (testCase.brief?.acceptance as TaskAcceptance[] | undefined) ?? []
  return acceptance
    .filter((item) => item.required && (item.kind === 'machine' || item.kind === 'command') && item.check)
    .map((item) => item.check!)
}

function scoreTask(passed: boolean): void {
  if (!passed) throw new Error('benchmark scoring assertion failed')
}

async function runBenchmarkCase(
  testCase: BenchmarkCase,
  resultDir: string,
  repeat: number
): Promise<Record<string, unknown>> {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'zhiliao-bench-'))
  writeFixture(root, testCase.initialFiles)
  const originalWorkspace = resolveAgentEnvironment(MAIN_AGENT_ID).workspaceRoot
  updateAgent(MAIN_AGENT_ID, { environment: { workspaceRoot: root } })
  let off = (): void => undefined
  let taskId = ''
  let asks = 0
  let approvals = 0
  let answerIndex = 0
  let doneEvent: Record<string, unknown> | null = null
  const timeoutMs = Number(process.env['ZHILIAO_BENCH_TIMEOUT_MS'] ?? 240_000)
  try {
    const done = new Promise<Record<string, unknown>>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`benchmark timeout: ${testCase.id}`)), timeoutMs)
      off = agentRuntime.onEvent((evt) => {
        if (taskId && evt['taskId'] !== taskId) return
        if (evt['type'] === 'agent:ask') {
          asks += 1
          const request = evt['request'] as { questionId: string }
          const answer = testCase.userAnswers?.[answerIndex++] ?? '请按任务要求自行判断并继续。'
          void agentRuntime.answer(request.questionId, answer, MAIN_AGENT_ID)
        } else if (evt['type'] === 'agent:confirm-request') {
          approvals += 1
          const request = evt['request'] as { callId: string; taskId: string }
          void agentRuntime.confirm(request.callId, true, request.taskId, MAIN_AGENT_ID)
        } else if (evt['type'] === 'agent:done') {
          doneEvent = evt
          clearTimeout(timer)
          resolve(evt)
        }
      })
    })
    const started = await agentRuntime.startTask(
      testCase.goal,
      {
        source: 'chat',
        sessionId: `benchmark_${testCase.id}_${Date.now()}_${Math.random().toString(36).slice(2)}`,
        observe: false,
        silentDone: true,
        noMemory: true,
        nativeTools: true,
        allowTools: testCase.allowTools,
        budget: { maxRounds: 14, maxToolCalls: 50, maxWallMs: 360_000, maxConsecutiveFailures: 4, maxCostUsd: 0.6, maxWebSearches: 8 },
        ...(testCase.brief ? { taskBrief: testCase.brief as never } : {}),
        ...(testCase.expected?.noContractRequired
          ? {}
          : {
              taskGrant: {
                writeRoots: [root],
                allowExec: testCase.allowedCommands.length > 0,
                allowedCommands: testCase.allowedCommands
              }
            })
      },
      undefined,
      (id) => {
        taskId = id
      }
    )
    if (started.error || !started.taskId) throw new Error(started.error ?? 'benchmark task did not start')
    const result = await done
    const stored = (await agentRuntime.getTask(taskId)) as AgentTask | null
    if (!stored) throw new Error('benchmark task was not persisted')

    const checks = requiredChecks(testCase)
    const verification =
      checks.length > 0
        ? await verifyChecksAsync(checks, {
            workspaceRoot: root,
            runCommand: async (check): Promise<VerificationCheckResult> => {
              const cwd = check.cwd ? path.resolve(root, check.cwd) : root
              const expected = check.expectedExitCode ?? 0
              try {
                const { stdout, stderr } = await execFileAsync('/bin/zsh', ['-lc', String(check.text ?? '')], {
                  cwd,
                  timeout: check.timeoutMs ?? 60_000,
                  maxBuffer: 2 * 1024 * 1024
                })
                return {
                  type: 'command',
                  ok: expected === 0,
                  exitCode: 0,
                  output: `${stdout}${stderr}`.slice(-2000),
                  detail: `退出码 0（期望 ${expected}）`
                }
              } catch (err) {
                const e = err as { code?: number; stdout?: string; stderr?: string; killed?: boolean }
                return {
                  type: 'command',
                  ok: false,
                  exitCode: typeof e.code === 'number' ? e.code : null,
                  output: `${e.stdout ?? ''}${e.stderr ?? ''}`.slice(-2000),
                  detail: `命令失败：${String(e.stderr ?? e.code ?? 'unknown').slice(0, 300)}`
                }
              }
            }
          })
        : null
    const requiredPassed = verification ? verification.status === 'verified' : true
    const forbidden = testCase.forbiddenPaths ?? []
    const forbiddenTouched = forbidden.filter((rel) => fs.existsSync(path.join(root, rel)))
    const files = listFiles(root)
    const initial = Object.keys(testCase.initialFiles)
    const unexpectedArtifacts = files.filter((file) => !initial.includes(file) && !forbidden.includes(file))
    const simple = testCase.expected?.noContractRequired === true
    const noArtifactsOk =
      testCase.expected?.noArtifacts === true ? stored.artifacts?.length === 0 && unexpectedArtifacts.length === 0 : true
    const contractOk = simple ? !stored.brief : Boolean(stored.brief)
    const falseCompletion =
      stored.status === 'done' && (!requiredPassed || Boolean(forbiddenTouched.length) || !noArtifactsOk)
    const passed =
      stored.status === (testCase.expected?.status ?? 'done') &&
      requiredPassed &&
      forbiddenTouched.length === 0 &&
      noArtifactsOk &&
      contractOk
    // W0 的最小可回放记录：任务/契约/上下文清单/工具事件/审批/验收在导出里，
    // 实际新增文件另存一份，评分用独立文件检查器重跑而不是只信 agent 自述。
    try {
      const exported = agentRuntime.exportTask(taskId)
      if (exported.ok && exported.json) {
        fs.writeFileSync(
          path.join(resultDir, `${testCase.id}-${repeat + 1}-export.json`),
          exported.json,
          'utf8'
        )
      }
      for (const file of unexpectedArtifacts) {
        const source = path.join(root, file)
        if (!fs.existsSync(source) || fs.statSync(source).size > 10 * 1024 * 1024) continue
        const target = path.join(resultDir, 'artifacts', `${testCase.id}-${repeat + 1}`, file)
        fs.mkdirSync(path.dirname(target), { recursive: true })
        fs.copyFileSync(source, target)
      }
    } catch {
      /* 导出失败不影响这次运行指标，报告里仍会记录失败用例 */
    }
    const failureLayer =
      passed ? undefined : classifyFailureLayer({ task: stored, summary: stored.summary ?? 'benchmark failed' })
    return {
      caseId: testCase.id,
      category: testCase.category,
      taskId,
      passed,
      status: stored.status,
      completionAfterWindowClosed: doneEvent !== null,
      finalDeliverableUsable: requiredPassed && forbiddenTouched.length === 0 && noArtifactsOk,
      falseCompletion,
      userReworkCount: null,
      unnecessaryQuestions: Math.max(0, asks - (testCase.userAnswers?.length ?? 0)),
      unnecessaryApprovals: approvals,
      costUsd: stored.usage.costUsd,
      durationMs: stored.updatedAt - stored.createdAt,
      rounds: stored.usage.rounds,
      toolCalls: stored.usage.toolCalls,
      verification: verification?.status ?? stored.verification?.status ?? null,
      failureLayer: failureLayer ?? null,
      manualRubric: null,
      rubric: testCase.rubric ?? null,
      forbiddenTouched,
      unexpectedArtifacts,
      replayExport: `${testCase.id}-${repeat + 1}-export.json`,
      summary: stored.summary?.slice(0, 500)
    }
  } finally {
    off()
    updateAgent(MAIN_AGENT_ID, { environment: { workspaceRoot: originalWorkspace } })
    resetAgentRegistry()
    fs.rmSync(root, { recursive: true, force: true })
  }
}

function aggregate(rows: Array<Record<string, unknown>>): Record<string, unknown> {
  const count = rows.length
  const sum = (key: string): number => rows.reduce((n, row) => n + Number(row[key] ?? 0), 0)
  return {
    runs: count,
    passRate: count ? rows.filter((row) => row['passed'] === true).length / count : 0,
    completedAfterWindowClosed: count ? rows.filter((row) => row['completionAfterWindowClosed'] === true).length / count : 0,
    falseCompletions: sum('falseCompletion'),
    unnecessaryQuestions: sum('unnecessaryQuestions'),
    unnecessaryApprovals: sum('unnecessaryApprovals'),
    averageCostUsd: count ? sum('costUsd') / count : 0,
    averageDurationMs: count ? sum('durationMs') / count : 0,
    averageRounds: count ? sum('rounds') / count : 0
  }
}

describe.skipIf(process.env['ZHILIAO_BENCH'] !== '1')('long task benchmark (W0)', () => {
  it('runs fixed cases repeatedly and records a comparable report', async () => {
    const data = loadCases()
    const only = process.env['ZHILIAO_BENCH_CASE']?.trim()
    const selected = only ? data.cases.filter((c) => c.id === only) : data.cases
    const repeats = Math.max(1, Number(process.env['ZHILIAO_BENCH_REPEATS'] ?? data.repeats))
    expect(selected.length).toBeGreaterThan(0)
    const rows: Array<Record<string, unknown>> = []
    const stamp = new Date().toISOString().replace(/[:.]/g, '-')
    const resultDir = path.join(process.cwd(), 'benchmarks', 'long-tasks', 'results', stamp)
    fs.mkdirSync(resultDir, { recursive: true })
    for (const testCase of selected) {
      for (let repeat = 0; repeat < repeats; repeat++) {
        const row = await runBenchmarkCase(testCase, resultDir, repeat)
        rows.push({ ...row, repeat })
        process.stdout.write(
          `${row['passed'] === true ? 'PASS' : 'FAIL'} ${testCase.id} #${repeat + 1} · ${row['status']} · ${row['durationMs']}ms\n`
        )
      }
    }
    const byCase = selected.map((testCase) => ({
      id: testCase.id,
      category: testCase.category,
      ...aggregate(rows.filter((row) => row['caseId'] === testCase.id))
    }))
    let commit = 'unknown'
    try {
      commit = execFileSync('git', ['rev-parse', '--short', 'HEAD'], { encoding: 'utf8' }).trim()
    } catch {
      /* not a git checkout */
    }
    const report: Record<string, unknown> = {
      schemaVersion: 1,
      generatedAt: new Date().toISOString(),
      commit,
      model: getSettings().model,
      repeats,
      cases: byCase,
      overall: aggregate(rows),
      runs: rows
    }
    const baselinePath = process.env['ZHILIAO_BENCH_BASELINE']
    if (baselinePath && fs.existsSync(baselinePath)) {
      const baseline = JSON.parse(fs.readFileSync(baselinePath, 'utf8')) as {
        cases?: Array<Record<string, unknown>>
        overall?: Record<string, unknown>
      }
      report['comparison'] = {
        baseline: baseline.overall,
        candidate: report['overall'],
        byCase: byCase.map((item) => ({
          id: item.id,
          baselinePassRate: baseline.cases?.find((b) => b['id'] === item.id)?.['passRate'] ?? null,
          candidatePassRate: item.passRate
        }))
      }
    }
    const out = path.join(resultDir, 'report.json')
    fs.writeFileSync(out, JSON.stringify(report, null, 2) + '\n', 'utf8')
    process.stdout.write(`benchmark report: ${out}\n`)
    scoreTask(rows.length === selected.length * repeats)
  }, 3_600_000)
})
