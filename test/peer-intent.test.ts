import { describe, expect, it } from 'vitest'
import { looksLikePeerRequest } from '../src/shared/peer-intent'

describe('peer request detection', () => {
  it('routes messages that name a peer identity', () => {
    expect(looksLikePeerRequest('你和小美说句话', ['小美', '小工'])).toBe(true)
    expect(looksLikePeerRequest('让小工把测试修一下', ['小美', '小工'])).toBe(true)
    expect(looksLikePeerRequest('问问新来的助手进展', ['新来的助手'])).toBe(true)
  })

  it('routes generic questions about peers on the desktop', () => {
    expect(looksLikePeerRequest('你看看桌面上还有哪一个智能', [])).toBe(true)
    expect(looksLikePeerRequest('桌面上现在有哪些宠物？', [])).toBe(true)
    expect(looksLikePeerRequest('帮我联系其他智能体', [])).toBe(true)
    expect(looksLikePeerRequest('这里还有别的助手吗', [])).toBe(true)
  })

  it('leaves ordinary chat alone', () => {
    expect(looksLikePeerRequest('今天上海天气怎么样', ['小美', '小工'])).toBe(false)
    expect(looksLikePeerRequest('帮我解释一下边际成本', ['小美', '小工'])).toBe(false)
    expect(looksLikePeerRequest('桌面上这个图标是什么意思', ['小美'])).toBe(false)
    expect(looksLikePeerRequest('', ['小美'])).toBe(false)
  })
})
