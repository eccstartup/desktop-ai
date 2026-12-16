/**
 * 判断一句话是否在说「桌面上的其他智能体」。
 *
 * 普通问答不会带上 Agent 工具；只有把这类请求交给 Agent Runtime，
 * 它才能看到对等智能体名单并调用 message_agent / call_agent。
 */
export function looksLikePeerRequest(text: string, peerNames: readonly string[] = []): boolean {
  const input = text.trim()
  if (!input) return false

  // 用户直接点名某个对等身份：「你和小美说句话」「让小工修一下」。
  // 名字可能由用户自定义，所以不能只匹配内置的小美 / 小工 / 小蜜。
  for (const rawName of peerNames) {
    const name = rawName.trim()
    if (name && input.includes(name)) return true
  }

  // 泛指智能体 / 对等协作：其他智能体、别的智能体、对等智能体等。
  if (/(智能体|对等智能|其他智能|别的智能|另一(?:个|只)?智能|协作伙伴|协作对象)/.test(input)) {
    return true
  }

  // 询问桌面上还有谁：桌面上还有哪一个智能 / 桌面上有哪些宠物。
  if (
    /(桌面上|桌面里).{0,12}(?:还有|有哪|哪一|哪个|哪些|几个|谁|什么).{0,8}(?:智能|宠物)/.test(
      input
    )
  ) {
    return true
  }

  // 没点名但问另一个助手 / 宠物：还有哪些助手、有没有别的宠物。
  return /(?:还有|有哪|哪一|哪个|哪些|几个|谁).{0,6}(?:其他|别的)?(?:助手|宠物)/.test(input)
}
