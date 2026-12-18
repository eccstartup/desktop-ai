#!/usr/bin/env node
// 用 Electron 运行 scripts/icon-main.cjs 渲染图标；unset ELECTRON_RUN_AS_NODE 的命令在 Windows 上不通用，
// 这里统一用 Node 启动 Electron 可执行文件。
import { spawnSync } from 'node:child_process'
import path from 'node:path'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'

const require = createRequire(import.meta.url)
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
let electronPath
try {
  electronPath = require('electron')
} catch (err) {
  console.error('[icon] 找不到 electron 可执行文件：', err instanceof Error ? err.message : String(err))
  process.exit(1)
}

const env = { ...process.env }
delete env.ELECTRON_RUN_AS_NODE
const result = spawnSync(
  electronPath,
  [path.join(root, 'scripts', 'icon-main.cjs'), '--no-sandbox'],
  { cwd: root, stdio: 'inherit', env }
)
if (result.error) {
  console.error('[icon] 无法启动 Electron：', result.error.message)
  process.exit(1)
}
process.exit(result.status ?? 1)
