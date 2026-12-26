import assert from 'node:assert/strict'
import test from 'node:test'
import {
  answerTencentWebhookChallenge,
  decodeTencentWebhookPost,
  sealTencentWebhookPost,
  tencentWebhookSignature,
  verifyTencentWebhookSignature
} from '../server/tencent-webhook.mjs'

const EVENT = {
  event: 'meeting.asr-push',
  trace_id: 'trace-1',
  payload: []
}
const AES_KEY = 'abcdefghijklmnopqrstuvwxyz0123456789ABCDEFG'

test('签名按四个值的字典序拼接后做 SHA1', () => {
  assert.equal(
    tencentWebhookSignature({ token: 'token', timestamp: '2', nonce: '10', data: 'data' }),
    '5c1b2bcad47cd91205c262b15d76e620b83b8cc5'
  )
  assert.equal(
    verifyTencentWebhookSignature({
      token: 'token',
      timestamp: '2',
      nonce: '10',
      data: 'data',
      signature: '5c1b2bcad47cd91205c262b15d76e620b83b8cc5'
    }),
    true
  )
})

test('无 AES 密钥时校验签名并解 base64', () => {
  const sealed = sealTencentWebhookPost({
    event: EVENT,
    token: 'token',
    timestamp: '1700000000',
    nonce: 'n1'
  })
  const decoded = decodeTencentWebhookPost({
    body: sealed.body,
    headers: sealed.headers,
    token: 'token'
  })
  assert.deepEqual(decoded, EVENT)
})

test('有 EncodingAESKey 时走 AES-256-CBC 解密', () => {
  const sealed = sealTencentWebhookPost({
    event: EVENT,
    token: 'token',
    timestamp: '1700000000',
    nonce: 'n1',
    encodingAESKey: AES_KEY
  })
  const decoded = decodeTencentWebhookPost({
    body: sealed.body,
    headers: sealed.headers,
    token: 'token',
    encodingAESKey: AES_KEY
  })
  assert.deepEqual(decoded, EVENT)
})

test('签名或密钥错误时拒绝', () => {
  const sealed = sealTencentWebhookPost({
    event: EVENT,
    token: 'token',
    timestamp: '1700000000',
    nonce: 'n1'
  })
  assert.throws(
    () =>
      decodeTencentWebhookPost({
        body: sealed.body,
        headers: sealed.headers,
        token: 'wrong-token'
      }),
    /签名不通过/
  )
})

test('GET 验证挑战会验证签名并返回解码后的明文字符串', () => {
  const check = 'hello-tencent'
  const data = Buffer.from(check, 'utf8').toString('base64')
  const timestamp = '1700000000'
  const nonce = '42'
  const signature = tencentWebhookSignature({ token: 'token', timestamp, nonce, data })
  const answer = answerTencentWebhookChallenge({
    query: { check_str: data },
    headers: { timestamp, nonce, signature },
    token: 'token'
  })
  assert.equal(answer, check)
})
