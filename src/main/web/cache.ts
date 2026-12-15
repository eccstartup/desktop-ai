import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { dataDir } from '../store'

interface Entry {
  key: string
  ts: number
  ttl: number
  value: unknown
}

const MAX_MEM = 100

export class WebCache {
  private mem = new Map<string, Entry>()

  private dir(): string {
    return path.join(dataDir(), 'cache', 'web')
  }

  private file(key: string): string {
    return path.join(this.dir(), `${crypto.createHash('sha1').update(key).digest('hex')}.json`)
  }

  private getEntry(key: string): Entry | null {
    const hit = this.mem.get(key)
    const now = Date.now()
    if (hit) {
      if (now - hit.ts > hit.ttl) {
        this.mem.delete(key)
        return null
      }
      this.mem.delete(key)
      this.mem.set(key, hit)
      return hit
    }
    try {
      const entry = JSON.parse(fs.readFileSync(this.file(key), 'utf8')) as Entry
      if (now - entry.ts > entry.ttl) {
        fs.rmSync(this.file(key), { force: true })
        return null
      }
      this.mem.set(key, entry)
      return entry
    } catch {
      return null
    }
  }

  get<T>(key: string): T | null {
    const e = this.getEntry(key)
    return e ? (e.value as T) : null
  }

  set(key: string, value: unknown, ttlMs: number): void {
    const entry: Entry = { key, ts: Date.now(), ttl: ttlMs, value }
    this.mem.set(key, entry)
    while (this.mem.size > MAX_MEM) {
      const oldest = this.mem.keys().next().value
      if (oldest === undefined) break
      this.mem.delete(oldest)
    }
    try {
      fs.mkdirSync(this.dir(), { recursive: true })
      fs.writeFileSync(this.file(key), JSON.stringify(entry), { encoding: 'utf8', mode: 0o600 })
    } catch {
      /* ignore */
    }
  }

  clear(): void {
    this.mem.clear()
    try {
      fs.rmSync(this.dir(), { recursive: true, force: true })
    } catch {
      /* ignore */
    }
  }
}

export const webCache = new WebCache()
