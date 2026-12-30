import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import type { CommandRunner, CommandResult } from '../scripts/supervisor/commands'
import { VersionSlotInstaller, readReceipts, sha256File } from '../scripts/supervisor/installer'
import type { SupervisorProcessHost } from '../scripts/supervisor/process-host'
import { SupervisorDaemon, type SupervisorDaemonOptions } from '../scripts/supervisor/supervisor'
import { parseSupervisorArgs } from '../scripts/supervisor/main'
import {
  digestFromChecksumFile,
  parseChecksumFile,
  runUpdater
} from '../scripts/supervisor/updater'
import type { StartupSelfCheckResult } from '../vendor/zhiliao-core/src/self/handoff'
import {
  startSupervisorBridge,
  supervisorInfo,
  supervisorStatus
} from '../src/main/self/supervisor-bridge'

const tempRoots: string[] = []
const envBackup = new Map<string, string | undefined>()

function makeRoot(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'zhiliao-supervisor-test-'))
  tempRoots.push(dir)
  return dir
}

function setEnv(name: string, value: string): void {
  if (!envBackup.has(name)) envBackup.set(name, process.env[name])
  process.env[name] = value
}

afterEach(() => {
  for (const dir of tempRoots.splice(0)) fs.rmSync(dir, { recursive: true, force: true })
  for (const [name, value] of envBackup) {
    if (value === undefined) delete process.env[name]
    else process.env[name] = value
  }
  envBackup.clear()
})

function createClock(): { now: () => number; advance: (ms: number) => void } {
  let value = 1_000_000
  return {
    now: () => value,
    advance: (ms: number) => {
      value += ms
    }
  }
}

const APP_BUNDLE_NAME = '知了.app'
const SLOT_ENV = 'ZHILIAO_VERSION_SLOT'

function writeAppBundle(
  appPath: string,
  version: string,
  bundleId = 'com.eccstartup.zhiliao'
): string {
  fs.mkdirSync(path.join(appPath, 'Contents', 'MacOS'), { recursive: true })
  fs.writeFileSync(
    path.join(appPath, 'Contents', 'Info.plist'),
    [
      '<?xml version="1.0" encoding="UTF-8"?>',
      '<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">',
      '<plist version="1.0"><dict>',
      '<key>CFBundleIdentifier</key>',
      `<string>${bundleId}</string>`,
      '<key>CFBundleShortVersionString</key>',
      `<string>${version}</string>`,
      '</dict></plist>'
    ].join('\n'),
    'utf8'
  )
  const executable = path.join(appPath, 'Contents', 'MacOS', '知了')
  fs.writeFileSync(executable, '#!/bin/sh\nexit 0\n', { mode: 0o755 })
  return appPath
}

function externalApp(root: string, version = '1.0.0'): string {
  return writeAppBundle(path.join(root, 'external', APP_BUNDLE_NAME), version)
}

function slotApp(root: string, slotId: string, version: string): string {
  return writeAppBundle(path.join(root, 'versions', slotId, APP_BUNDLE_NAME), version)
}

class FakeProcesses implements SupervisorProcessHost {
  private nextPid = 5000
  readonly alive = new Set<number>()
  readonly spawns: Array<{ appPath: string; env: Record<string, string>; pid: number }> = []
  readonly kills: Array<{ pid: number; signal: string | undefined }> = []

  spawnApp(appPath: string, env: Record<string, string>): number {
    const pid = this.nextPid
    this.nextPid += 1
    this.alive.add(pid)
    this.spawns.push({ appPath, env, pid })
    return pid
  }

  kill(pid: number, signal: NodeJS.Signals = 'SIGTERM'): void {
    this.kills.push({ pid, signal })
    this.alive.delete(pid)
  }

  pidAlive(pid: number): boolean {
    return this.alive.has(pid)
  }

  exit(pid: number): void {
    this.alive.delete(pid)
  }

  get lastSpawn(): { appPath: string; env: Record<string, string>; pid: number } {
    const spawn = this.spawns[this.spawns.length - 1]
    if (!spawn) throw new Error('没有启动任何进程')
    return spawn
  }
}

interface DaemonTestOptions
  extends Partial<
    Pick<
      SupervisorDaemonOptions,
      | 'observationWindowMs'
      | 'maxCandidateFailures'
      | 'handshakeStartTimeoutMs'
      | 'heartbeatStaleMs'
      | 'retryDelayMs'
      | 'stopTimeoutMs'
      | 'updateWaitMs'
    >
  > {
  bootTime?: () => number
}

function makeDaemon(
  root: string,
  processes: FakeProcesses,
  clock: { now: () => number },
  appPath: string,
  appVersion: string,
  options: DaemonTestOptions = {}
): SupervisorDaemon {
  const { bootTime, ...overrides } = options
  return new SupervisorDaemon({
    root,
    processes,
    clock: clock.now,
    bootTime: bootTime ?? (() => 777_000),
    appPath,
    appVersion,
    observationWindowMs: 1000,
    maxCandidateFailures: 3,
    handshakeStartTimeoutMs: 500,
    heartbeatStaleMs: 1000,
    retryDelayMs: 60_000,
    stopTimeoutMs: 1000,
    updateWaitMs: 60_000,
    logger: () => undefined,
    ...overrides
  })
}

function writeRequest(
  root: string,
  input: {
    id: string
    action: 'activate-candidate' | 'start'
    slotId?: string
    version?: string
    path?: string
    now: number
  }
): string {
  const { now, ...rest } = input
  const dir = path.join(root, 'requests')
  fs.mkdirSync(dir, { recursive: true })
  const file = path.join(dir, `${input.id}.json`)
  fs.writeFileSync(
    file,
    JSON.stringify({ formatVersion: 1, requestedAt: now, ...rest }),
    'utf8'
  )
  return file
}

function readDone(root: string, id: string): {
  result: { outcome: string; reason?: string; slotId?: string }
} {
  const file = path.join(root, 'requests', 'done', `${id}.json`)
  return JSON.parse(fs.readFileSync(file, 'utf8')) as {
    result: { outcome: string; reason?: string; slotId?: string }
  }
}

interface HandshakeInput {
  slot: string
  pid: number
  version: string
  at: number
  phase?: 'starting' | 'healthy' | 'degraded' | 'stopping'
  verdict?: 'healthy' | 'degraded' | 'failed' | 'pending'
  detail?: string
  rollbackRecommended?: boolean
  versionFailures?: string[]
  externalFailures?: string[]
  degradedReasons?: string[]
  stopReason?: 'user' | 'update' | 'shutdown' | 'restart'
}

function writeHandshake(root: string, input: HandshakeInput): void {
  const dir = path.join(root, 'handshake')
  fs.mkdirSync(dir, { recursive: true })
  const handshake = {
    formatVersion: 1,
    slot: input.slot,
    pid: input.pid,
    version: input.version,
    phase: input.phase ?? 'healthy',
    verdict: input.verdict ?? 'healthy',
    detail: input.detail ?? '启动检查通过',
    rollbackRecommended: input.rollbackRecommended ?? false,
    versionFailures: input.versionFailures ?? [],
    externalFailures: input.externalFailures ?? [],
    degradedReasons: input.degradedReasons ?? [],
    updatedAt: input.at,
    heartbeat: input.at,
    ...(input.stopReason ? { stopReason: input.stopReason } : {})
  }
  fs.writeFileSync(path.join(dir, `${input.slot}.json`), JSON.stringify(handshake, null, 2), 'utf8')
}

function readJson<T>(file: string): T {
  return JSON.parse(fs.readFileSync(file, 'utf8')) as T
}

const CANDIDATE_SLOT = 'zhiliao-1.1.0-aaaaaaaaaaaa'

/** 搭好“外部 1.0.0 当前 / 稳定槽 + 1.1.0 候选请求已登记并启动”的公共场景。 */
function startCandidate(requestId = 'req-1'): {
  root: string
  clock: { now: () => number; advance: (ms: number) => void }
  processes: FakeProcesses
  daemon: SupervisorDaemon
  stableId: string
  candidatePid: number
  candidatePath: string
} {
  const root = makeRoot()
  const clock = createClock()
  const processes = new FakeProcesses()
  const app = externalApp(root)
  const candidatePath = slotApp(root, CANDIDATE_SLOT, '1.1.0')
  const daemon = makeDaemon(root, processes, clock, app, '1.0.0')
  daemon.init()
  const stableId = daemon.kernelState.current
  if (!stableId) throw new Error('没有登记稳定槽')
  writeRequest(root, {
    id: requestId,
    action: 'activate-candidate',
    slotId: CANDIDATE_SLOT,
    version: '1.1.0',
    path: candidatePath,
    now: clock.now()
  })
  daemon.tick()
  const running = daemon.runtimeState.running
  if (!running || running.role !== 'candidate') throw new Error('候选没有启动')
  return { root, clock, processes, daemon, stableId, candidatePid: running.pid, candidatePath }
}

describe('SupervisorDaemon 版本槽状态机', () => {
  it('候选登记 → 健康握手 → 观察期未满不激活 → 观察期满激活', () => {
    const { root, clock, processes, daemon, stableId, candidatePid } = startCandidate()
    const state = daemon.kernelState
    expect(state.candidate).toBe(CANDIDATE_SLOT)
    expect(state.current).toBe(stableId)
    expect(state.slots[CANDIDATE_SLOT]?.status).toBe('starting')
    expect(processes.lastSpawn.env[SLOT_ENV]).toBe(CANDIDATE_SLOT)
    expect(processes.lastSpawn.env['ZHILIAO_SUPERVISOR_ROOT']).toBe(root)
    expect(processes.lastSpawn.env['ZHILIAO_HANDOFF_DIR']).toBe(path.join(root, 'handoff'))
    expect(readDone(root, 'req-1').result.outcome).toBe('accepted')
    expect(fs.existsSync(path.join(root, 'current.json'))).toBe(true)

    writeHandshake(root, {
      slot: CANDIDATE_SLOT,
      pid: candidatePid,
      version: '1.1.0',
      at: clock.now()
    })
    daemon.tick()
    let current = daemon.kernelState
    expect(current.slots[CANDIDATE_SLOT]?.status).toBe('observing')
    expect(current.slots[CANDIDATE_SLOT]?.observationStartedAt).toBe(clock.now())
    expect(current.current).toBe(stableId)
    expect(current.candidate).toBe(CANDIDATE_SLOT)

    // 观察期未满：继续保留上一稳定版本。
    clock.advance(500)
    writeHandshake(root, {
      slot: CANDIDATE_SLOT,
      pid: candidatePid,
      version: '1.1.0',
      at: clock.now()
    })
    daemon.tick()
    expect(daemon.kernelState.current).toBe(stableId)
    expect(daemon.runtimeState.running?.slotId).toBe(CANDIDATE_SLOT)

    // 观察期满：由监督者调用 promoteCandidate，候选不能自己宣布激活。
    clock.advance(600)
    writeHandshake(root, {
      slot: CANDIDATE_SLOT,
      pid: candidatePid,
      version: '1.1.0',
      at: clock.now()
    })
    daemon.tick()
    current = daemon.kernelState
    expect(current.current).toBe(CANDIDATE_SLOT)
    expect(current.stable).toBe(stableId)
    expect(current.candidate).toBeUndefined()
    expect(current.slots[CANDIDATE_SLOT]?.status).toBe('healthy')
    expect(daemon.runtimeState.running?.role).toBe('current')
    expect(readJson<{ slotId: string; role: string }>(path.join(root, 'current.json'))).toMatchObject({
      slotId: CANDIDATE_SLOT,
      role: 'current'
    })
    expect(readJson<{ slotId: string }>(path.join(root, 'stable.json')).slotId).toBe(stableId)
  })

  it('受控重启（内核版本槽切换）在原应用槽上重新拉起，不计入崩溃或用户停止', () => {
    const { root, clock, processes, daemon, candidatePid } = startCandidate()
    writeHandshake(root, { slot: CANDIDATE_SLOT, pid: candidatePid, version: '1.1.0', at: clock.now() })
    daemon.tick()
    clock.advance(1100)
    writeHandshake(root, { slot: CANDIDATE_SLOT, pid: candidatePid, version: '1.1.0', at: clock.now() })
    daemon.tick()
    expect(daemon.kernelState.current).toBe(CANDIDATE_SLOT)
    const spawnsBefore = processes.spawns.length
    writeHandshake(root, {
      slot: CANDIDATE_SLOT,
      pid: candidatePid,
      version: '1.1.0',
      at: clock.now(),
      phase: 'stopping',
      stopReason: 'restart'
    })
    daemon.tick()
    processes.exit(candidatePid)
    daemon.tick()
    expect(processes.spawns.length).toBe(spawnsBefore + 1)
    expect(processes.lastSpawn.env[SLOT_ENV]).toBe(CANDIDATE_SLOT)
    expect(daemon.runtimeState.userStopped).not.toBe(true)
    expect(daemon.runtimeState.crashCounts?.[CANDIDATE_SLOT] ?? 0).toBe(0)
    expect(daemon.runtimeState.running?.slotId).toBe(CANDIDATE_SLOT)
  })

  it('版本失败时回退稳定槽并保留稳定槽记录，延迟后重试候选', () => {
    const { root, clock, processes, daemon, stableId, candidatePid } = startCandidate()
    writeHandshake(root, {
      slot: CANDIDATE_SLOT,
      pid: candidatePid,
      version: '1.1.0',
      at: clock.now(),
      phase: 'degraded',
      verdict: 'failed',
      detail: '新版本自身检查失败',
      rollbackRecommended: true,
      versionFailures: ['自我层：身份状态不可读（version）']
    })
    daemon.tick()
    const state = daemon.kernelState
    expect(state.current).toBe(stableId)
    expect(state.stable).toBe(stableId)
    expect(state.candidate).toBe(CANDIDATE_SLOT)
    expect(state.slots[CANDIDATE_SLOT]?.consecutiveFailures).toBe(1)
    expect(state.slots[CANDIDATE_SLOT]?.status).toBe('failed')
    expect(state.slots[CANDIDATE_SLOT]?.failureReason).toContain('新版本自身检查失败')
    expect(state.lastRollbackReason).toContain('新版本自身检查失败')
    expect(daemon.runtimeState.running?.slotId).toBe(stableId)
    expect(daemon.runtimeState.running?.role).toBe('rollback')
    expect(daemon.runtimeState.retry?.slotId).toBe(CANDIDATE_SLOT)
    expect(processes.pidAlive(candidatePid)).toBe(false)
    expect(readJson<{ slotId: string; isCurrent: boolean }>(path.join(root, 'stable.json'))).toMatchObject({
      slotId: stableId,
      isCurrent: true
    })
    expect(readJson<{ slotId: string; version: string }>(path.join(root, 'current.json'))).toMatchObject({
      slotId: stableId,
      version: '1.0.0'
    })

    // 重试时间到达：停止稳定版本，再次启动候选（新 pid，launchCount 递增）。
    clock.advance(60_001)
    daemon.tick()
    expect(daemon.runtimeState.running?.slotId).toBe(CANDIDATE_SLOT)
    expect(daemon.runtimeState.running?.role).toBe('candidate')
    expect(daemon.kernelState.current).toBe(stableId)
    expect(daemon.kernelState.slots[CANDIDATE_SLOT]?.launchCount).toBe(2)
    expect(processes.alive.has(daemon.runtimeState.running?.pid ?? -1)).toBe(true)
  })

  it('同一候选连续失败达到上限后被隔离，之后的请求被拒绝', () => {
    const root = makeRoot()
    const clock = createClock()
    const processes = new FakeProcesses()
    const app = externalApp(root)
    const candidatePath = slotApp(root, CANDIDATE_SLOT, '1.1.0')
    const daemon = makeDaemon(root, processes, clock, app, '1.0.0', {
      maxCandidateFailures: 2,
      retryDelayMs: 0
    })
    daemon.init()
    const stableId = daemon.kernelState.current
    writeRequest(root, {
      id: 'req-1',
      action: 'activate-candidate',
      slotId: CANDIDATE_SLOT,
      version: '1.1.0',
      path: candidatePath,
      now: clock.now()
    })
    daemon.tick()

    for (let failure = 1; failure <= 2; failure += 1) {
      const running = daemon.runtimeState.running
      expect(running?.role).toBe('candidate')
      writeHandshake(root, {
        slot: CANDIDATE_SLOT,
        pid: running?.pid ?? -1,
        version: '1.1.0',
        at: clock.now(),
        verdict: 'failed',
        rollbackRecommended: true,
        versionFailures: [`第 ${failure} 次启动失败`]
      })
      daemon.tick()
      expect(daemon.kernelState.slots[CANDIDATE_SLOT]?.consecutiveFailures).toBe(failure)
    }
    const state = daemon.kernelState
    expect(state.candidate).toBeUndefined()
    expect(state.slots[CANDIDATE_SLOT]?.kind).toBe('quarantined')
    expect(state.slots[CANDIDATE_SLOT]?.status).toBe('quarantined')
    expect(state.current).toBe(stableId)
    expect(daemon.runtimeState.running?.slotId).toBe(stableId)
    expect(daemon.runtimeState.retry).toBeUndefined()

    const spawnsBefore = processes.spawns.length
    writeRequest(root, {
      id: 'req-2',
      action: 'activate-candidate',
      slotId: CANDIDATE_SLOT,
      version: '1.1.0',
      path: candidatePath,
      now: clock.now()
    })
    daemon.tick()
    expect(readDone(root, 'req-2').result.outcome).toBe('rejected')
    expect(readDone(root, 'req-2').result.reason).toContain('隔离')
    expect(processes.spawns.length).toBe(spawnsBefore)
  })

  it('稳定槽本身失败时不假回退：标记失败并停止自动重启', () => {
    const root = makeRoot()
    const clock = createClock()
    const processes = new FakeProcesses()
    const app = externalApp(root)
    const daemon = makeDaemon(root, processes, clock, app, '1.0.0')
    daemon.init()
    const stableId = daemon.kernelState.current
    const stablePid = daemon.runtimeState.running?.pid
    if (!stableId || !stablePid) throw new Error('稳定进程未启动')
    writeHandshake(root, {
      slot: stableId,
      pid: stablePid,
      version: '1.0.0',
      at: clock.now(),
      phase: 'degraded',
      verdict: 'failed',
      detail: '稳定版本自身也不可用',
      rollbackRecommended: true,
      versionFailures: ['稳定版本身份状态损坏']
    })
    daemon.tick()
    const state = daemon.kernelState
    expect(state.current).toBe(stableId)
    expect(state.stable).toBe(stableId)
    expect(state.slots[stableId]?.status).toBe('failed')
    expect(daemon.runtimeState.halt?.slotId).toBe(stableId)
    expect(daemon.runtimeState.running).toBeUndefined()
    expect(processes.alive.size).toBe(0)
    const spawns = processes.spawns.length
    daemon.tick()
    expect(processes.spawns.length).toBe(spawns)
    expect(daemon.kernelState.current).toBe(stableId)
  })

  it('缺失握手超时后回退稳定槽', () => {
    const { clock, processes, daemon, stableId, candidatePid } = startCandidate()
    clock.advance(501)
    daemon.tick()
    const state = daemon.kernelState
    expect(state.current).toBe(stableId)
    expect(state.slots[CANDIDATE_SLOT]?.consecutiveFailures).toBe(1)
    expect(state.slots[CANDIDATE_SLOT]?.failureReason).toContain('没有写出有效启动握手')
    expect(processes.pidAlive(candidatePid)).toBe(false)
    expect(daemon.runtimeState.running?.slotId).toBe(stableId)
    expect(daemon.runtimeState.retry?.slotId).toBe(CANDIDATE_SLOT)
  })

  it('损坏握手超时后回退稳定槽', () => {
    const { root, clock, processes, daemon, stableId, candidatePid } = startCandidate()
    fs.mkdirSync(path.join(root, 'handshake'), { recursive: true })
    fs.writeFileSync(
      path.join(root, 'handshake', `${CANDIDATE_SLOT}.json`),
      '{这不是合法 JSON',
      'utf8'
    )
    clock.advance(501)
    daemon.tick()
    const state = daemon.kernelState
    expect(state.current).toBe(stableId)
    expect(state.slots[CANDIDATE_SLOT]?.consecutiveFailures).toBe(1)
    expect(processes.pidAlive(candidatePid)).toBe(false)
    expect(daemon.runtimeState.running?.slotId).toBe(stableId)
  })

  it('观察期心跳超时后回退稳定槽', () => {
    const { root, clock, processes, daemon, stableId, candidatePid } = startCandidate()
    writeHandshake(root, {
      slot: CANDIDATE_SLOT,
      pid: candidatePid,
      version: '1.1.0',
      at: clock.now()
    })
    daemon.tick()
    expect(daemon.kernelState.slots[CANDIDATE_SLOT]?.status).toBe('observing')
    // 不更新握手心跳，推进超过 heartbeatStaleMs（同时观察期也已结束）。
    clock.advance(1001)
    daemon.tick()
    const state = daemon.kernelState
    expect(state.current).toBe(stableId)
    expect(state.slots[CANDIDATE_SLOT]?.consecutiveFailures).toBe(1)
    expect(state.slots[CANDIDATE_SLOT]?.failureReason).toContain('心跳超时')
    expect(processes.pidAlive(candidatePid)).toBe(false)
    expect(daemon.runtimeState.running?.slotId).toBe(stableId)
  })

  it('用户主动停止不被自动拉起，收到 start 请求后恢复', () => {
    const root = makeRoot()
    const clock = createClock()
    const processes = new FakeProcesses()
    const app = externalApp(root)
    const daemon = makeDaemon(root, processes, clock, app, '1.0.0')
    daemon.init()
    const stableId = daemon.kernelState.current
    const pid = daemon.runtimeState.running?.pid
    if (!stableId || !pid) throw new Error('稳定进程未启动')
    writeHandshake(root, {
      slot: stableId,
      pid,
      version: '1.0.0',
      at: clock.now(),
      phase: 'stopping',
      verdict: 'pending',
      stopReason: 'user'
    })
    daemon.tick()
    expect(daemon.runtimeState.userStopped).toBe(true)
    expect(processes.spawns.length).toBe(1)

    processes.exit(pid)
    daemon.tick()
    expect(daemon.runtimeState.running).toBeUndefined()
    expect(processes.spawns.length).toBe(1)

    clock.advance(10_000)
    daemon.tick()
    expect(processes.spawns.length).toBe(1)
    expect(daemon.runtimeState.userStopped).toBe(true)

    writeRequest(root, { id: 'start-1', action: 'start', now: clock.now() })
    daemon.tick()
    expect(daemon.runtimeState.userStopped).toBe(false)
    expect(daemon.runtimeState.running?.slotId).toBe(stableId)
    expect(processes.spawns.length).toBe(2)
    expect(readDone(root, 'start-1').result.outcome).toBe('accepted')
  })

  it('机器重启（bootTime 变化）后清除上一启动周期的用户停止标记', () => {
    const root = makeRoot()
    const clock = createClock()
    const app = externalApp(root)
    const first = new FakeProcesses()
    const firstDaemon = makeDaemon(root, first, clock, app, '1.0.0', { bootTime: () => 100_000 })
    firstDaemon.init()
    const stableId = firstDaemon.kernelState.current
    const pid = firstDaemon.runtimeState.running?.pid
    if (!stableId || !pid) throw new Error('稳定进程未启动')
    writeHandshake(root, {
      slot: stableId,
      pid,
      version: '1.0.0',
      at: clock.now(),
      phase: 'stopping',
      verdict: 'pending',
      stopReason: 'user'
    })
    firstDaemon.tick()
    expect(firstDaemon.runtimeState.userStopped).toBe(true)

    const second = new FakeProcesses()
    const secondDaemon = makeDaemon(root, second, clock, app, '1.0.0', {
      bootTime: () => 9_000_000
    })
    secondDaemon.init()
    expect(secondDaemon.runtimeState.userStopped).toBeFalsy()
    expect(secondDaemon.runtimeState.running?.slotId).toBe(stableId)
    expect(second.spawns.length).toBe(1)
  })
})

type FakeCommandState = {
  calls: Array<{ command: string; args: string[] }>
  codesignVerifyFail?: boolean
  teamIdentifier?: string
  adhoc?: boolean
  spctlCode?: number
  dmgSourceApp?: string
}

function createFakeRunner(state: FakeCommandState): CommandRunner {
  return async (command, args): Promise<CommandResult> => {
    state.calls.push({ command, args })
    if (command === '/usr/libexec/PlistBuddy') {
      const key = (args[1] ?? '').replace(/^Print :/, '')
      const plist = args[2] ?? ''
      const text = fs.readFileSync(plist, 'utf8')
      const match = new RegExp(`<key>${key}</key>\\s*<string>([^<]*)</string>`).exec(text)
      return match
        ? { code: 0, stdout: `${match[1]}\n`, stderr: '' }
        : { code: 1, stdout: '', stderr: `missing ${key}` }
    }
    if (command === 'codesign') {
      if (args[0] === '--verify') {
        return state.codesignVerifyFail
          ? { code: 1, stdout: '', stderr: 'invalid signature' }
          : { code: 0, stdout: '', stderr: '' }
      }
      if (args[0] === '-dv') {
        const lines = [
          'Identifier=com.eccstartup.zhiliao',
          `TeamIdentifier=${state.teamIdentifier ?? 'not set'}`,
          ...(state.adhoc ? [] : ['Authority=Developer ID Application: Test (TEAM1234567)']),
          `Signature=${state.adhoc ? 'adhoc' : 'valid'}`
        ]
        return { code: 0, stdout: '', stderr: lines.join('\n') }
      }
    }
    if (command === 'spctl') {
      if (state.spctlCode && state.spctlCode !== 0) {
        return { code: state.spctlCode, stdout: '', stderr: 'rejected' }
      }
      return { code: 0, stdout: 'accepted\nsource=Developer ID', stderr: '' }
    }
    if (command === 'hdiutil') {
      if (args[0] === 'attach') {
        const index = args.indexOf('-mountpoint')
        const mountPoint = index >= 0 ? args[index + 1] : undefined
        if (!mountPoint) return { code: 1, stdout: '', stderr: 'no mountpoint' }
        fs.mkdirSync(mountPoint, { recursive: true })
        if (state.dmgSourceApp) {
          fs.cpSync(state.dmgSourceApp, path.join(mountPoint, APP_BUNDLE_NAME), { recursive: true })
        }
        return { code: 0, stdout: `/dev/disk9s1\tApple_HFS\t${mountPoint}`, stderr: '' }
      }
      if (args[0] === 'detach') {
        if (args[1]) fs.rmSync(args[1], { recursive: true, force: true })
        return { code: 0, stdout: '', stderr: '' }
      }
    }
    if (command === 'ditto') {
      fs.mkdirSync(path.dirname(args[1] ?? ''), { recursive: true })
      fs.cpSync(args[0] ?? '', args[1] ?? '', { recursive: true })
      return { code: 0, stdout: '', stderr: '' }
    }
    return { code: 127, stdout: '', stderr: `unexpected command: ${command} ${args.join(' ')}` }
  }
}

function successState(): FakeCommandState {
  return {
    calls: [],
    teamIdentifier: 'TEAM1234567',
    adhoc: false
  }
}

describe('VersionSlotInstaller', () => {
  it('已解包 .app：复制到版本槽，校验版本 / 签名 / TeamIdentifier / spctl，并写 receipts.json', async () => {
    const root = makeRoot()
    const fixture = writeAppBundle(path.join(root, 'source', APP_BUNDLE_NAME), '1.1.0')
    const state = successState()
    const installer = new VersionSlotInstaller({
      root,
      runner: createFakeRunner(state),
      platform: 'darwin',
      requireTeamId: 'TEAM1234567'
    })
    const result = await installer.install({
      source: fixture,
      slotId: 'slot-app',
      version: '1.1.0',
      sourceType: 'app'
    })
    expect(result.ok).toBe(true)
    const installed = path.join(root, 'versions', 'slot-app', APP_BUNDLE_NAME)
    expect(result.path).toBe(installed)
    expect(fs.existsSync(path.join(installed, 'Contents', 'MacOS', '知了'))).toBe(true)
    expect(await installer.installedVersion('slot-app')).toBe('1.1.0')
    expect(result.receipt).toMatchObject({
      ok: true,
      slotId: 'slot-app',
      version: '1.1.0',
      versionVerified: true,
      bundleId: 'com.eccstartup.zhiliao'
    })
    expect(result.receipt.codesign).toMatchObject({
      ok: true,
      teamIdentifier: 'TEAM1234567',
      adhoc: false
    })
    expect(result.receipt.spctl).toMatchObject({ ok: true, skipped: false, enforced: false })
    const receipts = readReceipts(root)
    expect(receipts).toHaveLength(1)
    expect(receipts[0]?.ok).toBe(true)
    expect(readJson<{ receipts: unknown[] }>(path.join(root, 'receipts.json')).receipts).toHaveLength(1)
    expect(state.calls.some((call) => call.command === 'codesign' && call.args[0] === '--verify')).toBe(true)
    expect(state.calls.some((call) => call.command === 'spctl')).toBe(true)
  })

  it('DMG：sha256 校验通过后 hdiutil attach/detach、ditto 复制，并记录摘要与签名身份', async () => {
    const root = makeRoot()
    const fixture = writeAppBundle(path.join(root, 'source', APP_BUNDLE_NAME), '1.1.0')
    const dmg = path.join(root, 'zhiliao-1.1.0-arm64.dmg')
    fs.writeFileSync(dmg, crypto.randomBytes(4096))
    const digest = await sha256File(dmg)
    const state: FakeCommandState = {
      calls: [],
      teamIdentifier: 'TEAM1234567',
      adhoc: false,
      dmgSourceApp: fixture
    }
    const installer = new VersionSlotInstaller({
      root,
      runner: createFakeRunner(state),
      platform: 'darwin',
      requireTeamId: 'TEAM1234567'
    })
    const result = await installer.install({
      source: dmg,
      slotId: 'slot-dmg',
      version: '1.1.0',
      sha256: `sha256:${digest}`,
      sourceType: 'dmg'
    })
    expect(result.ok).toBe(true)
    expect(result.receipt).toMatchObject({
      digestVerified: true,
      sourceSha256: digest,
      expectedSha256: digest,
      versionVerified: true
    })
    expect(result.receipt.codesign?.teamIdentifier).toBe('TEAM1234567')
    const attach = state.calls.find((call) => call.command === 'hdiutil' && call.args[0] === 'attach')
    expect(attach?.args).toEqual(
      expect.arrayContaining(['-nobrowse', '-readonly', dmg])
    )
    expect(state.calls.some((call) => call.command === 'hdiutil' && call.args[0] === 'detach')).toBe(true)
    expect(fs.existsSync(path.join(root, 'versions', 'slot-dmg', APP_BUNDLE_NAME, 'Contents', 'Info.plist'))).toBe(true)
    expect(fs.readdirSync(path.join(root, 'versions')).filter((name) => name.startsWith('.staging'))).toEqual([])
  })

  it('sha256 不匹配时在挂载前拒绝，并留下失败 receipt', async () => {
    const root = makeRoot()
    const dmg = path.join(root, 'zhiliao-1.1.0-arm64.dmg')
    fs.writeFileSync(dmg, crypto.randomBytes(4096))
    const state: FakeCommandState = { calls: [] }
    const installer = new VersionSlotInstaller({
      root,
      runner: createFakeRunner(state),
      platform: 'darwin',
      spctlPolicy: 'skip'
    })
    const result = await installer.install({
      source: dmg,
      slotId: 'slot-bad-digest',
      version: '1.1.0',
      sha256: '0'.repeat(64),
      sourceType: 'dmg'
    })
    expect(result.ok).toBe(false)
    expect(result.error).toContain('sha256 不匹配')
    expect(state.calls.some((call) => call.command === 'hdiutil')).toBe(false)
    expect(fs.existsSync(path.join(root, 'versions', 'slot-bad-digest'))).toBe(false)
    expect(readReceipts(root)[0]).toMatchObject({ ok: false, digestVerified: false, slotId: 'slot-bad-digest' })
  })

  it('Info.plist 版本与预期不一致时拒绝，不留下版本槽', async () => {
    const root = makeRoot()
    const fixture = writeAppBundle(path.join(root, 'source', APP_BUNDLE_NAME), '1.1.0')
    const state = successState()
    const installer = new VersionSlotInstaller({
      root,
      runner: createFakeRunner(state),
      platform: 'darwin',
      spctlPolicy: 'skip'
    })
    const result = await installer.install({
      source: fixture,
      slotId: 'slot-bad-version',
      version: '9.9.9',
      sourceType: 'app'
    })
    expect(result.ok).toBe(false)
    expect(result.error).toContain('版本不匹配')
    expect(fs.existsSync(path.join(root, 'versions', 'slot-bad-version'))).toBe(false)
    expect(fs.readdirSync(path.join(root, 'versions'))).toEqual([])
    expect(readReceipts(root)[0]?.ok).toBe(false)
  })

  it('codesign 校验失败时拒绝安装，不执行 spctl', async () => {
    const root = makeRoot()
    const fixture = writeAppBundle(path.join(root, 'source', APP_BUNDLE_NAME), '1.1.0')
    const state: FakeCommandState = {
      calls: [],
      codesignVerifyFail: true,
      teamIdentifier: 'TEAM1234567'
    }
    const installer = new VersionSlotInstaller({
      root,
      runner: createFakeRunner(state),
      platform: 'darwin'
    })
    const result = await installer.install({
      source: fixture,
      slotId: 'slot-unsigned',
      version: '1.1.0',
      sourceType: 'app'
    })
    expect(result.ok).toBe(false)
    expect(result.error).toContain('代码签名校验失败')
    expect(state.calls.some((call) => call.command === 'spctl')).toBe(false)
    expect(fs.existsSync(path.join(root, 'versions', 'slot-unsigned'))).toBe(false)
  })

  it('spctl 默认只警告并记录；skip 跳过且记录原因；require 时失败', async () => {
    // warn
    const warnRoot = makeRoot()
    const warnFixture = writeAppBundle(path.join(warnRoot, 'source', APP_BUNDLE_NAME), '1.1.0')
    const warnState: FakeCommandState = {
      calls: [],
      teamIdentifier: 'TEAM1234567',
      spctlCode: 3
    }
    const warnInstaller = new VersionSlotInstaller({
      root: warnRoot,
      runner: createFakeRunner(warnState),
      platform: 'darwin'
    })
    const warned = await warnInstaller.install({
      source: warnFixture,
      slotId: 'slot-warn',
      version: '1.1.0',
      sourceType: 'app'
    })
    expect(warned.ok).toBe(true)
    expect(warned.receipt.spctl).toMatchObject({ ok: false, skipped: false, enforced: false })

    // skip
    const skipRoot = makeRoot()
    const skipFixture = writeAppBundle(path.join(skipRoot, 'source', APP_BUNDLE_NAME), '1.1.0')
    const skipState: FakeCommandState = { calls: [], teamIdentifier: 'TEAM1234567', spctlCode: 3 }
    const skipInstaller = new VersionSlotInstaller({
      root: skipRoot,
      runner: createFakeRunner(skipState),
      platform: 'darwin',
      spctlPolicy: 'skip'
    })
    const skipped = await skipInstaller.install({
      source: skipFixture,
      slotId: 'slot-skip',
      version: '1.1.0',
      sourceType: 'app'
    })
    expect(skipped.ok).toBe(true)
    expect(skipped.receipt.spctl).toMatchObject({ skipped: true, enforced: false })
    expect(skipped.receipt.spctl?.detail).toContain('跳过 spctl')
    expect(skipState.calls.some((call) => call.command === 'spctl')).toBe(false)

    // require
    const requireRoot = makeRoot()
    const requireFixture = writeAppBundle(path.join(requireRoot, 'source', APP_BUNDLE_NAME), '1.1.0')
    const requireState: FakeCommandState = {
      calls: [],
      teamIdentifier: 'TEAM1234567',
      spctlCode: 3
    }
    const requireInstaller = new VersionSlotInstaller({
      root: requireRoot,
      runner: createFakeRunner(requireState),
      platform: 'darwin',
      spctlPolicy: 'require'
    })
    const required = await requireInstaller.install({
      source: requireFixture,
      slotId: 'slot-require',
      version: '1.1.0',
      sourceType: 'app'
    })
    expect(required.ok).toBe(false)
    expect(required.error).toContain('spctl 评估未通过')
    expect(fs.existsSync(path.join(requireRoot, 'versions', 'slot-require'))).toBe(false)
  })

  it('要求 TeamIdentifier 时拒绝 ad-hoc / 自签名应用', async () => {
    const root = makeRoot()
    const fixture = writeAppBundle(path.join(root, 'source', APP_BUNDLE_NAME), '1.1.0')
    const state: FakeCommandState = {
      calls: [],
      teamIdentifier: 'not set',
      adhoc: true
    }
    const installer = new VersionSlotInstaller({
      root,
      runner: createFakeRunner(state),
      platform: 'darwin',
      requireTeamId: 'TEAM1234567',
      spctlPolicy: 'skip'
    })
    const result = await installer.install({
      source: fixture,
      slotId: 'slot-adhoc',
      version: '1.1.0',
      sourceType: 'app'
    })
    expect(result.ok).toBe(false)
    expect(result.error).toContain('没有 Developer ID TeamIdentifier')
    expect(fs.existsSync(path.join(root, 'versions', 'slot-adhoc'))).toBe(false)
  })
})

describe('独立更新器', () => {
  it('HTTPS URL：流式下载、sha256 校验、安装到版本槽；拒绝 http 地址', async () => {
    const root = makeRoot()
    const fixture = writeAppBundle(path.join(root, 'source', APP_BUNDLE_NAME), '1.3.0')
    const bytes = crypto.randomBytes(4096)
    const digest = crypto.createHash('sha256').update(bytes).digest('hex')
    const fetchImpl = (async () =>
      new Response(new Uint8Array(bytes), {
        status: 200,
        headers: { 'content-length': String(bytes.length) }
      })) as unknown as typeof fetch
    const state: FakeCommandState = {
      calls: [],
      teamIdentifier: 'TEAM1234567',
      adhoc: false,
      dmgSourceApp: fixture
    }
    const result = await runUpdater({
      root,
      source: { url: 'https://example.com/zhiliao-1.3.0-arm64.dmg' },
      version: '1.3.0',
      sha256: `sha256:${digest}`,
      runner: createFakeRunner(state),
      fetchImpl,
      waitMs: 0,
      logger: () => undefined
    })
    expect(result.ok).toBe(true)
    expect(result.outcome).toBe('queued')
    const downloaded = path.join(root, 'downloads', 'zhiliao-1.3.0-arm64.dmg')
    expect(fs.existsSync(downloaded)).toBe(true)
    expect(await sha256File(downloaded)).toBe(digest)
    expect(
      fs.existsSync(
        path.join(root, 'versions', result.slotId ?? '', APP_BUNDLE_NAME, 'Contents', 'Info.plist')
      )
    ).toBe(true)

    const rejected = await runUpdater({
      root,
      source: { url: 'http://example.com/zhiliao-1.3.0-arm64.dmg' },
      version: '1.3.0',
      sha256: digest,
      runner: createFakeRunner({ calls: [] }),
      fetchImpl,
      waitMs: 0,
      logger: () => undefined
    })
    expect(rejected.ok).toBe(false)
    expect(rejected.error).toContain('HTTPS')
  })

  it('本地 .app 安装到版本槽并写入监督者候选请求', async () => {
    const root = makeRoot()
    const fixture = writeAppBundle(path.join(root, 'source', APP_BUNDLE_NAME), '1.2.0')
    const state = successState()
    const result = await runUpdater({
      root,
      source: { app: fixture },
      version: '1.2.0',
      runner: createFakeRunner(state),
      waitMs: 0,
      pollMs: 1,
      logger: () => undefined
    })
    expect(result.ok).toBe(true)
    expect(result.outcome).toBe('queued')
    expect(result.supervisorNotified).toBe(false)
    expect(result.slotId).toBeTruthy()
    expect(result.requestFile && fs.existsSync(result.requestFile)).toBe(true)
    const installed = path.join(root, 'versions', result.slotId ?? '', APP_BUNDLE_NAME, 'Contents', 'Info.plist')
    expect(fs.existsSync(installed)).toBe(true)
    expect(fs.readFileSync(installed, 'utf8')).toContain('<string>1.2.0</string>')
    const request = readJson<{
      action: string
      slotId: string
      version: string
      path: string
    }>(result.requestFile ?? '')
    expect(request).toMatchObject({
      action: 'activate-candidate',
      slotId: result.slotId,
      version: '1.2.0',
      path: path.join(root, 'versions', result.slotId ?? '', APP_BUNDLE_NAME)
    })
    expect(readReceipts(root)[0]?.ok).toBe(true)
  })

  it('sha256 校验清单解析与 DMG 缺少摘要时拒绝', async () => {
    const root = makeRoot()
    const sums = path.join(root, 'SHA256SUMS')
    const digestA = 'a'.repeat(64)
    const digestB = 'b'.repeat(64)
    fs.writeFileSync(
      sums,
      `${digestA}  zhiliao-1.0.0-arm64.dmg\n${digestB} *zhiliao-1.1.0-arm64.dmg\n`,
      'utf8'
    )
    expect(parseChecksumFile(sums)).toEqual([
      { digest: digestA, name: 'zhiliao-1.0.0-arm64.dmg' },
      { digest: digestB, name: 'zhiliao-1.1.0-arm64.dmg' }
    ])
    expect(digestFromChecksumFile(sums, '/tmp/zhiliao-1.1.0-arm64.dmg')).toBe(digestB)
    expect(digestFromChecksumFile(sums, 'zhiliao-9.9.9-arm64.dmg')).toBeUndefined()

    const dmg = path.join(root, 'zhiliao-1.1.0-arm64.dmg')
    fs.writeFileSync(dmg, 'fake dmg')
    const result = await runUpdater({
      root,
      source: { dmg },
      version: '1.1.0',
      runner: createFakeRunner({ calls: [] }),
      waitMs: 0
    })
    expect(result.ok).toBe(false)
    expect(result.error).toContain('sha256')
  })
})

describe('应用侧 supervisor-bridge', () => {
  const selfCheck: StartupSelfCheckResult = {
    verdict: 'degraded',
    layers: {
      process: { ok: true },
      self: { ok: true },
      runtime: { ok: true },
      capabilities: { critical: { ok: true } }
    },
    rollbackRecommended: false,
    versionFailures: [],
    externalFailures: ['模型服务暂时不可用'],
    degradedReasons: ['模型服务暂时不可用'],
    detail: '可继续运行，但处于降级：模型服务暂时不可用'
  }

  it('写 starting → degraded 握手（外部故障不建议回退），stop 写 stopping 与原因', async () => {
    const root = makeRoot()
    const slot = 'slot-bridge'
    const env = {
      ...process.env,
      [SLOT_ENV]: slot,
      ZHILIAO_SUPERVISOR_ROOT: root
    }
    const bridge = startSupervisorBridge({
      root,
      env,
      selfCheck: () => selfCheck,
      registerAppEvents: false,
      heartbeatMs: 100000,
      clock: () => 12_345_678
    })
    expect(bridge.active).toBe(true)
    const file = path.join(root, 'handshake', `${slot}.json`)
    const starting = readJson<{ phase: string; heartbeat: number }>(file)
    expect(starting.phase).toBe('starting')
    expect(starting.heartbeat).toBe(12_345_678)

    await bridge.ready
    const finalHandshake = readJson<{
      phase: string
      verdict: string
      rollbackRecommended: boolean
      externalFailures: string[]
      versionFailures: string[]
      pid: number
      slot: string
      version: string
    }>(file)
    expect(finalHandshake).toMatchObject({
      phase: 'degraded',
      verdict: 'degraded',
      rollbackRecommended: false,
      externalFailures: ['模型服务暂时不可用'],
      versionFailures: [],
      pid: process.pid,
      slot
    })
    expect(finalHandshake.version).toBeTruthy()

    bridge.stop('update')
    const stopping = readJson<{ phase: string; stopReason: string }>(file)
    expect(stopping.phase).toBe('stopping')
    expect(stopping.stopReason).toBe('update')
  })

  it('无 ZHILIAO_VERSION_SLOT 时安全 no-op', () => {
    const bridge = startSupervisorBridge({
      env: {},
      selfCheck: () => selfCheck,
      registerAppEvents: false
    })
    expect(bridge.active).toBe(false)
    expect(bridge.slot).toBeUndefined()
    expect(() => bridge.stop('user')).not.toThrow()
    expect(bridge.handshake()).toBeUndefined()
  })

  it('supervisorInfo 读取当前 / 稳定槽；未安装时返回 undefined 且 supervisorStatus installed=false', () => {
    const root = makeRoot()
    const clock = createClock()
    const processes = new FakeProcesses()
    const app = externalApp(root)
    const daemon = makeDaemon(root, processes, clock, app, '1.0.0')
    daemon.init()
    setEnv('ZHILIAO_SUPERVISOR_ROOT', root)
    const info = supervisorInfo()
    expect(info?.installed).toBe(true)
    expect(info?.current?.version).toBe('1.0.0')
    expect(info?.stable?.version).toBe('1.0.0')
    expect(info?.running?.slotId).toBe(daemon.kernelState.current)
    expect(supervisorStatus().installed).toBe(true)

    setEnv('ZHILIAO_SUPERVISOR_ROOT', makeRoot())
    expect(supervisorInfo()).toBeUndefined()
    expect(supervisorStatus()).toMatchObject({ installed: false, quarantined: [] })
  })
  it('parses an isolated app userData directory for supervisor-managed test runs', () => {
    const parsed = parseSupervisorArgs(['--root', '/tmp/zh-root', '--app-user-data-dir', '/tmp/zh-user-data'])
    expect('error' in parsed).toBe(false)
    if ('error' in parsed) return
    expect(parsed.appUserDataDir).toBe('/tmp/zh-user-data')
  })

})
