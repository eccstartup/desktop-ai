import crypto from 'node:crypto'
import type { SkillCandidate } from '../../shared/agent'
import { readDataJson, writeDataJson } from '../store'
import { skillManager } from './manager'

const FILE = 'skills-candidates.json'

export function listCandidates(): SkillCandidate[] {
  return readDataJson<SkillCandidate[]>(FILE, []).sort((a, b) => b.createdAt - a.createdAt)
}

export function addCandidate(input: {
  name?: string
  description: string
  body: string
  taskId: string
  goal: string
}): SkillCandidate {
  const list = listCandidates()
  const base = (input.name ?? `auto-${input.taskId.replace(/[^a-z0-9]/gi, '').slice(-6).toLowerCase()}`)
    .toLowerCase()
    .replace(/[^a-z0-9-]/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 48) || `auto-${crypto.randomBytes(3).toString('hex')}`
  let name = base
  let i = 2
  while (skillManager.get(name) || list.some((c) => c.name === name)) {
    name = `${base.slice(0, 44)}-${i++}`
  }
  const candidate: SkillCandidate = {
    id: `sc_${crypto.randomBytes(4).toString('hex')}`,
    name,
    description: input.description.slice(0, 200),
    body: input.body.slice(0, 60_000),
    taskId: input.taskId,
    goal: input.goal.slice(0, 500),
    createdAt: Date.now()
  }
  list.unshift(candidate)
  writeDataJson(FILE, list.slice(0, 50))
  return candidate
}

export function acceptCandidate(id: string): { ok: boolean; name?: string; error?: string } {
  const list = listCandidates()
  const c = list.find((x) => x.id === id)
  if (!c) return { ok: false, error: '候选不存在' }
  const content = [
    '---',
    `name: ${c.name}`,
    `description: ${c.description.replace(/\n/g, ' ')}`,
    'version: 1',
    'triggers: []',
    'tools: []',
    'risk: ui',
    '---',
    '',
    c.body
  ].join('\n')
  const res = skillManager.save(c.name, content)
  if (!res.ok) return { ok: false, error: res.error }
  writeDataJson(
    FILE,
    list.filter((x) => x.id !== id)
  )
  return { ok: true, name: c.name }
}

export function dismissCandidate(id: string): { ok: boolean } {
  writeDataJson(
    FILE,
    listCandidates().filter((x) => x.id !== id)
  )
  return { ok: true }
}
