import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import Module from 'node:module'
import { afterAll, describe, expect, it } from 'vitest'

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'zhiliao-kernel-loader-'))
const resources = path.join(root, 'resources')
const defaultDir = path.join(resources, 'default')
fs.mkdirSync(path.join(defaultDir, 'dist'), { recursive: true })
fs.writeFileSync(path.join(defaultDir, 'package.json'), JSON.stringify({ type: 'module' }))
fs.writeFileSync(path.join(defaultDir, 'dist', 'index.js'), 'export { answer } from "./extra.js"\nexport function runKernelSelfCheck() { return { ok: true, apiVersion: 1, checks: [] } }\n')
fs.writeFileSync(path.join(defaultDir, 'dist', 'extra.js'), 'export const answer = 42\n')
process.env['ZHILIAO_KERNEL_ROOT'] = path.join(root, 'user-kernel')
process.env['ZHILIAO_KERNEL_RESOURCES'] = resources
process.env['ZHILIAO_KERNEL_DEFAULT'] = defaultDir

import { currentKernelSelection, installKernelResolver, preflightKernel } from '../src/main/kernel/loader'

afterAll(() => {
  fs.rmSync(root, { recursive: true, force: true })
})

describe('stable kernel loader', () => {
  it('preflights the bundled kernel and resolves zhiliao-kernel/* requests through the version slot', () => {
    installKernelResolver()
    const selected = preflightKernel()
    expect(selected.id).toBe('bundled')
    expect(currentKernelSelection().dir).toBe(defaultDir)
    const require = Module.createRequire(path.join(process.cwd(), 'package.json'))
    const extra = require('zhiliao-kernel/extra.js') as { answer: number }
    expect(extra.answer).toBe(42)
    const index = require('zhiliao-kernel/index.js') as { runKernelSelfCheck: () => { ok: boolean } }
    expect(index.runKernelSelfCheck().ok).toBe(true)
    expect(() => require('zhiliao-kernel/../escape.js')).toThrow()
  })
})
