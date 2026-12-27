// 一次性截图脚本：宠物 → 面板（含 / 指令菜单）→ 气泡 → 设置，输出到 docs/screenshots
// 先按 README「不花钱跑通全链路」启动知了，并让 mock server 带 MOCK_PLAIN=1（回答不含操作计划）。
import { writeFileSync, mkdirSync } from 'node:fs'

const PORT = process.env.CDP_PORT || '9222'
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const OUT = 'docs/screenshots'
mkdirSync(OUT, { recursive: true })

async function waitTarget(predicate, timeoutMs = 20000) {
  const start = Date.now()
  while (Date.now() - start < timeoutMs) {
    try {
      const list = await fetch(`http://127.0.0.1:${PORT}/json/list`).then((r) => r.json())
      const hit = list.find(predicate)
      if (hit) return hit
    } catch {
      /* wait */
    }
    await sleep(300)
  }
  throw new Error('等不到窗口')
}

async function connect(target) {
  const ws = new WebSocket(target.webSocketDebuggerUrl)
  await new Promise((res, rej) => {
    ws.addEventListener('open', res)
    ws.addEventListener('error', rej)
  })
  let seq = 0
  const pending = new Map()
  ws.addEventListener('message', (ev) => {
    const msg = JSON.parse(ev.data)
    if (msg.id && pending.has(msg.id)) {
      pending.get(msg.id)(msg)
      pending.delete(msg.id)
    }
  })
  const send = (method, params = {}) =>
    new Promise((resolve) => {
      const id = ++seq
      pending.set(id, resolve)
      ws.send(JSON.stringify({ id, method, params }))
    })
  await send('Runtime.enable')
  const evaluate = async (expression) => {
    const r = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true })
    if (r.result?.exceptionDetails) throw new Error(r.result.exceptionDetails.text)
    return r.result?.result?.value
  }
  const shoot = async (file) => {
    const r = await send('Page.captureScreenshot', { format: 'png' })
    if (r.result?.data) writeFileSync(file, Buffer.from(r.result.data, 'base64'))
  }
  return { ws, send, evaluate, shoot }
}

async function waitFor(predicate, timeoutMs = 20000) {
  const start = Date.now()
  while (Date.now() - start < timeoutMs) {
    if (await predicate()) return
    await sleep(250)
  }
  throw new Error('等待界面超时')
}

const pet = await connect(
  await waitTarget((t) => t.type === 'page' && t.url.includes('#/pet'))
)
await sleep(1200)
await pet.shoot(`${OUT}/pet.png`)
console.log('pet.png')

// 0.15.1 起启动后只有宠物窗口，面板要等第一次 showPanel 才创建。
await pet.evaluate('window.zhiliao.showPanel()')
const chat = await connect(
  await waitTarget((t) => t.type === 'page' && t.url.includes('#/chat'))
)
await waitFor(() => chat.evaluate("!!document.querySelector('textarea.input')"))
await sleep(600)

// 新对话，避免上一次的截图残留进画面
await chat.evaluate(`(() => {
  const btn = [...document.querySelectorAll('button')].find((b) => (b.title || '').startsWith('新对话'))
  if (btn) btn.click()
})()`)
await sleep(300)

await chat.evaluate(`(() => {
  const ta = document.querySelector('textarea.input')
  const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set
  setter.call(ta, '用一个例子解释一下「边际成本」')
  ta.dispatchEvent(new Event('input', { bubbles: true }))
})()`)
await sleep(120)
await chat.evaluate("document.querySelector('button.send').click()")

await waitFor(
  () =>
    chat.evaluate(
      "document.body.innerText.includes('容易搞错的地方') && !document.body.innerText.includes('发送中')"
    )
)
await sleep(500)
await chat.shoot(`${OUT}/panel.png`)
console.log('panel.png')

// `/` 指令菜单
await chat.evaluate(`(() => {
  const ta = document.querySelector('textarea.input')
  const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set
  setter.call(ta, '/')
  ta.focus()
  ta.setSelectionRange(1, 1)
  ta.dispatchEvent(new Event('input', { bubbles: true }))
})()`)
await waitFor(() => chat.evaluate("!!document.querySelector('.composer-menu')"))
await sleep(300)
await chat.shoot(`${OUT}/composer.png`)
console.log('composer.png')

await chat.evaluate(`(() => {
  const ta = document.querySelector('textarea.input')
  const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set
  setter.call(ta, '')
  ta.dispatchEvent(new Event('input', { bubbles: true }))
})()`)
await sleep(200)

await chat.evaluate('window.zhiliao.showBubble()')
await sleep(800)
await chat.shoot(`${OUT}/bubble.png`)
console.log('bubble.png')

// 设置窗口：快速设置是默认首页
await chat.evaluate(`window.zhiliao.openSettings({ group: 'models', section: 'models/setup' })`)
const settings = await connect(
  await waitTarget((t) => t.type === 'page' && t.url.includes('#/settings'))
)
await waitFor(() => settings.evaluate("!!document.querySelector('.settings')"))
await sleep(900)
await settings.shoot(`${OUT}/settings.png`)
console.log('settings.png')

console.log('完成：pet / panel / composer / bubble / settings。框选图用 scripts/preview-overlay.cjs 另生成。')
pet.ws.close()
chat.ws.close()
settings.ws.close()
process.exit(0)
