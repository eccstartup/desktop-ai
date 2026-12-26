import fs from 'node:fs'
import path from 'node:path'

export function listScripts(dir: string): string[] {
  const out: string[] = []
  const root = path.join(dir, 'scripts')
  try {
    const walk = (d: string, prefix: string): void => {
      for (const entry of fs.readdirSync(d, { withFileTypes: true })) {
        const rel = prefix ? `${prefix}/${entry.name}` : entry.name
        if (entry.isDirectory()) walk(path.join(d, entry.name), rel)
        else if (entry.isFile()) out.push(rel)
      }
    }
    if (fs.existsSync(root)) walk(root, '')
  } catch {
    /* ignore */
  }
  return out
}

export function listResources(dir: string): string[] {
  const out: string[] = []
  for (const folder of ['references', 'assets']) {
    const root = path.join(dir, folder)
    try {
      const walk = (d: string, prefix: string): void => {
        for (const entry of fs.readdirSync(d, { withFileTypes: true })) {
          const rel = prefix ? `${prefix}/${entry.name}` : entry.name
          if (entry.isDirectory()) walk(path.join(d, entry.name), rel)
          else if (entry.isFile()) out.push(`${folder}/${rel}`)
        }
      }
      if (fs.existsSync(root)) walk(root, '')
    } catch {
      /* ignore */
    }
  }
  return out
}

export function hasSymlink(dir: string): boolean {
  try {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (entry.isSymbolicLink()) return true
      if (entry.isDirectory() && hasSymlink(path.join(dir, entry.name))) return true
    }
  } catch {
    /* 读取失败的目录在导入时会自然失败 */
  }
  return false
}
