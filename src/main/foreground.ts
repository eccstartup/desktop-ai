export interface ForegroundApp {
  pid: number
  name: string
}

let lastForeground: ForegroundApp | null = null
const listeners = new Set<(app: ForegroundApp) => void>()

/** 监听用户前台应用变化（自动化 app 触发器使用） */
export function onForegroundChange(cb: (app: ForegroundApp) => void): () => void {
  listeners.add(cb)
  return () => listeners.delete(cb)
}

export function getLastForeground(): ForegroundApp | null {
  return lastForeground
}

/** 记录前台应用；变了才通知。返回是否有变化。 */
export function setLastForeground(app: ForegroundApp): boolean {
  const changed = !lastForeground || lastForeground.pid !== app.pid || lastForeground.name !== app.name
  lastForeground = app
  if (changed) {
    for (const cb of listeners) {
      try {
        cb(app)
      } catch {
        /* ignore */
      }
    }
  }
  return changed
}
