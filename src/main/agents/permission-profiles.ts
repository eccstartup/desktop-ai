import type { PermissionProfile } from '../../shared/agents'

/**
 * 内置权限档案。身份环境只能引用这些档案（或在全局上限内收紧），
 * 不能通过选择档案关闭全局危险命令拦截、系统路径保护、确认策略或系统权限提示。
 */
export const PERMISSION_PROFILES: Record<string, PermissionProfile> = {
  default: {
    id: 'default',
    name: '默认',
    description: '允许全部可用工具；继续遵守全局确认设置和硬安全规则；文件工具限制在工作区内',
    allowOutsideWorkspace: false
  },
  readonly: {
    id: 'readonly',
    name: '只读',
    description: '只允许只读 / 网络查询类工具，禁止界面操作、写入和执行',
    allowRisks: ['safe', 'network'],
    confirmRisks: ['network'],
    allowOutsideWorkspace: false
  },
  strict: {
    id: 'strict',
    name: '严格确认',
    description: '允许全部工具，但界面操作、写入、执行与联网每一步都要确认',
    confirmRisks: ['ui', 'write', 'exec', 'network'],
    allowOutsideWorkspace: false
  }
}

export const DEFAULT_PERMISSION_PROFILE_ID = 'default'

export function getPermissionProfile(id?: string): PermissionProfile {
  return (id && PERMISSION_PROFILES[id]) || PERMISSION_PROFILES[DEFAULT_PERMISSION_PROFILE_ID]
}

export function isValidPermissionProfile(id: string): boolean {
  return Object.prototype.hasOwnProperty.call(PERMISSION_PROFILES, id)
}

export function listPermissionProfiles(): PermissionProfile[] {
  return Object.values(PERMISSION_PROFILES)
}
