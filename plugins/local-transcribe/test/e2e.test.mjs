// 真实音频端到端测试：默认跳过，不联网、不下载模型。
//
// LOCAL_TRANSCRIBE_E2E=1 \
// LOCAL_TRANSCRIBE_E2E_AUDIO=/path/to/16k-mono.wav \
// LOCAL_TRANSCRIBE_E2E_DATA=/path/to/data-with-models \
// node --test test/e2e.test.mjs
//
// data 目录的 models/ 里需要已有 zh.tzf、silero_vad.onnx、tinylid.bin（或改用明确语种并准备对应模型）。
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { LocalTranscribeEngine } from '../server/engine.mjs'
import { LID_FILE, VAD_FILE } from '../server/models.mjs'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const ENABLED = process.env.LOCAL_TRANSCRIBE_E2E === '1'
const AUDIO = process.env.LOCAL_TRANSCRIBE_E2E_AUDIO || ''
const DATA = process.env.LOCAL_TRANSCRIBE_E2E_DATA || ''

test('真实音频：自动识别语种、转写、保存纪要和导出', { skip: !ENABLED, timeout: 180_000 }, async () => {
  assert.ok(fs.existsSync(AUDIO), `缺少测试音频：${AUDIO}`)
  assert.ok(fs.existsSync(path.join(DATA, 'models', 'zh.tzf')), '数据目录 models/ 下需要先放好 zh.tzf')
  assert.ok(fs.existsSync(path.join(DATA, 'models', VAD_FILE)), '数据目录 models/ 下需要先放好 VAD 模型')
  assert.ok(fs.existsSync(path.join(DATA, 'models', LID_FILE)), '数据目录 models/ 下需要先放好 tinylid 模型')

  const engine = new LocalTranscribeEngine({
    dataDir: DATA,
    helperPath: path.resolve(HERE, '../bin/tinyasr-helper')
  })
  await engine.init()
  const job = await engine.start({
    audioPath: AUDIO,
    language: process.env.LOCAL_TRANSCRIBE_E2E_LANGUAGE || 'auto',
    title: '端到端测试会议',
    context: '周会，本地语音转写，用户反馈，发布说明'
  })
  assert.equal(job.status, 'queued')

  let finished = null
  const deadline = Date.now() + 150_000
  while (Date.now() < deadline) {
    const current = await engine.getJob(job.id)
    if (current.status === 'done' || current.status === 'failed') {
      finished = current
      break
    }
    await new Promise((resolve) => setTimeout(resolve, 250))
  }
  assert.ok(finished, '转写任务在 150 秒内没有结束')
  assert.equal(finished.status, 'done', finished.error || '')
  assert.ok(finished.transcriptId, '任务完成后应有逐字稿 id')
  assert.ok(finished.segmentCount > 0)

  const record = await engine.store.getTranscript(finished.transcriptId)
  assert.ok(record.segments.length > 0)
  assert.ok(record.text.length > 0)
  assert.equal(record.language, 'zh')

  const minutes = '# 会议纪要：端到端测试会议\n\n## 会议概要\n本机转写测试通过。'
  const saved = await engine.store.saveMinutes(record.id, minutes)
  assert.match(saved.minutes, /本机转写测试通过/)

  const listed = await engine.store.listTranscripts({ query: '端到端' })
  assert.ok(listed.total >= 1)

  const { renderExport } = await import('../server/export.mjs')
  const exported = renderExport(await engine.store.getTranscript(record.id), 'md')
  assert.match(exported.content, /本机转写测试通过/)
  const file = await engine.store.writeExport(record.id, 'e2e.md', exported.content)
  assert.ok(fs.existsSync(file))

  console.error(`\n[E2E] 标题：${record.title}\n[E2E] 语言：${record.language} (${record.modelLanguage})\n[E2E] 段落：${record.segments.length}\n[E2E] 导出：${file}\n`)
  console.error(`[E2E] 文本：\n${record.text}\n`)
  await engine.shutdown()
})
