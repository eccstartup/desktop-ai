import assert from 'node:assert/strict'
import test from 'node:test'
import {
  TencentMeetingApi,
  readTencentLiveConfig,
  signAkSkRequest
} from '../server/tencent-api.mjs'

const CONFIG = {
  appId: 'app-id',
  sdkId: 'sdk-id',
  secretId: 'AKIDEXAMPLE',
  secretKey: 'SECRETEXAMPLE',
  operatorId: 'operator-1',
  operatorIdType: 1,
  instanceId: 2,
  registered: '1'
}

test('AK/SK 签名与独立计算的向量一致', () => {
  const signature = signAkSkRequest({
    secretId: 'AKIDEXAMPLE',
    secretKey: 'SECRETEXAMPLE',
    method: 'GET',
    nonce: '123456',
    timestamp: '1600000000',
    requestUri: '/v1/meetings?x=1',
    requestBody: ''
  })
  assert.equal(
    signature,
    'NTIyMWFkNTJlMGVmZDNlMGFhZDE1NmZlNmQ3MTVkZmMxOTM5OWI0ZDc0MTM2MWNhYzBiOWNlODYyYTFkYWE4Yw=='
  )
})

test('开启实时转写会带正确的公共头、方法和 body', async () => {
  const calls = []
  const api = new TencentMeetingApi(CONFIG, {
    fetch: async (url, init) => {
      calls.push({ url, init, body: JSON.parse(init.body) })
      return new Response('{"code":0,"message":"OK"}', {
        status: 200,
        headers: { 'content-type': 'application/json' }
      })
    },
    nowSeconds: () => 1_600_000_000,
    nonce: () => '123456'
  })
  await api.startLive('meeting-1')
  assert.equal(calls.length, 2)
  assert.equal(calls[0].init.method, 'POST')
  assert.ok(calls[0].url.endsWith('/v1/asr/push-status'))
  assert.deepEqual(calls[0].body, {
    meeting_id: 'meeting-1',
    operator_id_type: 1,
    operator_id: 'operator-1',
    is_open: true
  })
  assert.equal(calls[1].init.method, 'PUT')
  assert.ok(calls[1].url.endsWith('/v1/real-control/meetings/meeting-1/asr'))
  assert.equal(calls[1].body.instance_id, 2)
  assert.equal(calls[1].body.is_open, true)
  assert.equal(calls[1].body.operator_id, 'operator-1')
  assert.equal(calls[1].init.headers.AppId, 'app-id')
  assert.equal(calls[1].init.headers.SdkId, 'sdk-id')
  assert.equal(calls[1].init.headers['X-TC-Registered'], '1')
  assert.equal(calls[1].init.headers['X-TC-Key'], 'AKIDEXAMPLE')
  assert.match(calls[1].init.headers['X-TC-Signature'], /^[A-Za-z0-9+/]+=*$/)
  assert.equal(calls[1].init.body, JSON.stringify(calls[1].body))
})

test('配置不完整时只报告缺失项，不回显密钥', () => {
  const result = readTencentLiveConfig({
    TMEET_AKSK_APP_ID: 'app',
    TMEET_AKSK_SECRET_ID: 'id',
    TMEET_AKSK_SECRET_KEY: ''
  })
  assert.equal(result.configured, false)
  assert.ok(result.missing.includes('TMEET_AKSK_SECRET_KEY'))
  assert.ok(result.missing.includes('TMEET_OPERATOR_ID'))
  assert.equal(JSON.stringify(result).includes('SECRETKEY'), false)
})
