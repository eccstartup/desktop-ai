import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { Readable } from 'node:stream'
import test from 'node:test'
import { MeetingStore } from '../server/store.mjs'
import { LocalRecorderManager, wavDurationMs } from '../server/recorder.mjs'

function tempStore() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tmm-recorder-'))
  return { dir, store: new MeetingStore(dir) }
}

function pcmChunks(count) {
  return Array.from({ length: count }, (_, index) => Buffer.alloc(6400, index + 1))
}

class AutoWebSocket extends EventTarget {
  static instances = []

  constructor(url) {
    super()
    this.url = url
    this.readyState = 0
    this.sent = []
    AutoWebSocket.instances.push(this)
    setTimeout(() => {
      if (this.readyState !== 0) return
      this.readyState = 1
      this.dispatchEvent(new Event('open'))
    }, 0)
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

test('本机录音写入 WAV、按序号接收 PCM，并在停止时保存时长与状态', async () => {
  const { dir, store } = tempStore()
  const manager = new LocalRecorderManager({ store, env: {} })
  try {
    const started = await manager.start({ title: '测试录音' })
    const id = started.meeting.id
    assert.equal(started.asr.configured, false)
    assert.equal(started.meeting.source, 'local-recording')
    assert.equal(started.meeting.audioCapture.state, 'recording')
    assert.equal(started.meeting.transcription.state, 'unconfigured')
    const wavPath = started.meeting.recording.localPath
    assert.equal(fs.statSync(wavPath).size, 44)

    const chunks = pcmChunks(5)
    for (let i = 0; i < chunks.length; i++) {
      const accepted = manager.append(id, i + 1, chunks[i])
      assert.equal(accepted.ok, true)
      assert.equal(accepted.duplicate, undefined)
    }
    assert.equal(manager.append(id, 1, chunks[0]).duplicate, true)
    assert.throws(
      () => manager.append(id, 8, Buffer.alloc(6400)),
      (error) => error.status === 409 && /期望 6/.test(error.message)
    )
    assert.equal(fs.statSync(wavPath).size, 44 + 5 * 6400)
    assert.equal(manager.active()[0].meetingId, id)

    const stopped = await manager.stop(id)
    assert.equal(stopped.audioCapture.state, 'completed')
    assert.equal(stopped.recording.durationMs, 1000)
    assert.equal(stopped.recording.bytes, 44 + 5 * 6400)
    assert.equal(stopped.recording.inProgress, false)
    assert.equal(stopped.transcription.state, 'unconfigured')
    assert.equal(manager.active().length, 0)
    const wav = fs.readFileSync(wavPath)
    assert.equal(wav.subarray(0, 4).toString('ascii'), 'RIFF')
    assert.equal(wav.subarray(8, 12).toString('ascii'), 'WAVE')
    assert.equal(wav.readUInt32LE(40), 32000)
    assert.equal(wav.readUInt32LE(4), 32036)
    assert.equal(wavDurationMs(32000), 1000)

    const reopened = new MeetingStore(dir)
    assert.equal(reopened.getMeeting(id).recording.localPath, wavPath)
    assert.equal(reopened.summary(reopened.getMeeting(id)).hasLocalRecording, true)
  } finally {
    await manager.closeAll()
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('浏览器回传压缩录音后会替换 WAV，并删除中间的 WAV 文件', async () => {
  const { dir, store } = tempStore()
  const manager = new LocalRecorderManager({ store, env: {} })
  try {
    const started = await manager.start({ title: '压缩录音' })
    const id = started.meeting.id
    const wavPath = started.meeting.recording.localPath
    manager.append(id, 1, Buffer.alloc(6400))
    await manager.stop(id)
    const compressed = await manager.saveCompressedAudio(
      id,
      Readable.from([Buffer.from('fake-webm-opus-audio')]),
      'audio/webm;codecs=opus'
    )
    const saved = store.getMeeting(id)
    assert.match(compressed.localPath, /-audio\.webm$/)
    assert.equal(saved.recording.mimeType, 'audio/webm')
    assert.equal(saved.recording.bytes, Buffer.byteLength('fake-webm-opus-audio'))
    assert.equal(saved.recording.localPath, compressed.localPath)
    assert.equal(fs.existsSync(compressed.localPath), true)
    assert.equal(fs.existsSync(wavPath), false)
    assert.equal(saved.audioCapture.state, 'completed')
  } finally {
    await manager.closeAll()
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('实时 ASR 草稿会覆盖更新同一句，停止后所有确定句都保留', async () => {
  AutoWebSocket.instances = []
  const { dir, store } = tempStore()
  const manager = new LocalRecorderManager({
    store,
    env: {
      TENCENT_ASR_APP_ID: '1250000000',
      TENCENT_ASR_SECRET_ID: 'AKIDtest',
      TENCENT_ASR_SECRET_KEY: 'secret-test'
    },
    WebSocketImpl: AutoWebSocket
  })
  try {
    const started = await manager.start({ title: '实时录音' })
    const id = started.meeting.id
    assert.equal(started.asr.configured, true)
    assert.equal(started.asr.state, 'active')
    assert.equal(started.asr.engine, '16k_zh_en_speaker_2.0')
    const socket = AutoWebSocket.instances.at(-1)
    assert.match(socket.url, /asr\/v2\/1250000000\?/)
    manager.append(id, 1, Buffer.alloc(6400, 3))

    socket.message({
      code: 0,
      sentences: {
        sentence_list: [
          { sentence_id: 0, sentence: '先这样说', sentence_type: 0, speaker_id: -1, start_time: 0, end_time: 800 }
        ]
      }
    })
    await new Promise((resolve) => setTimeout(resolve, 600))
    let live = store.getMeeting(id)
    assert.equal(live.lines.length, 1)
    assert.equal(live.lines[0].final, false)
    assert.equal(store.summary(live).draftLineCount, 1)

    socket.message({
      code: 0,
      sentences: {
        sentence_list: [
          { sentence_id: 0, sentence: '先这样说。', sentence_type: 1, speaker_id: 0, start_time: 0, end_time: 900 }
        ]
      }
    })
    live = store.getMeeting(id)
    assert.equal(live.lines.length, 1)
    assert.equal(live.lines[0].text, '先这样说。')
    assert.equal(live.lines[0].final, true)
    assert.equal(live.lines[0].speaker, '说话人 1')
    const page = store.transcriptPage(live)
    assert.equal(page.total, 1)
    assert.equal(page.draftCount, 0)
    assert.equal(store.transcriptPage(live, { includeDrafts: true }).total, 1)

    const stopping = manager.stop(id)
    await new Promise((resolve) => setImmediate(resolve))
    assert.equal(socket.sent.at(-1), JSON.stringify({ type: 'end' }))
    socket.message({ code: 0, final: 1 })
    const stopped = await stopping
    assert.equal(stopped.transcription.state, 'ended')
    assert.equal(stopped.audioCapture.state, 'completed')
    assert.equal(stopped.lines.length, 1)
    assert.equal(stopped.lines[0].final, true)
  } finally {
    await manager.closeAll()
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('遗留的录音中 WAV 会在下次启动时修复头并标为中断', async () => {
  const { dir, store } = tempStore()
  const manager = new LocalRecorderManager({ store, env: {} })
  try {
    const started = await manager.start({ title: '中断的录音' })
    const id = started.meeting.id
    manager.append(id, 1, Buffer.alloc(6400))
    const wavPath = started.meeting.recording.localPath
    // 模拟进程在写完 PCM 但没调用 stop 时退出：此时磁盘上的头仍是 0 长度。
    assert.equal(fs.readFileSync(wavPath).readUInt32LE(40), 0)
    const reopened = new MeetingStore(dir)
    const recovered = new LocalRecorderManager({ store: reopened, env: {} })
    assert.deepEqual(recovered.recovered, [id])
    const fixed = reopened.getMeeting(id)
    assert.equal(fixed.audioCapture.state, 'interrupted')
    assert.equal(fixed.transcription.state, 'interrupted')
    assert.equal(fixed.recording.durationMs, 200)
    assert.equal(fs.readFileSync(wavPath).readUInt32LE(40), 6400)
  } finally {
    await manager.closeAll()
    fs.rmSync(dir, { recursive: true, force: true })
  }
})
