#!/usr/bin/env node
// Windows CI smoke: launch the packaged Electron app, let it render pet/chat/settings,
// use the existing ZHILIAO_SHOT_DIR hook to capture them, then verify the PNGs and kill the app.
// Run after `npm run dist:win` (needs dist/win-unpacked).
import { spawn, spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')
const outDir = process.argv[2]
  ? path.resolve(process.argv[2])
  : path.join(root, '.cache', 'win-app-smoke')
const exe = path.join(root, 'dist', 'win-unpacked', 'Zhiliao.exe')
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

function pngInfo(file) {
  try {
    const buf = fs.readFileSync(file)
    if (buf.length < 24) return null
    if (buf.subarray(0, 8).toString('hex') !== '89504e470d0a1a0a') return null
    if (buf.subarray(12, 16).toString('ascii') !== 'IHDR') return null
    return { width: buf.readUInt32BE(16), height: buf.readUInt32BE(20) }
  } catch {
    return null
  }
}

if (process.platform !== 'win32') {
  console.error('[win-app-smoke] only runs on Windows')
  process.exit(1)
}
if (!fs.existsSync(exe)) {
  console.error(`[win-app-smoke] missing ${exe}; run npm run dist:win first`)
  process.exit(1)
}

fs.rmSync(outDir, { recursive: true, force: true })
fs.mkdirSync(outDir, { recursive: true })

const env = { ...process.env, ZHILIAO_SHOT_DIR: outDir, ZHILIAO_SHOT_EXPAND: '1', ZHILIAO_SHOT_SETTINGS: '1' }
delete env['ZHILIAO_SHOT_QUIT']
delete env['ELECTRON_RUN_AS_NODE']

const logFile = fs.createWriteStream(path.join(outDir, 'app.log'))
const child = spawn(exe, ['--no-sandbox'], {
  cwd: path.dirname(exe),
  env,
  stdio: ['ignore', 'pipe', 'pipe'],
  windowsHide: false
})
child.stdout.pipe(logFile)
child.stderr.pipe(logFile)
let exit = null
child.on('exit', (code, signal) => {
  exit = signal ?? code
})

const required = ['pet.png', 'settings.png']
const deadline = Date.now() + 25_000
let shots = []
while (Date.now() < deadline) {
  shots = fs
    .readdirSync(outDir)
    .filter((name) => name.endsWith('.png'))
    .map((name) => ({ name, ...pngInfo(path.join(outDir, name)) }))
    .filter((shot) => shot.width && shot.height)
  const names = new Set(shots.map((shot) => shot.name))
  if (required.every((name) => names.has(name))) break
  if (exit !== null) break
  await sleep(500)
}

try {
  if (child.pid) {
    spawnSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore' })
  }
} catch {
  /* ignore */
}

fs.writeFileSync(
  path.join(outDir, 'summary.json'),
  JSON.stringify({ required, shots, exit }, null, 2)
)
console.log('[win-app-smoke] shots:', shots)
if (exit !== null) console.log('[win-app-smoke] app exited early with', exit)

const names = new Set(shots.map((shot) => shot.name))
const missing = required.filter((name) => !names.has(name))
if (missing.length) {
  console.error(`[win-app-smoke] missing/short screenshots: ${missing.join(', ')}`)
  try {
    console.error(fs.readFileSync(path.join(outDir, 'app.log'), 'utf8').slice(-4000))
  } catch {
    /* ignore */
  }
  process.exit(1)
}
console.log('[win-app-smoke] OK')
