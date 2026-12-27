/**
 * 轻量问答的 Skill 感知 / ChatApp 的入口分流所看到的 Skill 列表。
 *
 * 它必须和 Runtime 的 TaskCapabilityPlan 用同一套收窄规则，否则轻量问答会
 * 推荐一个当前身份根本用不了的 Skill（反过来，入口分流也会白白交给 Runtime）：
 * - 全局 Skills 开关；
 * - skillManager.list() 已过滤单个 Skill 的启停与所属能力包的启停；
 * - 身份的 tools.skills 白名单；
 * - 能力包安装记录的 enabledAgentIds 身份范围。
 */
import type { SkillMeta } from '../../shared/agent'
import { resolveAgentEnvironment } from '../agents/identity-registry'
import { skillManager } from '../skills/manager'
import { getSettings } from '../store'
import { listInstalledSkills } from './installed-skills'
import { readInstallRecords } from './records'

export function listAvailableSkillMetas(agentId: string): SkillMeta[] {
  const settings = getSettings()
  if (settings.skills?.enabled === false) return []
  const allowed = resolveAgentEnvironment(agentId).tools.skills
  const installed = listInstalledSkills()
  const scopes = new Map(readInstallRecords().map((record) => [record.id, record.enabledAgentIds]))
  return skillManager.metas().filter((meta) => {
    if (Array.isArray(allowed) && !allowed.includes(meta.name)) return false
    const entry = installed.find(
      (item) => item.skill.name === meta.name && item.skill.dir === meta.dir
    )
    if (entry) {
      const scope = scopes.get(entry.installationId)
      if (Array.isArray(scope) && scope.length > 0 && !scope.includes(agentId)) return false
    }
    return true
  })
}
