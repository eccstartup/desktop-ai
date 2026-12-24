import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { skillManager } from '../src/main/skills/manager'

describe('skill supporting resources', () => {
  it('keeps a deleted override hidden until the skill is saved again', () => {
    const name = 'browser-search'
    const original = skillManager.readRaw(name)!
    try {
      expect(skillManager.save(name, original.content + '\nextra').ok).toBe(true)
      expect(skillManager.delete(name).ok).toBe(true)
      expect(skillManager.get(name)).toBeNull()
      expect(skillManager.save(name, original.content).ok).toBe(true)
      expect(skillManager.get(name)?.builtin).toBe(false)
    } finally {
      skillManager.delete(name)
      skillManager.toggle(name, true)
    }
  })

  it('lists and safely reads references/assets bundled with a skill', () => {
    const name = `ref-${Date.now()}`
    const root = path.join(os.tmpdir(), name)
    try {
      fs.mkdirSync(path.join(root, 'references'), { recursive: true })
      fs.mkdirSync(path.join(root, 'assets'), { recursive: true })
      fs.writeFileSync(
        path.join(root, 'SKILL.md'),
        `---\nname: ${name}\ndescription: skill with references\n---\n# Test\n`,
        'utf8'
      )
      fs.writeFileSync(path.join(root, 'references', 'guide.md'), '参考内容', 'utf8')
      fs.writeFileSync(path.join(root, 'assets', 'table.json'), '{"ok":true}', 'utf8')

      const imported = skillManager.importFolder(root)
      expect(imported.ok).toBe(true)
      const skill = skillManager.get(name)
      expect(skill?.resources).toEqual(
        expect.arrayContaining(['references/guide.md', 'assets/table.json'])
      )
      expect(skillManager.readResource(name, 'references/guide.md').content).toBe('参考内容')
      expect(skillManager.readResource(name, 'assets/table.json').content).toBe('{"ok":true}')
      expect(skillManager.readResource(name, '../SKILL.md').ok).toBe(false)
      expect(skillManager.readResource(name, 'scripts/x.sh').ok).toBe(false)
    } finally {
      skillManager.delete(name)
      fs.rmSync(root, { recursive: true, force: true })
    }
  })
})
