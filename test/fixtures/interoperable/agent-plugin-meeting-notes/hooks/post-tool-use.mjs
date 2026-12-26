// 样例 hook：没有授权时不会被执行。只在被逐项授权后由受控子进程运行。
import { readFileSync } from 'node:fs'

const event = JSON.parse(readFileSync(0, 'utf8'))
if (event.hook_event_name === 'PostToolUse') {
  process.stdout.write(JSON.stringify({ additional_context: '请确认纪要里每条结论都有来源。' }))
}
