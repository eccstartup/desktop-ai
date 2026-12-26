import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { MeetingStore } from '../server/store.mjs'

function tempStore() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tmm-store-'))
  return { dir, store: new MeetingStore(dir) }
}

test('导入同一个录制会合并并更新同一段落，不重复追加', () => {
  const { dir, store } = tempStore()
  const input = {
    source: 'tencent-cli',
    recordFileId: 'record-file-1',
    meetingId: 'meeting-1',
    title: '项目评审',
    startedAt: 1_700_000_000_000
  }
  const first = store.upsertMeeting(input, [
    { id: 'sid:1', speaker: '张三', startMs: 20_000, text: '第一版文字' },
    { id: 'sid:0', speaker: '李四', startMs: 5_000, text: '先说的话' }
  ])
  assert.equal(first.lines.length, 2)
  assert.equal(first.lines[0].text, '先说的话')

  const second = store.upsertMeeting(input, [
    { id: 'sid:1', speaker: '张三', startMs: 20_000, text: '修订后的文字' }
  ])
  assert.equal(second.id, first.id)
  assert.equal(second.lines.length, 2)
  assert.equal(second.lines[1].text, '修订后的文字')
  assert.equal(store.listMeetings()[0].lineCount, 2)
  fs.rmSync(dir, { recursive: true, force: true })
})

test('保存纪要和重启后读回都正确，删除只影响目标会议', () => {
  const { dir, store } = tempStore()
  const one = store.upsertMeeting(
    { source: 'tencent-cli', recordFileId: 'r1', title: '会议 A' },
    [{ id: 'l1', speaker: '小张', startMs: 0, text: '开始' }]
  )
  const two = store.upsertMeeting(
    { source: 'tencent-live', meetingId: 'live-2', title: '会议 B' },
    [{ id: 'l2', speaker: '小李', startMs: 1000, text: '实时' }]
  )
  store.saveMinutes(one.id, '# 会议 A 纪要\n\n- [ ] 跟进')
  const reloaded = new MeetingStore(dir)
  assert.equal(reloaded.getMeeting(one.id).minutes.markdown, '# 会议 A 纪要\n\n- [ ] 跟进')
  assert.equal(reloaded.listMeetings().length, 2)
  assert.equal(reloaded.deleteMeeting(two.id), true)
  assert.equal(new MeetingStore(dir).listMeetings().length, 1)
  fs.rmSync(dir, { recursive: true, force: true })
})

test('实时会议会按 meetingId 合并，转成会后录制时保留已有文字', () => {
  const { dir, store } = tempStore()
  const live = store.addLiveMeeting({
    meetingId: 'm-live',
    meetingCode: 'code',
    title: '实时会议',
    startedAt: 1_700_000_000_000,
    lines: [{ id: 'sid:a', speaker: '小张', startMs: 1000, text: '实时这一段' }]
  })
  // 同一场会议的重复推送
  store.addLiveMeeting({
    meetingId: 'm-live',
    title: '实时会议',
    startedAt: 1_700_000_000_000,
    lines: [{ id: 'sid:b', speaker: '小李', startMs: 2000, text: '第二段' }]
  })
  assert.equal(store.listMeetings().length, 1)
  assert.equal(store.getMeeting(live.id).lines.length, 2)
  assert.equal(store.resolveMeeting({ meetingId: 'm-live' }).id, live.id)
  fs.rmSync(dir, { recursive: true, force: true })
})

test('分页和按发言人筛选不会漏字段', () => {
  const { dir, store } = tempStore()
  const meeting = store.upsertMeeting(
    { source: 'tencent-cli', recordFileId: 'r-page', title: '分页' },
    [
      { id: '1', speaker: '张三', startMs: 0, text: '一' },
      { id: '2', speaker: '李四', startMs: 1000, text: '二' },
      { id: '3', speaker: '张三', startMs: 2000, text: '三' }
    ]
  )
  const page = store.transcriptPage(meeting, { offset: 0, limit: 1, speaker: '张三' })
  assert.equal(page.total, 2)
  assert.equal(page.lines[0].text, '一')
  assert.equal(page.hasMore, true)
  fs.rmSync(dir, { recursive: true, force: true })
})
