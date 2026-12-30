#!/usr/bin/env node
/**
 * 用 Vite 的 build API 把 scripts/supervisor/*.ts 打包成独立 .mjs：
 *   out/supervisor/supervisor.mjs  常驻进程监督者
 *   out/supervisor/updater.mjs     独立更新器
 * 内核 UpdateSupervisor 会被打包进产物，运行时不依赖 node_modules。
 *
 * 产物目录同时写入 manifest.json 与 SHA256SUMS，供发布脚本和安装器校验。
 */
import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { build } from 'vite'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const outDir = path.join(root, 'out', 'supervisor')
const packageJson = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'))

await build({
  configFile: false,
  root,
  logLevel: 'warn',
  publicDir: false,
  build: {
    outDir,
    emptyOutDir: true,
    target: 'node20',
    minify: false,
    sourcemap: false,
    ssr: true,
    rollupOptions: {
      input: {
        supervisor: path.join(root, 'scripts', 'supervisor', 'main.ts'),
        updater: path.join(root, 'scripts', 'supervisor', 'updater.ts')
      },
      output: {
        entryFileNames: '[name].mjs',
        chunkFileNames: 'chunks/[name]-[hash].mjs',
        format: 'es'
      }
    }
  },
  ssr: {
    // 把 vendor/zhiliao-core 一起打进产物；Node 内置模块仍由 Vite 外置。
    noExternal: true,
    target: 'node'
  }
})

function walk(dir, prefix = '') {
  const files = []
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const relative = prefix ? `${prefix}/${entry.name}` : entry.name
    const absolute = path.join(dir, entry.name)
    if (entry.isDirectory()) files.push(...walk(absolute, relative))
    else files.push(relative)
  }
  return files
}

function sha256(file) {
  return crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex')
}

for (const entry of ['supervisor.mjs', 'updater.mjs']) {
  if (!fs.existsSync(path.join(outDir, entry))) {
    throw new Error(`监督者构建失败：缺少 ${entry}`)
  }
}

const files = walk(outDir)
  .filter((name) => name !== 'manifest.json' && name !== 'SHA256SUMS')
  .sort()
  .map((name) => {
    const absolute = path.join(outDir, name)
    return { path: name, size: fs.statSync(absolute).size, sha256: sha256(absolute) }
  })

const manifest = {
  formatVersion: 1,
  name: 'zhiliao-supervisor',
  packageVersion: packageJson.version,
  builtAt: new Date().toISOString(),
  node: '>=20',
  entries: { supervisor: 'supervisor.mjs', updater: 'updater.mjs' },
  files
}
fs.writeFileSync(path.join(outDir, 'manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`, { mode: 0o644 })

const sums = [...files, { path: 'manifest.json', sha256: sha256(path.join(outDir, 'manifest.json')) }]
  .sort((a, b) => a.path.localeCompare(b.path))
  .map((file) => `${file.sha256}  ${file.path}`)
  .join('\n')
fs.writeFileSync(path.join(outDir, 'SHA256SUMS'), `${sums}\n`, { mode: 0o644 })

const total = files.reduce((sum, file) => sum + file.size, 0)
console.log(
  `[build-supervisor] 生成 ${files.length} 个文件（${(total / 1024).toFixed(1)} KiB）：` +
    files.map((file) => file.path).join(', ')
)
console.log(`[build-supervisor] 输出目录：${outDir}`)
