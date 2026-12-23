import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { MAIN_AGENT_ID } from '../src/shared/agents'
import type { WindowContext } from '../src/shared/agents'
import { createAgent, deleteAgent } from '../src/main/agents/identity-registry'
import { presenceManager } from '../src/main/agents/presence'
import {
  getChat,
  getPet,
  hideAgentWindows,
  hideAllFloatingForCapture,
  isChatVisible,
  listPetWindowBounds,
  raiseFloatingWindows,
  reconcileWindows,
  showChatFor
} from '../src/main/windows'
import { stopLinesManager, updateLines } from '../src/main/lines'

const PEER = 'windows-hidden-peer'
const PET_CONTEXT: WindowContext = {
  role: 'pet',
  mode: 'multi-sync',
  agentId: PEER,
  desktopKey: 'single'
}
const CHAT_CONTEXT: WindowContext = { ...PET_CONTEXT, role: 'chat' }

describe('hidden pets stay hidden', () => {
  beforeEach(() => {
    presenceManager.setMode('single')
    presenceManager.setSingleVisible(true)
    presenceManager.setMode('multi-sync')
    presenceManager.showAgent(MAIN_AGENT_ID, 'display:0')
    createAgent({ id: PEER, name: '隐藏测试猫' })
    presenceManager.showAgent(PEER, 'display:0')
    reconcileWindows()
  })

  afterEach(() => {
    stopLinesManager()
    presenceManager.hideAgentEverywhere(PEER)
    presenceManager.forgetAgent(PEER)
    deleteAgent(PEER)
    presenceManager.setMode('single')
    presenceManager.setSingleVisible(true)
    reconcileWindows()
  })

  function hidePeerEverywhere(): void {
    presenceManager.hideAgentEverywhere(PEER)
    hideAgentWindows(PEER)
    reconcileWindows()
  }

  it('keeps hidden pets and chats hidden when floating windows are raised', () => {
    const pet = getPet(PET_CONTEXT)
    expect(pet?.isVisible()).toBe(true)
    showChatFor(CHAT_CONTEXT, 'panel')
    const chat = getChat(CHAT_CONTEXT)
    expect(chat?.isVisible()).toBe(true)

    hidePeerEverywhere()
    expect(pet?.isVisible()).toBe(false)
    expect(chat?.isVisible()).toBe(false)

    // macOS moveTop() 会把隐藏窗口重新排到屏幕上；提升层级不能把已经隐藏的窗口带回来
    raiseFloatingWindows()
    expect(pet?.isVisible()).toBe(false)
    expect(chat?.isVisible()).toBe(false)
  })

  it('only counts visible pets as collaboration line nodes', () => {
    expect(getPet(PET_CONTEXT)?.isVisible()).toBe(true)
    expect(listPetWindowBounds().some((item) => item.agentId === PEER)).toBe(true)

    hidePeerEverywhere()
    expect(listPetWindowBounds().some((item) => item.agentId === PEER)).toBe(false)

    // 连线层每秒都会刷新并在自己不可见时把自己提回最前，不能借机把隐藏的宠物叫回来
    updateLines()
    expect(getPet(PET_CONTEXT)?.isVisible()).toBe(false)
  })

  it('refuses to reopen chat and pet windows for an agent hidden everywhere', () => {
    hidePeerEverywhere()
    expect(getPet(PET_CONTEXT)?.isVisible()).toBe(false)

    showChatFor(CHAT_CONTEXT, 'panel')
    expect(isChatVisible(CHAT_CONTEXT)).toBe(false)
    expect(getChat(CHAT_CONTEXT)?.isVisible() ?? false).toBe(false)
    expect(getPet(PET_CONTEXT)?.isVisible()).toBe(false)
  })

  it('does not restore a pet or chat hidden while a screenshot was being taken', () => {
    showChatFor(CHAT_CONTEXT, 'panel')
    const restore = hideAllFloatingForCapture()

    // 截图期间，用户把这只宠物在所有桌面隐藏了
    presenceManager.hideAgentEverywhere(PEER)
    hideAgentWindows(PEER)
    reconcileWindows()

    restore()
    expect(getPet(PET_CONTEXT)?.isVisible() ?? false).toBe(false)
    expect(getChat(CHAT_CONTEXT)?.isVisible() ?? false).toBe(false)
  })
})
