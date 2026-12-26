import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const ENTRY = path.resolve(HERE, '../server/index.mjs')

function cleanEnv(dataDir) {
  const env = { ...process.env }
  for (const key of Object.keys(env)) {
    if (key.startsWith('TMEET_')) delete env[key]
    if (key.startsWith('TENCENT_ASR_')) delete env[key]
  }
  env.TMEET_PANEL_PORT = '0'
  env.PLUGIN_DATA = dataDir
  return env
}

test('MCP stdio 可以初始化、列工具、读取空会议并通过工具打开面板地址', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tmm-mcp-'))
  const child = spawn(process.execPath, [ENTRY, '--data', dir], {
    env: cleanEnv(dir),
    stdio: ['pipe', 'pipe', 'pipe']
  })
  let stdout = ''
  let stderr = ''
  const waiters = new Map()
  child.stdout.setEncoding('utf8')
  child.stderr.setEncoding('utf8')
  child.stderr.on('data', (chunk) => {
    stderr += chunk
  })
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
  const request = (method, params) =>
    new Promise((resolve, reject) => {
      const id = nextId++
      waiters.set(id, resolve)
      child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`)
      const timer = setTimeout(() => {
        waiters.delete(id)
        reject(new Error(`timeout waiting for ${method}; stderr=${stderr}`))
      }, 8000)
      const done = waiters.get(id)
      waiters.set(id, (message) => {
        clearTimeout(timer)
        done(message)
      })
    })

  try {
    const init = await request('initialize', {
      protocolVersion: '2024-11-05',
      capabilities: {},
      clientInfo: { name: 'test', version: '1' }
    })
    assert.equal(init.result.serverInfo.name, 'tencent-meeting-minutes')
    const tools = await request('tools/list', {})
    const names = tools.result.tools.map((tool) => tool.name)
    assert.ok(names.includes('open_recording_panel'))
    assert.ok(names.includes('get_recording_status'))
    assert.ok(names.includes('import_tencent_recording'))
    assert.ok(names.includes('save_meeting_minutes'))
    assert.ok(names.includes('refresh_tencent_sts_token'))
    const empty = await request('tools/call', { name: 'list_meetings', arguments: {} })
    assert.equal(empty.result.isError, undefined)
    assert.deepEqual(JSON.parse(empty.result.content[0].text).meetings, [])
    const opened = await request('tools/call', {
      name: 'open_meeting_panel',
      arguments: { open: false }
    })
    const payload = JSON.parse(opened.result.content[0].text)
    assert.match(payload.panelUrl, /^http:\/\/127\.0\.0\.1:\d+\/p\/[A-Za-z0-9_-]+\/$/)
    assert.equal(payload.asr.configured, false)
    assert.match(payload.asr.engine, /speaker/)
    const page = await fetch(payload.panelUrl)
    assert.equal(page.status, 200)
    assert.match(await page.text(), /录音纪要/)
    const statusResult = await request('tools/call', { name: 'get_recording_status', arguments: {} })
    const statusPayload = JSON.parse(statusResult.result.content[0].text)
    assert.equal(statusPayload.asr.configured, false)
    assert.deepEqual(statusPayload.active, [])
  } finally {
    child.stdin.end()
    await new Promise((resolve) => {
      const timer = setTimeout(() => {
        child.kill('SIGTERM')
        resolve()
      }, 1500)
      child.once('exit', () => {
        clearTimeout(timer)
        resolve()
      })
    })
    fs.rmSync(dir, { recursive: true, force: true })
  }
})
