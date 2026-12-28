import { useEffect, useRef, useState } from 'react'
import type { DesktopMode, Settings } from '../../../../shared/types'
import { resolveDesktopMode } from '../../../../shared/desktop-mode'
import {
  DEFAULT_EVIDENCE_RETENTION_DAYS,
  MAX_EVIDENCE_RETENTION_DAYS,
  normalizeEvidenceRetentionDays,
  parseEvidenceRetentionDays,
  PERMANENT_EVIDENCE_RETENTION_DAYS
} from '../../../../shared/evidence'
import { Num, Toggle } from './controls'

interface RuntimeProps {
  settings: Settings
  patch: (p: Partial<Settings>) => Promise<void> | void
  onNote: (text: string) => void
}

export function AgentRuntimeSettings({ settings, patch }: RuntimeProps) {
  const setAgent = (p: Partial<Settings['agent']>): void => {
    void patch({ agent: { ...settings.agent, ...p } })
  }
  const desktopMode = resolveDesktopMode(settings.agent)
  const setDesktopMode = (mode: DesktopMode): void => {
    setAgent({ desktopMode: mode, cuaEnabled: mode === 'cua' })
  }
  const setCtx = (p: Partial<Settings['context']>): void => {
    void patch({ context: { ...settings.context, ...p } })
  }

  return (
    <>
      <section className="sec">
        <h2>Agent 运行时</h2>
        <div className="row">
          <div className="row-main">
            <div className="row-label">启用主进程 Agent 循环</div>
            <div className="row-desc">
              普通对话默认都在主进程规划、调工具、记记忆；关闭后回到普通问答，不能操作电脑
            </div>
          </div>
          <Toggle value={settings.agent.enabled} onChange={(v) => setAgent({ enabled: v })} />
        </div>
        <div className="row">
          <div className="row-main">
            <div className="row-label">桌面操作模式</div>
            <div className="row-desc">
              两种模式都能操作电脑。CUA 由 Agent Runtime 逐步观察、操作并复核；旧版快速模式恢复原来的
              actions 批量执行，并用 JEV 判断目标完成 / 界面是否仍在加载（未启用 JEV 或判断失败时用无障碍树指纹兜底）。
              关闭后仍可聊天、读写文件、联网或运行命令，但不会抓屏，也不会操作界面。修改对之后启动的任务生效。
            </div>
          </div>
          <select
            className="select"
            aria-label="桌面操作模式"
            value={desktopMode}
            onChange={(e) => setDesktopMode(e.target.value as DesktopMode)}
          >
            <option value="cua">使用 CUA（逐步执行）</option>
            <option value="legacy">旧版快速（JEV 判断）</option>
            <option value="off">关闭（不操作桌面）</option>
          </select>
        </div>
        <div className="row">
          <div className="row-main">
            <div className="row-label">原生 function calling</div>
            <div className="row-desc">优先用原生 tools，模型不支持时自动回退 actions JSON</div>
          </div>
          <Toggle
            value={settings.agent.nativeTools}
            onChange={(v) => setAgent({ nativeTools: v })}
          />
        </div>
        <div className="row">
          <div className="row-main">
            <div className="row-label">Set-of-mark 截图编号</div>
            <div className="row-desc">在截图上叠加可点控件编号（更准，但画面更花）</div>
          </div>
          <Toggle
            value={settings.agent.setOfMark}
            onChange={(v) => setAgent({ setOfMark: v })}
            disabled={desktopMode === 'off'}
          />
        </div>
        <div className="row">
          <div className="row-main">
            <div className="row-label">OCR 兜底</div>
            <div className="row-desc">AX 读不到时用系统 Vision OCR</div>
          </div>
          <Toggle
            value={settings.agent.ocrFallback}
            onChange={(v) => setAgent({ ocrFallback: v })}
            disabled={desktopMode === 'off'}
          />
        </div>
        <div className="row">
          <div className="row-main">
            <div className="row-label">思考深度</div>
            <div className="row-desc">
              默认关闭，速度优先；首轮规划只思考第一步；每轮每步都思考，更慢更贵但更稳（模型不支持时自动回退）
            </div>
          </div>
          <select
            className="input input--mini"
            value={settings.agent.thinkingDepth}
            onChange={(e) =>
              setAgent({ thinkingDepth: e.target.value as Settings['agent']['thinkingDepth'] })
            }
          >
            <option value="off">关闭</option>
            <option value="plan">首轮规划</option>
            <option value="all">每轮</option>
          </select>
        </div>
        <div className="row">
          <div className="row-main">
            <div className="row-label">确认模式</div>
            <div className="row-desc">
              默认只在安全边界确认；开启后写入 / 执行 / 联网类工具也逐次询问
            </div>
          </div>
          <Toggle
            value={settings.agent.confirmMode}
            onChange={(v) => setAgent({ confirmMode: v })}
          />
        </div>
        <div className="row">
          <div className="row-main">
            <div className="row-label">任务后自动沉淀记忆</div>
            <div className="row-desc">情景记忆（脱敏），可在设置里关闭</div>
          </div>
          <Toggle
            value={settings.agent.autoMemory}
            onChange={(v) => setAgent({ autoMemory: v })}
          />
        </div>
        <div className="row">
          <div className="row-main">
            <div className="row-label">任务后记录运行轨迹</div>
            <div className="row-desc">运行轨迹（脱敏），用于回看与恢复</div>
          </div>
          <Toggle value={settings.agent.trace} onChange={(v) => setAgent({ trace: v })} />
        </div>
        <div className="row">
          <div className="row-main">
            <div className="row-label">MCP 工具直接暴露阈值</div>
            <div className="row-desc">
              可用 MCP 工具超过这个数量时改走 tool_search 按需发现；单个 Server 可在编辑里强制直接或延迟
            </div>
          </div>
          <Num
            value={settings.agent.mcpDeferThreshold}
            min={1}
            onChange={(v) => setAgent({ mcpDeferThreshold: Math.max(1, Math.min(256, v)) })}
          />
        </div>
      </section>

      <section className="sec">
        <h2>预算与上下文</h2>
        <div className="row-desc">
          预算上限（0 = 不限制）。达到上限会暂停询问；下面每项都有自己的名称。
        </div>
        <details className="set-advanced">
          <summary>预算上限（高级）</summary>
          <div className="row">
            <div className="row-main">
              <div className="row-label">最大轮数</div>
              <div className="row-desc">一轮 = 重新抓屏 + 规划 + 工具调用</div>
            </div>
            <Num value={settings.agent.maxRounds} min={0} onChange={(v) => setAgent({ maxRounds: v })} />
          </div>
          <div className="row">
            <div className="row-main">
              <div className="row-label">最大工具调用次数</div>
              <div className="row-desc">所有轮次累计的工具调用总数</div>
            </div>
            <Num
              value={settings.agent.maxToolCalls}
              min={0}
              onChange={(v) => setAgent({ maxToolCalls: v })}
            />
          </div>
          <div className="row">
            <div className="row-main">
              <div className="row-label">最大时长（毫秒）</div>
              <div className="row-desc">任务总墙钟时间上限</div>
            </div>
            <Num
              value={settings.agent.maxWallMs}
              min={0}
              onChange={(v) => setAgent({ maxWallMs: v })}
            />
          </div>
          <div className="row">
            <div className="row-main">
              <div className="row-label">连续失败上限</div>
              <div className="row-desc">连续失败达到次数后暂停询问</div>
            </div>
            <Num
              value={settings.agent.maxConsecutiveFailures}
              min={0}
              onChange={(v) => setAgent({ maxConsecutiveFailures: v })}
            />
          </div>
          <div className="row">
            <div className="row-main">
              <div className="row-label">费用上限（USD，0 = 不限制）</div>
              <div className="row-desc">按模型配置价格估算</div>
            </div>
            <Num
              value={settings.agent.maxCostUsd}
              min={0}
              onChange={(v) => setAgent({ maxCostUsd: v })}
            />
          </div>
        </details>
        <details className="set-advanced">
          <summary>上下文数值（高级）</summary>
          <div className="row">
            <div className="row-main">
              <div className="row-label">上下文窗口 tokens</div>
              <div className="row-desc">模型上下文窗口大小</div>
            </div>
            <Num
              value={settings.context.windowTokens}
              min={8000}
              onChange={(v) => setCtx({ windowTokens: v })}
            />
          </div>
          <div className="row">
            <div className="row-main">
              <div className="row-label">压缩触发阈值</div>
              <div className="row-desc">默认 200K 触发压缩</div>
            </div>
            <Num
              value={settings.context.compactThreshold}
              min={4000}
              onChange={(v) => setCtx({ compactThreshold: v })}
            />
          </div>
          <div className="row">
            <div className="row-main">
              <div className="row-label">压缩目标比例（%）</div>
              <div className="row-desc">压缩到阈值的 60%</div>
            </div>
            <Num
              value={Math.round(settings.context.targetRatio * 100)}
              min={20}
              max={95}
              onChange={(v) => setCtx({ targetRatio: v / 100 })}
            />
          </div>
          <div className="row">
            <div className="row-main">
              <div className="row-label">保留最近轮数</div>
              <div className="row-desc">压缩时保留最近 6 轮</div>
            </div>
            <Num
              value={settings.context.keepRounds}
              min={1}
              max={20}
              onChange={(v) => setCtx({ keepRounds: v })}
            />
          </div>
        </details>
      </section>

      <section className="sec">
        <h2>执行节奏</h2>
        <div className="row">
          <div className="row-main">
            <div className="row-label">每步间隔</div>
            <div className="row-desc">点一下、输完字之后等多久再做下一步。太快会重复做同一件事</div>
          </div>
          <select
            className="select"
            value={settings.stepDelay}
            onChange={(e) => void patch({ stepDelay: Number(e.target.value) })}
          >
            <option value={500}>0.5 秒（快，容易重复）</option>
            <option value={900}>0.9 秒（默认）</option>
            <option value={1500}>1.5 秒（稳）</option>
            <option value={2500}>2.5 秒（很稳）</option>
          </select>
        </div>
        <div className="row">
          <div className="row-main">
            <div className="row-label">每轮间隔</div>
            <div className="row-desc">一轮动作做完、重新截图之前的等待</div>
          </div>
          <select
            className="select"
            value={settings.roundDelay}
            onChange={(e) => void patch({ roundDelay: Number(e.target.value) })}
          >
            <option value={1000}>1 秒</option>
            <option value={1500}>1.5 秒（默认）</option>
            <option value={2500}>2.5 秒</option>
            <option value={4000}>4 秒（加载慢的网页）</option>
          </select>
        </div>
      </section>

      <section className="sec">
        <h2>项目 / 工作区上下文</h2>
        <div className="row">
          <div className="row-main">
            <div className="row-label">启用项目指令与项目记忆作用域</div>
            <div className="row-desc">项目指令只作为用户偏好，不能覆盖安全策略；项目记忆按根目录隔离</div>
          </div>
          <Toggle
            value={settings.project.enabled}
            onChange={(v) => void patch({ project: { ...settings.project, enabled: v } })}
          />
        </div>
        <div className="key-row">
          <input
            className="input"
            placeholder="项目根目录（点右边选择文件夹）"
            value={settings.project.root}
            onChange={(e) => void patch({ project: { ...settings.project, root: e.target.value } })}
          />
          <button
            className="btn btn--ghost btn--sm"
            onClick={() =>
              void window.zhiliao.pickFolder().then((r) => {
                if (r.ok && r.path) {
                  void patch({ project: { ...settings.project, root: r.path } })
                }
              })
            }
          >
            选择文件夹
          </button>
        </div>
        <textarea
          className="input"
          rows={3}
          placeholder="项目指令（偏好，例如：这个仓库用 pnpm，提交信息用中文）"
          value={settings.project.instructions}
          onChange={(e) =>
            void patch({ project: { ...settings.project, instructions: e.target.value } })
          }
        />
      </section>
    </>
  )
}

export function EvidenceSettingsSection({ settings, patch, onNote }: RuntimeProps) {
  const savedDays = normalizeEvidenceRetentionDays(settings.evidence.retentionDays)
  const permanent = savedDays === PERMANENT_EVIDENCE_RETENTION_DAYS
  const lastDays = useRef(savedDays > 0 ? savedDays : DEFAULT_EVIDENCE_RETENTION_DAYS)
  const [draft, setDraft] = useState(String(lastDays.current))

  useEffect(() => {
    if (savedDays > 0) lastDays.current = savedDays
    setDraft(String(savedDays > 0 ? savedDays : lastDays.current))
  }, [savedDays])

  const commitDays = (): void => {
    if (permanent) return
    const days = parseEvidenceRetentionDays(draft)
    if (days === null) {
      setDraft(String(lastDays.current))
      onNote(`证据保留天数请输入 1–${MAX_EVIDENCE_RETENTION_DAYS} 之间的整数`)
      return
    }
    lastDays.current = days
    setDraft(String(days))
    if (days !== savedDays) {
      void patch({ evidence: { retentionDays: days } })
    }
  }

  const togglePermanent = (checked: boolean): void => {
    if (checked) {
      const typedDays = parseEvidenceRetentionDays(draft)
      if (typedDays !== null) lastDays.current = typedDays
      setDraft(String(lastDays.current))
      void patch({ evidence: { retentionDays: PERMANENT_EVIDENCE_RETENTION_DAYS } })
    } else {
      void patch({ evidence: { retentionDays: lastDays.current } })
    }
  }

  return (
    <section className="sec">
      <h2>任务证据</h2>
      <div className="row">
        <div className="row-main">
          <div className="row-label">本地证据保留天数</div>
          <div className="row-desc">
            保存观察截图 / AX 和超长工具输出，供回看、恢复和验证；默认 7 天，可填写
            1–{MAX_EVIDENCE_RETENTION_DAYS} 天。勾选「永久保存」后不自动清理；减少天数会立即清理旧证据。
          </div>
        </div>
        <div className="evidence-retention-controls">
          <label className="num-field">
            <input
              className="input input--mini evidence-retention-days"
              type="text"
              inputMode="numeric"
              pattern="[0-9]*"
              aria-label="本地证据保留天数"
              value={draft}
              disabled={permanent}
              onChange={(e) => setDraft(e.target.value.replace(/\D/g, ''))}
              onBlur={commitDays}
              onKeyDown={(e) => {
                if (e.key === 'Enter') e.currentTarget.blur()
              }}
            />
            <span>天</span>
          </label>
          <label className="evidence-retention-permanent">
            <input
              type="checkbox"
              checked={permanent}
              onChange={(e) => togglePermanent(e.target.checked)}
            />
            永久保存
          </label>
        </div>
      </div>
      <div className="row">
        <div className="row-main">
          <div className="row-label">清空任务证据</div>
          <div className="row-desc">
            删除所有任务的截图 / AX 证据与完整工具输出 artifact；任务结论和普通会话不受影响。
          </div>
        </div>
        <button
          className="btn btn--danger btn--sm"
          onClick={() => {
            if (!window.confirm('确定清空所有任务的截图/界面证据和完整工具输出？')) return
            void window.zhiliao.evidenceClear().then(() => onNote('已清空任务证据'))
          }}
        >
          清空任务证据
        </button>
      </div>
    </section>
  )
}
