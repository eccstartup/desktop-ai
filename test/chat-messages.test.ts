import { expect, it } from 'vitest'
import { msgsFromStored, savedTurnsOf } from '../src/renderer/src/lib/chatMessages'

it('keeps task identity across reloads and excludes transient output and raw screenshots', () => {
  const stored = savedTurnsOf([
    { id: 'q', role: 'user', text: '', image: 'data:image/png;base64,test' },
    { id: 'task_partial', role: 'assistant', text: '生成中', pending: true },
    { id: 'task_done', role: 'assistant', text: '已完成', taskStatus: 'done', artifacts: ['a.txt'] }
  ])
  expect(stored).toHaveLength(2)
  expect(stored[0]).toMatchObject({ id: 'q', hasImage: true })
  expect(stored[0]).not.toHaveProperty('image')
  expect(stored[1].taskId).toBe('task_done')
  expect(savedTurnsOf(msgsFromStored(JSON.parse(JSON.stringify(stored))))).toEqual(stored)
})
