import { useEffect, useState } from 'react'
import type { AnswerMode, Settings, VoiceInfo } from '../../../../shared/types'
import { Toggle } from './controls'

interface BaseProps {
  settings: Settings
  patch: (p: Partial<Settings>) => Promise<void> | void
}

const MODES: Array<{ key: AnswerMode; label: string; desc: string }> = [
  { key: 'quick', label: '秒懂', desc: '120 字以内，带一个类比' },
  { key: 'explain', label: '展开', desc: '结论 → 是什么 → 比方 → 例子' },
  { key: 'expand', label: '往外挖', desc: '前置概念、相邻概念、延伸方向' }
]

export function DesktopSettings({ settings, patch }: BaseProps) {
  return (
    <section className="sec">
      <h2>桌面与菜单栏</h2>
      <div className="row">
        <div className="row-main">
          <div className="row-label">置顶强度</div>
          <div className="row-desc">「强置顶」能浮在全屏应用之上</div>
        </div>
        <select
          className="select"
          value={settings.topLevel}
          onChange={(e) => void patch({ topLevel: e.target.value as Settings['topLevel'] })}
        >
          <option value="floating">温和置顶</option>
          <option value="screen-saver">强置顶（含全屏）</option>
        </select>
      </div>
      <div className="row">
        <div className="row-main">
          <div className="row-label">小球大小</div>
          <div className="row-desc">{settings.orbSize} px</div>
        </div>
        <input
          className="range"
          type="range"
          min={72}
          max={140}
          step={4}
          value={settings.orbSize}
          onChange={(e) => void patch({ orbSize: Number(e.target.value) })}
        />
      </div>
      <div className="row">
        <div className="row-main">
          <div className="row-label">开机自启</div>
          <div className="row-desc">登录后自动在屏幕顶端待命</div>
        </div>
        <Toggle value={settings.openAtLogin} onChange={(v) => void patch({ openAtLogin: v })} />
      </div>
      <div className="row">
        <div className="row-main">
          <div className="row-label">菜单栏图标</div>
          <div className="row-desc">显示后可以从菜单栏快速提问</div>
        </div>
        <Toggle value={settings.showTray} onChange={(v) => void patch({ showTray: v })} />
      </div>
    </section>
  )
}

export function AnswerSettings({ settings, patch }: BaseProps) {
  return (
    <section className="sec">
      <h2>默认回答方式</h2>
      <div className="mode-cards">
        {MODES.map((m) => (
          <button
            key={m.key}
            className={`mode-card ${settings.mode === m.key ? 'mode-card--on' : ''}`}
            onClick={() => void patch({ mode: m.key })}
          >
            <strong>{m.label}</strong>
            <span>{m.desc}</span>
          </button>
        ))}
      </div>
    </section>
  )
}

export function GreetingCardSettings({ settings, patch }: BaseProps) {
  const g = settings.greeting
  return (
    <section className="sec">
      <h2>招呼卡</h2>
      <div className="row">
        <div className="row-main">
          <div className="row-label">启用招呼卡</div>
          <div className="row-desc">在左上 / 右上角弹出小卡片，打招呼、提示新消息，点一下就能问我</div>
        </div>
        <Toggle value={g.enabled} onChange={(v) => void patch({ greeting: { ...g, enabled: v } })} />
      </div>
      <div className="row">
        <div className="row-main">
          <div className="row-label">出现位置</div>
          <div className="row-desc">默认在右上角、宠物左侧，避免挡住宠物</div>
        </div>
        <select
          className="select"
          value={g.position}
          onChange={(e) =>
            void patch({ greeting: { ...g, position: e.target.value as Settings['greeting']['position'] } })
          }
        >
          <option value="top-right">右上角</option>
          <option value="top-left">左上角</option>
        </select>
      </div>
      <div className="row">
        <div className="row-main">
          <div className="row-label">启动时打招呼</div>
          <div className="row-desc">知了启动后，按当前时间问好</div>
        </div>
        <Toggle value={g.onStartup} onChange={(v) => void patch({ greeting: { ...g, onStartup: v } })} />
      </div>
      <div className="row">
        <div className="row-main">
          <div className="row-label">新消息时轻提示</div>
          <div className="row-desc">有新提醒 / 简报时弹一次招呼卡；安静时段和正在看面板时不会打扰</div>
        </div>
        <Toggle value={g.onNewInfo} onChange={(v) => void patch({ greeting: { ...g, onNewInfo: v } })} />
      </div>
      <div className="row">
        <div className="row-main">
          <div className="row-label">显示能力建议</div>
          <div className="row-desc">把 Skills / MCP / 脚本 / 关注任务等变成可点的具体任务</div>
        </div>
        <Toggle
          value={g.showSuggestions}
          onChange={(v) => void patch({ greeting: { ...g, showSuggestions: v } })}
        />
      </div>
      <div className="row row--flat">
        <div className="row-main">
          <div className="row-label">预览</div>
          <div className="row-desc">立即弹一次当前招呼卡</div>
        </div>
        <button className="btn btn--ghost btn--sm" onClick={() => void window.zhiliao.greetingShow()}>
          弹一下
        </button>
      </div>
    </section>
  )
}

export function VoiceSettings({ settings, patch }: BaseProps) {
  const [voices, setVoices] = useState<VoiceInfo[]>([])

  useEffect(() => {
    let alive = true
    void window.zhiliao
      .voices()
      .then((vs) => {
        if (alive) setVoices(vs)
      })
      .catch(() => undefined)
    return () => {
      alive = false
    }
  }, [])

  const zhVoices = voices.filter((v) => v.locale.startsWith('zh'))
  const otherVoices = voices.filter((v) => !v.locale.startsWith('zh'))
  const voiceOptions = [...zhVoices, ...otherVoices]

  return (
    <section className="sec">
      <h2>语音与朗读</h2>
      <div className="row">
        <div className="row-main">
          <div className="row-label">语音识别</div>
          <div className="row-desc">DeepSeek ASR，约 ¥0.4/小时，中英文自动识别</div>
        </div>
        <Toggle value={settings.asrEnabled} onChange={(v) => void patch({ asrEnabled: v })} />
      </div>
      <div className="row">
        <div className="row-main">
          <div className="row-label">朗读回答</div>
          <div className="row-desc">回答用系统语音或 DeepSeek 语音读出来</div>
        </div>
        <Toggle value={settings.ttsEnabled} onChange={(v) => void patch({ ttsEnabled: v })} />
      </div>
      <div className="row">
        <div className="row-main">
          <div className="row-label">朗读引擎</div>
          <div className="row-desc">
            {settings.ttsEngine === 'say'
              ? 'macOS 自带语音：免费、离线'
              : 'DeepSeek 语音：更像真人，约 ¥0.3/千字'}
          </div>
        </div>
        <select
          className="select"
          value={settings.ttsEngine}
          onChange={(e) => void patch({ ttsEngine: e.target.value as Settings['ttsEngine'] })}
        >
          <option value="say">macOS 系统语音（免费）</option>
          <option value="deepseek">DeepSeek（更自然）</option>
        </select>
      </div>
      <div className="row">
        <div className="row-main">
          <div className="row-label">音色</div>
          <div className="row-desc">
            {settings.ttsEngine === 'say' ? '系统里的中文音色' : 'Stella 女声 / Tide 男声'}
          </div>
        </div>
        <div className="row-actions">
          {settings.ttsEngine === 'say' ? (
            <select
              className="select"
              value={settings.voice}
              onChange={(e) => void patch({ voice: e.target.value })}
            >
              {voiceOptions.map((v) => (
                <option key={`${v.name}-${v.locale}`} value={v.name}>
                  {v.name} · {v.locale}
                </option>
              ))}
            </select>
          ) : (
            <select
              className="select"
              value={settings.dsVoice}
              onChange={(e) => void patch({ dsVoice: e.target.value as Settings['dsVoice'] })}
            >
              <option value="stella">Stella · 女声</option>
              <option value="tide">Tide · 男声</option>
            </select>
          )}
          <button
            className="btn btn--ghost btn--sm"
            onClick={() =>
              void window.zhiliao.speak('你好，我是知了。有什么想弄明白的，随时问我。')
            }
          >
            试听
          </button>
        </div>
      </div>
      <div className="row">
        <div className="row-main">
          <div className="row-label">语速</div>
          <div className="row-desc">{settings.rate} 词/分钟</div>
        </div>
        <input
          className="range"
          type="range"
          min={120}
          max={260}
          step={5}
          value={settings.rate}
          onChange={(e) => void patch({ rate: Number(e.target.value) })}
        />
      </div>
      <div className="row">
        <div className="row-main">
          <div className="row-label">语音提问后自动朗读</div>
          <div className="row-desc">用 ⌥V 问的问题，回答会自动读出来</div>
        </div>
        <Toggle value={settings.autoRead} onChange={(v) => void patch({ autoRead: v })} />
      </div>
    </section>
  )
}

const SHORTCUTS: Array<[string, string]> = [
  ['⌥ Space', '划词 / 剪贴板提问'],
  ['⌥ ⇧ Space', '框选屏幕提问'],
  ['⌥ A', '看屏幕（给建议 / 操作计划）'],
  ['⌥ V', '开始 / 结束语音'],
  ['⌥ Z', '展开 / 收起面板'],
  ['⌥ ⇧ M', '在指针所在桌面打开智能体菜单'],
  ['Esc', '收起面板 / 取消框选'],
  ['Enter', '发送'],
  ['Shift Enter', '换行']
]

const STOP_SHORTCUTS: Array<{ value: string; label: string }> = [
  { value: 'Alt+Shift+Escape', label: '⌥⇧Esc（默认）' },
  { value: 'CommandOrControl+Shift+Period', label: '⌘⇧.（冲突更少）' },
  { value: 'CommandOrControl+Shift+Backspace', label: '⌘⇧⌫' }
]

export function ShortcutsSettings({ settings, patch }: BaseProps) {
  const current = settings.stopShortcut || 'Alt+Shift+Escape'
  const known = STOP_SHORTCUTS.some((x) => x.value === current)
  return (
    <section className="sec">
      <h2>快捷键</h2>
      <div className="row">
        <div className="row-main">
          <div className="row-label">停止 / 打断</div>
          <div className="row-desc">
            立即停止当前桌面的任务、结束所有运行中的脚本（含循环脚本）并结束语音；桌面失控时按它。
          </div>
        </div>
        <select
          className="select"
          value={current}
          onChange={(e) => void patch({ stopShortcut: e.target.value })}
        >
          {STOP_SHORTCUTS.map((x) => (
            <option key={x.value} value={x.value}>
              {x.label}
            </option>
          ))}
          {known ? null : <option value={current}>{current}（当前自定义）</option>}
        </select>
      </div>
      <div className="keys">
        {SHORTCUTS.map(([k, d]) => (
          <div className="krow" key={k}>
            <kbd>{k}</kbd>
            <span>{d}</span>
          </div>
        ))}
      </div>
    </section>
  )
}
