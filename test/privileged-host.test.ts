import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  PrivilegedCapabilityHost,
  type HostSessionDriver,
  type PrivilegedCapabilityProvider
} from '../src/main/host/privileged-host'
import {
  MEETING_CAPABILITY_ID,
  MEETING_TRANSCRIPT_STREAM,
  MeetingSessionService
} from '../src/main/host/meeting'
import { buildRuntimeCapabilityCatalog } from '../src/main/capability/inventory'
import { resolveRuntimeCapabilityPlan } from '../src/main/capability/resolver'
import type { ToolPolicyContext } from '../src/main/capability/tool-policy'
import { ToolRegistry } from '../src/main/agent/tools/registry'
import { getConfig } from '../src/main/config'
import { getSettings } from '../src/main/store'
import { MAIN_AGENT_ID, type ResolvedAgentEnvironment } from '../src/shared/agents'

const dirs: string[] = []
const liveServices: MeetingSessionService[] = []

function tmp(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'zhiliao-host-'))
  dirs.push(dir)
  return dir
}

afterEach(async () => {
  for (const service of liveServices.splice(0)) await service.host.disposeAll('test-cleanup')
  for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true })
})

function sessionProvider(overrides: Partial<PrivilegedCapabilityProvider> = {}): PrivilegedCapabilityProvider & {
  stops: string[]
} {
  const stops: string[] = []
  return {
    stops,
    descriptor: {
      id: 'session:test',
      kind: 'session',
      packageId: 'builtin:host:test',
      origin: 'builtin',
      title: '测试特权会话',
      provides: ['test-session'],
      health: 'ready',
      enabled: true
    },
    streams: [{ name: 'events', mediaType: 'text', description: '测试事件', agentAccess: true }],
    maxDurationMs: 10_000,
    allowAgentStart: false,
    start: () => {
      const driver: HostSessionDriver = {
        pause: () => undefined,
        resume: () => undefined,
        stop: (reason) => {
          stops.push(reason)
        },
        snapshot: () => ({ live: true })
      }
      return driver
    },
    ...overrides
  }
}

describe('PrivilegedCapabilityHost（通用长会话 / 事件流宿主）', () => {
  it('会话生命周期、所有权、流缓冲、订阅回放与取消都由宿主统一管理', async () => {
    const host = new PrivilegedCapabilityHost({ maxFramesPerStream: 3 })
    const provider = sessionProvider()
    host.register(provider)
    expect(host.descriptors().map((d) => d.id)).toEqual(['session:test'])
    expect(() => host.register(sessionProvider())).toThrow(/重复/)

    // 智能体不能自行开始特权会话（allowAgentStart=false）。
    await expect(
      host.open('session:test', {
        caller: { kind: 'agent', agentId: 'a1', taskId: 't1' }
      })
    ).rejects.toThrow(/用户显式开始/)

    const session = await host.open('session:test', {
      title: '测试会议',
      caller: { kind: 'user' },
      allowedAgentIds: ['a1']
    })
    expect(session.state).toBe('live')
    expect(session.title).toBe('测试会议')

    // 流缓冲：最多 3 帧，旧帧丢弃并记录 dropped；seq 单调递增。
    for (let i = 0; i < 5; i++) {
      host.publish(session.id, 'events', { data: { text: `line-${i}` } })
    }
    const readUser = host.readStream(session.id, 'events', { kind: 'user' })
    expect(readUser.frames.map((frame) => frame.seq)).toEqual([3, 4, 5])
    expect(readUser.dropped).toBe(2)

    // 未授权的智能体不能读取；授权后可以按 afterSeq 回放与实时订阅。
    expect(() =>
      host.readStream(session.id, 'events', { kind: 'agent', agentId: 'a2', taskId: 't2' })
    ).toThrow(/没有被授予/)
    const seen: number[] = []
    const sub = host.subscribeStream(
      session.id,
      'events',
      { kind: 'agent', agentId: 'a1', taskId: 't1' },
      (frame) => seen.push(frame.seq),
      { afterSeq: 4 }
    )
    expect(sub.replay.map((frame) => frame.seq)).toEqual([5])
    host.publish(session.id, 'events', { data: { text: 'line-new' } })
    expect(seen).toEqual([6])
    sub.unsubscribe()

    // 未声明的流、二进制（原始音频）数据都被拒绝。
    expect(() => host.publish(session.id, 'audio', { data: { bytes: 'x' } })).toThrow(/没有声明事件流/)
    expect(() =>
      host.publish(session.id, 'events', { data: { audio: Buffer.from([1, 2, 3]) } })
    ).toThrow(/二进制|原始音频/)

    // 智能体不能控制不是自己的会话；用户暂停 / 继续 / 结束。
    await expect(
      host.pause(session.id, { kind: 'agent', agentId: 'a1', taskId: 't1' })
    ).rejects.toThrow(/不能控制/)
    expect((await host.pause(session.id, { kind: 'user' })).state).toBe('paused')
    expect((await host.resume(session.id, { kind: 'user' })).state).toBe('live')
    expect(host.getSessionMetadata(session.id).live).toBe(true)

    const ended = await host.stop(session.id, { reason: 'user', caller: { kind: 'user' } })
    expect(ended.state).toBe('ended')
    expect(ended.reason).toBe('user')
    expect(provider.stops).toEqual(['user'])
    // 幂等：再次 stop 不会重复调用 driver。
    await host.stop(session.id)
    expect(provider.stops).toEqual(['user'])
    // 结束后的会话不再接受事件。
    expect(() => host.publish(session.id, 'events', { data: { text: 'late' } })).toThrow(/不在运行中/)
  })

  it('start 失败留下 failed 状态并隔离；运行期 fail 会 abort 并释放资源', async () => {
    const host = new PrivilegedCapabilityHost()
    host.register(
      sessionProvider({
        descriptor: {
          id: 'session:broken',
          kind: 'session',
          packageId: 'builtin:host:broken',
          origin: 'builtin',
          title: '会失败的会话',
          provides: ['broken'],
          health: 'ready',
          enabled: true
        },
        start: () => {
          throw new Error('启动失败')
        }
      })
    )
    await expect(
      host.open('session:broken', { caller: { kind: 'user' } })
    ).rejects.toThrow(/启动失败/)
    const failed = host.listSessions().find((item) => item.capabilityId === 'session:broken')
    expect(failed?.state).toBe('failed')
    expect(failed?.error).toContain('启动失败')

    const good = sessionProvider()
    host.register(
      sessionProvider({
        ...good,
        descriptor: { ...good.descriptor, id: 'session:good', provides: ['good'], packageId: 'builtin:host:good' },
        start: (input) => {
          let aborted = false
          input.signal.addEventListener('abort', () => {
            aborted = true
          })
          return {
            stop: () => {
              void aborted
            }
          }
        }
      })
    )
    const session = await host.open('session:good', { caller: { kind: 'user' } })
    host.fail(session.id, 'provider exploded')
    expect(host.getSession(session.id)?.state).toBe('failed')
    expect(host.getSession(session.id)?.error).toBe('provider exploded')
  })

  it('超时由宿主自动结束会话', async () => {
    const host = new PrivilegedCapabilityHost()
    const stops: string[] = []
    host.register(
      sessionProvider({
        descriptor: {
          id: 'session:short',
          kind: 'session',
          packageId: 'builtin:host:short',
          origin: 'builtin',
          title: '短会话',
          provides: ['short'],
          health: 'ready',
          enabled: true
        },
        maxDurationMs: 20,
        start: () => ({
          stop: (reason) => {
            stops.push(reason)
          }
        })
      })
    )
    const session = await host.open('session:short', { caller: { kind: 'user' } })
    await new Promise((resolve) => setTimeout(resolve, 60))
    expect(host.getSession(session.id)?.state).toBe('ended')
    expect(host.getSession(session.id)?.reason).toBe('timeout')
    expect(stops).toContain('timeout')
  })

  it('await 期间被 stop / fail 终结的会话不会被 pause / resume 复活', async () => {
    const host = new PrivilegedCapabilityHost()
    host.register(sessionProvider())
    const first = await host.open('session:test', { caller: { kind: 'user' } })
    const pausing = host.pause(first.id, { kind: 'user' })
    const stopping = host.stop(first.id, { reason: 'user', caller: { kind: 'user' } })
    await Promise.all([pausing, stopping])
    expect(host.getSession(first.id)?.state).toBe('ended')
    expect(() => host.publish(first.id, 'events', { data: { text: 'late' } })).toThrow(/不在运行中/)

    const second = await host.open('session:test', { caller: { kind: 'user' } })
    expect((await host.pause(second.id, { kind: 'user' })).state).toBe('paused')
    const resuming = host.resume(second.id, { kind: 'user' })
    const stoppingAgain = host.stop(second.id, { reason: 'user', caller: { kind: 'user' } })
    await Promise.all([resuming, stoppingAgain])
    expect(host.getSession(second.id)?.state).toBe('ended')
    expect(() => host.publish(second.id, 'events', { data: { text: 'late' } })).toThrow(/不在运行中/)
  })

  it('fail 时异步 driver.stop 的拒绝被接住，不产生 unhandledRejection', async () => {
    const host = new PrivilegedCapabilityHost()
    let unhandled = 0
    const onUnhandled = (): void => {
      unhandled += 1
    }
    process.on('unhandledRejection', onUnhandled)
    try {
      host.register(
        sessionProvider({
          start: () => ({
            stop: async () => {
              throw new Error('stop failed')
            }
          })
        })
      )
      const session = await host.open('session:test', { caller: { kind: 'user' } })
      host.fail(session.id, 'boom')
      await new Promise((resolve) => setTimeout(resolve, 20))
      expect(unhandled).toBe(0)
      expect(host.getSession(session.id)?.state).toBe('failed')
    } finally {
      process.off('unhandledRejection', onUnhandled)
    }
  })
})

describe('MeetingSessionService（首个特权能力领域服务）', () => {
  function service(dataFile = path.join(tmp(), 'meetings.json')): MeetingSessionService {
    const svc = new MeetingSessionService({ dataFile })
    liveServices.push(svc)
    return svc
  }

  it('会议会话通过宿主开始，只暴露转写文本事件，并按显式授权放行智能体', async () => {
    const svc = service()
    expect(svc.host.descriptors().map((d) => d.id)).toContain(MEETING_CAPABILITY_ID)

    const session = await svc.start('周会', { allowedAgentIds: ['a1'] })
    expect(session.state).toBe('live')
    expect(session.transcript).toEqual([])

    const line1 = svc.appendTranscript(session.id, { text: '  先过上周的结论  ', speaker: '主持' })
    expect(line1.seq).toBe(1)
    expect(line1.text).toBe('先过上周的结论')
    expect(line1.speaker).toBe('主持')
    svc.appendTranscript(session.id, { text: '第二条', at: 123 })
    expect(svc.get(session.id)?.transcript.map((line) => line.text)).toEqual([
      '先过上周的结论',
      '第二条'
    ])

    // 授权智能体可以订阅（含回放）；其他智能体被拒绝。
    const got: string[] = []
    const sub = svc.subscribeTranscript(
      session.id,
      { kind: 'agent', agentId: 'a1', taskId: 't1' },
      (line) => got.push(line.text),
      { afterSeq: 1 }
    )
    expect(sub.replay.map((line) => line.text)).toEqual(['第二条'])
    svc.appendTranscript(session.id, { text: '第三条' })
    expect(got).toEqual(['第三条'])
    sub.unsubscribe()
    expect(() =>
      svc.subscribeTranscript(session.id, { kind: 'agent', agentId: 'a2', taskId: 't2' }, () => undefined)
    ).toThrow(/没有被授予/)

    // 智能体不能自行开始会议会话；原始音频流没有声明。
    await expect(
      svc.host.open(MEETING_CAPABILITY_ID, {
        caller: { kind: 'agent', agentId: 'a1', taskId: 't1' }
      })
    ).rejects.toThrow(/用户显式开始/)
    expect(() =>
      svc.host.readStream(session.id, 'audio', { kind: 'user' })
    ).toThrow(/没有声明事件流/)
    expect(() =>
      svc.host.publish(session.id, MEETING_TRANSCRIPT_STREAM, { data: { audio: new Uint8Array([1]) } })
    ).toThrow(/二进制|原始音频/)

    // 空文本被拒绝；暂停 / 继续 / 结束走宿主状态机。
    expect(() => svc.appendTranscript(session.id, { text: '   ' })).toThrow(/不能为空/)
    expect((await svc.pause(session.id)).state).toBe('paused')
    expect((await svc.resume(session.id)).state).toBe('live')
    const ended = await svc.stop(session.id)
    expect(ended.state).toBe('ended')
    expect(svc.get(session.id)?.transcript).toHaveLength(3)
    expect(() => svc.appendTranscript(session.id, { text: '结束后不能再写' })).toThrow()
  })

  it('会议记录持久化；重启后遗留的活跃会话被标记为中断', async () => {
    const dir = tmp()
    const dataFile = path.join(dir, 'meetings.json')
    const first = service(dataFile)
    const closed = await first.start('已结束的会')
    first.appendTranscript(closed.id, { text: '会上的结论' })
    await first.stop(closed.id)

    const second = service(dataFile)
    const restored = second.get(closed.id)
    expect(restored?.state).toBe('ended')
    expect(restored?.transcript[0]?.text).toBe('会上的结论')

    // 模拟进程中断：不 stop 就启动新的 service 读取同一份记录。
    const live = await second.start('中断的会')
    second.appendTranscript(live.id, { text: '中断前的记录' })
    const third = service(dataFile)
    const interrupted = third.get(live.id)
    expect(interrupted?.state).toBe('failed')
    expect(interrupted?.reason).toBe('app-restarted')
    expect(interrupted?.error).toContain('重启')
    expect(interrupted?.transcript[0]?.text).toBe('中断前的记录')
  })

  it('会议会话 descriptor 进入 Capability Catalog 与 TaskCapabilityPlan.sessions', () => {
    const dir = tmp()
    const env: ResolvedAgentEnvironment = {
      agentId: MAIN_AGENT_ID,
      agentName: '测试',
      agentKind: 'main',
      workspaceRoot: dir,
      tools: { enabled: '*' },
      permissionProfile: { id: 'default', name: '默认', description: '' },
      allowOutsideWorkspace: false
    }
    const { catalog } = buildRuntimeCapabilityCatalog({
      registry: new ToolRegistry(),
      workspaceRoot: dir,
      settings: getSettings(),
      config: getConfig(),
      skills: [],
      mcpServers: [],
      watches: [],
      automations: []
    })
    expect(catalog.list({ kind: 'session' }).map((d) => d.id)).toContain(MEETING_CAPABILITY_ID)

    const policy: ToolPolicyContext = {
      source: 'chat',
      cuaEnabled: true,
      env,
      features: { memory: true, skills: true, web: true }
    }
    const plan = resolveRuntimeCapabilityPlan({
      taskId: 'session-plan-1',
      agentId: MAIN_AGENT_ID,
      source: 'chat',
      goal: '整理会议纪要',
      catalog,
      env,
      policy,
      now: 1
    })
    expect(plan.sessions).toEqual(['meeting'])
    expect(plan.grants[MEETING_CAPABILITY_ID]).toEqual(['session:use'])
    // 会话只是计划里的“可请求”绑定，不会变成工具。
    expect(plan.tools).not.toContain('meeting')
  })

  it('追加转写后会议视图与持久化的 updatedAt 跟着发布帧更新', async () => {
    let now = 1000
    const host = new PrivilegedCapabilityHost({ now: () => now })
    const svc = new MeetingSessionService({ host, dataFile: path.join(tmp(), 'meetings.json') })
    liveServices.push(svc)
    const session = await svc.start('更新时间')
    expect(session.updatedAt).toBe(1000)
    now = 2000
    svc.appendTranscript(session.id, { text: '新的一段' })
    expect(svc.get(session.id)?.updatedAt).toBe(2000)
  })
})
