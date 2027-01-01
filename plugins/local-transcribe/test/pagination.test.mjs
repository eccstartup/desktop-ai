import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { TranscriptStore } from '../server/store.mjs'
import { LID_FILE, MODEL_GROUPS, VAD_FILE } from '../server/models.mjs'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const ENTRY = path.resolve(HERE, '../server/index.mjs')

// 知了给 MCP 工具的默认 maxOutputChars 是 6000；分页输出必须保持在这之下。
const HOST_LIMIT = 6000

test('长逐字稿、长纪要、长列表和状态都按宿主输出上限分页', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'local-transcribe-pagination-'))
  const store = new TranscriptStore(dir)
  await store.init()
  fs.mkdirSync(path.join(dir, 'models'), { recursive: true })
  for (const file of [...MODEL_GROUPS.map((group) => group.file), VAD_FILE, LID_FILE]) {
    fs.writeFileSync(path.join(dir, 'models', file), 'x')
  }
  const now = new Date().toISOString()
  const segments = Array.from({ length: 400 }, (_, index) => ({
    text: `这是第${index}段用于测试分页的会议逐字稿内容，长度接近真实句子。`,
    start: index * 4,
    end: index * 4 + 3
  }))
  const minutes = Array.from(
    { length: 160 },
    (_, index) => `- 第${index}条会议纪要内容，包含负责人、截止时间和结论。`
  ).join('\n')
  await store.saveTranscript({
    id: 'tr-big',
    title: '很长的会议记录',
    sourceName: 'long.m4a',
    language: 'zh',
    modelLanguage: 'zh-Hans',
    duration: 1600,
    createdAt: now,
    updatedAt: now,
    minutes,
    minutesUpdatedAt: now,
    segments,
    text: segments.map((segment) => segment.text).join('\n')
  })
  for (let i = 0; i < 30; i++) {
    await store.saveTranscript({
      id: `tr-list-${i}`,
      title: `第${i}场会议`,
      sourceName: `meeting-${i}.m4a`,
      language: 'zh',
      duration: 600,
      createdAt: new Date(Date.parse(now) - i * 1000).toISOString(),
      updatedAt: now,
      minutes: '',
      segments: [{ text: '会议内容', start: 0, end: 1 }],
      text: '会议内容'
    })
  }
  for (let i = 0; i < 5; i++) {
    await store.saveJob({
      id: `job-hist-${i}`,
      status: 'done',
      phase: 'done',
      progress: 1,
      detail: '转写完成',
      title: `历史任务 ${i}`,
      sourceName: `meeting-${i}.m4a`,
      duration: 600,
      language: 'zh',
      requestedLanguage: 'zh',
      languageProbability: null,
      segmentCount: 1,
      transcriptId: `tr-list-${i}`,
      error: null,
      createdAt: new Date(Date.parse(now) - i * 1000).toISOString(),
      updatedAt: now
    })
  }

  const child = spawn(process.execPath, [ENTRY, '--data', dir], {
    stdio: ['pipe', 'pipe', 'pipe']
  })
  let stdout = ''
  let stderr = ''
  const waiters = new Map()
  child.stderr.setEncoding('utf8')
  child.stderr.on('data', (chunk) => {
    stderr += chunk
  })
  child.stdout.setEncoding('utf8')
  child.stdout.on('data', (chunk) => {
    stdout += chunk
    let index
    while ((index = stdout.indexOf('\n')) >= 0) {
      const line = stdout.slice(0, index).trim()
      stdout = stdout.slice(index + 1)
      if (!line) continue
      const message = JSON.parse(line)
      const waiter = waiters.get(message.id)
      if (waiter) {
        waiters.delete(message.id)
        waiter(message)
      }
    }
  })
  let nextId = 1
  const call = (name, args) =>
    new Promise((resolve, reject) => {
      const id = nextId++
      const timer = setTimeout(() => reject(new Error(`timeout ${name}; stderr=${stderr}`)), 8000)
      waiters.set(id, (message) => {
        clearTimeout(timer)
        resolve(message.result)
      })
      child.stdin.write(
        `${JSON.stringify({ jsonrpc: '2.0', id, method: 'tools/call', params: { name, arguments: args } })}\n`
      )
    })

  try {
    await new Promise((resolve) => {
      const id = nextId++
      waiters.set(id, resolve)
      child.stdin.write(
        `${JSON.stringify({
          jsonrpc: '2.0',
          id,
          method: 'initialize',
          params: { protocolVersion: '2024-11-05', capabilities: {}, clientInfo: { name: 't', version: '1' } }
        })}\n`
      )
    })

    // 逐字稿：按 nextOffset 翻完 400 段，每页都不超过宿主上限。
    const collected = []
    let offset = 0
    let pages = 0
    for (;;) {
      const result = await call('get_transcript', { id: 'tr-big', offset, limit: 200 })
      assert.equal(result.isError, undefined, result.content?.[0]?.text)
      const text = result.content[0].text
      assert.ok(text.length < HOST_LIMIT, `get_transcript 一页 ${text.length} 字符，超过 ${HOST_LIMIT}`)
      const page = JSON.parse(text)
      assert.equal(page.offset, offset)
      assert.equal(page.minutes, undefined, 'get_transcript 不应夹带纪要正文')
      assert.equal(page.minutesLength, minutes.length)
      assert.equal(page.hasMinutes, true)
      collected.push(...page.segments.map((segment) => segment.index))
      pages++
      if (!page.hasMore) break
      assert.ok(page.nextOffset > offset, 'nextOffset 必须前进')
      offset = page.nextOffset
      assert.ok(pages < 50, '分页没有收敛')
    }
    assert.equal(pages > 1, true, '长逐字稿应当分页')
    assert.deepEqual(collected, segments.map((_, index) => index))

    // 纪要：按字符分页读回完整内容。
    let minutesText = ''
    let minutesOffset = 0
    for (;;) {
      const result = await call('get_minutes', { id: 'tr-big', offset: minutesOffset })
      const text = result.content[0].text
      assert.ok(text.length < HOST_LIMIT + 200, `get_minutes 一页 ${text.length} 字符`)
      const page = JSON.parse(text)
      minutesText += page.minutes
      if (!page.hasMore) break
      minutesOffset = page.nextOffset
    }
    assert.equal(minutesText, minutes)

    // 列表：有更多结果时 hasMore 为 true，但返回文本仍在上限内。
    const all = await call('list_transcriptions', { limit: 200 })
    const allText = all.content[0].text
    assert.ok(allText.length < HOST_LIMIT, `list 输出 ${allText.length} 字符`)
    const listed = JSON.parse(allText)
    assert.equal(listed.total, 31)
    assert.equal(listed.hasMore, true)
    assert.ok(listed.returned < 31)
    const one = JSON.parse(
      (await call('list_transcriptions', { query: '第7场会议' })).content[0].text
    )
    assert.equal(one.total, 1)
    assert.equal(one.hasMore, false)

    // 状态：带 5 个历史任务和 5 个已装模型时仍在上限内。
    const statusResult = await call('get_transcription_status', {})
    const statusText = statusResult.content[0].text
    assert.ok(statusText.length < HOST_LIMIT, `status 输出 ${statusText.length} 字符`)
    const status = JSON.parse(statusText)
    assert.equal(status.recentJobs.length, 5)
  } finally {
    child.stdin.end()
    await new Promise((resolve) => {
      const timer = setTimeout(() => {
        child.kill('SIGKILL')
        resolve()
      }, 3000)
      child.on('close', () => {
        clearTimeout(timer)
        resolve()
      })
    })
  }
})
