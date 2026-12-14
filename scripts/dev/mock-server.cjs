// 本地假 DeepSeek 服务：不花一分钱就能把整条链路跑通
// 用法：node scripts/dev/mock-server.cjs [端口]
const http = require('node:http')

const PORT = Number(process.argv[2] || 8799)

const ANSWER = `**一句话**：每多做一件东西，新增加的那一点成本。

**是什么**：「边际成本」就是产量再多一个单位时，总成本增加多少。它不包含已经付掉的固定成本。

**打个比方**：奶茶店已经把店面租好了（固定成本），多做一杯只是多花茶叶和杯子——这部分才是边际成本。

**一个具体例子**：
- 第 1 杯：材料 3 元
- 第 2 杯：材料 3 元
- 卖到第 100 杯，边际成本还是 3 元

**容易搞错的地方**：它和「平均成本」不是一回事。平均成本会被固定成本摊薄，边际成本不会。

\`\`\`actions
[{"action":"press","id":12,"note":"点登录按钮"},{"action":"set_value","id":7,"text":"13800138000","note":"填手机号"},{"action":"key","key":"enter"}]
\`\`\``

function chunks(text, size) {
  const out = []
  for (let i = 0; i < text.length; i += size) out.push(text.slice(i, i + size))
  return out
}

/** 0.6 秒静音 WAV，用来验证 TTS 下载→临时文件→afplay 这条链路 */
function makeWav(seconds = 0.6, rate = 24000) {
  const n = Math.floor(seconds * rate)
  const buf = Buffer.alloc(44 + n * 2)
  buf.write('RIFF', 0)
  buf.writeUInt32LE(36 + n * 2, 4)
  buf.write('WAVE', 8)
  buf.write('fmt ', 12)
  buf.writeUInt32LE(16, 16)
  buf.writeUInt16LE(1, 20)
  buf.writeUInt16LE(1, 22)
  buf.writeUInt32LE(rate, 24)
  buf.writeUInt32LE(rate * 2, 28)
  buf.writeUInt16LE(2, 32)
  buf.writeUInt16LE(16, 34)
  buf.write('data', 36)
  buf.writeUInt32LE(n * 2, 40)
  return buf
}

function sse(res, payload) {
  res.write(`data: ${JSON.stringify(payload)}\n\n`)
}

const server = http.createServer((req, res) => {
  const url = req.url || '/'

  if (url.startsWith('/chat/completions')) {
    let body = ''
    req.on('data', (c) => (body += c))
    req.on('end', () => {
      let model = 'deepseek-flash'
      try {
        model = JSON.parse(body).model
      } catch {
        /* ignore */
      }
      console.log(`[mock] chat model=${model} body=${body.length}B`)
      try {
        const parsed = JSON.parse(body)
        const user = parsed.messages.filter((m) => m.role === 'user').pop()
        const content = Array.isArray(user?.content)
          ? user.content.map((c) => (c.type === 'image_url' ? '[IMAGE]' : c.text)).join(' ')
          : user?.content
        console.log(`[mock] systemTail=${String(parsed.messages[0]?.content).slice(-50).replace(/\s+/g, ' ')}`)
        console.log(`[mock] user=${String(content).replace(/\s+/g, ' ').slice(0, 220)}`)
      } catch {
        /* ignore */
      }

      res.writeHead(200, {
        'Content-Type': 'text/event-stream',
        'Cache-Control': 'no-cache',
        Connection: 'keep-alive'
      })
      sse(res, { choices: [{ delta: { role: 'assistant' } }] })

      const parts = chunks(ANSWER, 7)
      let i = 0
      const timer = setInterval(() => {
        if (i >= parts.length) {
          clearInterval(timer)
          sse(res, {
            usage: {
              prompt_tokens: 1200,
              completion_tokens: 260,
              prompt_cache_hit_tokens: 1000,
              prompt_cache_miss_tokens: 200,
              total_tokens: 1460
            }
          })
          res.write('data: [DONE]\n\n')
          res.end()
          return
        }
        sse(res, { choices: [{ delta: { content: parts[i++] } }] })
      }, 10)
    })
    return
  }

  if (url.startsWith('/v1/tools/asr')) {
    req.resume()
    req.on('end', () => {
      console.log('[mock] asr')
      res.writeHead(200, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify({ text: '帮我解释一下什么是边际成本', duration_ms: 2400 }))
    })
    return
  }

  if (url.startsWith('/v1/tools/tts')) {
    req.resume()
    req.on('end', () => {
      console.log('[mock] tts')
      res.writeHead(200, { 'Content-Type': 'audio/wav' })
      res.end(makeWav(0.6))
    })
    return
  }

  res.writeHead(404)
  res.end('not found')
})

server.listen(PORT, '127.0.0.1', () => {
  console.log(`[mock] listening http://127.0.0.1:${PORT}`)
})
