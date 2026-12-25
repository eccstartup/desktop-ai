import { afterEach, describe, expect, it, vi } from 'vitest'
import { MAIN_AGENT_ID } from '../src/shared/agents'
import { createAgent, deleteAgent } from '../src/main/agents/identity-registry'
import { presenceManager } from '../src/main/agents/presence'
import {
  emitAll,
  emitChatToTaskOwner,
  getChat,
  getPet,
  listPetWindowBounds,
  reconcileWindows,
  showChatFor
} from '../src/main/windows'

const created: string[] = []

afterEach(() => {
  for (const id of created.splice(0)) {
    presenceManager.forgetAgent(id)
    deleteAgent(id)
  }
  presenceManager.setMode('single')
  presenceManager.setSingleVisible(true)
  reconcileWindows()
})

describe('synchronized multi-agent windows', () => {
  it('keeps one global pet window per identity instead of one per desktop', () => {
    presenceManager.setMode('multi-sync')
    presenceManager.registerDesktop('display:0')
    presenceManager.registerDesktop('display:1')
    presenceManager.showAgent(MAIN_AGENT_ID, 'display:0')
    const res = createAgent({ id: 'sync-window-peer', name: '同步窗口测试' })
    expect(res.ok).toBe(true)
    created.push('sync-window-peer')
    presenceManager.showAgent('sync-window-peer', 'display:1')

    reconcileWindows()
    const ids = new Set([MAIN_AGENT_ID, 'sync-window-peer'])
    let bounds = listPetWindowBounds().filter((item) => ids.has(item.agentId))
    expect(bounds).toHaveLength(2)
    expect(bounds.every((item) => item.desktopKey === 'single')).toBe(true)

    presenceManager.registerDesktop('display:2')
    reconcileWindows()
    bounds = listPetWindowBounds().filter((item) => ids.has(item.agentId))
    expect(bounds).toHaveLength(2)
  })

  it('filters pet-only events and sends task events to the owner chat window', () => {
    presenceManager.setMode('single')
    presenceManager.setSingleVisible(true)
    reconcileWindows()
    const pet = getPet()
    expect(pet).not.toBeNull()
    const petSend = vi.spyOn(pet!.webContents, 'send')
    emitAll({ type: 'agent:message-delta', taskId: 'task_x', agentId: MAIN_AGENT_ID, text: 'token' })
    expect(petSend).not.toHaveBeenCalled()
    emitAll({ type: 'scripts:changed', scripts: [] })
    expect(petSend).toHaveBeenCalled()
    petSend.mockRestore()

    showChatFor({ role: 'chat', agentId: MAIN_AGENT_ID, desktopKey: 'single' }, 'bubble')
    const chat = getChat({ agentId: MAIN_AGENT_ID })
    expect(chat).not.toBeNull()
    const chatSend = vi.spyOn(chat!.webContents, 'send')
    expect(
      emitChatToTaskOwner(
        { type: 'agent:message-delta', taskId: 'task_x', agentId: MAIN_AGENT_ID, text: 'token' },
        { agentId: MAIN_AGENT_ID, originDesktopKey: 'display:0' }
      )
    ).toBe(true)
    expect(chatSend).toHaveBeenCalledWith(
      'app:event',
      expect.objectContaining({ type: 'agent:message-delta', taskId: 'task_x' })
    )
    chatSend.mockRestore()
  })
})
