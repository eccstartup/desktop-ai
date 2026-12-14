// 一次性截图脚本：宠物 → 面板 → 气泡，输出到 docs/screenshots
import { writeFileSync, mkdirSync } from 'node:fs'

const PORT = process.env.CDP_PORT || '9222'
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const OUT = 'docs/screenshots'
mkdirSync(OUT, { recursive: true })

async function findTargets() {
  const start = Date.now()
  while (Date.now() - start < 20000) {
    try {
      const list = await fetch(`http://127.0.0.1:${PORT}/json/list`).then((r) => r.json())
      const pet = list.find((t) => t.type === 'page' && t.url.includes('/pet'))
      const chat = list.find((t) => t.type === 'page' && t.url.includes('/chat'))
      if (pet && chat) return { pet, chat }
    } catch {
      /* wait */
    }
    await sleep(300)
  }
  throw new Error('no targets')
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
    return r.result?.result?.value
  }
  const shoot = async (file) => {
    const r = await send('Page.captureScreenshot', { format: 'png' })
    if (r.result?.data) writeFileSync(file, Buffer.from(r.result.data, 'base64'))
  }
  return { ws, send, evaluate, shoot }
}

const { pet, chat } = await findTargets()
const p = await connect(pet)
const c = await connect(chat)

await p.shoot(`${OUT}/pet.png`)
console.log('pet.png')

const click = async (sel) => {
  const r = await p.evaluate(`(() => {
    const el = document.querySelector('${sel}')
    if (!el) return null
    const b = el.getBoundingClientRect()
    return { x: b.x + b.width / 2, y: b.y + b.height / 2 }
  })()`)
  if (!r) throw new Error(`no ${sel}`)
  await p.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: r.x, y: r.y, button: 'left', clickCount: 1 })
  await p.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: r.x, y: r.y, button: 'left', clickCount: 1 })
}

await click('.hit-head')
await sleep(900)

await c.evaluate(`(() => {
  const ta = document.querySelector('textarea.input')
  const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set
  setter.call(ta, '用一个例子解释一下「边际成本」')
  ta.dispatchEvent(new Event('input', { bubbles: true }))
})()`)
await sleep(120)
await c.evaluate("document.querySelector('button.send').click()")

const t0 = Date.now()
while (Date.now() - t0 < 12000) {
  const text = await c.evaluate('document.body.innerText')
  if (text.includes('容易搞错的地方')) break
  await sleep(250)
}
await sleep(400)
await c.shoot(`${OUT}/panel.png`)
console.log('panel.png')

await c.evaluate('window.zhiliao.showBubble()')
await sleep(900)
await c.shoot(`${OUT}/bubble.png`)
console.log('bubble.png')

p.ws.close()
c.ws.close()
process.exit(0)
