import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { MeetingStore } from '../server/store.mjs'
import { StsTokenStore } from '../server/sts-token.mjs'
import { createTencentApi, findTencentRecordings, importTencentRecording } from '../server/service.mjs'

test('findTencentRecordings 通过回顾列表接口分页并按关键词过滤', async () => {
  const calls = []
  const api = {
    async listRecords(options) {
      calls.push(options)
      if (options.page === 1) {
        return {
          total_page: 2,
          record_meetings: [
            {
              meeting_id: '555',
              subject: '产品周会',
              record_files: [{ record_file_id: 'file-1', record_start_time: 1_767_000_000_000 }]
            },
            {
              meeting_id: '556',
              subject: '预算评审',
              record_files: [{ record_file_id: 'file-2', record_start_time: 1_767_100_000_000 }]
            }
          ]
        }
      }
      return {
        total_page: 2,
        record_meetings: [
          {
            meeting_id: '557',
            subject: '产品周会 · 续',
            record_files: [{ record_file_id: 'file-3', record_start_time: 1_767_200_000_000 }]
          }
        ]
      }
    }
  }
  const start = '2026-12-01T00:00:00+08:00'
  const end = '2026-12-08T00:00:00+08:00'
  const out = await findTencentRecordings(api, { query: '产品周会', start, end, limit: 5 })
  assert.equal(calls.length, 2)
  assert.equal(calls[0].page, 1)
  assert.equal(calls[0].pageSize, 5)
  assert.equal(calls[0].startTime, Math.floor(Date.parse(start) / 1000))
  assert.equal(calls[0].endTime, Math.floor(Date.parse(end) / 1000))
  assert.deepEqual(
    out.candidates.map((candidate) => candidate.recordFileId).sort(),
    ['file-1', 'file-3']
  )
  assert.equal(out.scanned, 3)
})

test('findTencentRecordings 拒绝超过 31 天的范围', async () => {
  await assert.rejects(
    () =>
      findTencentRecordings(
        { listRecords: async () => ({}) },
        { start: '2026-11-01T00:00:00Z', end: '2026-12-15T00:00:00Z' }
      ),
    /最多查询 31 天/
  )
})

test('importTencentRecording 直接走 REST API 分页拉取逐字稿并读取智能纪要', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tmm-import-'))
  const store = new MeetingStore(dir)
  const stsTokenStore = new StsTokenStore(dir)
  stsTokenStore.save({ token: 'sts-token-1', expiresAt: Date.now() + 6 * 3600 * 1000 })
  const detailCalls = []
  let smartCalls = 0
  let appliedToken = ''
  const api = {
    stsToken: '',
    setStsToken(token) {
      this.stsToken = token
      appliedToken = token
    },
    async getTranscriptDetails(options) {
      detailCalls.push(options)
      if (!options.pid) {
        return {
          more: true,
          minutes: {
            paragraphs: [
              {
                pid: '0',
                start_time: 0,
                end_time: 1000,
                speaker_info: { userid: 'u-zhang', username: '张三' },
                sentences: [{ words: [{ text: '大家好，' }, { text: '开始开会。' }] }]
              },
              {
                pid: '1',
                start_time: 1000,
                end_time: 2000,
                speaker_info: { userid: 'u-li', username: '李四' },
                sentences: [{ words: [{ text: '好的。' }] }]
              }
            ]
          }
        }
      }
      return {
        more: false,
        minutes: {
          paragraphs: [
            {
              pid: '1',
              start_time: 1000,
              end_time: 2000,
              speaker_info: { userid: 'u-li', username: '李四' },
              sentences: [{ words: [{ text: '好的。' }] }]
            },
            {
              pid: '2',
              start_time: 2000,
              end_time: 3000,
              speaker_info: { userid: 'u-zhang', username: '张三' },
              sentences: [{ words: [{ text: '周五之前交付。' }] }]
            }
          ]
        }
      }
    },
    async getSmartMinutes(recordFileId) {
      smartCalls += 1
      assert.equal(recordFileId, 'file-1')
      return { meeting_minute: { minute: '## 腾讯智能纪要\n\n- 周五交付' } }
    }
  }
  try {
    const out = await importTencentRecording({
      api,
      store,
      stsTokenStore,
      args: {
        recordFileId: 'file-1',
        meetingId: '555',
        meetingRecordId: 'record-1',
        title: '产品周会',
        startedAt: '2026-12-20T10:00:00+08:00'
      }
    })
    assert.equal(appliedToken, 'sts-token-1')
    assert.equal(detailCalls.length, 2)
    assert.equal(detailCalls[0].pid, undefined)
    assert.equal(detailCalls[0].limit, 200)
    assert.equal(detailCalls[1].pid, '1')
    assert.equal(smartCalls, 1)
    assert.equal(out.importedLines, 3)
    assert.equal(out.officialMinutes, true)

    const meeting = store.getMeeting(out.meeting.id)
    assert.equal(meeting.source, 'tencent-api')
    assert.equal(meeting.recordFileId, 'file-1')
    assert.equal(meeting.meetingRecordId, 'record-1')
    assert.equal(meeting.startedAt, Date.parse('2026-12-20T10:00:00+08:00'))
    assert.deepEqual(
      meeting.lines.map((line) => [line.pid ?? line.id, line.speaker, line.text]),
      [
        ['pid:0', '张三', '大家好，开始开会。'],
        ['pid:1', '李四', '好的。'],
        ['pid:2', '张三', '周五之前交付。']
      ]
    )
    assert.match(meeting.officialMinutes.markdown, /周五交付/)
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('逐字稿接口失败且没有 STS Token 时提示 refresh_tencent_sts_token', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tmm-import-'))
  const store = new MeetingStore(dir)
  const api = {
    stsToken: '',
    setStsToken() {},
    async getTranscriptDetails() {
      throw new Error('腾讯会议接口请求失败：缺少 STS-Token')
    }
  }
  try {
    await assert.rejects(
      () =>
        importTencentRecording({
          api,
          store,
          stsTokenStore: new StsTokenStore(dir),
          args: { recordFileId: 'file-1' }
        }),
      /refresh_tencent_sts_token/
    )
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('createTencentApi 会把仍在有效期内的 STS Token 带进逐字稿请求 Header', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tmm-import-'))
  const stsTokenStore = new StsTokenStore(dir)
  stsTokenStore.save({ token: 'sts-valid', expiresAt: Date.now() + 3600 * 1000 })
  const calls = []
  try {
    const api = createTencentApi({
      env: {
        TMEET_AKSK_APP_ID: 'app',
        TMEET_AKSK_SECRET_ID: 'id',
        TMEET_AKSK_SECRET_KEY: 'secret',
        TMEET_OPERATOR_ID: 'operator-1'
      },
      stsTokenStore,
      fetchImpl: async (url, init) => {
        calls.push({ url, init })
        return new Response('{}', { status: 200, headers: { 'content-type': 'application/json' } })
      }
    })
    await api.getTranscriptDetails({ recordFileId: 'file-1' })
    assert.equal(calls[0].init.headers['STS-Token'], 'sts-valid')
    assert.match(calls[0].url, /\/v1\/records\/transcripts\/details\?/)
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})
