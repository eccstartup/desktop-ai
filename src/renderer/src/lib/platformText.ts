/** 渲染层里给提示文案用的最小平台判断；需要能力矩阵时用 usePlatformInfo。 */
export const IS_WINDOWS_UI =
  typeof navigator !== 'undefined' && /Windows/i.test(navigator.userAgent)

export function platformText(mac: string, windows: string): string {
  return IS_WINDOWS_UI ? windows : mac
}
