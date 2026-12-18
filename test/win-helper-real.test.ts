import { afterAll, describe, expect, it } from 'vitest'
import {
  resolveHelperPath,
  requestWindowsHelper,
  stopWindowsHelper
} from '../src/main/platform/win/helper'

/**
 * 真机集成测试：只跑在 Windows CI 上。验证 helper 能被编译、启动并完成协议握手；
 * UIA/输入类命令需要交互式桌面，留给手工验收，不在这里依赖。
 */
const helperPresent = process.platform === 'win32' && resolveHelperPath() !== ''

describe.runIf(helperPresent)('Windows helper binary', () => {
  afterAll(() => {
    stopWindowsHelper()
  })

  it('starts and answers ping', async () => {
    expect(resolveHelperPath()).not.toBe('')
    const ping = await requestWindowsHelper<{
      version: number
      os: string
      elevated: boolean
      dpiAware: boolean
      uia: boolean
    }>('ping', {}, 15_000)
    expect(ping.version).toBe(1)
    expect(typeof ping.os).toBe('string')
    expect(typeof ping.elevated).toBe('boolean')
    expect(typeof ping.dpiAware).toBe('boolean')
    expect(typeof ping.uia).toBe('boolean')
  })
})
