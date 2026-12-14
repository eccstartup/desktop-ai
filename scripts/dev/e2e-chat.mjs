// 用 CDP 驱动知了界面，做一次端到端回归（配合 scripts/dev/mock-server.cjs）
// 用法：node scripts/dev/e2e-chat.mjs [截图路径]
import { writeFileSync } from 'node:fs'
import { execSync } from 'node:child_process'

const SHOT = process.argv[2] || '.cache/e2e-chat.png'
const PORT = process.env.CDP_PORT || '9222'
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

async function waitForTarget(timeoutMs = 20000) {
  const start = Date.now()
  while (Date.now() - start < timeoutMs) {
    try {
      const list = await fetch(`http://127.0.0.1:${PORT}/json/list`).then((r) => r.json())
      const page = list.find((t) => t.type === 'page' && t.url.includes('index.html'))
      if (page?.webSocketDebuggerUrl) return page
    } catch {
      /* 还没起来 */
    }
    await sleep(300)
  }
  throw new Error('等不到可调试窗口')
}

const target = await waitForTarget()
const ws = new WebSocket(target.webSocketDebuggerUrl)
await new Promise((resolve, reject) => {
  ws.addEventListener('open', resolve)
  ws.addEventListener('error', reject)
})

let seq = 0
const pending = new Map()
const errors = []

ws.addEventListener('message', (ev) => {
  const msg = JSON.parse(ev.data)
  if (msg.id && pending.has(msg.id)) {
    pending.get(msg.id)(msg)
    pending.delete(msg.id)
    return
  }
  if (msg.method === 'Runtime.exceptionThrown') {
    errors.push(msg.params.exceptionDetails?.exception?.description ?? 'unknown')
  }
  if (msg.method === 'Runtime.consoleAPICalled' && msg.params.type === 'error') {
    errors.push(msg.params.args.map((a) => a.value ?? a.description).join(' '))
  }
})

function send(method, params = {}) {
  return new Promise((resolve) => {
    const id = ++seq
    pending.set(id, resolve)
    ws.send(JSON.stringify({ id, method, params }))
  })
}

async function evaluate(expression) {
  const res = await send('Runtime.evaluate', {
    expression,
    returnByValue: true,
    awaitPromise: true
  })
  if (res.result?.exceptionDetails) {
    throw new Error(res.result.exceptionDetails.text)
  }
  return res.result?.result?.value
}

async function click(selector) {
  return evaluate(`(() => {
    const el = document.querySelector(${JSON.stringify(selector)})
    if (!el) return false
    el.click()
    return true
  })()`)
}

await send('Runtime.enable')
await send('Page.enable')

// 1) 展开面板
const expanded = await click('.orb-hit')
await sleep(900)
const panelOk = await evaluate("!!document.querySelector('.panel')")
console.log('1. 展开面板:', expanded && panelOk ? 'OK' : 'FAILED')

// 2) 输入问题并发送（走真实的 React 受控输入）
const typed = await evaluate(`(() => {
  const ta = document.querySelector('textarea.input')
  if (!ta) return 'no textarea'
  const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set
  setter.call(ta, '用一个例子解释一下「边际成本」')
  ta.dispatchEvent(new Event('input', { bubbles: true }))
  return ta.value
})()`)
await sleep(120)
const sent = await click('button.send')
console.log('2. 输入并发送:', typed && sent ? 'OK' : `FAILED (${typed}, ${sent})`)

// 3) 等流式回答结束
let text = ''
const start = Date.now()
let done = false
while (Date.now() - start < 15000) {
  text = await evaluate('document.body.innerText')
  if (text.includes('容易搞错的地方') && !text.includes('发送中')) {
    done = true
    break
  }
  await sleep(250)
}
const hasMarkdown = await evaluate(
  "!!document.querySelector('.md strong') && !!document.querySelector('.md li')"
)
const usageText = text.split('\n').find((l) => l.includes('tokens')) ?? ''
console.log('3. 流式渲染:', done ? 'OK' : 'TIMEOUT')
console.log('   标题/列表渲染:', hasMarkdown ? 'OK' : 'FAILED')
console.log('   用量显示:', usageText.trim() || 'MISSING')

// 4) 朗读（spawn /usr/bin/say），再 stops
const speakClicked = await click('.act')
await sleep(900)
let sayRunning = false
try {
  execSync('pgrep -f "/usr/bin/say" >/dev/null')
  sayRunning = true
} catch {
  sayRunning = false
}
await click('.act')
await sleep(300)
console.log('4. 朗读 spawn say:', speakClicked && sayRunning ? 'OK' : `FAILED (running=${sayRunning})`)

// 5) 截图
const shot = await send('Page.captureScreenshot', { format: 'png' })
if (shot.result?.data) {
  writeFileSync(SHOT, Buffer.from(shot.result.data, 'base64'))
  console.log('5. 截图:', SHOT)
}

// 6) 再问一句，验证多轮上下文不会崩
const typed2 = await evaluate(`(() => {
  const ta = document.querySelector('textarea.input')
  const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set
  setter.call(ta, '那它和平均成本有什么区别？')
  ta.dispatchEvent(new Event('input', { bubbles: true }))
  return ta.value
})()`)
await click('button.send')
await sleep(2500)
const text2 = await evaluate('document.body.innerText')
const turnCount = (text2.match(/边际成本/g) || []).length
console.log('6. 多轮追问:', typed2 && turnCount >= 2 ? 'OK' : `FAILED (${turnCount})`)

console.log('7. 渲染层错误:', errors.length ? errors.join(' | ') : '无')

ws.close()
process.exit(0)
