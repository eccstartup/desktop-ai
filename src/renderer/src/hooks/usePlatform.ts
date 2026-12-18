import { useEffect, useState } from 'react'
import type { PlatformInfo } from '../../../shared/platform'

let cached: PlatformInfo | null = null
let pending: Promise<PlatformInfo> | null = null

/** 读取主进程的平台能力；多个组件共享同一个请求和缓存 */
export function usePlatformInfo(): PlatformInfo | null {
  const [info, setInfo] = useState<PlatformInfo | null>(cached)

  useEffect(() => {
    if (cached) {
      setInfo(cached)
      return
    }
    if (!pending) {
      pending = window.zhiliao
        .platformInfo()
        .then((value) => {
          cached = value
          return value
        })
        .catch((err) => {
          pending = null
          throw err
        })
    }
    let alive = true
    void pending
      .then((value) => {
        if (alive) setInfo(value)
      })
      .catch(() => undefined)
    return () => {
      alive = false
    }
  }, [])

  return info
}

/** 异步平台信息返回前的文字兜底：用 UA 判断是否 Windows，避免先闪一下「桌面」 */
export function fallbackDesktopUnit(): 'space' | 'display' {
  return typeof navigator !== 'undefined' && /Windows/i.test(navigator.userAgent) ? 'display' : 'space'
}

export function fallbackPlatform(): PlatformInfo['platform'] {
  if (typeof navigator === 'undefined') return 'macos'
  if (/Windows/i.test(navigator.userAgent)) return 'windows'
  return 'macos'
}
