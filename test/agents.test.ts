import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { SUBAGENT_AVATAR_IDS } from '../src/shared/agent'
import { MAIN_AGENT_ID, type PresenceSettings } from '../src/shared/agents'
import {
  cloneAgent,
  createAgent,
  deleteAgent,
  getAgent,
  getMainAgent,
  listAgents,
  resetAgentRegistry,
  resolveAgentEnvironment,
  seedDefaultAgents,
  updateAgent
} from '../src/main/agents/identity-registry'
import { PresenceManager, defaultPresenceSettings, presenceManager } from '../src/main/agents/presence'
import {
  appendPeerMessage,
  checkPeerSend,
  checkWorkAccess,
  createPeerThread,
  deletePeerTrustsForAgent,
  deletePeerThread,
  getPeerThread,
  isPeerTrusted,
  listPeerTrusts,
  pruneFinishedPeerThreads,
  prunePeerThreadsByRetention,
  revokePeerTrust,
  trustPeer,
  stopPeerThread,
  updatePeerThread
} from '../src/main/agents/peer'
import { getSettings, setSettings, saveSession, getSession, writeDataJson } from '../src/main/store'
import { memoryManager } from '../src/main/memory/manager'
import { ToolRegistry } from '../src/main/agent/tools/registry'
import { registerFsTools } from '../src/main/agent/tools/fs-tools'

const created: string[] = []

function uniq(prefix: string): string {
  return `${prefix}_${Math.random().toString(36).slice(2, 8)}`
}

beforeEach(() => {
  resetAgentRegistry()
})

afterEach(() => {
  for (const id of created.splice(0)) {
    deleteAgent(id)
  }
  resetAgentRegistry()
})

describe('agent identities and environments', () => {
  it('migrates the main identity, protects it, and gives each new identity an independent environment', () => {
    const main = getMainAgent()
    expect(main.id).toBe(MAIN_AGENT_ID)
    expect(main.kind).toBe('main')
    expect(deleteAgent(main.id).ok).toBe(false)

    const idA = uniq('agent_a')
    const idB = uniq('agent_b')
    const a = createAgent({ id: idA, name: '小美', description: '读文档的搭档' })
    const b = createAgent({ id: idB, name: '小工', description: '写代码的搭档' })
    expect(a.ok).toBe(true)
    expect(b.ok).toBe(true)
    created.push(idA, idB)

    const envA = resolveAgentEnvironment(idA)
    const envB = resolveAgentEnvironment(idB)
    expect(envA.workspaceRoot).not.toBe(envB.workspaceRoot)
    expect(envA.workspaceRoot).not.toBe(resolveAgentEnvironment(MAIN_AGENT_ID).workspaceRoot)
    expect(envA.permissionProfile.id).toBe('default')

    const updated = updateAgent(idB, {
      environment: { workspaceRoot: path.join(os.tmpdir(), idB), permissionProfileId: 'readonly' },
      identity: { extraInstructions: '只做代码相关的事' }
    })
    expect(updated.ok).toBe(true)
    expect(getAgent(idB)?.environment.permissionProfileId).toBe('readonly')
    expect(getAgent(idB)?.identity.extraInstructions).toBe('只做代码相关的事')
    expect(getAgent(idA)?.identity.extraInstructions).toBe('')
    expect(resolveAgentEnvironment(idA).workspaceRoot).toBe(envA.workspaceRoot)
  })

  it('clones persona and environment without copying context', () => {
    const id = uniq('agent_clone_src')
    const src = createAgent({ id, name: '翻译搭档', environment: { workspaceRoot: '/tmp/translate-ws' } })
    expect(src.ok).toBe(true)
    created.push(id)
    const idCopy = uniq('agent_clone_copy')
    const copied = cloneAgent(id, { id: idCopy, name: '翻译搭档二号' })
    expect(copied.ok).toBe(true)
    if (copied.agent) created.push(idCopy)
    expect(copied.agent?.identity.name).toBe('翻译搭档二号')
    expect(copied.agent?.environment.workspaceRoot).toBe('/tmp/translate-ws')
    expect(getSession('not-copied', idCopy)).toBeNull()
  })

  it('scopes sessions and memory to the owning identity and cleans them on delete', () => {
    const id = uniq('agent_ctx')
    expect(createAgent({ id, name: '上下文测试' }).ok).toBe(true)
    created.push(id)

    saveSession(
      {
        id: 's_agent_ctx',
        title: '仅属于这个身份',
        createdAt: Date.now(),
        updatedAt: Date.now(),
        turns: [{ id: 't1', role: 'user', text: 'hello' }]
      },
      id
    )
    expect(getSession('s_agent_ctx', id)?.title).toBe('仅属于这个身份')
    expect(getSession('s_agent_ctx', MAIN_AGENT_ID)).toBeNull()

    const m1 = memoryManager.write({ kind: 'profile', agentId: id, content: `记忆-${id}`, source: 'user' })
    const m2 = memoryManager.write({ kind: 'profile', agentId: MAIN_AGENT_ID, content: `记忆-${MAIN_AGENT_ID}-${id}`, source: 'user' })
    expect(m1.ok && m2.ok).toBe(true)
    expect(memoryManager.search(`记忆-${id}`, { agentId: id }).some((r) => r.agentId === id)).toBe(true)
    expect(memoryManager.search(`记忆-${id}`, { agentId: MAIN_AGENT_ID }).some((r) => r.agentId === id)).toBe(false)

    expect(deleteAgent(id).ok).toBe(true)
    created.pop()
    expect(getSession('s_agent_ctx', id)).toBeNull()
    expect(memoryManager.search(`记忆-${id}`, { agentId: id, includeExpired: true }).length).toBe(0)
  })

  it('seeds one default peer identity for every cat avatar once and keeps user deletions', () => {
    const added = seedDefaultAgents()
    expect(added).toBe(15)
    const peers = listAgents().filter((a) => a.kind !== 'main')
    expect(peers).toHaveLength(15)
    expect(peers.map((a) => a.avatar).sort()).toEqual([...SUBAGENT_AVATAR_IDS].sort())
    expect(peers.map((a) => a.name)).toEqual(expect.arrayContaining(['小美', '小工', '小蜜']))
    expect(new Set(peers.map((a) => a.environment.workspaceRoot)).size).toBeGreaterThanOrEqual(3)
    for (const peer of peers) created.push(peer.id)

    expect(seedDefaultAgents()).toBe(0)
    const xiaomei = peers.find((a) => a.name === '小美')!
    expect(deleteAgent(xiaomei.id).ok).toBe(true)
    resetAgentRegistry()
    expect(seedDefaultAgents()).toBe(0)
    expect(getAgent(xiaomei.id)).toBeNull()
  })

  it('backfills the twelve new cat identities for a legacy seeded installation', () => {
    writeDataJson('agents.json', { version: 1, agents: [], seededDefaults: true })
    resetAgentRegistry()
    expect(seedDefaultAgents()).toBe(12)
    const peers = listAgents().filter((a) => a.kind !== 'main')
    expect(peers).toHaveLength(12)
    expect(peers.some((a) => a.id === 'xiaomei' || a.id === 'xiaogong' || a.id === 'xiaomi')).toBe(false)
    for (const peer of peers) created.push(peer.id)
    expect(seedDefaultAgents()).toBe(0)
  })
})

describe('presence and usage modes', () => {
  it('keeps single mode global and restores the saved multi layout after switching', () => {
    const manager = new PresenceManager(defaultPresenceSettings(), { knownDesktops: ['d1', 'd2'] })
    expect(manager.mode).toBe('single')
    expect(manager.activeAgentIds()).toEqual([MAIN_AGENT_ID])
    expect(manager.showAgent('other', 'd1').changed).toBe(false)

    manager.setMode('multi')
    manager.showAgent('a', 'd1')
    manager.setCurrent('a', 'd1')
    expect(manager.effectiveDesktop('d1').visibleAgentIds).toEqual([MAIN_AGENT_ID, 'a'])
    manager.setPetPosition('a', 'd1', { x: 10, y: 20 })
    manager.openPanel('a', 'd1', { x: 30, y: 40 })
    expect(manager.panelState('a', 'd1')?.open).toBe(true)

    const switched = manager.setMode('single')
    expect(switched.stoppedAgentIds).toContain('a')
    expect(manager.effectiveDesktop('d1').visibleAgentIds).toEqual([MAIN_AGENT_ID])
    expect(manager.effectiveDesktop('d1').panels[MAIN_AGENT_ID]?.open ?? false).toBe(false)

    const back = manager.setMode('multi')
    expect(back.stoppedAgentIds).toEqual([])
    expect(manager.effectiveDesktop('d1').visibleAgentIds).toEqual([MAIN_AGENT_ID, 'a'])
    expect(manager.petPosition('a', 'd1')).toEqual({ x: 10, y: 20 })
    expect(manager.panelState('a', 'd1')?.open).toBe(true)
  })

  it('hides independently per desktop, falls back to the recent visible pet, and becomes inactive only when hidden everywhere', () => {
    const manager = new PresenceManager(defaultPresenceSettings(), { knownDesktops: ['d1', 'd2'] })
    manager.setMode('multi')
    manager.showAgent('a', 'd1')
    manager.showAgent('b', 'd1')
    manager.setCurrent('a', 'd1')
    manager.setCurrent('b', 'd1')
    expect(manager.currentAgent('d1')).toBe('b')

    const hideB = manager.hideAgent('b', 'd1')
    expect(hideB.changed).toBe(true)
    expect(hideB.scope).toBe('all')
    expect(hideB.nowInactive).toBe(true)
    expect(manager.currentAgent('d1')).toBe('a')
    expect(manager.effectiveDesktop('d2').visibleAgentIds).toEqual([MAIN_AGENT_ID])

    const hideMainOne = manager.hideAgent(MAIN_AGENT_ID, 'd1')
    expect(hideMainOne.scope).toBe('desktop')
    expect(hideMainOne.nowInactive).toBe(false)
    expect(manager.isAgentActive(MAIN_AGENT_ID)).toBe(true)
    expect(manager.isVisibleOn(MAIN_AGENT_ID, 'd2')).toBe(true)

    manager.hideAgent('a', 'd1')
    const hideMainLast = manager.hideAgent(MAIN_AGENT_ID, 'd2')
    expect(hideMainLast.scope).toBe('all')
    expect(hideMainLast.nowInactive).toBe(true)
    expect(manager.activeAgentIds()).toEqual([])
  })

  it('does not refill an explicitly empty desktop with 知了, while new desktops still default to it', () => {
    const manager = new PresenceManager(defaultPresenceSettings(), { knownDesktops: ['d1'] })
    manager.setMode('multi')
    manager.hideAgent(MAIN_AGENT_ID, 'd1')
    expect(manager.effectiveDesktop('d1').visibleAgentIds).toEqual([])
    expect(manager.effectiveDesktop('d1').currentAgentId).toBeNull()
    expect(manager.activeAgentIds()).toEqual([])
    expect(manager.effectiveDesktop('d2').visibleAgentIds).toEqual([MAIN_AGENT_ID])
    expect(manager.effectiveDesktop('d2').currentAgentId).toBe(MAIN_AGENT_ID)
  })

  it('hide-everywhere makes an identity inactive on all known desktops', () => {
    const manager = new PresenceManager(defaultPresenceSettings(), { knownDesktops: ['d1', 'd2'] })
    manager.setMode('multi')
    manager.showAgent('a', 'd1')
    manager.showAgent('a', 'd2')
    const result = manager.hideAgentEverywhere('a')
    expect(result.changed).toBe(true)
    expect(result.nowInactive).toBe(true)
    expect(manager.activeAgentIds()).not.toContain('a')
    expect(manager.hideAgentEverywhere(MAIN_AGENT_ID).nowInactive).toBe(true)
    expect(manager.activeAgentIds()).not.toContain(MAIN_AGENT_ID)
  })

  it('reports identities that become unavailable on a mode switch and preserves both layouts', () => {
    const initial: PresenceSettings = {
      mode: 'multi',
      single: {
        visible: false,
        desktops: { d1: { petPosition: { x: 1, y: 2 } } }
      },
      desktops: {
        d1: {
          visibleAgentIds: [MAIN_AGENT_ID, 'a'],
          currentAgentId: 'a',
          petPositions: { a: { x: 5, y: 6 } },
          panels: { a: { open: true, x: 7, y: 8 } }
        }
      },
      synced: {
        initialized: false,
        visibleAgentIds: [MAIN_AGENT_ID],
        currentAgentId: MAIN_AGENT_ID,
        recentAgentIds: [MAIN_AGENT_ID],
        petPositions: {},
        panels: {}
      },
      favoriteAgentIds: ['a']
    }
    const manager = new PresenceManager(initial, { knownDesktops: ['d1'] })
    const toSingle = manager.setMode('single')
    expect(toSingle.stoppedAgentIds).toEqual([MAIN_AGENT_ID, 'a'])
    expect(manager.effectiveDesktop('d1').visibleAgentIds).toEqual([])
    expect(manager.snapshot().desktops.d1.visibleAgentIds).toEqual([MAIN_AGENT_ID, 'a'])
    expect(manager.snapshot().desktops.d1.panels.a.open).toBe(true)
    expect(manager.snapshot().single.desktops.d1.petPosition).toEqual({ x: 1, y: 2 })

    const back = manager.setMode('multi')
    expect(back.activeAgentIds).toEqual([MAIN_AGENT_ID, 'a'])
    expect(manager.effectiveDesktop('d1').currentAgentId).toBe('a')
  })

  it('keeps every desktop in sync in multi-sync and preserves the other mode layouts', () => {
    const manager = new PresenceManager(defaultPresenceSettings(), { knownDesktops: ['d1', 'd2'] })
    manager.setMode('multi')
    manager.showAgent('a', 'd1')
    manager.showAgent('b', 'd2')
    manager.setCurrent('b', 'd2')

    const entered = manager.setMode('multi-sync')
    expect(entered.stoppedAgentIds).toEqual([])
    expect(manager.activeAgentIds()).toEqual([MAIN_AGENT_ID, 'a', 'b'])
    expect(manager.effectiveDesktop('d1').visibleAgentIds).toEqual([MAIN_AGENT_ID, 'a', 'b'])
    expect(manager.effectiveDesktop('d2').visibleAgentIds).toEqual([MAIN_AGENT_ID, 'a', 'b'])
    expect(manager.currentAgent('d1')).toBe('b')
    expect(manager.currentAgent('d2')).toBe('b')

    manager.registerDesktop('d3')
    expect(manager.effectiveDesktop('d3').visibleAgentIds).toEqual([MAIN_AGENT_ID, 'a', 'b'])
    expect(manager.currentAgent('d3')).toBe('b')

    manager.setPetPosition('b', 'd1', { x: 1, y: 2 })
    expect(manager.petPosition('b', 'd1')).toEqual({ x: 1, y: 2 })
    expect(manager.petPosition('b', 'd2')).toEqual({ x: 1, y: 2 })
    manager.setPetPosition('b', 'd2', { x: 30, y: 40 })
    manager.openPanel('b', 'd1', { x: 3, y: 4 })
    expect(manager.petPosition('b', 'd1')).toEqual({ x: 30, y: 40 })
    expect(manager.petPosition('b', 'd2')).toEqual({ x: 30, y: 40 })
    expect(manager.panelState('b', 'd1')?.open).toBe(true)
    expect(manager.panelState('b', 'd2')?.open).toBe(true)

    const hidden = manager.hideAgent('a', 'd1')
    expect(hidden.scope).toBe('all')
    expect(hidden.nowInactive).toBe(true)
    expect(manager.effectiveDesktop('d2').visibleAgentIds).toEqual([MAIN_AGENT_ID, 'b'])

    manager.showAgent('c', 'd2')
    expect(manager.effectiveDesktop('d3').visibleAgentIds).toEqual([MAIN_AGENT_ID, 'b', 'c'])
    manager.setCurrent('c', 'd3')
    expect(manager.currentAgent('d1')).toBe('c')

    const toSingle = manager.setMode('single')
    expect(toSingle.stoppedAgentIds).toEqual(['b', 'c'])
    expect(manager.snapshot().desktops.d1.visibleAgentIds).toEqual([MAIN_AGENT_ID, 'a'])
    expect(manager.snapshot().synced.visibleAgentIds).toEqual([MAIN_AGENT_ID, 'b', 'c'])

    const back = manager.setMode('multi-sync')
    expect(back.stoppedAgentIds).toEqual([])
    expect(manager.effectiveDesktop('d1').visibleAgentIds).toEqual([MAIN_AGENT_ID, 'b', 'c'])
    expect(manager.petPosition('b', 'd1')).toEqual({ x: 30, y: 40 })
    expect(manager.panelState('b', 'd1')?.open).toBe(true)
    expect(manager.currentAgent('d1')).toBe('c')

    manager.setMode('multi')
    expect(manager.effectiveDesktop('d1').visibleAgentIds).toEqual([MAIN_AGENT_ID, 'a'])
    expect(manager.effectiveDesktop('d2').visibleAgentIds).toEqual([MAIN_AGENT_ID, 'b'])
    expect(manager.currentAgent('d2')).toBe('b')
  })

  it('initializes multi-sync from single visibility and its latest desktop positions', () => {
    const manager = new PresenceManager(defaultPresenceSettings(), { knownDesktops: ['d1'] })
    manager.setPetPosition(MAIN_AGENT_ID, 'd1', { x: 5, y: 6 })
    manager.openPanel(MAIN_AGENT_ID, 'd1', { x: 7, y: 8 })
    manager.setMode('multi-sync')
    expect(manager.activeAgentIds()).toEqual([MAIN_AGENT_ID])
    expect(manager.petPosition(MAIN_AGENT_ID, 'd1')).toEqual({ x: 5, y: 6 })
    expect(manager.panelState(MAIN_AGENT_ID, 'd1')?.open).toBe(true)

    manager.hideAgent(MAIN_AGENT_ID, 'd1')
    const toSingle = manager.setMode('single')
    expect(toSingle.stoppedAgentIds).toEqual([])
    expect(manager.effectiveDesktop('d1').visibleAgentIds).toEqual([MAIN_AGENT_ID])
    expect(manager.setMode('multi-sync').activeAgentIds).toEqual([])
  })

  it('migrates legacy per-desktop multi-sync layouts into one shared layout', () => {
    const legacy = {
      mode: 'multi-sync',
      single: { visible: true, desktops: {} },
      desktops: {},
      synced: {
        initialized: true,
        visibleAgentIds: [MAIN_AGENT_ID, 'a'],
        currentAgentId: 'a',
        recentAgentIds: ['a', MAIN_AGENT_ID],
        desktops: {
          d1: {
            petPositions: { a: { x: 1, y: 2 } },
            panels: { a: { open: true, x: 3, y: 4 } }
          },
          d2: {
            petPositions: { a: { x: 30, y: 40 } },
            panels: {}
          }
        }
      },
      favoriteAgentIds: []
    } as unknown as PresenceSettings
    const manager = new PresenceManager(legacy, { knownDesktops: ['d1', 'd2'] })
    expect(manager.petPosition('a', 'd1')).toEqual({ x: 1, y: 2 })
    expect(manager.petPosition('a', 'd2')).toEqual({ x: 1, y: 2 })
    expect(manager.panelState('a', 'd2')?.open).toBe(true)
  })
})

describe('peer threads and work-content permissions', () => {
  let targetId = ''

  beforeEach(() => {
    presenceManager.registerDesktop('peer-test-desktop')
    presenceManager.setMode('multi')
    presenceManager.showAgent(MAIN_AGENT_ID, 'peer-test-desktop')
    presenceManager.setCurrent(MAIN_AGENT_ID, 'peer-test-desktop')
    targetId = uniq('agent_peer')
    expect(createAgent({ id: targetId, name: '对等目标' }).ok).toBe(true)
    created.push(targetId)
    presenceManager.showAgent(targetId, 'peer-test-desktop')
    presenceManager.setCurrent(targetId, 'peer-test-desktop')
  })

  afterEach(() => {
    presenceManager.forgetAgent(targetId)
    presenceManager.showAgent(MAIN_AGENT_ID, 'peer-test-desktop')
    presenceManager.setMode('single')
    presenceManager.setSingleVisible(true)
  })

  it('creates threads, enforces callable/shareWork, and records messages', () => {
    expect(checkPeerSend(MAIN_AGENT_ID, MAIN_AGENT_ID).ok).toBe(false)
    expect(checkPeerSend(MAIN_AGENT_ID, targetId).ok).toBe(true)
    expect(checkWorkAccess(targetId).ok).toBe(true)

    const createdThread = createPeerThread({
      callerAgentId: MAIN_AGENT_ID,
      targetAgentId: targetId,
      originDesktopKey: 'peer-test-desktop',
      text: '你能看一下这个吗？'
    })
    expect(createdThread.ok).toBe(true)
    const thread = createdThread.thread!
    expect(thread.messages).toHaveLength(1)
    const appended = appendPeerMessage(thread.id, { from: targetId, text: '可以', kind: 'response' })
    expect(appended.ok).toBe(true)
    expect(getPeerThread(thread.id)?.messages).toHaveLength(2)

    expect(updateAgent(targetId, { callable: false }).ok).toBe(true)
    expect(checkPeerSend(MAIN_AGENT_ID, targetId).ok).toBe(false)
    expect(updateAgent(targetId, { callable: true, shareWork: false }).ok).toBe(true)
    expect(checkWorkAccess(targetId).ok).toBe(false)

    expect(stopPeerThread(thread.id).ok).toBe(true)
    expect(getPeerThread(thread.id)?.status).toBe('stopped')
    expect(deletePeerThread(thread.id)).toBe(true)
    expect(getPeerThread(thread.id)).toBeNull()
  })

  it('respects the per-thread message budget and global collaboration switch', () => {
    const previous = getSettings().collaboration
    setSettings({ collaboration: { ...previous, maxMessagesPerThread: 2 } })
    try {
      const createdThread = createPeerThread({
        callerAgentId: MAIN_AGENT_ID,
        targetAgentId: targetId,
        originDesktopKey: 'peer-test-desktop',
        text: '第一条'
      })
      expect(createdThread.ok).toBe(true)
      expect(appendPeerMessage(createdThread.thread!.id, { from: targetId, text: '第二条' }).ok).toBe(true)
      const third = appendPeerMessage(createdThread.thread!.id, { from: MAIN_AGENT_ID, text: '第三条' })
      expect(third.ok).toBe(false)
      expect(third.error).toContain('上限')

      setSettings({ collaboration: { ...previous, enabled: false } })
      expect(checkPeerSend(MAIN_AGENT_ID, targetId).error).toContain('协作已关闭')
      expect(checkWorkAccess(targetId).error).toContain('协作已关闭')
    } finally {
      setSettings({ collaboration: previous })
    }
  })

  it('records directional delegation trust and revokes / cleans it up', () => {
    expect(isPeerTrusted(MAIN_AGENT_ID, targetId)).toBe(false)
    trustPeer(MAIN_AGENT_ID, targetId)
    trustPeer(MAIN_AGENT_ID, targetId)
    expect(isPeerTrusted(MAIN_AGENT_ID, targetId)).toBe(true)
    expect(isPeerTrusted(targetId, MAIN_AGENT_ID)).toBe(false)
    expect(listPeerTrusts().filter((t) => t.targetAgentId === targetId)).toHaveLength(1)
    expect(revokePeerTrust(MAIN_AGENT_ID, targetId)).toBe(true)
    expect(isPeerTrusted(MAIN_AGENT_ID, targetId)).toBe(false)
    trustPeer(MAIN_AGENT_ID, targetId)
    expect(deletePeerTrustsForAgent(targetId)).toBeGreaterThanOrEqual(1)
    expect(isPeerTrusted(MAIN_AGENT_ID, targetId)).toBe(false)
  })

  it('prunes old finished threads by retention while keeping active ones', () => {
    const previous = getSettings().collaboration
    const ids: string[] = []
    try {
      const oldFinished = createPeerThread({
        callerAgentId: MAIN_AGENT_ID,
        targetAgentId: targetId,
        originDesktopKey: 'peer-test-desktop',
        text: '很久以前的记录'
      })
      expect(oldFinished.ok).toBe(true)
      ids.push(oldFinished.thread!.id)
      expect(stopPeerThread(oldFinished.thread!.id).ok).toBe(true)
      const old = Date.now() - 40 * 24 * 60 * 60 * 1000
      updatePeerThread(oldFinished.thread!.id, { archivedAt: old })

      const active = createPeerThread({
        callerAgentId: MAIN_AGENT_ID,
        targetAgentId: targetId,
        originDesktopKey: 'peer-test-desktop',
        text: '还在进行中'
      })
      expect(active.ok).toBe(true)
      ids.push(active.thread!.id)

      setSettings({ collaboration: { ...previous, finishedRetentionDays: 30 } })
      const removed = prunePeerThreadsByRetention()
      expect(removed).toBeGreaterThanOrEqual(1)
      expect(getPeerThread(oldFinished.thread!.id)).toBeNull()
      expect(getPeerThread(active.thread!.id)?.status).toBe('queued')

      // 即使把已结束记录的清理窗口缩到 1ms，活动线程也不会被清理
      pruneFinishedPeerThreads(1)
      expect(getPeerThread(active.thread!.id)?.status).toBe('queued')
    } finally {
      setSettings({ collaboration: previous })
      for (const id of ids) deletePeerThread(id)
    }
  })
})

describe('per-identity filesystem scope', () => {
  it('resolves relative paths under the workspace and rejects paths outside it', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'zhiliao-agent-ws-'))
    try {
      const registry = new ToolRegistry()
      registerFsTools(registry, { workspaceRoot: dir, allowOutsideWorkspace: false })
      const ctx = {
        taskId: `task_fs_${Date.now()}`,
        goal: 'fs',
        signal: new AbortController().signal,
        source: 'chat',
        hooks: {}
      }
      const write = await registry.execute('fs_write', { path: 'note.txt', content: 'workspace!' }, ctx, 'c1')
      expect(write.ok).toBe(true)
      expect(fs.readFileSync(path.join(dir, 'note.txt'), 'utf8')).toBe('workspace!')
      const read = await registry.execute('fs_read', { path: 'note.txt' }, ctx, 'c2')
      expect(read.ok).toBe(true)
      expect(read.content).toContain('workspace!')
      const outside = await registry.execute('fs_read', { path: '/etc/hosts' }, ctx, 'c3')
      expect(outside.ok).toBe(false)
      expect(outside.error).toContain('工作区外')
    } finally {
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })
})
