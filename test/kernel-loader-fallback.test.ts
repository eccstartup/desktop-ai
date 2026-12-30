import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import {
  activateKernelSlot,
  ensureKernelSigningKey,
  ensureKernelState,
  kernelSlotDir,
  readKernelState,
  registerKernelSlot,
  signKernelManifest
} from '../vendor/zhiliao-core/src/self/kernel-update'

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'zhiliao-kernel-fallback-'))
const resources = path.join(root, 'resources')
const defaultDir = path.join(resources, 'default')
fs.mkdirSync(path.join(defaultDir, 'dist'), { recursive: true })
fs.writeFileSync(path.join(defaultDir, 'package.json'), JSON.stringify({ type: 'module' }))
fs.writeFileSync(path.join(defaultDir, 'dist', 'index.js'), 'export function runKernelSelfCheck() { return { ok: true, apiVersion: 1, checks: [] } }\n')
const kernelRoot = path.join(root, 'user-kernel')
process.env['ZHILIAO_KERNEL_ROOT'] = kernelRoot
process.env['ZHILIAO_KERNEL_RESOURCES'] = resources
process.env['ZHILIAO_KERNEL_DEFAULT'] = defaultDir
ensureKernelSigningKey(kernelRoot)
ensureKernelState(kernelRoot, defaultDir)
const badId = 'k-bad'
const badDir = kernelSlotDir(kernelRoot, badId)
fs.mkdirSync(path.join(badDir, 'dist'), { recursive: true })
fs.writeFileSync(path.join(badDir, 'package.json'), JSON.stringify({ type: 'module' }))
fs.writeFileSync(path.join(badDir, 'dist', 'index.js'), 'throw new Error("bad kernel entry")\n')
const entry = path.join(badDir, 'dist', 'index.js')
const manifest = signKernelManifest(kernelRoot, {
  formatVersion: 1,
  name: 'zhiliao-kernel',
  kernelVersion: '0.1.0-bad',
  coreVersion: '0.1.0',
  builtAt: new Date().toISOString(),
  apiVersion: 1,
  compatibility: {
    hostApi: 1,
    extensionManifestVersions: [1],
    extensionStateFormatVersions: [1],
    extensionRunnerProtocols: [1]
  },
  sourceDigest: crypto.createHash('sha256').update('bad').digest('hex'),
  entries: { index: 'dist/index.js' },
  files: [
    {
      path: 'dist/index.js',
      size: fs.statSync(entry).size,
      sha256: crypto.createHash('sha256').update(fs.readFileSync(entry)).digest('hex')
    }
  ]
})
fs.writeFileSync(path.join(badDir, 'manifest.json'), JSON.stringify(manifest, null, 2))
registerKernelSlot(kernelRoot, {
  id: badId,
  kernelVersion: manifest.kernelVersion,
  path: badDir,
  apiVersion: 1,
  compatibility: manifest.compatibility,
  sourceDigest: manifest.sourceDigest
})
const activated = activateKernelSlot(kernelRoot, badId)
if (!activated.ok) throw new Error(activated.reason)

import { preflightKernel } from '../src/main/kernel/loader'

afterAll(() => {
  fs.rmSync(root, { recursive: true, force: true })
})

describe('stable kernel loader fallback', () => {
  it('marks a candidate that fails to load and falls back to the bundled kernel', () => {
    const selected = preflightKernel()
    expect(selected.id).toBe('bundled')
    expect(selected.rolledBackFrom).toBe(badId)
    const state = readKernelState(kernelRoot)!
    expect(state.candidate).toBeUndefined()
    expect(state.slots[badId].status).toBe('failed')
    expect(state.lastRollbackReason).toContain('启动加载失败')
  })
})
