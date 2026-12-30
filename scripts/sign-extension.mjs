#!/usr/bin/env node
/**
 * 可执行扩展发布签名工具。
 *
 *   node scripts/sign-extension.mjs keygen <private-key.json> [--publisher "Name"]
 *   node scripts/sign-extension.mjs sign <extension-dir> <private-key.json>
 *
 * keygen 生成 Ed25519 私钥 JSON（0600）和公开的信任公钥文件
 * `<private-key.json>.public.json`。把公钥文件导入知了设置页的「扩展发布公钥」
 * 后，host 才会信任对应发布者的签名与远程更新。
 *
 * release.json 覆盖除自身之外的全部文件，格式与 host 的
 * src/main/extensions/release.ts 一致。
 */
import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'

const MAX_FILES = 2000
const MAX_DEPTH = 8
const MAX_BYTES = 50 * 1024 * 1024
const RELEASE_FILE = 'release.json'

function fail(message) {
  console.error(`sign-extension: ${message}`)
  process.exit(1)
}

function stableJson(value) {
  if (Array.isArray(value)) return `[${value.map((item) => stableJson(item)).join(',')}]`
  if (value && typeof value === 'object') {
    const keys = Object.keys(value)
      .filter((key) => value[key] !== undefined)
      .sort()
    return `{${keys.map((key) => `${JSON.stringify(key)}:${stableJson(value[key])}`).join(',')}}`
  }
  return JSON.stringify(value) ?? 'null'
}

function keyIdOf(publicKeyPem) {
  const key = crypto.createPublicKey(publicKeyPem)
  if (key.asymmetricKeyType !== 'ed25519') fail('钥匙必须是 Ed25519')
  return crypto
    .createHash('sha256')
    .update(key.export({ type: 'spki', format: 'der' }))
    .digest('hex')
    .slice(0, 16)
}

function keygen(args) {
  const file = args[0]
  if (!file) fail('用法：keygen <private-key.json> [--publisher "Name"]')
  let publisher
  for (let i = 1; i < args.length; i += 1) {
    if (args[i] === '--publisher') {
      publisher = args[i + 1]
      i += 1
    } else {
      fail(`未知参数：${args[i]}`)
    }
  }
  if (publisher !== undefined && (!publisher || publisher.length > 200)) {
    fail('publisher 必须是 1–200 字符')
  }
  const privatePath = path.resolve(file)
  const publicPath = `${privatePath}.public.json`
  if (fs.existsSync(privatePath) || fs.existsSync(publicPath)) {
    fail('私钥或公钥文件已存在；请换一个文件名，不要覆盖现有发布钥匙')
  }
  fs.mkdirSync(path.dirname(privatePath), { recursive: true })
  const pair = crypto.generateKeyPairSync('ed25519')
  const publicKey = pair.publicKey.export({ type: 'spki', format: 'pem' }).toString()
  const privateKey = pair.privateKey.export({ type: 'pkcs8', format: 'pem' }).toString()
  const keyId = keyIdOf(publicKey)
  const createdAt = Date.now()
  fs.writeFileSync(
    privatePath,
    `${JSON.stringify(
      { formatVersion: 1, algorithm: 'ed25519', keyId, publicKey, privateKey, createdAt },
      null,
      2
    )}\n`,
    { mode: 0o600 }
  )
  fs.writeFileSync(
    publicPath,
    `${JSON.stringify(
      {
        formatVersion: 1,
        algorithm: 'ed25519',
        keyId,
        publicKey,
        ...(publisher ? { publisher } : {}),
        createdAt
      },
      null,
      2
    )}\n`
  )
  console.log(`已生成发布私钥：${privatePath}（0600，请勿提交或分享）`)
  console.log(`已生成可导入的公钥：${publicPath}`)
  console.log(`keyId：${keyId}`)
}

function readManifest(root) {
  try {
    const manifest = JSON.parse(fs.readFileSync(path.join(root, 'manifest.json'), 'utf8'))
    if (typeof manifest.id !== 'string' || typeof manifest.version !== 'string') {
      throw new Error('缺少 id / version')
    }
    return manifest
  } catch (err) {
    fail(`无法读取扩展清单：${err instanceof Error ? err.message : String(err)}`)
  }
}

function scanFiles(root) {
  const files = []
  let total = 0
  const walk = (dir, depth) => {
    if (depth > MAX_DEPTH) fail(`扩展目录超过 ${MAX_DEPTH} 层`)
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const abs = path.join(dir, entry.name)
      const relative = path.relative(root, abs).split(path.sep).join('/')
      if (relative === RELEASE_FILE) continue
      if (entry.isSymbolicLink()) fail(`扩展目录不允许符号链接：${relative}`)
      if (entry.isDirectory()) {
        walk(abs, depth + 1)
        continue
      }
      if (!entry.isFile()) fail(`扩展目录包含不支持的条目：${relative}`)
      if (files.length >= MAX_FILES) fail(`扩展文件数超过上限 ${MAX_FILES}`)
      const bytes = fs.readFileSync(abs)
      total += bytes.length
      if (total > MAX_BYTES) fail('扩展总体积超过 50MB')
      files.push({
        path: relative,
        size: bytes.length,
        sha256: crypto.createHash('sha256').update(bytes).digest('hex')
      })
    }
  }
  walk(root, 0)
  files.sort((a, b) => a.path.localeCompare(b.path))
  return files
}

function sign(args) {
  const directory = args[0]
  const keyFile = args[1]
  if (!directory || !keyFile || args.length > 2) {
    fail('用法：sign <extension-dir> <private-key.json>')
  }
  let root
  try {
    const stat = fs.lstatSync(directory)
    if (!stat.isDirectory() || stat.isSymbolicLink()) fail('扩展目录必须是普通目录')
    root = fs.realpathSync(directory)
  } catch {
    fail(`扩展目录不存在：${directory}`)
  }
  let key
  try {
    key = JSON.parse(fs.readFileSync(path.resolve(keyFile), 'utf8'))
  } catch (err) {
    fail(`无法读取私钥文件：${err instanceof Error ? err.message : String(err)}`)
  }
  if (key.algorithm !== 'ed25519' || typeof key.privateKey !== 'string') {
    fail('私钥文件不是 sign-extension keygen 生成的 Ed25519 私钥 JSON')
  }
  let privateKey
  try {
    privateKey = crypto.createPrivateKey(key.privateKey)
  } catch {
    fail('私钥 PEM 无效')
  }
  if (privateKey.asymmetricKeyType !== 'ed25519') fail('私钥必须是 Ed25519')
  const publicKey = crypto.createPublicKey(privateKey).export({ type: 'spki', format: 'pem' }).toString()
  const keyId = keyIdOf(publicKey)
  if (key.keyId && key.keyId !== keyId) fail('私钥文件的 keyId 与公钥不一致')
  const manifest = readManifest(root)
  const files = scanFiles(root)
  const unsigned = {
    formatVersion: 1,
    id: manifest.id,
    version: manifest.version,
    ...(typeof manifest.publisher === 'string' && manifest.publisher
      ? { publisher: manifest.publisher }
      : {}),
    createdAt: new Date().toISOString(),
    files
  }
  const signature = crypto
    .sign(null, Buffer.from(stableJson(unsigned)), privateKey)
    .toString('base64')
  const release = {
    ...unsigned,
    signature: { algorithm: 'ed25519', keyId, value: signature }
  }
  fs.writeFileSync(path.join(root, RELEASE_FILE), `${JSON.stringify(release, null, 2)}\n`, {
    mode: 0o600
  })
  console.log(`已签名 ${manifest.id} v${manifest.version}（keyId ${keyId}，${files.length} 个文件）`)
}

const [command, ...args] = process.argv.slice(2)
if (command === 'keygen') keygen(args)
else if (command === 'sign') sign(args)
else fail('用法：keygen 或 sign；运行不带参数查看本文件顶部说明')
