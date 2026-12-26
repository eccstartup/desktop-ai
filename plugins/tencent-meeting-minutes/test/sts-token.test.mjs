import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { StsTokenStore } from '../server/sts-token.mjs'

test('STS Token 保存为 0600 文件，且 describe 不泄露 token', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tmm-sts-'))
  try {
    const store = new StsTokenStore(dir)
    const expiresAt = Date.now() + 6 * 3600 * 1000
    store.save({ token: 'sts-secret-value', expiresAt, reqId: 'req-1' })
    assert.equal(store.validToken(), 'sts-secret-value')
    const mode = fs.statSync(store.file).mode & 0o777
    assert.equal(mode, 0o600)
    const description = store.describe()
    assert.equal(description.present, true)
    assert.equal(description.valid, true)
    assert.equal(JSON.stringify(description).includes('sts-secret-value'), false)
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('过期的 STS Token 不再用于请求；秒级和毫秒级过期时间都能识别', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tmm-sts-'))
  try {
    const store = new StsTokenStore(dir)
    store.save({ token: 'old', expiresAt: Date.now() - 1000 })
    assert.equal(store.validToken(), '')
    assert.equal(store.describe().valid, false)
    assert.equal(store.describe().present, true)

    const seconds = Math.floor(Date.now() / 1000) + 3600
    store.save({ token: 'second-format', expiresAt: seconds })
    assert.equal(store.read().expiresAt, seconds * 1000)
    assert.equal(store.validToken(), 'second-format')
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})
