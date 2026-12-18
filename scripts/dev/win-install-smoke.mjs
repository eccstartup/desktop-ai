#!/usr/bin/env node
// Windows CI smoke: silently install the NSIS package, verify the installed files,
// launch the installed app once through the existing screenshot hook, silently uninstall,
// and verify userData is preserved. Requires dist/*win-x64.exe from `npm run dist:win`.
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')
const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'))
const installer = path.join(root, 'dist', `zhiliao-${pkg.version}-win-x64.exe`)
const localAppData = process.env['LOCALAPPDATA'] || ''
const roamingAppData = process.env['APPDATA'] || ''

function fail(message) {
  console.error(`[win-install-smoke] ${message}`)
  process.exit(1)
}
function run(file, args, timeout = 120_000) {
  const res = spawnSync(file, args, { stdio: 'inherit', timeout, windowsHide: true })
  if (res.error) fail(`${file} failed to start: ${res.error.message}`)
  return res.status
}
function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

if (process.platform !== 'win32') fail('only runs on Windows')
if (!fs.existsSync(installer)) fail(`missing installer: ${installer}`)
if (!localAppData || !roamingAppData) fail('LOCALAPPDATA / APPDATA are not set')

function installedExe() {
  const roots = [
    path.join(localAppData, 'Programs', 'Zhiliao'),
    path.join(localAppData, 'Programs', 'zhiliao'),
    path.join(localAppData, 'Zhiliao')
  ]
  for (const dir of roots) {
    const exe = path.join(dir, 'Zhiliao.exe')
    if (fs.existsSync(exe)) return { dir, exe }
  }
  return null
}

// A clean slate for the install smoke; CI runners start fresh but allow re-running locally.
let existing = installedExe()
if (existing) {
  const uninstaller = fs
    .readdirSync(existing.dir)
    .find((name) => /^Uninstall.*\.exe$/i.test(name))
  if (uninstaller) run(path.join(existing.dir, uninstaller), ['/S'])
}

console.log('[win-install-smoke] installing', installer)
if (run(installer, ['/S']) !== 0) fail('silent installer returned non-zero')

for (let i = 0; i < 20; i++) {
  existing = installedExe()
  if (existing) break
  await sleep(500)
}
if (!existing) fail('installed Zhiliao.exe was not found under %LOCALAPPDATA%\\Programs\\Zhiliao')

const helper = path.join(existing.dir, 'resources', 'zhiliao-win-helper.exe')
if (!fs.existsSync(helper)) fail(`installed helper is missing: ${helper}`)
console.log('[win-install-smoke] installed files OK:', existing.dir)

const userData = path.join(roamingAppData, 'Zhiliao')
const sentinel = path.join(userData, '.install-smoke-sentinel')
fs.mkdirSync(userData, { recursive: true })
fs.writeFileSync(sentinel, 'preserve-me', 'utf8')

const shotDir = path.join(root, '.cache', 'win-install-smoke')
fs.rmSync(shotDir, { recursive: true, force: true })
fs.mkdirSync(shotDir, { recursive: true })
const env = { ...process.env, ZHILIAO_SHOT_DIR: shotDir, ZHILIAO_SHOT_SETTINGS: '1' }
delete env['ZHILIAO_SHOT_QUIT']
delete env['ELECTRON_RUN_AS_NODE']
spawnSync('taskkill', ['/IM', 'Zhiliao.exe', '/T', '/F'], { stdio: 'ignore' })
const app = spawnSync(existing.exe, ['--no-sandbox'], {
  env,
  stdio: 'ignore',
  timeout: 12_000,
  windowsHide: false
})
// The app is long-running; spawnSync timeout kills it and sets res.error. Only the screenshots matter.
spawnSync('taskkill', ['/IM', 'Zhiliao.exe', '/T', '/F'], { stdio: 'ignore' })
const shots = fs
  .readdirSync(shotDir)
  .filter((name) => name.endsWith('.png'))
  .map((name) => {
    const buf = fs.readFileSync(path.join(shotDir, name))
    return { name, bytes: buf.length }
  })
console.log('[win-install-smoke] installed app shots:', shots, app.error ? app.error.code : '')
if (!shots.some((shot) => shot.name === 'pet.png' && shot.bytes > 1000)) {
  fail('installed app did not render pet.png')
}

const uninstaller = fs
  .readdirSync(existing.dir)
  .find((name) => /^Uninstall.*\.exe$/i.test(name))
if (!uninstaller) fail('uninstaller not found in install dir')
if (run(path.join(existing.dir, uninstaller), ['/S']) !== 0) fail('silent uninstaller returned non-zero')
for (let i = 0; i < 20 && fs.existsSync(existing.exe); i++) await sleep(500)
if (fs.existsSync(existing.exe)) fail('installed exe still exists after uninstall')
if (!fs.existsSync(sentinel)) fail('uninstall removed userData sentinel (data should be preserved)')
fs.rmSync(sentinel, { force: true })
console.log('[win-install-smoke] OK')
