import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { KernelManager, satisfiesNodeRange } from '../src/main/kernel/manager'
import { readKernelState, verifyKernelSlot } from '../vendor/zhiliao-core/src/self/kernel-update'

const roots: string[] = []

function tempRoot(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'zhiliao-kernel-manager-'))
  roots.push(dir)
  return dir
}

afterEach(() => {
  for (const dir of roots.splice(0)) fs.rmSync(dir, { recursive: true, force: true })
})

function sha(file: string): string {
  return crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex')
}

function sourceDigest(dir: string): string {
  const hash = crypto.createHash('sha256')
  const walk = (current: string, prefix = ''): void => {
    for (const entry of fs.readdirSync(current, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      const relative = prefix ? `${prefix}/${entry.name}` : entry.name
      const absolute = path.join(current, entry.name)
      if (entry.isDirectory()) walk(absolute, relative)
      else if (entry.isFile()) {
        hash.update(relative)
        hash.update('\0')
        hash.update(fs.readFileSync(absolute))
        hash.update('\0')
      }
    }
  }
  walk(dir)
  return hash.digest('hex')
}

interface Harness {
  manager: KernelManager
  root: string
  sourceDir: string
  defaultDir: string
  extensionsRoot: string
  restarts: string[]
  setSelection: (id: string, trial: boolean) => void
  now: () => number
  advance: (ms: number) => void
}

function harness(
  builder?: ConstructorParameters<typeof KernelManager>[0]['runBuilder']
): Harness {
  const root = tempRoot()
  const resourcesRoot = path.join(root, 'resources')
  const defaultDir = path.join(resourcesRoot, 'default')
  fs.mkdirSync(path.join(defaultDir, 'dist'), { recursive: true })
  fs.writeFileSync(path.join(defaultDir, 'dist', 'index.js'), 'export const bundled = true\n')
  fs.writeFileSync(
    path.join(defaultDir, 'manifest.json'),
    JSON.stringify({ formatVersion: 1, name: 'zhiliao-kernel', kernelVersion: 'bundled', coreVersion: '0.1.0', builtAt: '', apiVersion: 1, compatibility: { hostApi: 1, extensionManifestVersions: [1], extensionStateFormatVersions: [1], extensionRunnerProtocols: [1] }, sourceDigest: '', entries: { index: 'dist/index.js' }, files: [] })
  )
  const sourceDir = path.join(root, 'source')
  fs.mkdirSync(sourceDir, { recursive: true })
  fs.writeFileSync(path.join(sourceDir, 'package.json'), JSON.stringify({ name: 'zhiliao-core', version: '0.1.0', type: 'module' }))
  fs.writeFileSync(path.join(sourceDir, 'index.ts'), 'export const value = 1\n')
  const extensionsRoot = path.join(root, 'extensions')
  fs.mkdirSync(extensionsRoot, { recursive: true })
  const restarts: string[] = []
  let selection: { id: string; dir: string; bundled: boolean; trial: boolean } = {
    id: 'bundled',
    dir: defaultDir,
    bundled: true,
    trial: false
  }
  let clock = 10_000
  const runBuilder: NonNullable<typeof builder> =
    builder ??
    (async (input) => {
      const digest = sourceDigest(input.sourceDir)
      const version = `0.1.0-${digest.slice(0, 8)}`
      fs.mkdirSync(path.join(input.outDir, 'dist'), { recursive: true })
      fs.writeFileSync(path.join(input.outDir, 'package.json'), JSON.stringify({ type: 'module' }))
      const entry = path.join(input.outDir, 'dist', 'index.js')
      fs.writeFileSync(entry, 'export const value = 2\n')
      const files = ['dist/index.js', 'package.json'].map((rel) => {
        const absolute = path.join(input.outDir, rel)
        return { path: rel, size: fs.statSync(absolute).size, sha256: sha(absolute) }
      })
      return {
        ok: true,
        stage: 'done',
        kernelVersion: version,
        durationMs: 10,
        tests: { ran: true, total: 2, passed: 2, failed: 0 },
        manifest: {
          formatVersion: 1,
          name: 'zhiliao-kernel',
          kernelVersion: version,
          coreVersion: '0.1.0',
          builtAt: new Date().toISOString(),
          apiVersion: 1,
          compatibility: {
            hostApi: 1,
            extensionManifestVersions: [1],
            extensionStateFormatVersions: [1],
            extensionRunnerProtocols: [1]
          },
          sourceDigest: digest,
          entries: { index: 'dist/index.js' },
          files
        }
      }
    })
  const manager = new KernelManager({
    root,
    resourcesRoot,
    defaultDir,
    sourceDir,
    extensionsRoot,
    selection: () => ({ ...selection }),
    now: () => clock,
    logger: () => undefined,
    restart: () => {
      restarts.push(String(clock))
    },
    restartDelayMs: 0,
    observationWindowMs: 10,
    runBuilder,
    prepareHandoff: () => undefined
  })
  return {
    manager,
    root,
    sourceDir,
    defaultDir,
    extensionsRoot,
    restarts,
    setSelection: (id, trial) => {
      const slotDir = path.join(root, 'versions', id)
      selection = { id, dir: slotDir, bundled: id === 'bundled', trial }
    },
    now: () => clock,
    advance: (ms) => {
      clock += ms
    }
  }
}

function writeIncompatibleExtension(extensionsRoot: string, agentId: string, extensionId: string): string {
  const agentDir = path.join(extensionsRoot, agentId)
  const version = '1.0.0'
  const manifestDir = path.join(agentDir, 'installed', extensionId.replace(/:/g, '__'), version)
  fs.mkdirSync(manifestDir, { recursive: true })
  fs.writeFileSync(
    path.join(manifestDir, 'manifest.json'),
    JSON.stringify({ formatVersion: 1, runtime: { engines: { node: '>=99.0.0' } } })
  )
  const stateFile = path.join(agentDir, 'state.json')
  fs.writeFileSync(
    stateFile,
    JSON.stringify({
      formatVersion: 1,
      records: {
        [extensionId]: {
          id: extensionId,
          enabled: true,
          status: 'active',
          activeVersion: version,
          installedVersions: [version],
          grantedScopes: [],
          grantedCredentials: [],
          installedAt: 1,
          updatedAt: 1,
          health: 'ready',
          history: []
        }
      },
      updatedAt: 1
    })
  )
  return stateFile
}

describe('desktop kernel manager', () => {
  it('builds, signs, activates, observes and promotes a kernel slot without touching the running version', async () => {
    const h = harness()
    const built = await h.manager.build()
    expect(built.ok).toBe(true)
    expect(built.slotId).toMatch(/^k-/)
    expect(built.tests?.passed).toBe(2)
    const state = readKernelState(h.root)!
    const slot = state.slots[built.slotId!]
    expect(slot.status).toBe('built')
    expect(() => verifyKernelSlot(h.root, built.slotId!, slot.path)).not.toThrow()
    expect(verifyKernelSlot(h.root, built.slotId!, slot.path).ok).toBe(true)
    // 构建不会自动切换当前版本
    expect(state.current).toBe('bundled')
    expect(state.candidate).toBeUndefined()

    const activated = await h.manager.activate(built.slotId)
    expect(activated.ok).toBe(true)
    expect(h.restarts.length).toBe(1)
    const afterActivate = readKernelState(h.root)!
    expect(afterActivate.candidate).toBe(built.slotId)
    expect(afterActivate.current).toBe('bundled')
    expect(afterActivate.stable).toBe('bundled')

    h.setSelection(built.slotId!, true)
    const started = h.manager.onStartup({ healthy: true })
    expect(started.ok).toBe(true)
    expect(readKernelState(h.root)!.observation?.slotId).toBe(built.slotId)
    await new Promise((resolve) => setTimeout(resolve, 40))
    const promoted = readKernelState(h.root)!
    expect(promoted.candidate).toBeUndefined()
    expect(promoted.current).toBe(built.slotId)
    expect(promoted.stable).toBe(built.slotId)
    expect(promoted.slots[built.slotId!].status).toBe('active')
    expect(promoted.slots.bundled.status).toBe('bundled')
    h.manager.stop()
  })

  it('rolls back a candidate that fails startup self-check and keeps the previous stable slot', async () => {
    const h = harness()
    const built = await h.manager.build()
    expect(built.ok).toBe(true)
    await h.manager.activate(built.slotId)
    h.setSelection(built.slotId!, true)
    const failed = h.manager.onStartup({ healthy: false, detail: '内核自检失败' })
    expect(failed.ok).toBe(true)
    expect(failed.rolledBackFrom).toBe(built.slotId)
    const state = readKernelState(h.root)!
    expect(state.candidate).toBeUndefined()
    expect(state.current).toBe('bundled')
    expect(state.slots[built.slotId!].status).toBe('failed')
    expect(state.lastRollbackReason).toContain('内核自检失败')
    expect(h.restarts.length).toBe(2)
    expect(h.manager.status().lastRollbackReason).toContain('内核自检失败')
    h.manager.stop()
  })

  it('reports build failures and keeps the last successful slot available', async () => {
    let fail = false
    const h = harness(async (input) => {
      if (fail) return { ok: false, stage: 'test', errors: ['内核测试失败（1 项）'], tests: { ran: true, total: 2, passed: 1, failed: 1 } }
      return harnessDefaultBuilder(input)
    })
    const good = await h.manager.build()
    expect(good.ok).toBe(true)
    fail = true
    const bad = await h.manager.build()
    expect(bad.ok).toBe(false)
    expect(bad.stage).toBe('test')
    const status = h.manager.status()
    expect(status.lastBuild?.ok).toBe(false)
    expect(status.lastBuild?.reason).toContain('内核测试失败')
    expect(status.slots.some((slot) => slot.id === good.slotId)).toBe(true)
    h.manager.stop()
  })

  it('disables incompatible extensions for a candidate and restores them on rollback', async () => {
    const h = harness()
    const stateFile = writeIncompatibleExtension(h.extensionsRoot, 'xiaobai', 'ext:demo')
    const built = await h.manager.build()
    expect(built.ok).toBe(true)
    const activated = await h.manager.activate(built.slotId)
    expect(activated.ok).toBe(true)
    const doc = JSON.parse(fs.readFileSync(stateFile, 'utf8')) as {
      records: Record<string, Record<string, unknown>>
    }
    expect(doc.records['ext:demo'].enabled).toBe(false)
    expect(doc.records['ext:demo'].status).toBe('disabled')
    expect(String(doc.records['ext:demo'].failureReason)).toContain('Node')
    expect(h.manager.status().incompatibleExtensions.length).toBe(1)
    const rolled = h.manager.rollback()
    expect(rolled.ok).toBe(true)
    const restored = JSON.parse(fs.readFileSync(stateFile, 'utf8')) as {
      records: Record<string, Record<string, unknown>>
    }
    expect(restored.records['ext:demo'].enabled).toBe(true)
    expect(restored.records['ext:demo'].status).toBe('active')
    expect(restored.records['ext:demo'].disabledByKernelSlot).toBeUndefined()
    h.manager.stop()
  })

  it('bounds kernel source edits to the managed copy and blocks traversal', async () => {
    const h = harness()
    const written = h.manager.writeSourceFile('self/example.ts', 'export const x = 1\n')
    expect(written.ok).toBe(true)
    expect(h.manager.readSourceFile('self/example.ts').content).toBe('export const x = 1\n')
    expect(h.manager.writeSourceFile('../outside.ts', 'x').ok).toBe(false)
    expect(h.manager.writeSourceFile('/tmp/outside.ts', 'x').ok).toBe(false)
    expect(h.manager.writeSourceFile('self/example.js', 'x').ok).toBe(false)
    expect(h.manager.listSourceFiles()).toContain('self/example.ts')
    h.manager.stop()
  })

  it('checks extension engine ranges', () => {
    expect(satisfiesNodeRange('26.15.1', '>=26')).toBe(true)
    expect(satisfiesNodeRange('24.23.0', '>=26')).toBe(false)
    expect(satisfiesNodeRange('26.1.0', '^26.0.0')).toBe(true)
    expect(satisfiesNodeRange('25.9.0', '^26.0.0')).toBe(false)
  })
})

async function harnessDefaultBuilder(input: {
  sourceDir: string
  outDir: string
}): Promise<{
  ok: boolean
  stage: string
  kernelVersion?: string
  manifest?: Record<string, unknown>
  tests?: { ran: boolean; total: number; passed: number; failed: number }
  errors?: string[]
}> {
  const digest = sourceDigest(input.sourceDir)
  const version = `0.1.0-${digest.slice(0, 8)}`
  fs.mkdirSync(path.join(input.outDir, 'dist'), { recursive: true })
  fs.writeFileSync(path.join(input.outDir, 'package.json'), JSON.stringify({ type: 'module' }))
  const entry = path.join(input.outDir, 'dist', 'index.js')
  fs.writeFileSync(entry, 'export const value = 2\n')
  const files = ['dist/index.js', 'package.json'].map((rel) => {
    const absolute = path.join(input.outDir, rel)
    return { path: rel, size: fs.statSync(absolute).size, sha256: sha(absolute) }
  })
  return {
    ok: true,
    stage: 'done',
    kernelVersion: version,
    durationMs: 10,
    tests: { ran: true, total: 2, passed: 2, failed: 0 },
    manifest: {
      formatVersion: 1,
      name: 'zhiliao-kernel',
      kernelVersion: version,
      coreVersion: '0.1.0',
      builtAt: new Date().toISOString(),
      apiVersion: 1,
      compatibility: {
        hostApi: 1,
        extensionManifestVersions: [1],
        extensionStateFormatVersions: [1],
        extensionRunnerProtocols: [1]
      },
      sourceDigest: digest,
      entries: { index: 'dist/index.js' },
      files
    }
  }
}
