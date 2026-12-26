import assert from 'node:assert/strict'
import test from 'node:test'
import {
  TencentMeetingApi,
  readTencentLiveConfig,
  readTencentMeetingConfig,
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

function makeApi(calls, config = CONFIG) {
  return new TencentMeetingApi(config, {
    fetch: async (url, init) => {
      calls.push({ url, init, body: init.body ? JSON.parse(init.body) : undefined })
      return new Response('{}', { status: 200, headers: { 'content-type': 'application/json' } })
    },
    nowSeconds: () => 1_600_000_000,
    nonce: () => '123456'
  })
}

test('查询会议回顾列表直接调用 /v1/records，并带齐时间范围和分页参数', async () => {
  const calls = []
  const api = makeApi(calls)
  await api.listRecords({ startTime: 1_600_000_000, endTime: 1_600_086_400, page: 2, pageSize: 50 })
  const url = new URL(calls[0].url)
  assert.equal(calls[0].init.method, 'GET')
  assert.equal(url.origin, 'https://api.meeting.qq.com')
  assert.equal(url.pathname, '/v1/records')
  assert.equal(url.searchParams.get('start_time'), '1600000000')
  assert.equal(url.searchParams.get('end_time'), '1600086400')
  assert.equal(url.searchParams.get('operator_id'), 'operator-1')
  assert.equal(url.searchParams.get('operator_id_type'), '1')
  assert.equal(url.searchParams.get('page'), '2')
  assert.equal(url.searchParams.get('page_size'), '20')
  assert.equal(calls[0].init.headers.AppId, 'app-id')
})

test('逐字稿详情、智能纪要和下载地址走官方 REST API 路径', async () => {
  const calls = []
  const api = makeApi(calls)
  api.setStsToken('sts-token-123')

  await api.getTranscriptDetails({ recordFileId: 'file-1', meetingId: '555', pid: '7', limit: 200 })
  let url = new URL(calls[0].url)
  assert.equal(calls[0].init.method, 'GET')
  assert.equal(url.pathname, '/v1/records/transcripts/details')
  assert.equal(url.searchParams.get('record_file_id'), 'file-1')
  assert.equal(url.searchParams.get('meeting_id'), '555')
  assert.equal(url.searchParams.get('pid'), '7')
  assert.equal(url.searchParams.get('limit'), '200')
  assert.equal(url.searchParams.get('operator_id'), 'operator-1')
  assert.equal(calls[0].init.headers['STS-Token'], 'sts-token-123')

  await api.getSmartMinutes('file-1')
  url = new URL(calls[1].url)
  assert.equal(url.pathname, '/v1/smart/minutes/file-1')
  assert.equal(url.searchParams.get('text_type'), '2')
  assert.equal(url.searchParams.get('lang'), 'zh')
  assert.equal(url.searchParams.get('operator_id_type'), '1')
  assert.equal(calls[1].init.headers['STS-Token'], 'sts-token-123')

  await api.getRecordAddress('file-1')
  url = new URL(calls[2].url)
  assert.equal(url.pathname, '/v1/addresses/file-1')
  assert.equal(url.searchParams.get('operator_id'), 'operator-1')
  assert.equal(url.searchParams.get('operator_id_type'), '1')
})

test('未设置 STS Token 时不发送该 Header；请求 STS Token 走 /v1/app/sts-token', async () => {
  const calls = []
  const api = makeApi(calls)
  await api.getTranscriptDetails({ recordFileId: 'file-1' })
  assert.equal(calls[0].init.headers['STS-Token'], undefined)

  await api.requestStsToken(12)
  assert.equal(calls[1].init.method, 'POST')
  assert.equal(new URL(calls[1].url).pathname, '/v1/app/sts-token')
  assert.deepEqual(calls[1].body, { operator_id: 'operator-1', operator_id_type: 1, valid_time: 12 })
})

test('会后 API 配置不要求 TMEET_INSTANCE_ID，实时配置仍要求它', () => {
  const env = {
    TMEET_AKSK_APP_ID: 'app',
    TMEET_AKSK_SECRET_ID: 'id',
    TMEET_AKSK_SECRET_KEY: 'secret',
    TMEET_OPERATOR_ID: 'user-1'
  }
  assert.equal(readTencentMeetingConfig(env).configured, true)
  const live = readTencentLiveConfig({ ...env, TMEET_INSTANCE_ID: 'abc' })
  assert.equal(live.configured, false)
  assert.ok(live.missing.includes('TMEET_INSTANCE_ID'))
})
