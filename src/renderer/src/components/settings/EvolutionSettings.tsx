import { useCallback, useEffect, useState } from 'react'
import type { Settings } from '../../../../shared/types'
import type {
  EvolutionCandidateDetail,
  EvolutionCandidateSummary
} from '../../../../shared/api'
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
  const setEvolution = (patchValue: Partial<Settings['selfEvolution']>): void => {
    void patch({ selfEvolution: { ...evolution, ...patchValue } })
  }
  const refreshCandidates = useCallback(() => {
    void window.zhiliao
      .evolutionCandidates()
      .then((snapshot) => setCandidates(snapshot.candidates))
      .catch(() => undefined)
  }, [])
  useEffect(() => {
    refreshCandidates()
    return window.zhiliao.onEvent((evt) => {
      if (evt.type === 'agent:done') refreshCandidates()
    })
  }, [refreshCandidates])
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
            <div className="row-label">自动执行代码类演化</div>
            <div className="row-desc">
              默认关闭。开启后，第 4 层（编写可执行扩展）会直接走自生长闭环：模型写候选、
              隔离验证、安装，并在预授权范围内启用；新增权限或凭据会停下来等你决定。
              第 5–6 层（修改源码 / 发布）仍通过后台任务在受信任仓库的独立工作树里执行，
              不直接改当前工作区。技能 / 记忆类只记录目标，不自动安装；
              仓库未受信任、独立工作树未就绪或设置为关闭时，也只记录演化目标。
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
              构建只使用宿主固定的命令白名单，不会推送或发布。修改签名、构建、权限边界文件的候选
              不会自动应用，仍需人工审查。构建会使用仓库现有的本地自签名身份，可能弹出钥匙串密码框。
            </div>
          </div>
          <Toggle
            value={evolution.autoUpdate}
            onChange={(value) => setEvolution({ autoUpdate: value })}
            disabled={!evolution.autoExecute}
            label="允许知了完成自我更新"
          />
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
        <h2>记录在哪里</h2>
        <div className="row-desc">
          反思摘要、每日调用计数与最近错误保存在 self/reflection-state.json；意图、演化目标与
          自我认识记录保存在对应身份的连续自我中。模型失败只记录 lastError 并按间隔重试，不会写成自我失败。
        </div>
      </section>
    </>
  )
}
