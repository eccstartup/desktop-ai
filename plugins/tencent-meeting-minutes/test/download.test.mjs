import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { MeetingStore } from '../server/store.mjs'
import { downloadTencentRecording } from '../server/service.mjs'

test('保存腾讯会议录音到插件数据目录，删除本机会议时一起删掉', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tmm-download-'))
  const store = new MeetingStore(dir)
  const meeting = store.upsertMeeting(
    {
      source: 'tencent-cli',
      recordFileId: 'file-1',
      meetingRecordId: 'record-1',
      meetingId: '555',
      title: '周会'
    },
    [{ id: 'line-1', speaker: '小张', startMs: 0, text: '开始' }]
  )
  const bytes = Buffer.from('fake-audio-bytes')
  const cli = {
    recordingAddress: async (meetingRecordId) => {
      assert.equal(meetingRecordId, 'record-1')
      return {
        record_files: [
          {
            record_file_id: 'audio-1',
            file_type: 'audio',
            record_file_name: '周会.m4a',
            audio_address: 'https://media.example/audio.m4a'
          }
        ]
      }
    }
  }
  try {
    const result = await downloadTencentRecording({
      cli,
      store,
      args: { meetingId: meeting.id },
      fetchImpl: async (url) => {
        assert.equal(url, 'https://media.example/audio.m4a')
        return new Response(bytes, {
          status: 200,
          headers: { 'content-length': String(bytes.length) }
        })
      },
      env: {}
    })
    assert.equal(result.ok, true)
    assert.equal(result.bytes, bytes.length)
    assert.equal(fs.readFileSync(result.localPath, 'utf8'), 'fake-audio-bytes')
    assert.equal(store.getMeeting(meeting.id).recording.kind, 'audio')
    assert.equal(store.listMeetings()[0].hasLocalRecording, true)

    store.deleteMeeting(meeting.id)
    assert.equal(fs.existsSync(result.localPath), false)
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('没有下载地址或下载接口失败时返回可理解的错误', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tmm-download-'))
  const store = new MeetingStore(dir)
  const meeting = store.upsertMeeting(
    { source: 'tencent-cli', recordFileId: 'file-none', meetingRecordId: 'record-none', title: '无录音' },
    [{ id: 'x', speaker: '小张', startMs: 0, text: '文字还在' }]
  )
  try {
    await assert.rejects(
      () =>
        downloadTencentRecording({
          cli: { recordingAddress: async () => ({ record_files: [] }) },
          store,
          args: { meetingId: meeting.id },
          fetchImpl: async () => {
            throw new Error('fetch should not run')
          },
          env: {}
        }),
      /没有返回录音或视频下载地址/
    )
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})
