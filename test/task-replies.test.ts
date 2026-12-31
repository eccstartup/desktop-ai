import { afterEach, beforeEach, expect, it } from 'vitest'
import { stateDb } from '../src/main/state/db'
import { deleteSession, getSession, saveSession } from '../src/main/state/sessions'
import { commitTaskReply, recoverTaskReplies, stageTaskReply } from '../src/main/state/task-replies'
import { writeDataJsonDurable } from '../src/main/store'

const task = {
  id: 'reply-test', agentId: 'reply-owner', sessionId: 's', chatUserTurnId: 'q',
  updatedAt: 123, status: 'done'
}
const question = { id: 'q', role: 'user' as const, text: '问题' }
const answer = {
  id: task.id, taskId: task.id, role: 'assistant' as const, text: '完成',
  ts: task.updatedAt, taskStatus: task.status, artifacts: ['result.txt']
}
const session = { id: 's', title: '测试', turns: [question], createdAt: 1, updatedAt: 1 }
const pending = () => stateDb().prepare('SELECT * FROM pending_task_replies WHERE agent_id = ?').all(task.agentId)

beforeEach(() => {
  saveSession(session, task.agentId)
  stageTaskReply(task.agentId, 's', 'q', answer)
  writeDataJsonDurable(`tasks/${task.id}.json`, task)
})
afterEach(() => deleteSession('s', task.agentId))

it('recovers the full reply once after a terminal checkpoint', () => {
  recoverTaskReplies()
  expect(pending()).toHaveLength(0)
  recoverTaskReplies()
  expect(getSession('s', task.agentId)?.turns).toEqual([question, answer])
})

it.each([{ status: 'running' }, { updatedAt: 122 }, { agentId: 'other' }, { chatUserTurnId: 'other' }])(
  'rejects a mismatched checkpoint %o', (patch) => {
    writeDataJsonDurable(`tasks/${task.id}.json`, { ...task, ...patch })
    recoverTaskReplies()
    expect(getSession('s', task.agentId)?.turns).toEqual([question])
    expect(pending()).toHaveLength(0)
  }
)

it('rolls back the session write if acknowledgement fails', () => {
  stateDb().exec(`CREATE TEMP TRIGGER fail_ack BEFORE DELETE ON pending_task_replies
    BEGIN SELECT RAISE(ABORT, 'ack failed'); END`)
  try {
    expect(() => commitTaskReply(task.agentId, 's', 'q', answer)).toThrow('ack failed')
  } finally {
    stateDb().exec('DROP TRIGGER fail_ack')
  }
  expect(pending()).toHaveLength(1)
  expect(getSession('s', task.agentId)?.turns).toEqual([question])
  recoverTaskReplies()
  expect(getSession('s', task.agentId)?.turns).toEqual([question, answer])
})

it('does not update a waiting card after removal of its question', () => {
  const waiting = { ...answer, text: '等待中', taskStatus: 'waiting' }
  saveSession({ ...session, turns: [waiting] }, task.agentId)
  recoverTaskReplies()
  expect(getSession('s', task.agentId)?.turns).toEqual([waiting])
})

it('deletes pending replies with their session', () => {
  deleteSession('s', task.agentId)
  expect(pending()).toHaveLength(0)
  recoverTaskReplies()
  expect(getSession('s', task.agentId)).toBeNull()
})
