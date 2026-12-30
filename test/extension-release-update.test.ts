import crypto from 'node:crypto'
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import { getMainAgent } from '../src/main/agents/identity-registry'
import {
  applyDesktopExtensionRemoteUpdate,
  checkDesktopExtensionRemoteUpdate,
  closeDesktopExtensions,
  desktopExtensionSummaries,
  importDesktopExtensionTrustKey,
  installDesktopExtension,
  reinstallDesktopExtension,
  removeDesktopExtensionTrustKey,
  setDesktopExtensionRemoteSource,
  setDesktopExtensionUpdatePolicy,
  uninstallDesktopExtension
} from '../src/main/extensions/service'
import {
  signExtensionDirectory,
  verifyExtensionReleaseDirectory
} from '../src/main/extensions/release'
import {
  fetchExtensionRemoteRelease,
  validateExtensionRemoteReleaseUrl
} from '../src/main/extensions/remote'

const testData = fs.mkdtempSync(path.join(os.tmpdir(), 'zhiliao-extension-release-'))
process.env['ZHILIAO_TEST_USER_DATA'] = testData
process.env['DEEPSEEK_API_KEY'] = 'sk-mock-key'

function makeSource(
  root: string,
  options: { id: string; version: string; publisher?: string; extraFile?: boolean }
): string {
  const id = options.id
  const contract = {
    contractVersion: 1,
    adapterInterfaceVersion: 1,
    kind: 'tool',
    identity: {
      id: `${id}:tool:hello`,
      namespace: id,
      name: 'hello',
      description: '发布签名测试',
      provider: 'test',
      packageId: id,
      origin: 'generated',
      version: options.version
    },
    provides: ['hello'],
    semantics: {
      mode: 'observe',
      readOnly: true,
      mutates: [],
      externalSideEffect: false,
      previewable: false,
      reversible: 'yes',
      safeToRetry: true,
      input: 'name',
      output: 'text',
      effectTracking: 'none'
    },
    permissions: { scopes: [], credentials: [] },
    readiness: { declared: true, installed: false, available: false, authorized: false, verified: false },
    health: { state: 'ready' },
    invocation: { timeoutMs: 5000, cancelable: true, concurrency: 1, progress: false, partialResults: false },
    audit: { logArguments: false, redactFields: [], trace: true },
    tool: { name: 'hello', risk: 'safe', source: 'custom' }
  }
  const manifest = {
    formatVersion: 1,
    id,
    name: 'signed-extension',
    version: options.version,
    description: '发布签名测试扩展',
    ...(options.publisher ? { publisher: options.publisher } : {}),
    runtime: { kind: 'node', entry: 'main.mjs' },
    permissions: { scopes: [], credentials: [] },
    tools: [
      {
        contract,
        inputSchema: {
          type: 'object',
          properties: { name: { type: 'string' } },
          additionalProperties: false
        }
      }
    ],
    checks: [{ name: 'greets', tool: 'hello', args: { name: 'world' } }]
  }
  fs.mkdirSync(root, { recursive: true })
  fs.writeFileSync(path.join(root, 'manifest.json'), JSON.stringify(manifest, null, 2))
  fs.writeFileSync(
    path.join(root, 'main.mjs'),
    "export async function createExtension() { return { tools: { hello: async (args) => ({ ok: true, content: '发布问候 ' + (args.name ?? '') }) } } }\n"
  )
  if (options.extraFile) fs.writeFileSync(path.join(root, 'README.md'), '# signed extension\n')
  return root
}

function keyPair(): { privateKey: string; publicKey: string } {
  const pair = crypto.generateKeyPairSync('ed25519')
  return {
    privateKey: pair.privateKey.export({ type: 'pkcs8', format: 'pem' }).toString(),
    publicKey: pair.publicKey.export({ type: 'spki', format: 'pem' }).toString()
  }
}

async function serve(root: string): Promise<{ releaseUrl: string; close: () => Promise<void> }> {
  const server = http.createServer((req, res) => {
    try {
      const pathname = decodeURIComponent(new URL(req.url ?? '/', 'http://127.0.0.1').pathname)
      const relative = pathname.replace(/^\/+/, '')
      const absolute = path.resolve(root, relative)
      if (!absolute.startsWith(path.resolve(root) + path.sep) || !fs.statSync(absolute).isFile()) {
        res.writeHead(404).end()
        return
      }
      res.writeHead(200, { 'Content-Type': 'application/json' })
      res.end(fs.readFileSync(absolute))
    } catch {
      res.writeHead(404).end()
    }
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()))
  const address = server.address()
  if (!address || typeof address === 'string') throw new Error('测试 HTTP 服务没有地址')
  return {
    releaseUrl: `http://127.0.0.1:${address.port}/release.json`,
    close: () =>
      new Promise<void>((resolve, reject) =>
        server.close((err) => (err ? reject(err) : resolve()))
      )
  }
}

describe('desktop extension release signatures and remote updates', () => {
  afterAll(async () => {
    await closeDesktopExtensions()
    fs.rmSync(testData, { recursive: true, force: true })
  })

  it('requires a trusted Ed25519 release key and detects tampered signed directories', async () => {
    const agentId = getMainAgent().id
    const id = 'ext:signed-local'
    const source = makeSource(path.join(testData, 'signed-local'), {
      id,
      version: '1.0.0',
      publisher: 'Test Publisher'
    })
    const keys = keyPair()
    signExtensionDirectory(source, keys.privateKey)

    expect(verifyExtensionReleaseDirectory(source).status).toBe('untrusted')
    expect(importDesktopExtensionTrustKey({ publicKey: keys.privateKey }).ok).toBe(false)
    expect(importDesktopExtensionTrustKey({ publicKey: keys.publicKey, privateKey: keys.privateKey }).ok).toBe(false)
    expect(importDesktopExtensionTrustKey({ publicKey: keys.publicKey, publisher: 'Test Publisher' }).ok).toBe(true)
    expect(verifyExtensionReleaseDirectory(source).status).toBe('verified')

    const installed = await installDesktopExtension(agentId, source, { approve: true })
    expect(installed.ok, installed.ok ? '' : installed.errors.join('；')).toBe(true)
    const summary = desktopExtensionSummaries(agentId).find((item) => item.id === id)
    expect(summary?.signature.status).toBe('verified')
    expect(summary?.signature.publisher).toBe('Test Publisher')

    const tampered = path.join(testData, 'signed-local-tampered')
    fs.cpSync(source, tampered, { recursive: true })
    fs.appendFileSync(path.join(tampered, 'main.mjs'), '\n// tampered\n')
    const tamperResult = verifyExtensionReleaseDirectory(tampered)
    expect(tamperResult.status).toBe('invalid')
    expect(tamperResult.errors.join('；')).toContain('sha256')

    const removed = removeDesktopExtensionTrustKey(summary?.signature.keyId ?? '')
    expect(removed.ok).toBe(true)
    expect(
      desktopExtensionSummaries(agentId).find((item) => item.id === id)?.signature.status
    ).toBe('untrusted')

    await uninstallDesktopExtension(agentId, id)
  })

  it('signs a directory with the publisher CLI and verifies it with the host', async () => {
    const keyFile = path.join(testData, 'cli-key.json')
    execFileSync(
      process.execPath,
      ['scripts/sign-extension.mjs', 'keygen', keyFile, '--publisher', 'CLI Publisher'],
      { cwd: process.cwd(), encoding: 'utf8' }
    )
    const source = makeSource(path.join(testData, 'cli-signed'), {
      id: 'ext:cli-signed',
      version: '2.0.0'
    })
    execFileSync(
      process.execPath,
      ['scripts/sign-extension.mjs', 'sign', source, keyFile],
      { cwd: process.cwd(), encoding: 'utf8' }
    )
    const trustKey = JSON.parse(
      fs.readFileSync(`${keyFile}.public.json`, 'utf8')
    ) as { publicKey: string; publisher?: string }
    expect(trustKey.publisher).toBe('CLI Publisher')
    expect(importDesktopExtensionTrustKey(trustKey).ok).toBe(true)
    const verification = verifyExtensionReleaseDirectory(source)
    expect(verification.status).toBe('verified')
    expect(verification.publisher).toBe('CLI Publisher')
  })

  it('only accepts HTTPS or loopback release URLs and refuses redirects', async () => {
    expect(validateExtensionRemoteReleaseUrl('http://example.com/release.json').ok).toBe(false)
    expect(validateExtensionRemoteReleaseUrl('https://user:pass@example.com/release.json').ok).toBe(false)
    expect(validateExtensionRemoteReleaseUrl('https://example.com/release.json?token=x').ok).toBe(false)
    expect(validateExtensionRemoteReleaseUrl('https://example.com/latest.json').ok).toBe(false)
    expect(validateExtensionRemoteReleaseUrl('https://example.com/release.json').ok).toBe(true)
    expect(validateExtensionRemoteReleaseUrl('http://127.0.0.1:9000/release.json').ok).toBe(true)

    const server = http.createServer((_req, res) => {
      res.writeHead(302, { Location: 'http://127.0.0.1:1/release.json' }).end()
    })
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()))
    const address = server.address()
    try {
      if (!address || typeof address === 'string') throw new Error('测试 HTTP 服务没有地址')
      const result = await fetchExtensionRemoteRelease(
        `http://127.0.0.1:${address.port}/release.json`
      )
      expect(result.ok).toBe(false)
    } finally {
      await new Promise<void>((resolve, reject) =>
        server.close((err) => (err ? reject(err) : resolve()))
      )
    }
  })

  it('refuses to replace a signed extension with an unsigned local update', async () => {
    const agentId = getMainAgent().id
    const id = 'ext:signed-upgrade'
    const source = makeSource(path.join(testData, 'signed-upgrade'), { id, version: '1.0.0' })
    const keys = keyPair()
    signExtensionDirectory(source, keys.privateKey)
    expect(importDesktopExtensionTrustKey({ publicKey: keys.publicKey }).ok).toBe(true)
    const installed = await installDesktopExtension(agentId, source, { approve: true })
    expect(installed.ok).toBe(true)
    expect((await setDesktopExtensionUpdatePolicy(agentId, id, 'local-source')).ok).toBe(true)

    const manifestFile = path.join(source, 'manifest.json')
    const manifest = JSON.parse(fs.readFileSync(manifestFile, 'utf8')) as { version: string }
    manifest.version = '1.1.0'
    fs.writeFileSync(manifestFile, JSON.stringify(manifest, null, 2))
    fs.rmSync(path.join(source, 'release.json'))
    expect(
      desktopExtensionSummaries(agentId).find((item) => item.id === id)?.updateAvailable?.version
    ).toBe('1.1.0')

    const updated = await reinstallDesktopExtension(agentId, id)
    expect(updated.ok).toBe(false)
    expect(updated.reason).toContain('已带发布签名')
    const summary = desktopExtensionSummaries(agentId).find((item) => item.id === id)
    expect(summary?.activeVersion).toBe('1.0.0')
    expect(summary?.signature.status).toBe('verified')

    signExtensionDirectory(source, keys.privateKey)
    const signedUpdate = await reinstallDesktopExtension(agentId, id)
    expect(signedUpdate.ok, signedUpdate.reason).toBe(true)
    expect(signedUpdate.version).toBe('1.1.0')
    expect(
      desktopExtensionSummaries(agentId).find((item) => item.id === id)?.signature.status
    ).toBe('verified')
    await uninstallDesktopExtension(agentId, id)
  })

  it('verifies a remote feed, downloads only trusted signed files, and rejects tampering', async () => {
    const agentId = getMainAgent().id
    const id = 'ext:remote-signed'
    const v1 = path.join(testData, 'remote-v1')
    makeSource(v1, { id, version: '1.0.0' })
    const keyA = keyPair()
    signExtensionDirectory(v1, keyA.privateKey)
    expect(importDesktopExtensionTrustKey({ publicKey: keyA.publicKey }).ok).toBe(true)
    const installed = await installDesktopExtension(agentId, v1, { approve: true })
    expect(installed.ok).toBe(true)

    const v2 = path.join(testData, 'remote-v2')
    makeSource(v2, { id, version: '1.1.0', extraFile: true })
    const keyB = keyPair()
    signExtensionDirectory(v2, keyB.privateKey)
    const serverV2 = await serve(v2)
    try {
      const configured = await setDesktopExtensionRemoteSource(agentId, id, serverV2.releaseUrl)
      expect(configured.ok).toBe(true)
      expect(
        desktopExtensionSummaries(agentId).find((item) => item.id === id)?.updatePolicy
      ).toBe('remote')

      // 远程版本由尚未导入的公钥签名：只给出「未受信任」，不能下载或应用。
      const untrusted = await checkDesktopExtensionRemoteUpdate(agentId, id)
      expect(untrusted.ok).toBe(false)
      expect(untrusted.error).toContain('未受信任')
      const rejected = await applyDesktopExtensionRemoteUpdate(agentId, id)
      expect(rejected.ok).toBe(false)
      expect(
        desktopExtensionSummaries(agentId).find((item) => item.id === id)?.activeVersion
      ).toBe('1.0.0')

      expect(importDesktopExtensionTrustKey({ publicKey: keyB.publicKey }).ok).toBe(true)
      const checked = await checkDesktopExtensionRemoteUpdate(agentId, id)
      expect(checked.ok).toBe(true)
      expect(checked.updateAvailable?.version).toBe('1.1.0')
      const summary = desktopExtensionSummaries(agentId).find((item) => item.id === id)
      expect(summary?.updateAvailable).toMatchObject({
        version: '1.1.0',
        source: 'remote'
      })

      const applied = await applyDesktopExtensionRemoteUpdate(agentId, id)
      expect(applied.ok, applied.reason).toBe(true)
      expect(applied.version).toBe('1.1.0')
      const updated = desktopExtensionSummaries(agentId).find((item) => item.id === id)
      expect(updated?.activeVersion).toBe('1.1.0')
      expect(updated?.enabled).toBe(true)
      expect(updated?.signature.status).toBe('verified')
      expect(updated?.updateAvailable).toBeUndefined()

      // 清单签名有效但下载文件被替换：下载后的逐文件哈希校验必须拒绝。
      const v3 = path.join(testData, 'remote-v3-tampered')
      makeSource(v3, { id, version: '1.2.0' })
      signExtensionDirectory(v3, keyB.privateKey)
      const mainFile = path.join(v3, 'main.mjs')
      const mainBytes = fs.readFileSync(mainFile)
      mainBytes[0] = mainBytes[0]! ^ 0xff
      fs.writeFileSync(mainFile, mainBytes)
      const serverV3 = await serve(v3)
      try {
        const source = await setDesktopExtensionRemoteSource(agentId, id, serverV3.releaseUrl)
        expect(source.ok).toBe(true)
        const checkV3 = await checkDesktopExtensionRemoteUpdate(agentId, id)
        expect(checkV3.updateAvailable?.version).toBe('1.2.0')
        const tampered = await applyDesktopExtensionRemoteUpdate(agentId, id)
        expect(tampered.ok).toBe(false)
        expect(tampered.reason).toContain('sha256')
        expect(
          desktopExtensionSummaries(agentId).find((item) => item.id === id)?.activeVersion
        ).toBe('1.1.0')
      } finally {
        await serverV3.close()
      }
    } finally {
      await serverV2.close()
    }
    await uninstallDesktopExtension(agentId, id)
  })
})
