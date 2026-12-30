import { useCallback, useEffect, useState } from 'react'
import type { Settings } from '../../../../shared/types'
import type {
  EvolutionCandidateDetail,
  EvolutionCandidateSummary
} from '../../../../shared/api'
import type { KernelStatusView } from '../../../../shared/kernel'
import { Num, Toggle } from './controls'

interface EvolutionProps {
  settings: Settings
  patch: (p: Partial<Settings>) => Promise<void> | void
  onNote: (text: string) => void
}

/**
 * 自主演化设置：空闲时由知了自己评估是否需要反思。
 * 自动执行代码类演化默认关闭；开启也必须经过受信任仓库 + 独立工作树的就绪检查。
 */
export function EvolutionSettings({ settings, patch, onNote }: EvolutionProps) {
  const evolution = settings.selfEvolution
  const [candidates, setCandidates] = useState<EvolutionCandidateSummary[]>([])
  const [detail, setDetail] = useState<EvolutionCandidateDetail | null>(null)
  const [busy, setBusy] = useState('')
  const [kernel, setKernel] = useState<KernelStatusView | null>(null)
  const [kernelBusy, setKernelBusy] = useState('')
  const [reflectBusy, setReflectBusy] = useState(false)
  const setEvolution = (patchValue: Partial<Settings['selfEvolution']>): void => {
    void patch({ selfEvolution: { ...evolution, ...patchValue } })
  }
  const refreshCandidates = useCallback(() => {
    void window.zhiliao
      .evolutionCandidates()
      .then((snapshot) => setCandidates(snapshot.candidates))
      .catch(() => undefined)
  }, [])
  const refreshKernel = useCallback(() => {
    void window.zhiliao
      .kernelStatus()
      .then((status) => setKernel(status))
      .catch(() => undefined)
  }, [])
  useEffect(() => {
    refreshCandidates()
    refreshKernel()
    return window.zhiliao.onEvent((evt) => {
      if (evt.type === 'agent:done') {
        refreshCandidates()
        refreshKernel()
      }
    })
  }, [refreshCandidates, refreshKernel])
  const review = async (candidate: EvolutionCandidateSummary): Promise<void> => {
    try {
      const result = await window.zhiliao.evolutionCandidateDetail(
        candidate.agentId,
        candidate.evolutionId
      )
      if ('ok' in result && result.ok === false) {
        onNote(result.error)
        return
      }
      setDetail(result as EvolutionCandidateDetail)
    } catch (err) {
      onNote(err instanceof Error ? err.message : String(err))
    }
  }
  const merge = async (candidate: EvolutionCandidateSummary): Promise<void> => {
    if (busy) return
    if (
      !window.confirm(
        `把候选「${candidate.title}」合并到主工作区？合并前请确认主工作区没有未提交改动；不会推送或发布。`
      )
    ) {
      return
    }
    setBusy(candidate.evolutionId)
    try {
      const result = await window.zhiliao.evolutionMerge(candidate.agentId, candidate.evolutionId)
      onNote(
        result.ok
          ? result.merged
            ? `已合并候选${result.mergeCommit ? `：${result.mergeCommit.slice(0, 12)}` : ''}`
            : '候选已合并'
          : result.error ?? '合并失败'
      )
      refreshCandidates()
      if (result.ok) setDetail(null)
    } finally {
      setBusy('')
    }
  }
  const abandon = async (candidate: EvolutionCandidateSummary): Promise<void> => {
    if (busy) return
    if (
      !window.confirm(
        `放弃候选「${candidate.title}」？宿主创建的独立工作树和分支会被清理，已合并的候选不能从这里放弃。`
      )
    ) {
      return
    }
    setBusy(candidate.evolutionId)
    try {
      const result = await window.zhiliao.evolutionAbandon(
        candidate.agentId,
        candidate.evolutionId
      )
      onNote(result.ok ? '已放弃候选' : result.error ?? '放弃失败')
      refreshCandidates()
      if (result.ok) setDetail(null)
    } finally {
      setBusy('')
    }
  }
  const selfUpdate = async (candidate: EvolutionCandidateSummary): Promise<void> => {
    if (busy) return
    const security = candidate.protectedFiles.length > 0
    const message = security
      ? `候选修改了签名 / 构建 / 权限边界文件：\n${candidate.protectedFiles.join('\n')}\n\n这些改动通常需要人工审查。仍要用自签名构建并交给独立更新器吗？`
      : `合并候选「${candidate.title}」，提升版本号，运行类型检查与自签名构建，并交给独立更新器安装？构建可能弹出项目钥匙串密码框。`
    if (!window.confirm(message)) return
    setBusy(candidate.evolutionId)
    try {
      const result = await window.zhiliao.evolutionSelfUpdate(
        candidate.agentId,
        candidate.evolutionId,
        security ? { approveProtected: true } : undefined
      )
      onNote(
        result.ok
          ? `已构建 v${result.version ?? ''} 并交给独立更新器${result.restarting ? '，知了即将退出以完成更新' : ''}`
          : `自我更新停在 ${result.stage ?? '未知阶段'}：${result.reason ?? '未知原因'}${
              result.dmgPath ? `（安装包：${result.dmgPath}）` : ''
            }`
      )
      refreshCandidates()
    } finally {
      setBusy('')
    }
  }
  const clampInt = (value: number, min: number, max: number, fallback: number): number => {
    if (!Number.isFinite(value)) return fallback
    return Math.min(max, Math.max(min, Math.round(value)))
  }
  const kernelBuild = async (): Promise<void> => {
    if (kernelBusy) return
    setKernelBusy('build')
    try {
      const result = await window.zhiliao.kernelBuild()
      onNote(
        result.ok
          ? `内核 ${result.kernelVersion ?? ''} 构建、测试与签名通过${result.slotId ? `（版本槽 ${result.slotId}）` : ''}`
          : `内核构建停在 ${result.stage}：${result.reason ?? '未知原因'}`
      )
      refreshKernel()
    } catch (err) {
      onNote(err instanceof Error ? err.message : String(err))
    } finally {
      setKernelBusy('')
    }
  }
  const kernelActivate = async (slotId?: string): Promise<void> => {
    if (kernelBusy) return
    if (
      !window.confirm(
        '登记这个内核版本槽为候选并重启应用？新版本通过启动自检后进入观察期，失败会自动回滚上一稳定版本；不覆盖当前运行版本。'
      )
    ) {
      return
    }
    setKernelBusy('activate')
    try {
      const result = await window.zhiliao.kernelActivate(slotId)
      onNote(result.ok ? result.message ?? '已登记候选，即将重启' : result.reason ?? '激活失败')
      refreshKernel()
    } catch (err) {
      onNote(err instanceof Error ? err.message : String(err))
    } finally {
      setKernelBusy('')
    }
  }
  const kernelRollback = async (): Promise<void> => {
    if (kernelBusy) return
    if (!window.confirm('回滚正在试用的内核候选并重启到上一稳定版本？')) return
    setKernelBusy('rollback')
    try {
      const result = await window.zhiliao.kernelRollback()
      onNote(result.ok ? result.message ?? '已回滚' : result.reason ?? '回滚失败')
      refreshKernel()
    } catch (err) {
      onNote(err instanceof Error ? err.message : String(err))
    } finally {
      setKernelBusy('')
    }
  }
  const reflectNow = async (): Promise<void> => {
    if (reflectBusy) return
    setReflectBusy(true)
    try {
      const result = await window.zhiliao.reflectNow()
      onNote(
        result.ok
          ? `已立即反思一次（模型调用 ${result.modelCalls ?? 0} 次）`
          : `未执行反思：${result.reason ?? '未知原因'}`
      )
      refreshCandidates()
    } catch (err) {
      onNote(err instanceof Error ? err.message : String(err))
    } finally {
      setReflectBusy(false)
    }
  }
  const kernelRestart = async (): Promise<void> => {
    if (kernelBusy) return
    if (!window.confirm('重启知了？')) return
    setKernelBusy('restart')
    try {
      const result = await window.zhiliao.kernelRestart()
      onNote(result.message ?? '正在重启')
    } catch (err) {
      onNote(err instanceof Error ? err.message : String(err))
    } finally {
      setKernelBusy('')
    }
  }

  return (
    <>
      <section className="sec">
        <h2>自主演化</h2>
        <p className="row-desc">
          空闲时由知了自己评估是否需要反思；不改变也是正常结果。反思只依据宿主提供的真实事实，
          不会把外部服务失败记成自我失败；所有改变仍受权限、预算与确认流程约束。
        </p>
        <div className="row">
          <div className="row-main">
            <div className="row-label">启用空闲自动反思</div>
            <div className="row-desc">
              没有运行 / 等待 / 排队的任务，且空闲超过设定时长后，由模型做一次有边界的反思；
              产出意图、演化目标或自我认识记录，并受每日模型调用上限约束。
            </div>
          </div>
          <Toggle
            value={evolution.enabled}
            onChange={(value) => setEvolution({ enabled: value })}
            label="启用空闲自动反思"
          />
        </div>
        <div className="row">
          <div className="row-main">
            <div className="row-label">空闲阈值（分钟）</div>
            <div className="row-desc">
              距最近一次真实用户活动 / 任务完成超过该时长，且没有前台任务时才会反思。
            </div>
          </div>
          <Num
            value={evolution.idleMinutes}
            min={1}
            max={1440}
            label="空闲阈值（分钟）"
            onChange={(value) => setEvolution({ idleMinutes: clampInt(value, 1, 1440, 30) })}
          />
        </div>
        <div className="row">
          <div className="row-main">
            <div className="row-label">最短间隔（分钟）</div>
            <div className="row-desc">
              两次反思尝试之间的最短间隔；模型失败也按此间隔重试，避免反复调用外部服务。
            </div>
          </div>
          <Num
            value={evolution.minIntervalMinutes}
            min={1}
            max={1440}
            label="最短间隔（分钟）"
            onChange={(value) =>
              setEvolution({ minIntervalMinutes: clampInt(value, 1, 1440, 60) })
            }
          />
        </div>
        <div className="row">
          <div className="row-main">
            <div className="row-label">每日模型调用上限</div>
            <div className="row-desc">
              按本地日期重置。用完后只保留触发事实，次日再评估；失败的模型调用也计入，避免无界重试。
            </div>
          </div>
          <Num
            value={evolution.maxReflectionsPerDay}
            min={1}
            max={48}
            label="每日模型调用上限"
            onChange={(value) =>
              setEvolution({ maxReflectionsPerDay: clampInt(value, 1, 48, 6) })
            }
          />
        </div>
        <div className="row">
          <div className="row-main">
            <div className="row-label">扩展获取每日模型调用上限</div>
            <div className="row-desc">
              单独约束第 4 层自生长的作者模型调用（不计入反思预算）；每次调用的 token / 费用记录在获取历史里，失败调用也计入。
            </div>
          </div>
          <Num
            value={evolution.acquisitionMaxCallsPerDay ?? 12}
            min={0}
            max={200}
            label="扩展获取每日模型调用上限"
            onChange={(value) =>
              setEvolution({ acquisitionMaxCallsPerDay: clampInt(value, 0, 200, 12) })
            }
          />
        </div>
        <div className="row">
          <div className="row-main">
            <div className="row-label">扩展获取每日 token 上限</div>
            <div className="row-desc">按作者模型返回的 prompt + completion token 累计；达到上限后拒绝新的获取调用。</div>
          </div>
          <Num
            value={evolution.acquisitionMaxTokensPerDay ?? 500000}
            min={0}
            max={100000000}
            label="扩展获取每日 token 上限"
            onChange={(value) =>
              setEvolution({ acquisitionMaxTokensPerDay: clampInt(value, 0, 100000000, 500000) })
            }
          />
        </div>
        <div className="row">
          <div className="row-main">
            <div className="row-label">扩展获取每日费用上限（美元）</div>
            <div className="row-desc">按模型定价估算的累计费用；未知定价时费用为 0，仍受调用次数与 token 上限约束。</div>
          </div>
          <Num
            value={evolution.acquisitionMaxCostUsdPerDay ?? 2}
            min={0}
            max={1000}
            label="扩展获取每日费用上限（美元）"
            onChange={(value) => setEvolution({ acquisitionMaxCostUsdPerDay: value })}
          />
        </div>
        <div className="row">
          <div className="row-main">
            <div className="row-label">自动执行代码类演化</div>
            <div className="row-desc">
              默认关闭。开启后，第 4 层（编写可执行扩展）会直接走自生长闭环：模型写候选、
              隔离验证、安装，并在预授权范围内启用；新增权限或凭据会停下来等你决定。
              第 5–6 层（修改内核 / 应用源码）优先在受信任仓库的独立工作树里执行，不直接改当前工作区；
              没有配置源码仓库时改用应用自带的受管内核源码副本，由应用自身的离线工具链编译、
              测试、签名，不会把身份工作区当源码目录。技能 / 记忆类只记录目标，不自动安装。
              另外，反思可以在这个开关开启后重启知了，或停用 / 卸载由知了自己生成的扩展与
              自己安装的能力包；不会替你重新启用任何东西，也不会处理你安装的扩展 / 能力包。
            </div>
          </div>
          <Toggle
            value={evolution.autoExecute}
            onChange={(value) => setEvolution({ autoExecute: value })}
            disabled={!evolution.enabled}
            label="自动执行代码类演化"
          />
        </div>
        <div className="row">
          <div className="row-main">
            <div className="row-label">允许知了完成自我更新</div>
            <div className="row-desc">
              默认关闭。开启后，第 5–6 层候选在任务验证通过并提交后会由宿主继续合并、
              提升版本号、运行类型检查与本地自签名构建，再交给独立更新器 / 版本监督者安装；
              内核候选使用应用自带的源码、Node 26 与 TypeScript 工具链本地编译 / 测试 / 签名，
              不要求源码仓库路径；默认只留下版本槽，开启本开关后才会登记候选并重启进入观察期，
              失败自动回滚。修改签名、构建、权限边界文件的候选不会自动应用，仍需人工审查。
            </div>
          </div>
          <Toggle
            value={evolution.autoUpdate}
            onChange={(value) => setEvolution({ autoUpdate: value })}
            disabled={!evolution.autoExecute}
            label="允许知了完成自我更新"
          />
        </div>
        <div className="row">
          <div className="row-main">
            <div className="row-label">立即反思一次</div>
            <div className="row-desc">
              不必等待空闲阈值。仍然遵守最短间隔、每日模型调用预算、运行中任务检查与模型配置；
              调用会计入同一份反思记录与计数，不绕过权限，也不会自动改动能力。
            </div>
          </div>
          <button
            className="btn btn--ghost btn--sm"
            disabled={reflectBusy}
            onClick={() => void reflectNow()}
          >
            {reflectBusy ? '反思中…' : '立即反思一次'}
          </button>
        </div>
      </section>
      <section className="sec">
        <h2>自我更新候选</h2>
        <div className="row-desc">
          第 5–6 层代码演化的验证候选：在这里查看差异与验证结果，再决定合并、放弃，
          或由宿主用本地固定自签名构建并交给独立更新器。候选不会自动推送到远端。
        </div>
        {candidates.length === 0 ? (
          <div className="row">
            <div className="row-main">
              <div className="row-desc">还没有待审查的代码演化候选。</div>
            </div>
          </div>
        ) : (
          candidates.slice(0, 12).map((candidate) => (
            <div className="row" key={`${candidate.agentId}:${candidate.evolutionId}`}>
              <div className="row-main">
                <div className="row-label">
                  {candidate.title} · 第 {candidate.rung} 层 ·{' '}
                  {candidate.merged ? '已合并' : candidate.status}
                  {candidate.selfRepo ? ' · 知了源码' : ''}
                </div>
                <div className="row-desc">
                  {[
                    `${candidate.files.length} 个文件，+${candidate.additions}/-${candidate.deletions}`,
                    candidate.commit.slice(0, 12),
                    ...(candidate.branch ? [candidate.branch] : []),
                    ...(candidate.verification ? [`验证：${candidate.verification}`] : []),
                    ...(candidate.mergeCommit
                      ? [`合并提交：${candidate.mergeCommit.slice(0, 12)}`]
                      : []),
                    ...(candidate.protectedFiles.length
                      ? [`安全边界文件（需人工确认）：${candidate.protectedFiles.join('、')}`]
                      : []),
                    ...(candidate.reason ? [candidate.reason] : [])
                  ]
                    .filter(Boolean)
                    .join(' · ')}
                </div>
              </div>
              <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                <button
                  className="btn btn--ghost btn--sm"
                  onClick={() => void review(candidate)}
                >
                  查看差异
                </button>
                <button
                  className="btn btn--ghost btn--sm"
                  disabled={Boolean(busy) || candidate.merged || !candidate.mergeable}
                  onClick={() => void merge(candidate)}
                >
                  合并
                </button>
                <button
                  className="btn btn--ghost btn--sm"
                  disabled={Boolean(busy) || candidate.merged}
                  onClick={() => void abandon(candidate)}
                >
                  放弃
                </button>
                <button
                  className="btn btn--ghost btn--sm"
                  disabled={Boolean(busy) || !candidate.selfRepo}
                  onClick={() => void selfUpdate(candidate)}
                >
                  构建并更新
                </button>
              </div>
            </div>
          ))
        )}
        {detail && (
          <div className="row">
            <div className="row-main">
              <div className="row-label">候选差异：{detail.title}</div>
              <div className="row-desc">
                {detail.files.join('、')}
                {detail.patchTruncated ? '（差异过长，仅显示前 200000 字）' : ''}
              </div>
              <pre
                style={{
                  maxHeight: 360,
                  overflow: 'auto',
                  fontSize: 11,
                  whiteSpace: 'pre-wrap',
                  margin: 0
                }}
              >
                {detail.patch || '（没有可显示的差异）'}
              </pre>
            </div>
          </div>
        )}
      </section>
      <section className="sec">
        <h2>可替换内核</h2>
        <div className="row-desc">
          内核代码与桌面二进制分离：应用自带内核源码副本、Node 26、TypeScript 和测试，
          知了可以在对话中用 kernel_* 工具修改、编译、本地签名并重启到新的内核版本槽。
          候选通过启动自检后进入观察期，失败自动回到上一稳定版本；不重建也不覆盖桌面应用。
        </div>
        {kernel ? (
          <>
            <div className="row">
              <div className="row-main">
                <div className="row-label">
                  当前加载：{kernel.loaded.kernelVersion ?? kernel.loaded.id}
                  {kernel.loaded.bundled ? '（随应用携带）' : ''}
                  {kernel.loaded.trial ? '（观察期试用）' : ''}
                </div>
                <div className="row-desc">
                  {[
                    `稳定：${kernel.stable ?? '未知'}`,
                    `当前：${kernel.current ?? '未知'}`,
                    ...(kernel.candidate ? [`候选：${kernel.candidate}`] : []),
                    ...(kernel.observation
                      ? [`观察期 ${Math.max(0, Math.round((kernel.observation.startedAt + kernel.observation.windowMs - Date.now()) / 1000))} 秒`]
                      : []),
                    ...(kernel.lastRollbackReason ? [`上次回滚：${kernel.lastRollbackReason}`] : []),
                    ...(kernel.toolchain.node ? [`Node ${kernel.toolchain.node}`] : []),
                    ...(kernel.lastBuild
                      ? [
                          `最近构建：${kernel.lastBuild.ok ? '成功' : '失败'} ${kernel.lastBuild.version ?? ''} ${kernel.lastBuild.reason ?? ''}`
                        ]
                      : [])
                  ]
                    .filter(Boolean)
                    .join(' · ')}
                </div>
                <div className="row-desc">受管内核源码：{kernel.sourcePath}</div>
              </div>
            </div>
            {kernel.slots.slice(0, 8).map((slot) => (
              <div className="row" key={slot.id}>
                <div className="row-main">
                  <div className="row-label">
                    {slot.kernelVersion} · {slot.status}
                    {slot.current ? ' · 当前' : ''}
                    {slot.stable ? ' · 稳定' : ''}
                    {slot.candidate ? ' · 候选' : ''}
                  </div>
                  <div className="row-desc">
                    {[
                      slot.id,
                      ...(slot.sourceDigest ? [slot.sourceDigest.slice(0, 12)] : []),
                      ...(slot.failureReason ? [slot.failureReason] : [])
                    ]
                      .filter(Boolean)
                      .join(' · ')}
                  </div>
                </div>
                <button
                  className="btn btn--ghost btn--sm"
                  disabled={Boolean(kernelBusy) || slot.current || slot.status === 'failed' || slot.status === 'quarantined' || Boolean(kernel.candidate)}
                  onClick={() => void kernelActivate(slot.id)}
                >
                  激活并重启
                </button>
              </div>
            ))}
            {kernel.incompatibleExtensions.length > 0 && (
              <div className="row">
                <div className="row-main">
                  <div className="row-label">已因内核兼容性停用的扩展</div>
                  <div className="row-desc">
                    {kernel.incompatibleExtensions
                      .map((item) => `${item.agentId}/${item.extensionId}：${item.reason}`)
                      .join('；')}
                  </div>
                </div>
              </div>
            )}
          </>
        ) : (
          <div className="row">
            <div className="row-main">
              <div className="row-desc">正在读取内核版本状态…</div>
            </div>
          </div>
        )}
        <div className="row">
          <div className="row-main">
            <div className="row-label">手动操作</div>
            <div className="row-desc">
              构建只使用受管源码与宿主固定工具链，不会执行模型追加的命令；激活会先写更新交接再重启。
            </div>
          </div>
          <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
            <button
              className="btn btn--ghost btn--sm"
              disabled={Boolean(kernelBusy)}
              onClick={() => void kernelBuild()}
            >
              {kernelBusy === 'build' ? '构建中…' : '构建当前源码'}
            </button>
            {kernel?.candidate && (
              <button
                className="btn btn--ghost btn--sm"
                disabled={Boolean(kernelBusy)}
                onClick={() => void kernelRollback()}
              >
                回滚候选
              </button>
            )}
            <button
              className="btn btn--ghost btn--sm"
              disabled={Boolean(kernelBusy)}
              onClick={() => void kernelRestart()}
            >
              重启知了
            </button>
          </div>
        </div>
      </section>
      <section className="sec">
        <h2>记录在哪里</h2>
        <div className="row-desc">
          反思摘要、每日调用计数与最近错误保存在 self/reflection-state.json；意图、演化目标与
          自我认识记录保存在对应身份的连续自我中。模型失败只记录 lastError 并按间隔重试，不会写成自我失败。
        </div>
      </section>
    </>
  )
}
