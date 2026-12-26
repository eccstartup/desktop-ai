import assert from 'node:assert/strict'
import test from 'node:test'
import {
  extractRecordCandidates,
  extractOfficialMinutes,
  extractRecordingMedia,
  normalizeAsrPush,
  normalizeParagraph,
  normalizeStsTokenEvent,
  normalizeTranscriptData,
  parseClock
} from '../server/normalize.mjs'

test('parseClock 支持时分秒、分秒和毫秒数字', () => {
  assert.equal(parseClock('00:00:12'), 12_000)
  assert.equal(parseClock('01:02:03'), 3_723_000)
  assert.equal(parseClock('02:03'), 123_000)
  assert.equal(parseClock(12_500), 12_500)
  assert.equal(parseClock(''), undefined)
})

test('normalizeParagraph 合并 CLI 精简格式和 API 原始词列表', () => {
  const slim = normalizeParagraph({
    pid: 'p1',
    speaker: '张三',
    speaker_open_id: 'open-zhang',
    start_time: '00:00:12',
    end_time: '00:00:28',
    text: '大家好，今天讨论 Q4 预算。'
  })
  assert.equal(slim.id, 'pid:p1')
  assert.equal(slim.speaker, '张三')
  assert.equal(slim.speakerId, 'open-zhang')
  assert.equal(slim.startMs, 12_000)
  assert.equal(slim.endMs, 28_000)

  const raw = normalizeParagraph({
    pid: 'p2',
    start_time: 60_000,
    end_time: 65_000,
    speaker: { user_name: '李四', open_id: 'open-li' },
    sentences: [{ words: [{ text: '第一句。' }] }, { words: [{ text: '第二句。' }] }]
  })
  assert.equal(raw.text, '第一句。第二句。')
  assert.equal(raw.speaker, '李四')
  assert.equal(raw.speakerId, 'open-li')
})

test('normalizeTranscriptData 接受多种响应层级的段落数组', () => {
  const paragraph = { pid: 'p', speaker: '发言人', start_time: '00:00:01', text: '一段话' }
  assert.equal(normalizeTranscriptData([paragraph]).length, 1)
  assert.equal(normalizeTranscriptData({ data: { paragraphs: [paragraph] } }).length, 1)
  assert.equal(normalizeTranscriptData({ transcript: { paragraphs: [paragraph] } }).length, 1)
})

test('normalizeAsrPush 保留 sid 去重键、发言人和相对时间', () => {
  const event = {
    event: 'meeting.asr-push',
    trace_id: 't1',
    payload: [
      {
        meeting_info: {
          meeting_id: '123456',
          meeting_code: '987654321',
          subject: '产品周会',
          start_time: 1_700_000_000
        },
        asr_content: [
          {
            sid: 's-1',
            speech_time: 1_700_000_012_000,
            speaker: { nickname: '小张', open_id: 'oid-zhang' },
            content: { text: '我们先过一下进度', language: 'zh' }
          }
        ]
      }
    ]
  }
  const meetings = normalizeAsrPush(event)
  assert.equal(meetings.length, 1)
  assert.equal(meetings[0].meetingId, '123456')
  assert.equal(meetings[0].title, '产品周会')
  assert.equal(meetings[0].startedAt, 1_700_000_000_000)
  assert.equal(meetings[0].lines[0].id, 'sid:123456:s-1')
  assert.equal(meetings[0].lines[0].speaker, '小张')
  assert.equal(meetings[0].lines[0].startMs, 12_000)
  assert.equal(normalizeAsrPush({ event: 'meeting.started', payload: [] }).length, 0)
})

test('extractRecordCandidates 从嵌套回顾和录制文件里提取候选', () => {
  const data = {
    record_meetings: [
      {
        meeting_record_id: 'record-1',
        meeting_id: '555',
        meeting_code: '111222333',
        subject: '季度复盘',
        start_time: '2026-12-20T10:00:00+08:00',
        record_files: [
          {
            record_file_id: 'file-1',
            record_file_name: '季度复盘-逐字稿',
            file_type: 'transcript'
          }
        ]
      },
      {
        meeting_record_id: 'record-2',
        meeting_id: '556',
        subject: '周会',
        record_files: [{ record_file_id: 'file-2', record_file_name: '周会' }]
      }
    ]
  }
  const candidates = extractRecordCandidates(data)
  assert.equal(candidates.length, 2)
  assert.equal(candidates[0].recordFileId, 'file-1')
  assert.equal(candidates[0].title, '季度复盘')
  assert.equal(candidates[0].meetingRecordId, 'record-1')
  assert.equal(candidates[0].meetingId, '555')
  assert.equal(candidates[0].meetingCode, '111222333')
})

test('extractOfficialMinutes 从对象或字符串里得到可读文本', () => {
  assert.equal(extractOfficialMinutes('## 纪要\n决定 A'), '## 纪要\n决定 A')
  assert.equal(
    extractOfficialMinutes({ meeting_minutes: { content: '## 腾讯纪要\n- 决定 B' } }),
    '## 腾讯纪要\n- 决定 B'
  )
})

test('extractRecordingMedia 优先选择音频下载地址，而不是播放地址', () => {
  const media = extractRecordingMedia({
    record_files: [
      {
        record_file_id: 'video-1',
        file_type: 'video',
        record_file_name: '周会.mp4',
        download_address: 'https://media.example/video.mp4',
        view_address: 'https://meeting.tencent.com/recording/view'
      },
      {
        record_file_id: 'audio-1',
        file_type: 'audio',
        record_file_name: '周会.m4a',
        audio_address: 'https://media.example/audio.m4a'
      }
    ]
  })
  assert.equal(media[0].kind, 'audio')
  assert.equal(media[0].fileId, 'audio-1')
  assert.match(media[0].url, /audio\.m4a$/)
  assert.ok(media.some((item) => item.url === 'https://media.example/video.mp4'))
})

test('API 逐字稿段落的 speaker_info 和 sentences.words 会规范化成发言人和文字', () => {
  const line = normalizeParagraph({
    pid: '0',
    start_time: 4400,
    end_time: 9500,
    speaker_info: { userid: 'meeting112233', username: '小张', ms_open_id: 'ms-1' },
    sentences: [
      { sid: '0', words: [{ text: '看' }, { text: '一下' }] },
      { sid: '1', words: [{ text: '这个。' }] }
    ]
  })
  assert.equal(line.id, 'pid:0')
  assert.equal(line.speaker, '小张')
  assert.equal(line.speakerId, 'meeting112233')
  assert.equal(line.startMs, 4_400)
  assert.equal(line.text, '看一下这个。')
  const external = normalizeParagraph({
    pid: '1',
    speaker_info: { userid: '', username: '测试', ms_open_id: 'ms-open-1' },
    text: '外部参会人'
  })
  assert.equal(external.speakerId, 'ms-open-1')
})

test('normalizeStsTokenEvent 解析 common.sts-token 的票据与过期时间', () => {
  const [token] = normalizeStsTokenEvent({
    event: 'common.sts-token',
    payload: [
      {
        operate_time: 1_700_000_000_000,
        operator: { userid: 'tester', user_name: 'tester_name' },
        token_info: { req_id: 'req-1', sts_token: 'sts-abc', expire_ts: 1_700_021_600 }
      }
    ]
  })
  assert.equal(token.token, 'sts-abc')
  assert.equal(token.reqId, 'req-1')
  assert.equal(token.expiresAt, 1_700_021_600_000)
  assert.deepEqual(normalizeStsTokenEvent({ event: 'meeting.asr-push', payload: [] }), [])
})

test('API 回顾列表的 media_start_time、逐字稿状态会成为候选字段', () => {
  const candidates = extractRecordCandidates({
    record_meetings: [
      {
        meeting_record_id: 'record-1',
        meeting_id: '555',
        meeting_code: '111222333',
        subject: '季度复盘',
        media_start_time: 1_700_000_000_000,
        record_files: [
          {
            record_file_id: 'file-1',
            record_start_time: 1_700_000_010_000,
            record_end_time: 1_700_000_090_000,
            transcript_state: 2,
            has_transcript_content: true
          }
        ]
      }
    ]
  })
  assert.equal(candidates[0].startTime, '1700000010000')
  assert.equal(candidates[0].endTime, '1700000090000')
  assert.equal(candidates[0].transcriptState, '2')
  assert.equal(candidates[0].hasTranscriptContent, true)
})

test('智能纪要与下载地址的 API 响应会被正确提取', () => {
  assert.equal(
    extractOfficialMinutes({ meeting_minute: { minute: '## 腾讯纪要\n- 决定 C' } }),
    '## 腾讯纪要\n- 决定 C'
  )
  const media = extractRecordingMedia({
    record_file_id: 'file-1',
    audio_address: 'https://media.example/audio.m4a',
    audio_address_file_type: 'm4a',
    download_address: 'https://media.example/video.mp4',
    download_address_file_type: 'mp4'
  })
  assert.equal(media[0].kind, 'audio')
  assert.equal(media[0].fileType, 'm4a')
  assert.ok(media.some((item) => item.kind === 'video' && item.url.endsWith('video.mp4')))
})
