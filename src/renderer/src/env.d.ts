import type { ZhiliaoApi } from '../../shared/api'

declare global {
  /** 构建时的 package.json version，由 Vite define 注入。 */
  const __APP_VERSION__: string
  interface Window {
    zhiliao: ZhiliaoApi
  }
}

export {}
