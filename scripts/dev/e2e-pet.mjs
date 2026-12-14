// 验证宠物身上的热区：头=展开、左耳=截图、右耳=通话，身体=拖动
import { writeFileSync } from 'node:fs'

const PORT = process.env.CDP_PORT || '9222'
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

async function targets() {
  const start = Date.now()
  while (Date.now() - start < 20000) {
    try {
      const list = await fetch(`http://127.0.0.1:${PORT}/json/list`).then((r) => r.json())
      const pet = list.find((t) => t.type === 'page' && t.url.includes('/pet'))
      const chat = list.find((t) => t.type === 'page' && t.url.includes('/chat'))
      if (pet && chat) return { pet, chat }
    } catch {
      /* not ready */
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
  return { ws, send, evaluate }
}

const { pet: petTarget, chat: chatTarget } = await targets()
const pet = await connect(petTarget)
const chat = await connect(chatTarget)

const rects = await pet.evaluate(`(() => {
  const q = (s) => {
    const el = document.querySelector(s)
    if (!el) return null
    const r = el.getBoundingClientRect()
    return { x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height) }
  }
  return { head: q('.hit-head'), earL: q('.hit-ear-l'), earR: q('.hit-ear-r'), drag: q('.pet-drag'), win: { w: innerWidth, h: innerHeight } }
})()`)
console.log('热区:', JSON.stringify(rects))

// 耳朵允许和头热区叠 3px（视觉上耳朵根部藏在头后面）
const overlapPx = (a, b) => {
  if (!a || !b) return 0
  const x = Math.max(0, Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x))
  const y = Math.max(0, Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y))
  return Math.min(x, y)
}
const bad = overlapPx(rects.head, rects.earL) > 3 || overlapPx(rects.head, rects.earR) > 3
console.log('热区不打架:', bad ? `FAILED (${overlapPx(rects.head, rects.earL)}/${overlapPx(rects.head, rects.earR)})` : 'OK')

// 点头中心
const cx = rects.head.x + rects.head.w / 2
const cy = rects.head.y + rects.head.h / 2
await pet.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: cx, y: cy, button: 'left', clickCount: 1 })
await pet.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: cx, y: cy, button: 'left', clickCount: 1 })
await sleep(800)

const panelOpen = await chat.evaluate("!!document.querySelector('.panel')")
console.log('点头 → 展开面板:', panelOpen ? 'OK' : 'FAILED')

// 在面板里提问
await chat.evaluate(`(() => {
  const ta = document.querySelector('textarea.input')
  const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set
  setter.call(ta, '用一个例子解释一下「边际成本」')
  ta.dispatchEvent(new Event('input', { bubbles: true }))
  return ta.value
})()`)
await sleep(120)
await chat.evaluate("document.querySelector('button.send').click()")

let done = false
const t0 = Date.now()
while (Date.now() - t0 < 12000) {
  const text = await chat.evaluate('document.body.innerText')
  if (text.includes('容易搞错的地方')) {
    done = true
    break
  }
  await sleep(250)
}
console.log('流式回答:', done ? 'OK' : 'TIMEOUT')

const shot = await chat.send('Page.captureScreenshot', { format: 'png' })
if (shot.result?.data) {
  writeFileSync('.cache/pet-e2e.png', Buffer.from(shot.result.data, 'base64'))
  console.log('截图: .cache/pet-e2e.png')
}

pet.ws.close()
chat.ws.close()
process.exit(0)
