import type { ZhiliaoApi } from '../../shared/api'

declare global {
  interface Window {
    zhiliao: ZhiliaoApi
  }
}

export {}
