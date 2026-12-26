import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { MeetingStore } from '../server/store.mjs'
import { startPanelServer } from '../server/panel-server.mjs'
import { sealTencentWebhookPost } from '../server/tencent-webhook.mjs'

const AES_KEY = 'abcdefghijklmnopqrstuvwxyz0123456789ABCDEFG'
const TOKEN = 'test-webhook-token'

async function makePanel(env = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tmm-panel-'))
  const store = new MeetingStore(dir)
  const meeting = store.upsertMeeting(
    { source: 'tencent-cli', recordFileId: 'record-1', title: '产品周会', meetingId: '555' },
    [
      { id: 'sid:1', speaker: '张三', speakerId: 'open-zhang', startMs: 5_000, text: '今天过一下进度。' },
      { id: 'sid:2', speaker: '李四', speakerId: 'open-li', startMs: 12_000, text: '我这边周五完成。' }
    ]
  )
  const server = await startPanelServer({
    store,
    version: 'test',
    env: { TMEET_PANEL_PORT: '0', ...env }
  })
  return { dir, store, meeting, server }
}

test('面板只通过随机路径令牌提供本地页面和 API', async () => {
  const { dir, store, meeting, server } = await makePanel()
  try {
    const page = await fetch(server.panelUrl())
    assert.equal(page.status, 200)
    assert.match(await page.text(), /腾讯会议纪要/)
    assert.equal((await fetch(`${server.panelUrl()}app.js`)).status, 200)
    assert.equal((await fetch(`${server.panelUrl()}api/bootstrap`)).status, 200)
    assert.equal((await (await fetch(`${server.panelUrl()}api/bootstrap`)).json()).status.api.configured, false)
    assert.equal((await fetch(`http://127.0.0.1:${server.port}/p/wrong/api/bootstrap`)).status, 404)

    const detail = await (await fetch(`${server.panelUrl()}api/meetings/${encodeURIComponent(meeting.id)}`)).json()
    assert.equal(detail.meeting.lines.length, 2)
    const saved = await fetch(`${server.panelUrl()}api/meetings/${encodeURIComponent(meeting.id)}/minutes`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ markdown: '## 决定\n- 周五上线' })
    })
    assert.equal(saved.status, 200)
    assert.equal(store.getMeeting(meeting.id).minutes.markdown, '## 决定\n- 周五上线')
  } finally {
    await server.close()
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('Webhook 未配置 Token 时不启用；配置后校验签名并写入实时场次', async () => {
  const { dir, store, server } = await makePanel()
  try {
    const disabled = await fetch(server.webhookUrl(), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: '{}'
    })
    assert.equal(disabled.status, 503)
  } finally {
    await server.close()
    fs.rmSync(dir, { recursive: true, force: true })
  }

  const ready = await makePanel({ TMEET_WEBHOOK_TOKEN: TOKEN, TMEET_WEBHOOK_AES_KEY: AES_KEY })
  try {
    const event = {
      event: 'meeting.asr-push',
      payload: [
        {
          meeting_info: {
            meeting_id: 'live-1',
            meeting_code: '123456',
            subject: '实时周会',
            start_time: 1_700_000_000
          },
          asr_content: [
            {
              sid: 's1',
              speech_time: 1_700_000_006_000,
              speaker: { nickname: '王五', open_id: 'open-wang' },
              content: { text: '实时到达的一段' }
            }
          ]
        }
      ]
    }
    const sealed = sealTencentWebhookPost({
      event,
      token: TOKEN,
      timestamp: '1700000000',
      nonce: 'nonce-1',
      encodingAESKey: AES_KEY
    })
    const accepted = await fetch(ready.server.webhookUrl(), {
      method: 'POST',
      headers: { ...sealed.headers, 'Content-Type': 'application/json' },
      body: JSON.stringify(sealed.body)
    })
    assert.equal(accepted.status, 200)
    assert.equal(await accepted.text(), 'successfully received callback')
    const live = ready.store.resolveMeeting({ meetingId: 'live-1' })
    assert.equal(live.title, '实时周会')
    assert.equal(live.lines[0].speaker, '王五')
    assert.equal(live.lines[0].startMs, 6_000)

    const before = ready.store.listMeetings().length
    const rejected = await fetch(ready.server.webhookUrl(), {
      method: 'POST',
      headers: { ...sealed.headers, 'Content-Type': 'application/json', signature: 'bad' },
      body: JSON.stringify(sealed.body)
    })
    assert.equal(rejected.status, 403)
    assert.equal(ready.store.listMeetings().length, before)
  } finally {
    await ready.server.close()
    fs.rmSync(ready.dir, { recursive: true, force: true })
  }
})

test('删除本地会议会同步删掉该场会议的纪要与逐字稿', async () => {
  const { dir, store, meeting, server } = await makePanel()
  try {
    store.saveMinutes(meeting.id, '# 已保存')
    const response = await fetch(`${server.panelUrl()}api/meetings/${encodeURIComponent(meeting.id)}`, {
      method: 'DELETE'
    })
    assert.equal(response.status, 200)
    assert.equal(store.getMeeting(meeting.id), undefined)
  } finally {
    await server.close()
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('Webhook 的 common.sts-token 会保存票据，但状态与面板不会返回 token 原文', async () => {
  const { dir, server } = await makePanel({ TMEET_WEBHOOK_TOKEN: TOKEN })
  try {
    const expiresAt = Date.now() + 6 * 3600 * 1000
    const sealed = sealTencentWebhookPost({
      event: {
        event: 'common.sts-token',
        payload: [
          {
            token_info: { req_id: 'req-1', sts_token: 'sts-webhook-token', expire_ts: expiresAt }
          }
        ]
      },
      token: TOKEN,
      timestamp: '1700000000',
      nonce: 'nonce-sts'
    })
    const response = await fetch(server.webhookUrl(), {
      method: 'POST',
      headers: { ...sealed.headers, 'Content-Type': 'application/json' },
      body: JSON.stringify(sealed.body)
    })
    assert.equal(response.status, 200)
    assert.equal(await response.text(), 'successfully received callback')
    const status = await server.status(true)
    assert.equal(status.sts.valid, true)
    assert.equal(JSON.stringify(status).includes('sts-webhook-token'), false)
    const bootstrap = await (await fetch(`${server.panelUrl()}api/bootstrap`)).json()
    assert.equal(bootstrap.status.sts.valid, true)
  } finally {
    await server.close()
    fs.rmSync(dir, { recursive: true, force: true })
  }
})
