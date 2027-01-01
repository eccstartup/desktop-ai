import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { TranscriptStore } from '../server/store.mjs'
import {
  formatDuration,
  renderExport,
  safeFileStem,
  timecode,
  toMarkdown,
  toPlainText,
  toSrt,
  toVtt
} from '../server/export.mjs'

const sample = {
  id: 'tr-sample',
  title: '周会 2026-12-31',
  sourceName: 'meeting.m4a',
  language: 'zh',
  duration: 26.7,
  createdAt: '2026-12-31T10:00:00.000Z',
  updatedAt: '2026-12-31T10:00:00.000Z',
  minutes: '',
  segments: [
    { text: '大家好，欢迎参加今天的周会。', start: 0, end: 3.08 },
    { text: '张三负责整理用户反馈。', start: 14.2, end: 17.56 }
  ],
  text: '大家好，欢迎参加今天的周会。\n张三负责整理用户反馈。'
}

test('时间码与时长格式', () => {
  assert.equal(timecode(0), '00:00:00')
  assert.equal(timecode(3661.5), '01:01:01')
  assert.equal(timecode(3.08, { milliseconds: true }), '00:00:03,080')
  assert.equal(formatDuration(26.7), '00:00:26')
})

test('导出 Markdown、纯文本、SRT 和 VTT', () => {
  const record = { ...sample, minutes: '## 会议概要\n确认周五前完成测试。' }
  const md = toMarkdown(record)
  assert.match(md, /^# 周会 2026-12-31/m)
  assert.match(md, /## 知了纪要/)
  assert.match(md, /确认周五前完成测试/)
  assert.match(md, /\*\*\[00:00:14\]\*\* 张三负责整理用户反馈/)

  assert.equal(toPlainText(record), `${sample.text}\n`)

  const srt = toSrt(record)
  assert.match(srt, /^1\n00:00:00,000 --> 00:00:03,080\n大家好，欢迎参加今天的周会。\n/s)
  assert.match(srt, /2\n00:00:14,200 --> 00:00:17,560\n张三负责整理用户反馈。/)
  assert.ok(!srt.includes('会议概要'))

  const vtt = toVtt(record)
  assert.match(vtt, /^WEBVTT\n\n00:00:00\.000 --> 00:00:03\.080\n/s)
  assert.match(vtt, /00:00:14\.200 --> 00:00:17\.560/)

  assert.equal(renderExport(record, 'md').extension, 'md')
  assert.equal(renderExport(record, 'SRT').extension, 'srt')
  assert.throws(() => renderExport(record, 'pdf'), /不支持的导出格式/)
})

test('没有纪要和空段落时不生成空标题或垃圾字幕', () => {
  const record = { ...sample, minutes: '', segments: [] }
  const md = toMarkdown(record)
  assert.ok(!md.includes('## 知了纪要'))
  assert.equal(toSrt(record), '')
  assert.equal(toVtt(record), 'WEBVTT\n\n')
})

test('导出文件名去掉路径字符', () => {
  assert.equal(safeFileStem('周会/2026:12*31'), '周会-2026-12-31')
  assert.equal(safeFileStem(''), 'transcript')
})

test('逐字稿存储、检索、纪要与中断任务恢复', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'local-transcribe-store-'))
  const store = new TranscriptStore(dir)
  await store.init()
  await store.saveTranscript(sample)

  const listed = await store.listTranscripts({ query: '张三' })
  assert.equal(listed.total, 1)
  assert.equal(listed.transcripts[0].id, 'tr-sample')
  assert.equal(listed.transcripts[0].hasMinutes, false)
  assert.equal((await store.listTranscripts({ query: '不存在的词' })).total, 0)

  const saved = await store.saveMinutes('tr-sample', '## 会议概要\n测试通过。')
  assert.match(saved.minutes, /测试通过/)
  assert.ok(saved.minutesUpdatedAt)
  const fetched = await store.getTranscript('tr-sample')
  assert.equal(fetched.minutes, '## 会议概要\n测试通过。')
  assert.equal((await store.listTranscripts({ query: '测试通过' })).total, 1)

  const exported = renderExport(fetched, 'md')
  assert.match(exported.content, /测试通过/)

  const file = await store.writeExport('tr-sample', 'meeting.md', exported.content)
  assert.equal(fs.readFileSync(file, 'utf8'), exported.content)
  assert.equal(fs.statSync(file).mode & 0o777, 0o600)

  await assert.rejects(() => store.getTranscript('tr-missing'), /本地没有这份逐字稿/)
  await assert.rejects(() => store.getTranscript('../escape'), /无效的逐字稿 id/)

  // 模拟插件进程在任务中途退出：重新启动时把 running 任务标记为失败。
  await store.saveJob({
    id: 'job-running',
    status: 'running',
    phase: 'transcribing',
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString()
  })
  await store.recoverInterruptedJobs()
  const recovered = await store.getJob('job-running')
  assert.equal(recovered.status, 'failed')
  assert.match(recovered.error, /中断/)

  // 任务并发保存按顺序落盘，最后状态是最新状态。
  const job = { id: 'job-order', status: 'queued', createdAt: 'x', updatedAt: 'x' }
  store.saveJob(job)
  job.status = 'done'
  job.progress = 1
  await store.saveJob(job)
  assert.equal((await store.getJob('job-order')).status, 'done')
})
