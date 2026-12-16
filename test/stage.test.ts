import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { MAIN_AGENT_ID } from '../src/shared/agents'
import { presenceManager } from '../src/main/agents/presence'
import { reconcileWindows } from '../src/main/windows'
import { closeStage, isStageVisible, stageHandleEvent } from '../src/main/stage'

const DESKTOP = 'display:0'

function spawn(subagentId: string): void {
  stageHandleEvent({
    type: 'agent:subagent-spawned',
    subagentId,
    parentId: 'parent-task',
    role: 'research',
    avatar: 'xiaoyi',
    title: '测试子代理',
    taskLabel: '测试任务',
    agentId: MAIN_AGENT_ID,
    desktopKey: DESKTOP
  })
}

describe('subagent stage windows', () => {
  beforeEach(() => {
    presenceManager.setMode('multi')
    presenceManager.registerDesktop(DESKTOP)
    presenceManager.showAgent(MAIN_AGENT_ID, DESKTOP)
    presenceManager.setCurrent(MAIN_AGENT_ID, DESKTOP)
    reconcileWindows()
  })

  afterEach(() => {
    closeStage()
    presenceManager.setMode('single')
    presenceManager.setSingleVisible(true)
  })

  it('shows a stage for an active parent and hides it when the subagent leaves', () => {
    spawn('sub_stage_1')
    expect(isStageVisible()).toBe(true)
    stageHandleEvent({
      type: 'agent:subagent-status',
      subagentId: 'sub_stage_1',
      state: 'working',
      label: '工作中'
    })
    stageHandleEvent({ type: 'agent:subagent-done', subagentId: 'sub_stage_1', ok: true })
    stageHandleEvent({ type: 'agent:subagent-removed', subagentId: 'sub_stage_1' })
    expect(isStageVisible()).toBe(false)
  })

  it('hides the stage when the parent pet is hidden and shows it again on restore', () => {
    spawn('sub_stage_2')
    expect(isStageVisible()).toBe(true)
    presenceManager.hideAgent(MAIN_AGENT_ID, DESKTOP)
    reconcileWindows()
    expect(isStageVisible()).toBe(false)
    presenceManager.showAgent(MAIN_AGENT_ID, DESKTOP)
    reconcileWindows()
    expect(isStageVisible()).toBe(true)
  })
})
