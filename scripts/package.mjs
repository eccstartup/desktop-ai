#!/usr/bin/env node
// 跨平台打包入口。用法：
//   node scripts/package.mjs dir   # 未打包的 app / win-unpacked
//   node scripts/package.mjs dist  # 当前平台的安装包（macOS: dmg，Windows: nsis）
//   node scripts/package.mjs dir --platform=win
// Windows 产物必须在 Windows 上构建（helper 用 csc 编译），macOS 产物必须在 macOS 上构建。
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')

const args = process.argv.slice(2)
const modeArg = args.find((value) => !value.startsWith('-')) ?? 'dir'
const mode = modeArg === 'dir' ? 'dir' : 'dist'
const requested = args.find((value) => value.startsWith('--platform='))?.split('=')[1]
const host = process.platform === 'darwin' ? 'mac' : process.platform === 'win32' ? 'win' : ''
const platform = requested ?? host

if (!platform || !['mac', 'win'].includes(platform)) {
  console.error('[package] 只支持 macOS 和 Windows 两个打包平台')
  process.exit(1)
}
if (platform !== host) {
  console.error(
    platform === 'win'
      ? '[package] Windows 产物必须在 Windows 上构建（helper 用 csc 编译）；请在 Windows runner 上执行'
      : '[package] macOS 产物必须在 macOS 上构建'
  )
  process.exit(1)
}

const localBin = path.join(root, 'node_modules', '.bin')
const env = {
  ...process.env,
  PATH: `${localBin}${path.delimiter}${process.env.PATH ?? ''}`,
  ELECTRON_BUILDER_CACHE:
    process.env.ELECTRON_BUILDER_CACHE || path.join(root, '.cache', 'electron-builder')
}

function run(command, commandArgs) {
  console.log(`[package] ${command} ${commandArgs.join(' ')}`)
  const result = spawnSync(command, commandArgs, { cwd: root, stdio: 'inherit', env })
  if (result.error) {
    console.error(`[package] 无法执行 ${command}: ${result.error.message}`)
    process.exit(1)
  }
  if (result.status !== 0) process.exit(result.status ?? 1)
}

// 第三方插件由用户在知了里单独安装，不能随知了安装包分发。
function assertNoBundledPlugins(asarPath) {
  if (!fs.existsSync(asarPath)) {
    console.error(`[package] 未找到 app.asar：${asarPath}`)
    process.exit(1)
  }
  const asarCli = path.join(root, 'node_modules', '@electron', 'asar', 'bin', 'asar.js')
  const result = spawnSync(process.execPath, [asarCli, 'list', asarPath], {
    cwd: root,
    encoding: 'utf8',
    env
  })
  if (result.error || result.status !== 0) {
    console.error(
      `[package] 无法检查 app.asar 内容：${result.error?.message ?? result.stderr ?? ''}`
    )
    process.exit(1)
  }
  const bundled = String(result.stdout ?? '')
    .split(/\r?\n/)
    .some((line) => /^[\\/]?plugins[\\/]/.test(line))
  if (bundled) {
    console.error(
      '[package] 打包失败：app.asar 中出现了 plugins/ 目录。请检查 electron-builder.yml 的 files。'
    )
    process.exit(1)
  }
}

const node = process.execPath
const electronVite = path.join(root, 'node_modules', 'electron-vite', 'bin', 'electron-vite.js')
const builder = path.join(root, 'node_modules', 'electron-builder', 'cli.js')

run(node, ['scripts/build-native.mjs'])
run(node, [electronVite, 'build'])

if (platform === 'mac') {
  run(node, [builder, '--mac', '--dir'])
  run('bash', ['scripts/adhoc-sign.sh'])
  const macDir = fs
    .readdirSync(path.join(root, 'dist'))
    .filter((name) => name.startsWith('mac'))
    .map((name) => path.join(root, 'dist', name))
    .find((dir) => fs.statSync(dir).isDirectory())
  const app = macDir
    ? fs.readdirSync(macDir).find((name) => name.endsWith('.app'))
    : undefined
  if (!macDir || !app) {
    console.error('[package] 没找到 dist/mac* 下的 .app，无法继续打包')
    process.exit(1)
  }
  const appPath = path.join(macDir, app)
  assertNoBundledPlugins(path.join(appPath, 'Contents', 'Resources', 'app.asar'))
  if (mode === 'dist') {
    run(node, [builder, '--mac', 'dmg', '--prepackaged', appPath])
  }
} else {
  const targetArgs = mode === 'dist' ? ['--win', 'nsis'] : ['--win', '--dir']
  run(node, [
    builder,
    ...targetArgs,
    '--x64',
    '--config',
    'electron-builder.win.yml',
    '--publish',
    'never'
  ])
  assertNoBundledPlugins(path.join(root, 'dist', 'win-unpacked', 'resources', 'app.asar'))
}
