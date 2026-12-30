/**
 * 桌面启动自检：进程、自我、运行与能力分层报告。
 * 自我层读取每个身份的连续自我格式；外部存储问题只降级，
 * 损坏 / 无法迁移的自我状态会要求人工处理而不是静默覆盖。
 */

import fs from 'node:fs'
import path from 'node:path'
import { app } from 'electron'
import {
  runStartupSelfCheck,
  type LayerCheck,
  type StartupSelfCheckResult
} from '../../../vendor/zhiliao-core/src/self/index'
import { listAgents } from '../agents/identity-registry'
import { dataPath } from '../store'
import { desktopSelfStore } from './desktop-self'

export function runDesktopStartupSelfCheck(): StartupSelfCheckResult {
  const selfFailures: NonNullable<LayerCheck['failures']> = []
  let selfOk = true
  for (const agent of listAgents()) {
    try {
      const store = desktopSelfStore(agent.id)
      if (!store.exists()) continue
      const read = store.read()
      if (!read.ok) {
        selfOk = false
        selfFailures.push({
          message: `${agent.name} 的连续自我状态不可读：${read.message}`,
          cause: read.code === 'newer-format' || read.code === 'invalid' ? 'version' : 'unknown'
        })
      }
    } catch (err) {
      selfOk = false
      selfFailures.push({
        message: `${agent.name} 的连续自我检查失败：${err instanceof Error ? err.message : String(err)}`,
        cause: 'unknown'
      })
    }
  }
  let runtimeOk = true
  let runtimeDetail = '持久化位置可写，调度已准备接收事件'
  try {
    const probeDir = dataPath('kernel-service')
    fs.mkdirSync(probeDir, { recursive: true, mode: 0o700 })
    const probe = path.join(probeDir, `.write-probe-${process.pid}`)
    fs.writeFileSync(probe, 'ok', { mode: 0o600 })
    fs.unlinkSync(probe)
  } catch (err) {
    runtimeOk = false
    runtimeDetail = `持久化位置不可写：${err instanceof Error ? err.message : String(err)}`
  }
  const healthy: LayerCheck = { ok: true }
  const runtime: LayerCheck = runtimeOk
    ? { ok: true, detail: runtimeDetail }
    : {
        ok: false,
        detail: runtimeDetail,
        // 磁盘满 / 权限等属于外部环境问题，不应仅因此回退软件版本。
        failures: [{ message: runtimeDetail, cause: 'external' }]
      }
  const self: LayerCheck = selfOk
    ? { ok: true, detail: '身份与连续自我状态可读' }
    : { ok: false, failures: selfFailures }
  return runStartupSelfCheck({
    process: { ok: true, detail: `Electron 主进程运行中（知了 ${app.getVersion()}）` },
    self,
    runtime,
    capabilities: {
      critical: healthy,
      optional: { ok: true, detail: '桌面能力在任务开始时按真实能力计划检查' }
    }
  })
}
