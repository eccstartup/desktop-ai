import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import { KernelManager } from '../src/main/kernel/manager'
import { readKernelState } from '../vendor/zhiliao-core/src/self/kernel-update'

const repo = process.cwd()
const resources = path.join(repo, 'out', 'kernel')
const available = fs.existsSync(path.join(resources, 'builder.mjs')) && fs.existsSync(path.join(resources, 'source'))
// 完整内核编译 + 75 项内核测试较慢且会和并行测试争资源；需要时显式开启：
// ZHILIAO_KERNEL_REAL_BUILD=1 npx vitest run test/kernel-real-build.test.ts
const enabled = available && process.env['ZHILIAO_KERNEL_REAL_BUILD'] === '1'
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'zhiliao-kernel-real-'))
const restarts: string[] = []

afterAll(() => {
  fs.rmSync(root, { recursive: true, force: true })
})

describe.skipIf(!enabled)('real in-app kernel build', () => {
  it(
    'compiles, tests and signs a modified managed kernel source with the bundled offline toolchain',
    async () => {
      const sourceDir = path.join(root, 'source')
      fs.cpSync(path.join(resources, 'source'), sourceDir, { recursive: true })
      const defaultDir = path.join(resources, 'default')
      const manager = new KernelManager({
        root: path.join(root, 'kernel'),
        resourcesRoot: resources,
        defaultDir,
        sourceDir,
        extensionsRoot: path.join(root, 'extensions'),
        selection: () => {
          const state = readKernelState(path.join(root, 'kernel'))
          if (state?.candidate) {
            return {
              id: state.candidate,
              dir: path.join(root, 'kernel', 'versions', state.candidate),
              bundled: false,
              trial: true
            }
          }
          return { id: 'bundled', dir: defaultDir, bundled: true, trial: false }
        },
        logger: () => undefined,
        restart: () => restarts.push('restart'),
        restartDelayMs: 0,
        observationWindowMs: 10,
        prepareHandoff: () => undefined
      })
      const first = await manager.build()
      expect(first.ok, first.reason).toBe(true)
      expect(first.tests?.failed).toBe(0)
      expect(first.tests?.passed).toBeGreaterThanOrEqual(70)
      expect(first.slotId).toMatch(/^k-/)

      const written = manager.writeSourceFile(
        'self/self-growth-marker.ts',
        "export const SELF_GROWTH_MARKER = 'built by zhiliao itself'\n"
      )
      expect(written.ok).toBe(true)
      const second = await manager.build()
      expect(second.ok, second.reason).toBe(true)
      expect(second.slotId).not.toBe(first.slotId)
      expect(second.sourceDigest).not.toBe(first.sourceDigest)
      const activated = await manager.activate(second.slotId)
      expect(activated.ok).toBe(true)
      expect(restarts.length).toBe(1)
      expect(readKernelState(path.join(root, 'kernel'))?.candidate).toBe(second.slotId)
      const startup = manager.onStartup({ healthy: true })
      expect(startup.ok).toBe(true)
      await new Promise((resolve) => setTimeout(resolve, 40))
      const state = readKernelState(path.join(root, 'kernel'))!
      expect(state.current).toBe(second.slotId)
      expect(state.stable).toBe(second.slotId)
      expect(state.candidate).toBeUndefined()
      manager.stop()
    },
    180_000
  )
})
