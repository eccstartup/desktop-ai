import { afterEach, describe, expect, it } from 'vitest'
import { listAvailableSkillMetas } from '../src/main/capability/skill-scope'
import { MAIN_AGENT_ID } from '../src/shared/agents'
import {
  createAgent,
  deleteAgent,
  resetAgentRegistry
} from '../src/main/agents/identity-registry'

const created: string[] = []

afterEach(() => {
  for (const id of created.splice(0)) deleteAgent(id)
  resetAgentRegistry()
})

describe('skills available to the lightweight chat path', () => {
  it('lists the enabled builtin skills for the main identity', () => {
    const names = listAvailableSkillMetas(MAIN_AGENT_ID).map((skill) => skill.name)
    expect(names).toContain('browser-search')
    expect(names).toContain('mac-settings')
  })

  it('honours the identity skill allowlist', () => {
    const result = createAgent({
      name: '限定技能',
      environment: { tools: { enabled: '*', skills: ['browser-search'] } }
    })
    expect(result.ok).toBe(true)
    const id = result.agent!.id
    created.push(id)
    expect(listAvailableSkillMetas(id).map((skill) => skill.name)).toEqual(['browser-search'])
  })
})
