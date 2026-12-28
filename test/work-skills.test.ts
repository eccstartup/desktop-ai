import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { BUILTIN_SKILLS } from '../src/main/skills/builtin'
import { skillMatchScore } from '../src/shared/skill-intent'
import { collectPreflightFacts, formatPreflightFacts } from '../src/main/agent/task-preflight'

const WORK_SKILLS = ['research-decision-memo', 'code-change', 'data-analysis', 'document-delivery'] as const

describe('内置工作 Skills', () => {
  it('四类方法都有明确触发、不适用、输出、质量门槛和失败换法', () => {
    for (const name of WORK_SKILLS) {
      const skill = BUILTIN_SKILLS.find((item) => item.name === name)
      expect(skill, name).toBeTruthy()
      expect(skill?.description).toContain('不适用于')
      expect(skill?.body).toContain('# 何时用')
      expect(skill?.body).toContain('# 何时不用')
      expect(skill?.body).toContain('# 输出形态')
      expect(skill?.body).toContain('# 质量门槛')
      expect(skill?.body).toContain('失败后的换法')
      expect(skill?.triggers.length).toBeGreaterThan(0)
    }
  })

  it('正反例只命中合适的工作方法', () => {
    const cases = JSON.parse(
      fs.readFileSync(path.join(process.cwd(), 'benchmarks', 'work-skills', 'triggers.json'), 'utf8')
    ) as { cases: Array<{ input: string; expect: string | null; not: string[] }> }
    expect(cases.cases.length).toBeGreaterThanOrEqual(8)
    for (const item of cases.cases) {
      for (const name of WORK_SKILLS) {
        const skill = BUILTIN_SKILLS.find((candidate) => candidate.name === name)!
        const matched = skillMatchScore(item.input, skill) > 0
        if (name === item.expect) expect(matched, `${item.input} → ${name}`).toBe(true)
        if (item.not.includes(name)) expect(matched, `${item.input} 不应触发 ${name}`).toBe(false)
      }
    }
  })
})

describe('宿主只读预检', () => {
  it('读取项目类型、测试命令和 CSV 结构并标出来源', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'zhiliao-preflight-'))
    try {
      fs.writeFileSync(
        path.join(root, 'package.json'),
        JSON.stringify({ name: 'fixture', scripts: { test: 'node test.js', build: 'node build.js' } })
      )
      fs.writeFileSync(path.join(root, 'data.csv'), 'region,amount\n华东,10\n华北,\n')
      const facts = await collectPreflightFacts({
        workspaceRoot: root,
        goal: '修复代码并分析 data.csv',
        kinds: ['code', 'data']
      })
      expect(facts.projectTypes).toContain('node')
      expect(facts.testCommands.some((c) => c.command === 'npm run test' && c.source.includes('package.json'))).toBe(true)
      expect(facts.dataSources[0]?.format).toBe('csv')
      expect(facts.dataSources[0]?.headers).toEqual(['region', 'amount'])
      expect(facts.dataSources[0]?.rows).toBe(2)
      const text = formatPreflightFacts(facts)
      expect(text).toContain('npm run test')
      expect(text).toContain('region、amount')
    } finally {
      fs.rmSync(root, { recursive: true, force: true })
    }
  })

  it('查不到项目命令时明确写未知而不是猜', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'zhiliao-preflight-empty-'))
    try {
      const facts = await collectPreflightFacts({ workspaceRoot: root, goal: '修 bug', kinds: ['code'] })
      expect(facts.testCommands).toEqual([])
      expect(formatPreflightFacts(facts)).toContain('未查到')
    } finally {
      fs.rmSync(root, { recursive: true, force: true })
    }
  })
})
