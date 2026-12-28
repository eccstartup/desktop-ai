import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import test from 'node:test'
import {
  DEFAULT_TENCENT_ASR_ENGINE,
  TencentRealtimeAsr,
  buildTencentAsrUrl,
  normalizeAsrSentences,
  readTencentAsrConfig
} from '../server/tencent-asr.mjs'

const ENV = {
  TENCENT_ASR_APP_ID: '1250000000',
  TENCENT_ASR_SECRET_ID: 'AKIDexample',
  TENCENT_ASR_SECRET_KEY: 'example-secret-key'
}

class FakeWebSocket extends EventTarget {
  static instances = []

  constructor(url) {
    super()
    this.url = url
    this.readyState = 0
    this.sent = []
    FakeWebSocket.instances.push(this)
  }

  open() {
    this.readyState = 1
    this.dispatchEvent(new Event('open'))
  }

  send(data) {
    this.sent.push(data)
  }

  close() {
    if (this.readyState === 3) return
    this.readyState = 3
    this.dispatchEvent(new Event('close'))
  }

  message(value) {
    const event = new Event('message')
    Object.defineProperty(event, 'data', { value: JSON.stringify(value) })
    this.dispatchEvent(event)
  }
}

test('缺省读取腾讯云 ASR 配置时给出明确缺失项和长会议默认引擎', () => {
  const empty = readTencentAsrConfig({})
  assert.equal(empty.configured, false)
  assert.deepEqual(empty.missing, [
    'TENCENT_ASR_APP_ID',
    'TENCENT_ASR_SECRET_ID',
    'TENCENT_ASR_SECRET_KEY'
  ])
  const ready = readTencentAsrConfig(ENV)
  assert.equal(ready.configured, true)
  assert.equal(ready.config.engine, DEFAULT_TENCENT_ASR_ENGINE)
  assert.equal(ready.config.engine, '16k_zh_en_speaker_2.0')
  assert.equal(ready.config.speakerDiarization, '1')
  assert.equal(ready.config.sentenceStrategy, '1')
})

test('实时语音识别 V2 URL 使用字典序原文签名，且不暴露 SecretKey', () => {
  const { config } = readTencentAsrConfig(ENV)
  const url = buildTencentAsrUrl(config, {
    voiceId: 'voice-test-1',
    nowSeconds: 1_700_000_000,
    nonce: '987654'
  })
  const parsed = new URL(url)
  assert.equal(parsed.protocol, 'wss:')
  assert.equal(parsed.hostname, 'asr.cloud.tencent.com')
  assert.equal(parsed.pathname, '/asr/v2/1250000000')
  assert.equal(parsed.searchParams.get('voice_format'), '1')
  assert.equal(parsed.searchParams.get('secretid'), ENV.TENCENT_ASR_SECRET_ID)
  assert.equal(parsed.searchParams.get('engine_model_type'), '16k_zh_en_speaker_2.0')
  assert.equal(parsed.searchParams.get('speaker_diarization'), '1')
  assert.equal(parsed.searchParams.get('sentence_strategy'), '1')
  assert.equal(parsed.searchParams.get('timestamp'), '1700000000')
  assert.equal(parsed.searchParams.get('expired'), String(1_700_000_000 + 24 * 60 * 60))
  assert.equal(url.includes(ENV.TENCENT_ASR_SECRET_KEY), false)

  const params = [...parsed.searchParams.entries()]
    .filter(([key]) => key !== 'signature')
    .sort(([a], [b]) => a.localeCompare(b))
  const canonical = params.map(([key, value]) => `${key}=${value}`).join('&')
  const expected = crypto
    .createHmac('sha1', ENV.TENCENT_ASR_SECRET_KEY)
    .update(`asr.cloud.tencent.com/asr/v2/1250000000?${canonical}`)
    .digest('base64')
  assert.equal(parsed.searchParams.get('signature'), expected)
})

test('V2 句子结果保留稳定 id、说话人编号和确定/非确定状态', () => {
  const lines = normalizeAsrSentences(
    {
      code: 0,
      sentences: {
        sentence_list: [
          {
            sentence_id: 0,
            sentence: '大家稍等',
            sentence_type: 0,
            speaker_id: -1,
            start_time: 100,
            end_time: 900
          },
          {
            sentence_id: 1,
            sentence: '开始开会。',
            sentence_type: 1,
            speaker_id: 0,
            start_time: 1000,
            end_time: 2400
          }
        ]
      }
    },
    { voiceId: 'voice-1' }
  )
  assert.equal(lines.length, 2)
  assert.equal(lines[0].id, 'asr:voice-1:0')
  assert.equal(lines[0].final, false)
  assert.equal(lines[0].speaker, undefined)
  assert.equal(lines[1].speaker, '说话人 1')
  assert.equal(lines[1].speakerId, 'tencent-speaker-0')
  assert.equal(lines[1].startMs, 1000)
  assert.equal(lines[1].final, true)
  const revised = normalizeAsrSentences(
    {
      sentences: {
        sentence_list: [{ sentence_id: 0, sentence: '大家稍微等一下', sentence_type: 1, speaker_id: 1 }]
      }
    },
    { voiceId: 'voice-1' }
  )
  assert.equal(revised[0].id, 'asr:voice-1:0')
  assert.equal(revised[0].final, true)
  assert.equal(revised[0].speaker, '说话人 2')
})

test('实时连接会写入 PCM、解析增量结果，并在结束时发送 end', async () => {
  FakeWebSocket.instances = []
  const states = []
  const batches = []
  const asr = new TencentRealtimeAsr({
    config: readTencentAsrConfig(ENV).config,
    WebSocketImpl: FakeWebSocket,
    voiceId: 'voice-test-2',
    onSentences: (lines) => batches.push(lines),
    onState: (state) => states.push(state)
  })
  const connected = asr.connect()
  const socket = FakeWebSocket.instances[0]
  assert.match(socket.url, /^wss:\/\/asr\.cloud\.tencent\.com\/asr\/v2\/1250000000\?/)
  socket.open()
  await connected
  assert.deepEqual(states.slice(0, 2), ['connecting', 'active'])

  const chunk = Buffer.alloc(6400, 1)
  assert.equal(asr.write(chunk), true)
  assert.equal(socket.sent.at(-1), chunk)
  socket.message({
    code: 0,
    sentences: {
      sentence_list: [{ sentence_id: 0, sentence: '你好', sentence_type: 0, speaker_id: -1 }]
    }
  })
  assert.equal(batches[0][0].text, '你好')
  assert.equal(batches[0][0].final, false)

  const finished = asr.finish(500)
  assert.equal(socket.sent.at(-1), JSON.stringify({ type: 'end' }))
  socket.message({ code: 0, final: 1 })
  const result = await finished
  assert.equal(result.complete, true)
  assert.equal(states.at(-1), 'ended')
})

test('腾讯云返回非零 code 时把原因交给调用方', async () => {
  FakeWebSocket.instances = []
  const states = []
  const asr = new TencentRealtimeAsr({
    config: readTencentAsrConfig(ENV).config,
    WebSocketImpl: FakeWebSocket,
    voiceId: 'voice-test-3',
    onState: (state, detail) => states.push({ state, detail })
  })
  const connected = asr.connect()
  const socket = FakeWebSocket.instances[0]
  socket.open()
  await connected
  socket.message({ code: 4001, message: 'engine not supported' })
  assert.equal(states.at(-1).state, 'error')
  assert.match(states.at(-1).detail.message, /4001/)
  assert.equal(asr.write(Buffer.alloc(2)), false)
})
