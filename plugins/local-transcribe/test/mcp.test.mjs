import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const ENTRY = path.resolve(HERE, '../server/index.mjs')

test('MCP stdio 可以初始化、列工具、读取状态并拒绝无效输入', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'local-transcribe-mcp-'))
  const child = spawn(process.execPath, [ENTRY, '--data', dir], {
    env: { ...process.env, LOCAL_TRANSCRIBE_DATA: '' },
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
  const call = async (name, args = {}) => {
    const response = await request('tools/call', { name, arguments: args })
    return response.result
  }
  const parse = (result) => JSON.parse(result.content[0].text)

  try {
    const init = await request('initialize', {
      protocolVersion: '2024-11-05',
      capabilities: {},
      clientInfo: { name: 'test', version: '1' }
    })
    assert.equal(init.result.serverInfo.name, 'local-transcribe')
    assert.equal(init.result.serverInfo.version, '0.1.0')
    assert.match(init.result.instructions, /本机/)
    assert.ok(init.result.capabilities.tools)

    const tools = await request('tools/list', {})
    const names = tools.result.tools.map((tool) => tool.name)
    for (const name of [
      'get_transcription_status',
      'start_transcription',
      'get_transcription_job',
      'list_transcriptions',
      'get_transcript',
      'get_minutes',
      'save_minutes',
      'export_transcript'
    ]) {
      assert.ok(names.includes(name), `缺少工具 ${name}`)
    }
    const startTool = tools.result.tools.find((tool) => tool.name === 'start_transcription')
    assert.equal(startTool.inputSchema.required[0], 'audioPath')
    assert.equal(startTool.inputSchema.properties.language.type, 'string')

    const status = parse(await call('get_transcription_status'))
    assert.equal(status.plugin.name, 'local-transcribe')
    assert.ok(Array.isArray(status.supportedLanguages))
    assert.ok(status.supportedLanguageCount >= 70)
    assert.ok('helper' in status)
    if (process.platform === 'darwin' && process.arch === 'arm64') {
      assert.equal(status.helper.ready, true, status.helper.error)
      assert.equal(status.helper.api, 10)
    }
    assert.equal(status.activeJob, null)

    const listed = parse(await call('list_transcriptions'))
    assert.equal(listed.total, 0)

    const missing = await call('start_transcription', {})
    assert.equal(missing.isError, true)
    assert.match(missing.content[0].text, /audioPath/)

    const nonexistent = await call('start_transcription', {
      audioPath: path.join(dir, 'missing.m4a')
    })
    assert.equal(nonexistent.isError, true)

    const badJob = await call('get_transcription_job', { jobId: '../escape' })
    assert.equal(badJob.isError, true)
    assert.match(badJob.content[0].text, /无效的任务 id/)

    const unknown = await call('not_a_tool', {})
    assert.equal(unknown.isError, true)
    assert.match(unknown.content[0].text, /未知工具/)

    const badMethod = await request('not/method', {})
    assert.equal(badMethod.error.code, -32601)
    assert.match(stderr, /started; data=/)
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
