/**
 * Skill 感知与入口分流共用的纯函数。
 *
 * 秒懂 / 展开 / 往外挖 / 语音的轻量问答默认没有工具，也不会去调用
 * load_skill。只靠「技能」「帮我」这类关键词分流，会把「关闭录音服务」
 * 这种正好命中某个 Skill 的请求留在轻量问答里，回答就只能靠通用知识。
 *
 * 这里按 Skill 自己声明的名称和 triggers 做一次确定的初筛：命中后由
 * ChatApp 交给 Agent Runtime，那里才有完整的 Skill 索引、load_skill 和工具。
 */

export interface SkillMatchHint {
  name: string
  description: string
  triggers: readonly string[]
}

/** 名称或触发词命中时记 2 分；与运行时 / 管理器的 Skill 索引排序口径一致。 */
export function skillMatchScore(
  text: string,
  skill: Pick<SkillMatchHint, 'name' | 'triggers'>
): number {
  const input = text.trim().toLowerCase()
  if (!input) return 0
  let score = 0
  const name = skill.name.trim().toLowerCase()
  if (name && input.includes(name)) score += 2
  for (const raw of skill.triggers ?? []) {
    const trigger = typeof raw === 'string' ? raw.trim().toLowerCase() : ''
    if (trigger && input.includes(trigger)) score += 2
  }
  return score
}

/** 这条输入是否在说某个当前可用的 Skill（名称或触发词）。 */
export function looksLikeSkillRequest(
  text: string,
  skills: readonly SkillMatchHint[] = []
): boolean {
  return skills.some((skill) => skillMatchScore(text, skill) > 0)
}

/** 按与输入的相关度排序；同分时按名称稳定排序。不改原数组。 */
export function sortSkillsForText<T extends SkillMatchHint>(
  skills: readonly T[],
  text: string
): T[] {
  return skills
    .slice()
    .sort(
      (a, b) =>
        skillMatchScore(text, b) - skillMatchScore(text, a) || a.name.localeCompare(b.name)
    )
}
