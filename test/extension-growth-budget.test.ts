import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'

const testData = fs.mkdtempSync(path.join(os.tmpdir(), 'zhiliao-growth-budget-'))
process.env['ZHILIAO_TEST_USER_DATA'] = testData

import { getSettings, setSettings } from '../src/main/store'
import {
  beginGrowthModelCall,
  finishGrowthModelCall,
  growthModelUsageForRecord,
  readGrowthBudget
} from '../src/main/extensions/budget'

afterAll(() => {
  fs.rmSync(testData, { recursive: true, force: true })
})

function setBudget(limits: {
  acquisitionMaxCallsPerDay: number
  acquisitionMaxTokensPerDay: number
  acquisitionMaxCostUsdPerDay: number
}): void {
  setSettings({ selfEvolution: { ...getSettings().selfEvolution, ...limits } })
}

describe('extension acquisition model budget', () => {
  it('enforces daily calls / tokens / cost and records usage per attempt', () => {
    setBudget({ acquisitionMaxCallsPerDay: 2, acquisitionMaxTokensPerDay: 200, acquisitionMaxCostUsdPerDay: 1 })
    const day = new Date(2026, 5, 1, 10, 0, 0).getTime()
    const first = beginGrowthModelCall('xiaobai', 'growth-1', day)
    expect(first.ok).toBe(true)
    finishGrowthModelCall('xiaobai', first.entryId!, { promptTokens: 60, completionTokens: 40, costUsd: 0.2 }, undefined, day)
    const second = beginGrowthModelCall('xiaobai', 'growth-1', day)
    expect(second.ok).toBe(true)
    finishGrowthModelCall(
      'xiaobai',
      second.entryId!,
      { promptTokens: 20, completionTokens: 10, costUsd: 0.1 },
      '作者失败：模型输出无效',
      day
    )
    const third = beginGrowthModelCall('xiaobai', 'growth-1', day)
    expect(third.ok).toBe(false)
    expect(third.reason).toContain('调用已达上限')
    const usage = growthModelUsageForRecord('xiaobai', 'growth-1', day)
    expect(usage.modelCalls).toBe(2)
    expect(usage.promptTokens).toBe(80)
    expect(usage.completionTokens).toBe(50)
    expect(usage.costUsd).toBeCloseTo(0.3)
    expect(usage.attemptDetails).toHaveLength(2)
    expect(usage.attemptDetails[1].error).toContain('模型输出无效')
    const budget = readGrowthBudget('xiaobai', day)
    expect(budget.calls).toBe(2)

    // 次日重置计数。
    const nextDay = day + 24 * 60 * 60_000
    expect(beginGrowthModelCall('xiaobai', 'growth-2', nextDay).ok).toBe(true)
  })

  it('stops on token and cost caps independently of call count', () => {
    setBudget({ acquisitionMaxCallsPerDay: 10, acquisitionMaxTokensPerDay: 100, acquisitionMaxCostUsdPerDay: 0.5 })
    const day = new Date(2026, 5, 2, 10, 0, 0).getTime()
    const tokenCall = beginGrowthModelCall('xiaobai', 'growth-token', day)
    expect(tokenCall.ok).toBe(true)
    finishGrowthModelCall('xiaobai', tokenCall.entryId!, { promptTokens: 80, completionTokens: 30, costUsd: 0.1 }, undefined, day)
    const tokenBlocked = beginGrowthModelCall('xiaobai', 'growth-token', day)
    expect(tokenBlocked.ok).toBe(false)
    expect(tokenBlocked.reason).toContain('token 已达上限')

    const day2 = day + 24 * 60 * 60_000
    const costCall = beginGrowthModelCall('xiaobai', 'growth-cost', day2)
    expect(costCall.ok).toBe(true)
    finishGrowthModelCall('xiaobai', costCall.entryId!, { promptTokens: 1, completionTokens: 1, costUsd: 0.6 }, undefined, day2)
    const costBlocked = beginGrowthModelCall('xiaobai', 'growth-cost', day2)
    expect(costBlocked.ok).toBe(false)
    expect(costBlocked.reason).toContain('费用已达上限')
  })
})
