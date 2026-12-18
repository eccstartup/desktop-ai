#!/usr/bin/env node
// 按平台构建原生组件。macOS 仍走原来的 Swift / Objective-C 构建脚本；
// Windows 走 C# helper 的构建脚本；其他平台跳过，不阻塞 Electron 侧的构建。
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')

function run(command, args) {
  const result = spawnSync(command, args, { cwd: root, stdio: 'inherit', env: process.env })
  if (result.error) {
    console.error(`[build-native] 无法执行 ${command}: ${result.error.message}`)
    process.exit(1)
  }
  if (result.status !== 0) process.exit(result.status ?? 1)
}

if (process.platform === 'darwin') {
  run('bash', ['scripts/build-desktop-helper.sh'])
} else if (process.platform === 'win32') {
  const script = path.join(root, 'scripts', 'build-win-helper.ps1')
  if (!fs.existsSync(script)) {
    console.log('[build-native] 还没有 scripts/build-win-helper.ps1，跳过 Windows 原生组件')
  } else {
    run('powershell.exe', [
      '-NoLogo',
      '-NoProfile',
      '-ExecutionPolicy',
      'Bypass',
      '-File',
      script
    ])
  }
} else {
  console.log(`[build-native] 不认识的平台 ${process.platform}，跳过原生组件`)
}
